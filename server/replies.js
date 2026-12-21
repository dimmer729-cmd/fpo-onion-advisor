// The WhatsApp webhook on Vercel: the same steps and Code-node logic as the
// n8n workflows "FPO 2 · Farmer Replies" (GET verification + POST events).
'use strict';

const crypto = require('crypto');
const { NODES } = require('./generated');
const { runCode } = require('./code-runner');
const { loadConfig } = require('./config');
const { createSheets } = require('./sheets');
const { services } = require('./services');

const EACH = 'runOnceForEachItem';

/** Meta's GET handshake. Returns { status, body }. */
function verify(query, env = process.env) {
  const cfg = loadConfig(env);
  const [r] = runCode(NODES['replies/verify-token'], { 'Config (GET)': [cfg], 'WA Verify (GET)': [{ query }] });
  return { status: Number(r.status) || 403, body: String(r.body ?? '') };
}

/**
 * Checks X-Hub-Signature-256 (HMAC-SHA256 of the raw body with the Meta App
 * Secret). Returns true when it matches, or when WA_APP_SECRET is not set.
 */
function signatureOk(rawBody, header, env = process.env) {
  if (!env.WA_APP_SECRET) return true;
  const m = /^sha256=([0-9a-f]{64})$/i.exec(String(header || ''));
  if (!m) return false;
  const want = crypto.createHmac('sha256', env.WA_APP_SECRET).update(rawBody).digest();
  const got = Buffer.from(m[1], 'hex');
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

/** Handles one webhook POST body. Returns a short summary. */
async function handleEvents(body, o = {}) {
  const env = o.env || process.env;
  const deps = o.deps || {};
  const cfg = loadConfig(env);
  const svc = deps.svc || services(env);
  let sheets = deps.sheets;
  const sheet = () => (sheets = sheets || createSheets(env, cfg.GOOGLE_SHEET_ID));
  const executionId = `vercel-${Date.now()}`;
  const out = { statuses: 0, messages: 0, replies: 0, ai_answers: 0, coordinator_alerts: 0, errors: [] };

  const nodes = { Config: [cfg], 'WA Inbound (POST)': [{ body, headers: {}, query: {} }] };
  const events = runCode(NODES['replies/normalize'], nodes);
  nodes['Normalize Webhook'] = events;
  const statuses = events.filter((e) => e.kind === 'status');
  const messages = events.filter((e) => e.kind === 'message');

  if (statuses.length) {
    const rows = runCode(NODES['replies/status-update'], nodes, { input: statuses });
    out.statuses = rows.length;
    if (rows.length) {
      try { await sheet().update('Advisory_Logs', rows, 'wa_message_id'); } catch (e) { out.errors.push(`status: ${e.message}`); }
    }
  }
  if (!messages.length) return out;
  out.messages = messages.length;

  nodes['Read Farmers'] = await sheet().read('Farmers');
  try { nodes['Read Price History'] = await sheet().read('Price_History'); } catch (e) { nodes['Read Price History'] = []; }
  const plan = runCode(NODES['replies/match-farmer'], nodes);
  nodes['Match Farmer & Plan'] = plan;

  for (let i = 0; i < plan.length; i++) {
    const p = plan[i];
    try {
      if (p.route === 'AI') {
        const res = await svc.ai(cfg, p.ai_request);
        const [qa] = runCode(NODES['replies/qa-reply'], { ...nodes, 'Match Farmer & Plan': [p] }, { input: [res], mode: EACH });
        const sendRes = qa.wa_payload ? await svc.whatsapp(cfg, qa.wa_payload) : {};
        const [logRow] = runCode(NODES['replies/qa-log-row'], { 'Build QA Reply': [qa] }, { input: [sendRes], mode: EACH, executionId, itemIndex: i });
        await sheet().append('Advisory_Logs', [logRow]);
        out.ai_answers += 1;
      } else if (p.route === 'DIRECT' && p.wa_payload) {
        await svc.whatsapp(cfg, p.wa_payload);
        out.replies += 1;
      }
    } catch (e) {
      out.errors.push(`${p.farmer_id || 'unknown'}: ${e.message}`);
    }
  }

  for (const a of runCode(NODES['Coordinator Alerts'], nodes)) {
    await svc.whatsapp(cfg, a.wa_payload);
    out.coordinator_alerts += 1;
  }
  const farmerRows = runCode(NODES['Farmer Updates'], nodes);
  if (farmerRows.length) {
    try { await sheet().update('Farmers', farmerRows, 'farmer_id'); } catch (e) { out.errors.push(`Farmers: ${e.message}`); }
  }
  const logRows = runCode(NODES['Reply Log Updates'], nodes);
  if (logRows.length) {
    try { await sheet().update('Advisory_Logs', logRows, 'log_id'); } catch (e) { out.errors.push(`log: ${e.message}`); }
  }
  return out;
}

module.exports = { verify, signatureOk, handleEvents };
