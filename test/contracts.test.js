'use strict';
// Contracts between the code and the things that live outside it:
// spreadsheet columns and Meta-approved WhatsApp templates.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const fx = require('./fixtures');
const { runCode, config, node, parts } = require('./harness');

const schema = JSON.parse(fs.readFileSync(path.join(__dirname, '../sheets/schema.json'), 'utf8')).tabs;
const cols = (tab) => new Set(schema[tab].columns.map((c) => c[0]));
const { templates } = JSON.parse(fs.readFileSync(path.join(__dirname, '../whatsapp/templates.json'), 'utf8'));

test('every column the workflows write exists in the sheet schema', () => {
  const cfg = config({ SEND_MODE: 'LIVE' });
  const nodes = { Config: [cfg], 'Read Farmers': fx.farmers(), 'Agmarknet Prices': [fx.agmarknet()], 'OpenWeather Forecast': [fx.openweather()], 'Read Price History': fx.priceHistory() };
  nodes['Build Farmer Context'] = runCode(node('src/nodes/daily/build-farmer-context.js'), nodes);
  const responses = nodes['Build Farmer Context'].map((c) => fx.claudeResponse(fx.mockDecision(JSON.parse(c.claude_request.messages[0].content.replace(/^<advisory_input>\n|\n<\/advisory_input>$/g, '')))));
  nodes['Parse & Validate'] = runCode(node('src/nodes/daily/parse-validate.js'), nodes, { input: responses, mode: 'runOnceForEachItem' });
  const sendRes = nodes['Parse & Validate'].map(() => ({ messages: [{ id: 'x' }] }));

  const writes = [
    ['Advisory_Logs', runCode(node('src/nodes/daily/build-log-row.js'), nodes, { input: sendRes, mode: 'runOnceForEachItem' })],
    ['Farmers', runCode(node('src/nodes/daily/build-farmer-update.js'), nodes, { input: sendRes, mode: 'runOnceForEachItem' })],
    ['Price_History', runCode(node('src/nodes/daily/price-history-row.js'), nodes)],
  ];

  // reply workflow writes
  const rn = { Config: [cfg], 'WA Inbound (POST)': [{ body: fx.webhook([fx.msg.button('919876543210', `SELL_REQ|F001|${fx.iso(0)}`, 'x'), fx.msg.text('919876543211', 'q')], [], cfg.WA_PHONE_NUMBER_ID) }] };
  rn['Normalize Webhook'] = runCode(node('src/nodes/replies/normalize.js'), rn);
  rn['Read Farmers'] = fx.farmers();
  rn['Read Price History'] = fx.priceHistory();
  rn['Match Farmer & Plan'] = runCode(node('src/nodes/replies/match-farmer.js'), rn);
  const side = parts('src/nodes/replies/side-effects.js');
  writes.push(['Farmers', runCode(side['Farmer Updates'], rn)]);
  writes.push(['Advisory_Logs', runCode(side['Reply Log Updates'], rn)]);
  writes.push(['Advisory_Logs', runCode(node('src/nodes/replies/status-update.js'), {}, { input: [{ kind: 'status', wa_message_id: 'a', delivery_status: 'failed', error: 'e' }] })]);
  rn['Build QA Reply'] = [{ farmer_id: 'F002', farmer_name: 'x', phone: '1', question: 'q', action: 'HOLD', priority: 'LOW', reasoning_en: '', whatsapp_hi: '', error: '', model: '', input_tokens: 1, output_tokens: 1 }];
  writes.push(['Advisory_Logs', runCode(node('src/nodes/replies/qa-log-row.js'), rn, { input: [{ messages: [{ id: 'y' }] }], mode: 'runOnceForEachItem' })]);

  for (const [tab, rows] of writes) {
    assert.ok(rows.length > 0, `${tab} has rows`);
    for (const row of rows) for (const k of Object.keys(row)) assert.ok(cols(tab).has(k), `${tab} is missing column "${k}"`);
  }
});

test('every column the workflows read exists in the sheet schema', () => {
  const sample = fx.farmers()[0];
  for (const k of Object.keys(sample)) if (k !== 'row_number') assert.ok(cols('Farmers').has(k), `Farmers missing ${k}`);
  for (const k of ['date', 'avg_modal', 'context_json']) assert.ok(cols('Price_History').has(k));
});

test('sample farmer rows have one value per column', () => {
  for (const [tab, def] of Object.entries(schema)) for (const r of def.samples) assert.equal(r.length, def.columns.length, tab);
});

// --- WhatsApp templates ---
const varCount = (text) => new Set((text.match(/\{\{(\d+)\}\}/g) || [])).size;
const body = (t) => t.components.find((c) => c.type === 'BODY');

