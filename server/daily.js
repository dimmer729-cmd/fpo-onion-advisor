// The daily advisory on Vercel: the same steps and the same Code-node logic as
// the n8n workflow "FPO 1 · Daily Onion Advisory".
//
// Differences that come from running as a time-limited function:
// * Each farmer is finished (AI → WhatsApp → log row → Farmers row) before the
//   next starts, so work is saved as it goes.
// * Farmers whose last_advisory_date is today are skipped. A second cron
//   trigger (Vercel can deliver a cron twice, or a run can hit the time limit)
//   therefore continues where the first stopped and never sends twice.
// * The run stops starting new farmers before the time budget runs out and
//   reports how many are left for the next trigger.
// * The coordinator's bulk-lot alert is sent by the run that finishes the last
//   farmer of the day, from the code-computed trigger of every farmer.
'use strict';

const { NODES } = require('./generated');
const { runCode } = require('./code-runner');
const { loadConfig } = require('./config');
const { createSheets } = require('./sheets');
const { services } = require('./services');
const { sleep } = require('./http');

const EACH = 'runOnceForEachItem';

/**
 * @param {object} o
 *   env        environment (secrets + settings)
 *   force      re-send to farmers already done today
 *   budgetMs   stop starting new farmers after this long (default 250 s of Vercel's 300 s)
 *   deps       { sheets, svc, now, sleep } for tests
 */
async function runDaily(o = {}) {
  const env = o.env || process.env;
  const deps = o.deps || {};
  const clock = deps.now || Date.now;
  const wait = deps.sleep || sleep;
  const started = clock();
  const budget = o.budgetMs || 250000;
  const cfg = loadConfig(env);
  const sheets = deps.sheets || createSheets(env, cfg.GOOGLE_SHEET_ID);
  const svc = deps.svc || services(env);
  const executionId = `vercel-${started}`;

  const nodes = { Config: [cfg] };
  nodes['Read Farmers'] = await sheets.read('Farmers');
  const [agm, wx] = await Promise.all([svc.agmarknet(cfg), svc.weather(cfg)]);
  nodes['Agmarknet Prices'] = [agm];
  nodes['Weather Forecast'] = [wx];
  try {
    nodes['Read Price History'] = await sheets.read('Price_History');
  } catch (e) {
    nodes['Read Price History'] = [];
  }

  const ctx = runCode(NODES['daily/build-farmer-context'], nodes);
  nodes['Build Farmer Context'] = ctx;
  const summary = {
    date: ctx[0] ? ctx[0].today : null,
    eligible_farmers: ctx.length,
    already_done: 0,
    processed: 0,
    sent: 0,
    failed: 0,
    skipped: 0,
    remaining: 0,
    bulk_lot_alert: 'not due',
    data_sources: {
      agmarknet: agm.error ? `error: ${agm.error.message}` : `${(agm.records || []).length} records`,
      weather: wx.error ? `error: ${wx.error.message}` : 'ok',
    },
    errors: [],
  };

  // Price history (fresh prices only; the node returns nothing otherwise)
  const priceRows = runCode(NODES['daily/price-history-row'], nodes);
  if (priceRows.length) {
    try { await sheets.appendOrUpdate('Price_History', priceRows, 'date'); } catch (e) { summary.errors.push(`Price_History: ${e.message}`); }
  }
  if (!ctx.length) return summary;

  const doneToday = new Set(nodes['Read Farmers']
    .filter((f) => String(f.last_advisory_date || '').slice(0, 10) === summary.date)
    .map((f) => String(f.farmer_id)));
  const todo = o.force ? ctx : ctx.filter((c) => !doneToday.has(String(c.farmer_id)));
  summary.already_done = ctx.length - todo.length;

  const gap = Math.ceil(60000 / Math.max(1, Number(cfg.AI_REQUESTS_PER_MINUTE) || 8));
  let nextAiAt = 0;
  for (let i = 0; i < todo.length; i++) {
    const c = todo[i];
    const left = budget - (clock() - started);
    if (left < 45000) { summary.remaining = todo.length - i; break; }
    const pause = nextAiAt - clock();
    if (pause > 0) await wait(pause);
    nextAiAt = clock() + gap;

    const res = await svc.ai(cfg, c.ai_request, Math.min(60000, left - 20000));
    const one = { ...nodes, 'Build Farmer Context': [c] };
    const [d] = runCode(NODES['daily/parse-validate'], one, { input: [res], mode: EACH });

    // Delivery Router: INTERACTIVE / TEMPLATE are sent; SKIP goes straight on
    let sendRes = d;
    if (d.route !== 'SKIP' && d.wa_payload) sendRes = await svc.whatsapp(cfg, d.wa_payload);

    const after = { 'Parse & Validate': [d] };
    const [logRow] = runCode(NODES['daily/build-log-row'], after, { input: [sendRes], mode: EACH, executionId });
    const [farmerRow] = runCode(NODES['daily/build-farmer-update'], after, { input: [sendRes], mode: EACH });
    try {
      await sheets.append('Advisory_Logs', [logRow]);
      await sheets.update('Farmers', [farmerRow], 'farmer_id');
    } catch (e) {
      summary.errors.push(`${d.farmer_id}: ${e.message}`);
    }
    summary.processed += 1;
    if (logRow.delivery_status === 'sent') summary.sent += 1;
    else if (logRow.delivery_status === 'failed') summary.failed += 1;
    else summary.skipped += 1;
    if (logRow.error) summary.errors.push(`${d.farmer_id}: ${logRow.error}`);
  }

  // Bulk-lot alert: once, by the run that completes the day.
  if (summary.remaining === 0 && summary.processed > 0) {
    const [lot] = runCode(NODES['daily/bulk-lot-summary'], nodes, { input: ctx });
    if (lot.has_lot && lot.wa_payload) {
      const r = await svc.whatsapp(cfg, lot.wa_payload);
      summary.bulk_lot_alert = r.messages ? `sent (${lot.eligible_tonnes} t at ${lot.best_mandi})` : `failed: ${r.error ? r.error.message : 'unknown'}`;
    } else {
      summary.bulk_lot_alert = 'no lot today';
    }
  }
  return summary;
}

module.exports = { runDaily };
