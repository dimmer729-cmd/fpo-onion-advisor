#!/usr/bin/env node
// Dry-run the daily advisory (or the reply flow) on your computer, with the
// exact same Code-node logic n8n runs. Nothing is sent on WhatsApp and no
// spreadsheet is touched; the messages are printed and saved to out/.
//
//   node scripts/simulate.js                  sample data + mock Claude (no keys needed)
//   ANTHROPIC_API_KEY=... node scripts/simulate.js            real Claude, sample data
//   DATAGOV_API_KEY=... OPENWEATHER_API_KEY=... ANTHROPIC_API_KEY=... node scripts/simulate.js   all live
//   FARMERS_CSV=sheets/Farmers.csv node scripts/simulate.js   use your own farmer list (CSV export of the tab)
//   node scripts/simulate.js --replies "F002: पत्तों पर धब्बे हैं, क्या करें?"   test a farmer question
//
// The Claude call is sent as raw HTTP on purpose: it is byte-for-byte the
// request the n8n "Claude Advisory" HTTP node sends, so what you see here is
// what production will do.
'use strict';
const fs = require('fs');
const path = require('path');
const fx = require('../test/fixtures');
const { runCode, config, node } = require('../test/harness');

const ROOT = path.resolve(__dirname, '..');
const env = process.env;
const strip = (s) => s.replace(/^<advisory_input>\n|\n<\/advisory_input>$/g, '');

function parseCsv(text) {
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const [head, ...body] = rows.filter((r) => r.some((x) => x !== ''));
  return body.map((r, i) => Object.fromEntries([['row_number', i + 2], ...head.map((h, j) => [h, r[j] ?? ''])]));
}

async function getJson(url, headers = {}) {
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error(`${res.status} ${url.split('?')[0]}`);
  return res.json();
}

async function callClaude(request) {
  if (!env.ANTHROPIC_API_KEY) {
    return fx.claudeResponse(fx.mockDecision(JSON.parse(strip(request.messages[0].content))), `${request.model} (MOCK)`);
  }
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'x-api-key': env.ANTHROPIC_API_KEY,
      'anthropic-version': '2026-10-21',
      'anthropic-beta': 'server-side-fallback-2026-07-01',
      'content-type': 'application/json',
    },
    body: JSON.stringify(request),
  });
  return res.json(); // errors come back as { type: 'error', ... } and are handled by Parse & Validate
}

async function sources(cfg) {
  const out = { agmarknet: fx.agmarknet(), openweather: fx.openweather(), farmers: fx.farmers(), history: fx.priceHistory(), live: [] };
  if (env.FARMERS_CSV) { out.farmers = parseCsv(fs.readFileSync(path.resolve(env.FARMERS_CSV), 'utf8')); out.live.push('farmers CSV'); }
  if (env.DATAGOV_API_KEY) {
    const q = new URLSearchParams({ 'api-key': env.DATAGOV_API_KEY, format: 'json', limit: '1000', [cfg.AGMARKNET_STATE_FILTER]: cfg.STATE, [cfg.AGMARKNET_COMMODITY_FILTER]: 'Onion' });
    out.agmarknet = await getJson(`https://api.data.gov.in/resource/${cfg.AGMARKNET_RESOURCE_ID}?${q}`);
    out.live.push(`Agmarknet (${(out.agmarknet.records || []).length} records)`);
  }
  if (env.OPENWEATHER_API_KEY) {
    const q = new URLSearchParams({ lat: cfg.LAT, lon: cfg.LON, units: 'metric', appid: env.OPENWEATHER_API_KEY });
    out.openweather = await getJson(`https://api.openweathermap.org/data/2.5/forecast?${q}`);
    out.live.push('OpenWeather');
  }
  if (env.ANTHROPIC_API_KEY) out.live.push('Claude');
  return out;
}

function banner(t) { console.log(`\n${'─'.repeat(72)}\n${t}\n${'─'.repeat(72)}`); }