test('templates follow Meta rules (no variable at start/end, no emoji in header, examples match)', () => {
  for (const t of templates) {
    const b = body(t).text;
    assert.doesNotMatch(b.trim(), /^\{\{/, `${t.name} starts with a variable`);
    assert.doesNotMatch(b.trim(), /\}\}$/, `${t.name} ends with a variable`);
    assert.equal(body(t).example.body_text[0].length, varCount(b), `${t.name} example count`);
    const h = t.components.find((c) => c.type === 'HEADER');
    if (h) assert.doesNotMatch(h.text, /\p{Extended_Pictographic}/u, `${t.name} header emoji`);
    const btn = t.components.find((c) => c.type === 'BUTTONS');
    if (btn) for (const x of btn.buttons) assert.ok(x.text.length <= 25, `${t.name} button length`);
    assert.match(t.name, /^[a-z0-9_]+$/);
  }
});

test('code sends exactly the variables and buttons each template expects', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/lib/helpers.js'), 'utf8');
  // eslint-disable-next-line no-new-func
  const { TEMPLATE_BUTTON_IDS } = new Function(`${src}; return { TEMPLATE_BUTTON_IDS };`)();
  const byName = Object.fromEntries(templates.map((t) => [t.name, t]));

  const sent = [];
  const cfg = config({ SEND_MODE: 'LIVE' });
  // daily templates
  const nodes = { Config: [cfg], 'Read Farmers': fx.farmers(), 'Agmarknet Prices': [fx.agmarknet()], 'OpenWeather Forecast': [fx.openweather()], 'Read Price History': fx.priceHistory() };
  const farmers = nodes['Read Farmers'].map((f) => ({ ...f, last_inbound_at: '' })); // force templates
  nodes['Read Farmers'] = farmers;
  nodes['Build Farmer Context'] = runCode(node('src/nodes/daily/build-farmer-context.js'), nodes);
  const responses = nodes['Build Farmer Context'].map((c) => fx.claudeResponse(fx.mockDecision(JSON.parse(c.claude_request.messages[0].content.replace(/^<advisory_input>\n|\n<\/advisory_input>$/g, '')))));
  const parsed = runCode(node('src/nodes/daily/parse-validate.js'), nodes, { input: responses, mode: 'runOnceForEachItem' });
  sent.push(...parsed.map((p) => p.wa_payload));
  nodes['Parse & Validate'] = parsed;
  sent.push(runCode(node('src/nodes/daily/bulk-lot-summary.js'), nodes, { input: parsed })[0].wa_payload);
  // coordinator + system
  const rn = { Config: [cfg], 'WA Inbound (POST)': [{ body: fx.webhook([fx.msg.button('919876543210', `SELL_REQ|F001|${fx.iso(0)}`, 'x')], [], cfg.WA_PHONE_NUMBER_ID) }] };
  rn['Normalize Webhook'] = runCode(node('src/nodes/replies/normalize.js'), rn);
  rn['Read Farmers'] = fx.farmers();
  rn['Read Price History'] = fx.priceHistory();
  sent.push(runCode(node('src/nodes/replies/match-farmer.js'), rn)[0].coordinator_payload);
  sent.push(runCode(node('src/nodes/errors/error-alert.js'), { Config: [cfg], 'Error Trigger': [{ execution: { error: { message: 'x' } }, workflow: { name: 'w' } }] })[0].wa_payload);

  const names = new Set();
  for (const p of sent.filter((x) => x && x.type === 'template')) {
    const t = byName[p.template.name];
    names.add(p.template.name);
    assert.ok(t, `template ${p.template.name} defined`);
    const bodyParams = p.template.components.find((c) => c.type === 'body').parameters;
    assert.equal(bodyParams.length, varCount(body(t).text), `${t.name} variable count`);
    for (const prm of bodyParams) {
      assert.doesNotMatch(prm.text, /[\n\t]| {5,}/, `${t.name} param has forbidden whitespace`);
      assert.ok(prm.text.length > 0);
    }
    const btnComps = p.template.components.filter((c) => c.type === 'button');
    const tplButtons = (t.components.find((c) => c.type === 'BUTTONS') || { buttons: [] }).buttons;
    assert.equal(btnComps.length, tplButtons.length, `${t.name} button count`);
    if (TEMPLATE_BUTTON_IDS[t.name]) assert.equal(TEMPLATE_BUTTON_IDS[t.name].length, tplButtons.length);
  }
  for (const n of ['kisan_salah_daily', 'kisan_kheti_alert', 'fpo_bulk_alert', 'fpo_coordinator_alert', 'fpo_system_alert']) assert.ok(names.has(n), `exercised ${n}`);
});
