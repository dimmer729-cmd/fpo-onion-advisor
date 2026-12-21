#!/usr/bin/env node
// End-to-end test inside a REAL n8n instance, without any external service.
//
// It takes the built workflows, swaps every external node (HTTP Request,
// Google Sheets, triggers) for a Code node of the same name that returns
// realistic sample data, imports them into n8n under test ids, executes them
// with `n8n execute`, and checks the outputs. Everything else (Code nodes,
// Switch, IF, Merge, paired items, expressions) runs exactly as in production.
//
// Usage:  N8N_BIN="node /path/to/node_modules/n8n/bin/n8n" node scripts/e2e-n8n.js
// (needs an n8n install; uses N8N_USER_FOLDER for its own SQLite database)

'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execSync } = require('child_process');
const fx = require('../test/fixtures');

const ROOT = path.resolve(__dirname, '..');
const N8N = process.env.N8N_BIN || 'n8n';
const load = (f) => JSON.parse(fs.readFileSync(path.join(ROOT, 'n8n/workflows', f), 'utf8'));
const J = (v) => JSON.stringify(v);

const EXTERNAL = new Set([
  'n8n-nodes-base.httpRequest',
  'n8n-nodes-base.googleSheets',
  'n8n-nodes-base.scheduleTrigger',
  'n8n-nodes-base.webhook',
  'n8n-nodes-base.errorTrigger',
  'n8n-nodes-base.respondToWebhook',
]);

const MOCK_DECISION = `const mockDecision = ${fx.mockDecision.toString()};`;

function mockCode(node, data) {
  const t = node.type;
  const p = node.parameters || {};
  const n = node.name;
  if (t === 'n8n-nodes-base.googleSheets') {
    const tab = p.sheetName && p.sheetName.value;
    if (p.operation === 'read') return { code: `return ${J((data.sheets[tab] || []).map((json) => ({ json })))};` };
    return { code: `return $input.all().map((i) => ({ json: { ...i.json, _mock_sheet: ${J(tab)}, _mock_op: ${J(p.operation)} } }));` };
  }
  if (t === 'n8n-nodes-base.httpRequest') {
    if (p.url && p.url.includes('generativelanguage.googleapis.com')) {
      return {
        mode: 'runOnceForEachItem',
        code: `${MOCK_DECISION}
const req = $json.ai_request;
const ctx = JSON.parse(req.contents[0].parts[0].text.replace(/^<advisory_input>\\n|\\n<\\/advisory_input>$/g, ''));
return { json: { modelVersion: $('Config').first().json.GEMINI_MODEL,
  candidates: [{ content: { role: 'model', parts: [{ text: '...', thought: true }, { text: JSON.stringify(mockDecision(ctx)) }] }, finishReason: 'STOP' }],
  usageMetadata: { promptTokenCount: 3000, candidatesTokenCount: 800 } } };`,
      };
    }
    if (p.url && p.url.includes('graph.facebook.com')) {
      return {
        mode: 'runOnceForEachItem',
        code: `return { json: { messaging_product: 'whatsapp', contacts: [{ wa_id: $json.wa_payload.to }], messages: [{ id: 'wamid.E2E.' + ${J(n)}.replace(/\\W/g, '') + '.' + $itemIndex }], _mock_sent: $json.wa_payload } };`,
      };
    }
    if (p.url && p.url.includes('data.gov.in')) return { code: `return [{ json: ${J(data.agmarknet)} }];` };
    if (p.url && p.url.includes('open-meteo.com')) return { code: `return [{ json: ${J(data.weather)} }];` };
  }
  if (t === 'n8n-nodes-base.webhook') {
    if (p.httpMethod === 'GET') return { code: `return [{ json: { headers: {}, query: ${J(data.getQuery)}, body: {} } }];` };
    return { code: `return [{ json: { headers: {}, query: {}, body: ${J(data.webhookBody)} } }];` };
  }
  if (t === 'n8n-nodes-base.errorTrigger') return { code: `return [{ json: ${J(data.errorEvent)} }];` };
  if (t === 'n8n-nodes-base.respondToWebhook') return { code: `return $input.all().map((i) => ({ json: { ...i.json, _mock_responded: true } }));` };
  if (t === 'n8n-nodes-base.scheduleTrigger') return { code: 'return [{ json: {} }];' };
  throw new Error(`no mock for ${n} (${t})`);
}

