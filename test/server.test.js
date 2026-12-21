'use strict';
// The Vercel version (server/ + api/): the whole daily run and the webhook,
// against an in-memory spreadsheet and fake APIs.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fx = require('./fixtures');
const { runDaily } = require('../server/daily');
const { handleEvents, verify, signatureOk } = require('../server/replies');
const { loadConfig, loadSettings, configProblems } = require('../server/config');
const { createSheets, colLetter, _resetToken } = require('../server/sheets');

const ENV = { SEND_MODE: 'LIVE', GOOGLE_SHEET_ID: 'sheet123', COORDINATOR_PHONE: '919800000099', ADMIN_PHONE: '919811111199' };

/** In-memory stand-in for server/sheets.js with the same semantics. */
function memorySheets(seed = {}) {
  const tabs = {
    Farmers: fx.farmers(),
    Advisory_Logs: [],
    Price_History: fx.priceHistory(),
    ...seed,
  };
  const calls = [];
  const renumber = (t) => tabs[t].forEach((r, i) => { r.row_number = i + 2; });
  const upsert = (tab, rows, key, add) => {
    for (const r of rows) {
      const hit = tabs[tab].find((e) => String(e[key]) === String(r[key]));
      if (hit) Object.assign(hit, r);
      else if (add) tabs[tab].push({ ...r });
    }
    renumber(tab);
  };
  return {
    tabs,
    calls,
    read: async (tab) => { calls.push(['read', tab]); return tabs[tab].map((r) => ({ ...r })); },
    append: async (tab, rows) => { calls.push(['append', tab, rows.length]); tabs[tab].push(...rows.map((r) => ({ ...r }))); renumber(tab); },
    update: async (tab, rows, key) => { calls.push(['update', tab, key]); upsert(tab, rows, key, false); },
    appendOrUpdate: async (tab, rows, key) => { calls.push(['appendOrUpdate', tab, key]); upsert(tab, rows, key, true); },
  };
}

function fakeServices(opts = {}) {
  const sent = [];
  const aiCalls = [];
  let n = 0;
  return {
    sent,
    aiCalls,
    agmarknet: async () => (opts.agmarknet ? opts.agmarknet() : fx.agmarknet()),
    weather: async () => fx.openmeteo(),
    ai: async (cfg, req) => { aiCalls.push(req); if (opts.onAi) opts.onAi(); return opts.ai ? opts.ai(req) : fx.mockAi(req); },
    whatsapp: async (cfg, payload) => { if (!payload) return {}; sent.push(payload); n += 1; return { messaging_product: 'whatsapp', messages: [{ id: `wamid.T${n}` }] }; },
  };
}

const noSleep = async () => {};

test('daily run on Vercel: AI, WhatsApp, logs, farmer rows, price history, bulk-lot alert', async () => {
  const sheets = memorySheets();
  const svc = fakeServices();
  const s = await runDaily({ env: ENV, deps: { sheets, svc, sleep: noSleep } });
  assert.equal(s.eligible_farmers, 3);
  assert.equal(s.processed, 3);
  assert.equal(s.sent, 3);
  assert.equal(s.remaining, 0);
  assert.match(s.bulk_lot_alert, /^sent/);
  assert.equal(svc.aiCalls.length, 3);
  assert.ok(svc.aiCalls[0].contents, 'Gemini request');
  // 3 farmer messages + 1 coordinator alert, to the real numbers in LIVE mode
  assert.equal(svc.sent.length, 4);
  assert.equal(svc.sent[3].template.name, 'fpo_bulk_alert');
  assert.equal(svc.sent[3].to, '919800000099');
  assert.equal(sheets.tabs.Advisory_Logs.length, 3);
  assert.deepEqual(sheets.tabs.Advisory_Logs.map((r) => r.delivery_status), ['sent', 'sent', 'sent']);
  assert.ok(sheets.tabs.Farmers.filter((f) => ['F001', 'F002', 'F003'].includes(f.farmer_id)).every((f) => f.last_advisory_date === fx.iso(0)));
  assert.ok(sheets.tabs.Price_History.some((r) => r.date === fx.iso(0)));
  assert.deepEqual(s.errors, []);
});

test('daily run is safe to trigger twice: the second run sends nothing', async () => {
  const sheets = memorySheets();
  await runDaily({ env: ENV, deps: { sheets, svc: fakeServices(), sleep: noSleep } });
  const svc2 = fakeServices();
  const s = await runDaily({ env: ENV, deps: { sheets, svc: svc2, sleep: noSleep } });
  assert.equal(s.already_done, 3);
  assert.equal(s.processed, 0);
  assert.equal(svc2.sent.length, 0);
  assert.equal(svc2.aiCalls.length, 0);
  assert.equal(s.bulk_lot_alert, 'not due');
  assert.equal(sheets.tabs.Advisory_Logs.length, 3);
  // force=1 sends again
  const svc3 = fakeServices();
  const f = await runDaily({ env: ENV, force: true, deps: { sheets, svc: svc3, sleep: noSleep } });
  assert.equal(f.processed, 3);
});