async function daily() {
  const cfg = config();
  const src = await sources(cfg);
  console.log(`Live sources: ${src.live.length ? src.live.join(', ') : 'none (sample data + mock Claude)'}`);
  const nodes = { Config: [cfg], 'Read Farmers': src.farmers, 'Agmarknet Prices': [src.agmarknet], 'OpenWeather Forecast': [src.openweather], 'Read Price History': src.history };
  const ctx = runCode(node('src/nodes/daily/build-farmer-context.js'), nodes);
  nodes['Build Farmer Context'] = ctx;
  if (!ctx.length) { console.log('No active, opted-in farmers.'); return; }
  const c0 = JSON.parse(strip(ctx[0].claude_request.messages[0].content));
  console.log(`Best mandi: ${c0.market.best_mandi ? `${c0.market.best_mandi.market} ₹${c0.market.best_mandi.modal}/qtl (${c0.market.best_mandi.arrival_date})` : 'n/a'} · 7-day: ${c0.market.change_7d_pct ?? 'n/a'}% · FPO stock: ${c0.fpo.total_stored_tonnes} t`);
  console.log(`Weather: ${ctx[0].forecast_summary || 'n/a'}`);

  const responses = [];
  for (const c of ctx) responses.push(await callClaude(c.claude_request)); // sequential: gentle on rate limits
  const parsed = runCode(node('src/nodes/daily/parse-validate.js'), nodes, { input: responses, mode: 'runOnceForEachItem' });
  nodes['Parse & Validate'] = parsed;

  for (const p of parsed) {
    banner(`${p.farmer_id} · ${p.name} · ${p.crop_stage} · stock ${p.stock} t · ${p.action} (${p.priority})${p.aggregation_trigger ? ' · BULK LOT' : ''}${p.needs_review ? ' · NEEDS REVIEW' : ''}`);
    console.log(p.whatsapp_hi);
    console.log(`\n  reasoning: ${p.reasoning_en}`);
    console.log(`  delivery: ${p.route}${p.template_name ? ` (${p.template_name})` : ''} → ${p.wa_payload ? p.wa_payload.to : 'not sent'} · ${p.whatsapp_hi.trim().split(/\s+/).length} words${p.error ? ` · error: ${p.error}` : ''}`);
  }
  const [lot] = runCode(node('src/nodes/daily/bulk-lot-summary.js'), nodes, { input: parsed });
  banner(lot.has_lot ? `Coordinator bulk-lot alert: ${lot.eligible_tonnes} t eligible at ${lot.best_mandi} ₹${lot.best_price}` : 'No bulk-lot alert today');

  const outDir = path.join(ROOT, 'out');
  fs.mkdirSync(outDir, { recursive: true });
  const file = path.join(outDir, `simulation-${fx.iso(0)}.json`);
  fs.writeFileSync(file, JSON.stringify({ decisions: parsed, bulk_lot: lot }, null, 2));
  console.log(`\nSaved ${path.relative(ROOT, file)}`);
}

async function replies(text) {
  const cfg = config({ SEND_MODE: 'DRY_RUN' });
  const src = await sources(cfg);
  const admin = String(cfg.ADMIN_PHONE);
  const body = fx.webhook([fx.msg.text(admin, text || 'F002: पत्तों पर बैंगनी धब्बे हैं, क्या करें?')], [], cfg.WA_PHONE_NUMBER_ID);
  const nodes = { Config: [cfg], 'WA Inbound (POST)': [{ body }] };
  nodes['Normalize Webhook'] = runCode(node('src/nodes/replies/normalize.js'), nodes);
  nodes['Read Farmers'] = src.farmers;
  nodes['Read Price History'] = src.history;
  const plan = runCode(node('src/nodes/replies/match-farmer.js'), nodes);
  nodes['Match Farmer & Plan'] = plan;
  for (const p of plan) {
    banner(`Question from ${p.farmer_id || 'unknown'} → route ${p.route}`);
    if (p.route === 'CLAUDE') {
      const reply = runCode(node('src/nodes/replies/qa-reply.js'), nodes, { input: [await callClaude(p.claude_request)], mode: 'runOnceForEachItem' })[0];
      console.log(reply.whatsapp_hi);
      console.log(`\n  reasoning: ${reply.reasoning_en}${reply.error ? `\n  error: ${reply.error}` : ''}`);
    } else if (p.wa_payload) {
      console.log(p.wa_payload.text ? p.wa_payload.text.body : JSON.stringify(p.wa_payload));
    }
  }
}

const i = process.argv.indexOf('--replies');
(i >= 0 ? replies(process.argv[i + 1]) : daily()).catch((e) => { console.error(e.message || e); process.exit(1); });