function testWorkflow(wf, id, data, configPatch) {
  const out = JSON.parse(J(wf));
  out.id = id;
  out.name = `E2E · ${wf.name}`;
  delete out.settings.errorWorkflow;
  const triggers = [];
  out.nodes = out.nodes.map((node) => {
    if (node.type === 'n8n-nodes-base.code' && /^Config/.test(node.name) && configPatch) {
      let js = node.parameters.jsCode;
      for (const [k, v] of Object.entries(configPatch)) js = js.replace(new RegExp(`"${k}": [^\\n]*?(,?)\\n`), `"${k}": ${J(v)}$1\n`);
      return { ...node, parameters: { ...node.parameters, jsCode: js } };
    }
    if (!EXTERNAL.has(node.type)) return node;
    const isTrigger = /Trigger$|webhook$/i.test(node.type) || node.type === 'n8n-nodes-base.scheduleTrigger';
    if (isTrigger) triggers.push(node.name);
    const m = mockCode(node, data);
    const keep = {};
    for (const k of ['executeOnce', 'alwaysOutputData']) if (node[k]) keep[k] = node[k];
    return {
      id: node.id, name: node.name, type: 'n8n-nodes-base.code', typeVersion: 2, position: node.position,
      parameters: m.mode ? { mode: m.mode, jsCode: m.code } : { jsCode: m.code }, ...keep,
    };
  });
  out.nodes.push({ id: `${id}-start`, name: 'E2E Start', type: 'n8n-nodes-base.manualTrigger', typeVersion: 1, position: [-300, 0], parameters: {} });
  out.connections['E2E Start'] = { main: [triggers.map((t) => ({ node: t, type: 'main', index: 0 }))] };
  return out;
}

function sh(cmd) {
  return execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024, env: { ...process.env, N8N_DIAGNOSTICS_ENABLED: 'false', GENERIC_TIMEZONE: 'Asia/Kolkata' } });
}

function runWorkflow(id) {
  const raw = sh(`${N8N} execute --id=${id} --rawOutput`);
  const start = raw.indexOf('{');
  const parsed = JSON.parse(raw.slice(start));
  const runData = (parsed.data || parsed).resultData.runData;
  const outputOf = (name, output = 0) => {
    const runs = runData[name];
    if (!runs) return null;
    return runs.flatMap((r) => ((r.data && r.data.main && r.data.main[output]) || []).map((i) => i.json));
  };
  const errors = Object.entries(runData).filter(([, runs]) => runs.some((r) => r.error)).map(([n, runs]) => `${n}: ${runs.find((r) => r.error).error.message}`);
  return { outputOf, errors, ran: Object.keys(runData) };
}

let failures = 0;
function check(label, cond, detail) {
  console.log(`${cond ? '  ✔' : '  ✘'} ${label}${!cond && detail !== undefined ? `  -> ${typeof detail === 'string' ? detail : J(detail)}` : ''}`);
  if (!cond) failures += 1;
}