test('daily run stops before the time limit and the next trigger finishes the day', async () => {
  const sheets = memorySheets();
  let t = 1e12;
  const clock = () => t;
  const svc = fakeServices({ onAi: () => { t += 100000; } }); // each farmer "takes" 100 s
  const first = await runDaily({ env: ENV, budgetMs: 220000, deps: { sheets, svc, now: clock, sleep: noSleep } });
  assert.equal(first.processed, 2);
  assert.equal(first.remaining, 1);
  assert.equal(first.bulk_lot_alert, 'not due', 'no coordinator alert until the day is complete');
  const svc2 = fakeServices();
  const second = await runDaily({ env: ENV, deps: { sheets, svc: svc2, sleep: noSleep } });
  assert.equal(second.already_done, 2);
  assert.equal(second.processed, 1);
  assert.match(second.bulk_lot_alert, /^sent/);
  assert.equal(svc2.sent.filter((p) => p.template && p.template.name === 'fpo_bulk_alert').length, 1);
});

test('daily run paces AI calls to AI_REQUESTS_PER_MINUTE', async () => {
  const waits = [];
  let t = 0;
  await runDaily({ env: { ...ENV, AI_REQUESTS_PER_MINUTE: '6' }, deps: { sheets: memorySheets(), svc: fakeServices(), now: () => t, sleep: async (ms) => { waits.push(ms); t += ms; } } });
  assert.deepEqual(waits, [10000, 10000]);
});

test('daily run: a Gemini quota error still sends the farmer a safe message', async () => {
  const sheets = memorySheets();
  const svc = fakeServices({ ai: () => ({ error: { code: 429, message: 'Resource exhausted', status: 'RESOURCE_EXHAUSTED' } }) });
  const s = await runDaily({ env: ENV, deps: { sheets, svc, sleep: noSleep } });
  assert.equal(s.processed, 3);
  assert.equal(s.sent, 3);
  assert.ok(sheets.tabs.Advisory_Logs.every((r) => r.needs_review === 'TRUE' && /api_error/.test(r.error)));
});

test('daily run: Agmarknet down → stale prices from Price_History, flagged', async () => {
  const sheets = memorySheets();
  const svc = fakeServices({ agmarknet: () => ({ error: { code: 503, message: 'HTTP 503' } }) });
  const s = await runDaily({ env: ENV, deps: { sheets, svc, sleep: noSleep } });
  assert.match(s.data_sources.agmarknet, /error/);
  assert.ok(fx.adviceInput(svc.aiCalls[0]).known_data_gaps.some((g) => g.startsWith('stale_mandi_price_from_')));
  assert.ok(!sheets.tabs.Price_History.some((r) => r.date === fx.iso(0)), 'stale prices are not saved as today');
});

test('webhook on Vercel: SELL button → ack + coordinator alert + sheet updates', async () => {
  const sheets = memorySheets();
  sheets.tabs.Advisory_Logs.push({ log_id: `D-${fx.iso(0)}-F001`, farmer_id: 'F001', farmer_reply: '' });
  const svc = fakeServices();
  const body = fx.webhook([fx.msg.button('919876543210', `SELL_REQ|F001|${fx.iso(0)}`, 'बेचना है')], [], loadConfig(ENV).WA_PHONE_NUMBER_ID);
  const out = await handleEvents(body, { env: ENV, deps: { sheets, svc } });
  assert.equal(out.replies, 1);
  assert.equal(out.coordinator_alerts, 1);
  assert.equal(svc.sent[0].to, '919876543210');
  assert.equal(svc.sent[1].template.name, 'fpo_coordinator_alert');
  assert.equal(sheets.tabs.Advisory_Logs[0].farmer_reply, 'SELL_REQ');
  assert.ok(sheets.tabs.Farmers.find((f) => f.farmer_id === 'F001').last_inbound_at);
});