function main() {
  const now = Date.now();
  const data = {
    sheets: { Farmers: fx.farmers(now), Price_History: fx.priceHistory(now), Advisory_Logs: [] },
    agmarknet: fx.agmarknet(now),
    weather: fx.openmeteo(now),
    getQuery: { 'hub.mode': 'subscribe', 'hub.verify_token': 'e2e-token', 'hub.challenge': '424242' },
    webhookBody: fx.webhook([
      fx.msg.button('919876543210', `SELL_REQ|F001|${fx.iso(0, now)}`, 'बेचना है'),
      fx.msg.text('919876543211', 'पत्तों पर बैंगनी धब्बे हैं, क्या करें?'),
      fx.msg.audio('919876543212'),
      fx.msg.text('919000000000', 'hello'),
    ], [fx.status('wamid.OLD1', 'delivered'), fx.status('wamid.OLD1', 'read')], 'E2E_PNID'),
    errorEvent: { execution: { id: '99', url: 'http://localhost/execution/99', error: { message: 'Sheet Farmers not found' }, lastNodeExecuted: 'Read Farmers' }, workflow: { id: 'FpoDailyAdvisr01', name: 'FPO 1 · Daily Onion Advisory' } },
  };
  const patch = { SEND_MODE: 'LIVE', WA_PHONE_NUMBER_ID: 'E2E_PNID', WA_VERIFY_TOKEN: 'e2e-token', COORDINATOR_PHONE: '919800000000', ADMIN_PHONE: '919811111111' };

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fpo-e2e-'));
  const wfs = {
    E2eDailyAdvice01: testWorkflow(load('01-daily-advisory.json'), 'E2eDailyAdvice01', data, patch),
    E2eFarmerReply01: testWorkflow(load('02-farmer-replies.json'), 'E2eFarmerReply01', data, patch),
    E2eErrorAlerts01: testWorkflow(load('03-error-alerts.json'), 'E2eErrorAlerts01', data, patch),
  };
  for (const [id, wf] of Object.entries(wfs)) fs.writeFileSync(path.join(dir, `${id}.json`), J(wf));
  console.log(`importing test workflows from ${dir}`);
  sh(`${N8N} import:workflow --separate --input=${dir}`);

  // ---------------- daily
  console.log('\nFPO 1 · Daily Onion Advisory');
  const d = runWorkflow('E2eDailyAdvice01');
  check('no node errors', d.errors.length === 0, d.errors);
  const ctx = d.outputOf('Build Farmer Context') || [];
  check('3 eligible farmers', ctx.length === 3, ctx.map((c) => c.farmer_id));
  const parsed = d.outputOf('Parse & Validate') || [];
  check('decisions HOLD / FARM_ALERT / SELL', J(parsed.map((p) => p.action)) === J(['HOLD', 'FARM_ALERT', 'SELL']), parsed.map((p) => p.action));
  check('Delivery Router: INTERACTIVE gets F002', J((d.outputOf('Delivery Router', 0) || []).map((x) => x.farmer_id)) === J(['F002']), d.outputOf('Delivery Router', 0));
  check('Delivery Router: TEMPLATE gets F001, F003', J((d.outputOf('Delivery Router', 1) || []).map((x) => x.farmer_id)) === J(['F001', 'F003']));
  const logs = d.outputOf('Append Advisory_Logs') || [];
  check('3 log rows appended', logs.length === 3, logs.length);
  const byId = Object.fromEntries(logs.map((l) => [l.farmer_id, l]));
  check('paired items survive Switch + Merge (wa ids match farmers)', byId.F002 && /WhatsAppInteractive/.test(byId.F002.wa_message_id) && /WhatsAppTemplate/.test(byId.F001.wa_message_id), logs.map((l) => [l.farmer_id, l.wa_message_id]));
  check('all logged as sent', logs.every((l) => l.delivery_status === 'sent'), logs.map((l) => l.delivery_status));
  const upd = d.outputOf('Update Farmers') || [];
  check('3 farmer rows updated', upd.length === 3 && upd.every((u) => u._mock_op === 'update'));
  const sentT = d.outputOf('WhatsApp Template') || [];
  check('template payload is kisan_salah_daily in Hindi', sentT[0] && sentT[0]._mock_sent.template.name === 'kisan_salah_daily' && sentT[0]._mock_sent.template.language.code === 'hi');
  const coord = d.outputOf('WhatsApp Coordinator') || [];
  check('coordinator bulk-lot alert sent once', coord.length === 1 && coord[0]._mock_sent.template.name === 'fpo_bulk_alert', coord);
  const price = d.outputOf('Save Price History') || [];
  check('price history row saved', price.length === 1 && price[0].best_mandi === 'Lasalgaon', price);

  // ---------------- replies
  console.log('\nFPO 2 · Farmer Replies');
  const r = runWorkflow('E2eFarmerReply01');
  check('no node errors', r.errors.length === 0, r.errors);
  const verify = r.outputOf('Respond to Meta') || [];
  check('GET verification returns the challenge', verify[0] && verify[0].status === 200 && verify[0].body === '424242', verify);
  const plan = r.outputOf('Match Farmer & Plan') || [];
  check('4 messages planned', plan.length === 4, plan.length);
  check('routes DIRECT, AI, DIRECT, DIRECT', J(plan.map((p) => p.route)) === J(['DIRECT', 'AI', 'DIRECT', 'DIRECT']), plan.map((p) => p.route));
  const qa = r.outputOf('Send QA Reply') || [];
  check('question answered with interactive reply to F002', qa.length === 1 && qa[0]._mock_sent.to === '919876543211' && qa[0]._mock_sent.type === 'interactive', qa);
  const qaLog = r.outputOf('Append QA Log') || [];
  check('QA log row appended', qaLog.length === 1 && qaLog[0].trigger_type === 'FARMER_REPLY' && /^wamid\.E2E/.test(qaLog[0].wa_message_id), qaLog);
  const direct = r.outputOf('Send Reply') || [];
  check('3 direct replies (sell ack, audio notice, unknown number)', direct.length === 3, direct.map((x) => x._mock_sent && x._mock_sent.to));
  const coordAlert = r.outputOf('Send Coordinator Alert') || [];
  check('coordinator told about the SELL request', coordAlert.length === 1 && coordAlert[0]._mock_sent.template.name === 'fpo_coordinator_alert', coordAlert);
  const fUpd = r.outputOf('Update Farmers') || [];
  check('farmer rows updated (F001, F002, F003)', J(fUpd.map((u) => u.farmer_id).sort()) === J(['F001', 'F002', 'F003']), fUpd.map((u) => u.farmer_id));
  const mark = r.outputOf('Mark Reply in Log') || [];
  check('daily log row marked with SELL_REQ', mark.length === 1 && mark[0].farmer_reply === 'SELL_REQ', mark);
  const st = r.outputOf('Update Delivery Status') || [];
  check('delivery receipt collapsed to "read"', st.length === 1 && st[0].delivery_status === 'read', st);

  // ---------------- errors
  console.log('\nFPO 3 · Error Alerts');
  const e = runWorkflow('E2eErrorAlerts01');
  check('no node errors', e.errors.length === 0, e.errors);
  const alert = e.outputOf('WhatsApp Admin') || [];
  check('admin alerted with fpo_system_alert', alert.length === 1 && alert[0]._mock_sent.template.name === 'fpo_system_alert' && alert[0]._mock_sent.to === '919811111111', alert);

  console.log(failures ? `\n${failures} check(s) failed` : '\nall end-to-end checks passed');
  process.exit(failures ? 1 : 0);
}

main();