test('webhook on Vercel: a typed question is answered by the AI and logged', async () => {
  const sheets = memorySheets();
  const svc = fakeServices();
  const body = fx.webhook([fx.msg.text('919876543211', 'पत्तों पर बैंगनी धब्बे हैं, क्या करें?')], [], loadConfig(ENV).WA_PHONE_NUMBER_ID);
  const out = await handleEvents(body, { env: ENV, deps: { sheets, svc } });
  assert.equal(out.ai_answers, 1);
  assert.equal(svc.aiCalls.length, 1);
  assert.match(fx.promptOf(svc.aiCalls[0]), /FARMER_QUESTION/);
  assert.equal(svc.sent[0].type, 'interactive');
  const log = sheets.tabs.Advisory_Logs.find((r) => r.trigger_type && r.farmer_id === 'F002');
  assert.ok(log, 'QA log row appended');
  assert.equal(sheets.tabs.Farmers.find((f) => f.farmer_id === 'F002').qa_count >= 1, true);
});

test('webhook on Vercel: delivery receipts update the log; no sheet reads for statuses only', async () => {
  const sheets = memorySheets();
  sheets.tabs.Advisory_Logs.push({ log_id: 'x', wa_message_id: 'wamid.OUT1', delivery_status: 'sent' });
  const body = fx.webhook([], [fx.status('wamid.OUT1', 'read')], loadConfig(ENV).WA_PHONE_NUMBER_ID);
  const out = await handleEvents(body, { env: ENV, deps: { sheets, svc: fakeServices() } });
  assert.equal(out.statuses, 1);
  assert.equal(sheets.tabs.Advisory_Logs[0].delivery_status, 'read');
  assert.ok(!sheets.calls.some((c) => c[0] === 'read'));
});

test('GET verification and signature check', () => {
  const env = { WA_VERIFY_TOKEN: 'tok-123' };
  assert.deepEqual(verify({ 'hub.mode': 'subscribe', 'hub.verify_token': 'tok-123', 'hub.challenge': '42' }, env), { status: 200, body: '42' });
  assert.equal(verify({ 'hub.mode': 'subscribe', 'hub.verify_token': 'bad', 'hub.challenge': '42' }, env).status, 403);
  const raw = '{"object":"whatsapp_business_account","x":"\\u0939"}';
  const sig = `sha256=${crypto.createHmac('sha256', 'appsecret').update(raw).digest('hex')}`;
  assert.equal(signatureOk(raw, sig, { WA_APP_SECRET: 'appsecret' }), true);
  assert.equal(signatureOk(raw + ' ', sig, { WA_APP_SECRET: 'appsecret' }), false);
  assert.equal(signatureOk(raw, 'sha256=zz', { WA_APP_SECRET: 'appsecret' }), false);
  assert.equal(signatureOk(raw, undefined, {}), true, 'no secret configured → not enforced');
});

test('settings come from environment variables on top of the example', () => {
  const { settings, fromEnv } = loadSettings({
    FPO_SETTINGS: JSON.stringify({ FPO_NAME: 'Test FPO', MANDIS: ['A'] }),
    MANDIS: 'Lasalgaon, Yeola',
    LAT: '19.5',
    SEND_MODE: 'LIVE',
  });
  assert.equal(settings.FPO_NAME, 'Test FPO');
  assert.deepEqual(settings.MANDIS, ['Lasalgaon', 'Yeola'], 'single variable wins');
  assert.equal(settings.LAT, 19.5);
  assert.equal(settings.SEND_MODE, 'LIVE');
  assert.ok(fromEnv.includes('FPO_NAME') && fromEnv.includes('LAT'));
  const cfg = loadConfig({ APPROVED_INPUTS: 'Mancozeb 75 WP 2.5 g/L' });
  assert.ok(cfg.SYSTEM_PROMPT.includes('Mancozeb 75 WP 2.5 g/L'));
  assert.ok(!('APPROVED_INPUTS' in cfg));
  assert.throws(() => loadSettings({ LAT: 'abc' }), /LAT/);
  assert.throws(() => loadSettings({ FPO_SETTINGS: '{bad' }), /FPO_SETTINGS/);
});

test('health lists what is missing, by name only', () => {
  const p = configProblems({});
  for (const k of ['GOOGLE_SHEET_ID', 'GEMINI_API_KEY', 'WA_TOKEN', 'CRON_SECRET', 'DATAGOV_API_KEY', 'GOOGLE_SERVICE_ACCOUNT_JSON']) {
    assert.ok(p.some((x) => x.includes(k)), k);
  }
  const full = configProblems({
    GOOGLE_SHEET_ID: 's', WA_PHONE_NUMBER_ID: '1', WA_VERIFY_TOKEN: 'long-token-x', ADMIN_PHONE: '919800000001', COORDINATOR_PHONE: '919800000002',
    GEMINI_API_KEY: 'k', DATAGOV_API_KEY: 'k', WA_TOKEN: 'k', CRON_SECRET: 'k', GOOGLE_SERVICE_ACCOUNT_JSON: '{}',
  });
  assert.deepEqual(full, []);
});

test('Sheets client: service-account sign-in, read, append and update calls', async () => {
  _resetToken();
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const env = { GOOGLE_SERVICE_ACCOUNT_JSON: JSON.stringify({ client_email: 'bot@p.iam.gserviceaccount.com', private_key: pem }) };
  const log = [];
  const values = [['farmer_id', 'name', 'last_action'], ['F001', 'Ramesh', 'HOLD'], [], ['F002', 'Sunita']];
  const fetchImpl = async (url, init) => {
    log.push({ url, init });
    const body = (j) => ({ ok: true, status: 200, text: async () => JSON.stringify(j) });
    if (url.startsWith('https://oauth2.googleapis.com/token')) {
      const assertion = new URLSearchParams(init.body).get('assertion');
      const claims = JSON.parse(Buffer.from(assertion.split('.')[1], 'base64url'));
      assert.equal(claims.iss, 'bot@p.iam.gserviceaccount.com');
      assert.equal(claims.scope, 'https://www.googleapis.com/auth/spreadsheets');
      return body({ access_token: 'tok', expires_in: 3600 });
    }
    assert.equal(init.headers.authorization, 'Bearer tok');
    if (init.method === 'GET') return body({ values });
    return body({});
  };
  const sh = createSheets(env, 'SHEET', fetchImpl);
  const rows = await sh.read('Farmers');
  assert.deepEqual(rows, [{ row_number: 2, farmer_id: 'F001', name: 'Ramesh', last_action: 'HOLD' }, { row_number: 4, farmer_id: 'F002', name: 'Sunita', last_action: '' }]);
  assert.match(log[1].url, /\/spreadsheets\/SHEET\/values\/'Farmers'\?valueRenderOption=FORMATTED_VALUE/);

  await sh.append('Farmers', [{ farmer_id: 'F009', name: 'X', not_a_column: 1 }]);
  const app = log.find((l) => l.init.method === 'POST' && l.url.includes(':append'));
  assert.deepEqual(JSON.parse(app.init.body).values, [['F009', 'X', '']]);
  assert.match(app.url, /valueInputOption=RAW/);

  const r = await sh.update('Farmers', [{ farmer_id: 'F002', last_action: 'SELL' }, { farmer_id: 'F404', last_action: 'x' }], 'farmer_id');
  assert.deepEqual(r, { updated: 1, appended: 0 });
  const upd = log.find((l) => l.url.endsWith('/values:batchUpdate'));
  assert.deepEqual(JSON.parse(upd.init.body).data, [{ range: "'Farmers'!C4", values: [['SELL']] }]);
  assert.equal(log.filter((l) => l.url.includes('oauth2')).length, 1, 'token is reused');
  assert.equal(colLetter(0), 'A');
  assert.equal(colLetter(26), 'AA');
});

test('API endpoints: auth, verification, bad signatures', async () => {
  const saved = { ...process.env };
  try {
    Object.assign(process.env, { CRON_SECRET: 'cs-1', WA_VERIFY_TOKEN: 'tok-9', WA_APP_SECRET: 'as-1' });
    const daily = (await import('../api/cron/daily.mjs')).default;
    const wa = (await import('../api/whatsapp.mjs')).default;
    const health = (await import('../api/health.mjs')).default;
    assert.equal((await daily.fetch(new Request('https://x/api/cron/daily'))).status, 401);
    assert.equal((await daily.fetch(new Request('https://x/api/cron/daily', { headers: { authorization: 'Bearer nope' } }))).status, 401);
    const v = await wa.fetch(new Request('https://x/api/whatsapp?hub.mode=subscribe&hub.verify_token=tok-9&hub.challenge=777'));
    assert.equal(v.status, 200);
    assert.equal(await v.text(), '777');
    const bad = await wa.fetch(new Request('https://x/api/whatsapp', { method: 'POST', body: '{}', headers: { 'x-hub-signature-256': 'sha256=00' } }));
    assert.equal(bad.status, 401);
    const raw = JSON.stringify(fx.webhook([], []));
    const sig = `sha256=${crypto.createHmac('sha256', 'as-1').update(raw).digest('hex')}`;
    const ok = await wa.fetch(new Request('https://x/api/whatsapp', { method: 'POST', body: raw, headers: { 'x-hub-signature-256': sig } }));
    assert.equal(ok.status, 200);
    const h = await health.fetch(new Request('https://x/api/health'));
    const hj = await h.json();
    assert.equal(h.status, 503);
    assert.ok(hj.problems.length > 0);
    assert.ok(!JSON.stringify(hj).includes('cs-1') && !JSON.stringify(hj).includes('as-1'), 'no secret values');
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});
