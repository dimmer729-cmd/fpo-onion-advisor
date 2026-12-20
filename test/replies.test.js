'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./fixtures');
const { runCode, config, node, parts } = require('./harness');

const SRC = {
  verify: node('src/nodes/replies/verify-token.js'),
  norm: node('src/nodes/replies/normalize.js'),
  status: node('src/nodes/replies/status-update.js'),
  plan: node('src/nodes/replies/match-farmer.js'),
  qa: node('src/nodes/replies/qa-reply.js'),
  qaLog: node('src/nodes/replies/qa-log-row.js'),
  side: parts('src/nodes/replies/side-effects.js'),
  err: node('src/nodes/errors/error-alert.js'),
};

function inbound(body, cfgOverrides = {}) {
  const cfg = config(cfgOverrides);
  const nodes = { Config: [cfg], 'WA Inbound (POST)': [{ headers: {}, body }] };
  const norm = runCode(SRC.norm, nodes);
  nodes['Normalize Webhook'] = norm;
  nodes['Read Farmers'] = fx.farmers();
  nodes['Read Price History'] = fx.priceHistory();
  const plan = runCode(SRC.plan, nodes, { input: norm.filter((n) => n.kind === 'message') });
  nodes['Match Farmer & Plan'] = plan;
  return { nodes, norm, plan, cfg };
}

test('GET verification echoes the challenge only with the right token', () => {
  const cfg = config({ WA_VERIFY_TOKEN: 'secret123' });
  const ok = runCode(SRC.verify, { 'Config (GET)': [cfg], 'WA Verify (GET)': [{ query: { 'hub.mode': 'subscribe', 'hub.verify_token': 'secret123', 'hub.challenge': '98765' } }] })[0];
  assert.deepEqual(ok, { status: 200, body: '98765' });
  const bad = runCode(SRC.verify, { 'Config (GET)': [cfg], 'WA Verify (GET)': [{ query: { 'hub.mode': 'subscribe', 'hub.verify_token': 'nope', 'hub.challenge': '1' } }] })[0];
  assert.equal(bad.status, 403);
});

test('Normalize: messages, template buttons, interactive buttons and statuses', () => {
  const body = fx.webhook(
    [fx.msg.text('919876543210', 'पत्तों पर धब्बे'), fx.msg.button('919876543210', `SELL_REQ|F001|${fx.iso(0)}`, 'बेचना है'), fx.msg.interactive('919876543211', `DONE|F002|${fx.iso(0)}`, 'काम हो गया')],
    [fx.status('wamid.OUT1', 'delivered')],
  );
  const { norm } = inbound(body);
  const msgs = norm.filter((n) => n.kind === 'message');
  assert.equal(msgs.length, 3);
  assert.equal(msgs[0].button_id, 'TEXT');
  assert.equal(msgs[1].button_id, 'SELL_REQ');
  assert.equal(msgs[1].farmer_id_hint, 'F001');
  assert.equal(msgs[2].button_id, 'DONE');
  const st = norm.find((n) => n.kind === 'status');
  assert.deepEqual(st, { kind: 'status', wa_message_id: 'wamid.OUT1', delivery_status: 'delivered', error: '' });
});

test('Normalize: ignores events for another phone number id', () => {
  const body = fx.webhook([fx.msg.text('919876543210', 'hi')], [], 'SOME_OTHER_NUMBER');
  assert.equal(inbound(body).norm.length, 0);
});

test('Status Rows keeps the most advanced status per message', () => {
  const rows = runCode(SRC.status, {}, { input: [
    { kind: 'status', wa_message_id: 'a', delivery_status: 'sent', error: '' },
    { kind: 'status', wa_message_id: 'a', delivery_status: 'read', error: '' },
    { kind: 'status', wa_message_id: 'a', delivery_status: 'delivered', error: '' },
    { kind: 'status', wa_message_id: 'b', delivery_status: 'failed', error: '131047 Re-engagement' },
    { kind: 'status', wa_message_id: 'c', delivery_status: 'deleted', error: '' },
  ] });
  assert.deepEqual(rows, [
    { wa_message_id: 'a', delivery_status: 'read' },
    { wa_message_id: 'b', delivery_status: 'failed', error: '131047 Re-engagement' },
  ]);
});

test('SELL button: acknowledgement, coordinator alert, log + farmer update', () => {
  const { plan, nodes } = inbound(fx.webhook([fx.msg.button('919876543210', `SELL_REQ|F001|${fx.iso(0)}`, 'बेचना है')]), { SEND_MODE: 'LIVE', COORDINATOR_PHONE: '919800000000' });
  const p = plan[0];
  assert.equal(p.route, 'DIRECT');
  assert.equal(p.farmer_id, 'F001');
  assert.equal(p.wa_payload.type, 'text');
  assert.equal(p.wa_payload.to, '919876543210');
  assert.equal(p.coordinator_payload.template.name, 'fpo_coordinator_alert');
  assert.equal(p.coordinator_payload.to, '919800000000');
  assert.deepEqual(p.log_update.log_id, `D-${fx.iso(0)}-F001`);
  assert.equal(p.log_update.farmer_reply, 'SELL_REQ');

  const coord = runCode(SRC.side['Coordinator Alerts'], nodes);
  assert.equal(coord.length, 1);
  const upd = runCode(SRC.side['Farmer Updates'], nodes);
  assert.equal(upd[0].farmer_id, 'F001');
  assert.ok(upd[0].last_inbound_at);
  const logs = runCode(SRC.side['Reply Log Updates'], nodes);
  assert.equal(logs[0].farmer_reply, 'SELL_REQ');
});

test('Free-text question goes to Claude with today context; counter increments', () => {
  const { plan } = inbound(fx.webhook([fx.msg.text('919876543211', 'पत्तों पर बैंगनी धब्बे हैं, क्या करें?')]), { SEND_MODE: 'LIVE' });
  const p = plan[0];
  assert.equal(p.route, 'CLAUDE');
  assert.equal(p.farmer_id, 'F002');
  assert.equal(p.farmer_update.qa_count, 3, 'F002 had asked 2 today');
  const input = JSON.parse(p.claude_request.messages[0].content.replace(/^<advisory_input>\n|\n<\/advisory_input>$/g, ''));
  assert.equal(input.mode, 'FARMER_QUESTION');
  assert.match(input.question, /बैंगनी/);
  assert.equal(input.market.best_mandi.market, 'Lasalgaon');
  assert.equal(input.farmer.crop_stage, 'VEGETATIVE');
});

test('Question limit per day is enforced', () => {
  const { plan } = inbound(fx.webhook([fx.msg.text('919876543211', 'q')]), { SEND_MODE: 'LIVE', MAX_QUESTIONS_PER_FARMER_PER_DAY: 2 });
  assert.equal(plan[0].route, 'DIRECT');
  assert.match(plan[0].wa_payload.text.body, /सीमा/);
});

test('Unknown numbers get a polite reply; audio gets a text-only notice', () => {
  const { plan } = inbound(fx.webhook([fx.msg.text('919000000000', 'hello'), fx.msg.audio('919876543210')]), { SEND_MODE: 'LIVE' });
  assert.equal(plan[0].farmer_id, '');
  assert.match(plan[0].wa_payload.text.body, /पंजीकृत नहीं/);
  assert.equal(plan[1].farmer_id, 'F001');
  assert.match(plan[1].wa_payload.text.body, /लिखकर/);
});

test('DRY_RUN: the admin can act as a farmer via button payloads or an "F00x:" prefix', () => {
  const admin = '919811111111';
  const { plan } = inbound(fx.webhook([fx.msg.button(admin, `HOLD_OK|F003|${fx.iso(0)}`, 'रोकना है'), fx.msg.text(admin, 'F002: सिंचाई कब करें?')]), { SEND_MODE: 'DRY_RUN', ADMIN_PHONE: admin });
  assert.equal(plan[0].farmer_id, 'F003');
  assert.equal(plan[0].wa_payload.to, admin);
  assert.equal(plan[1].farmer_id, 'F002');
  assert.equal(plan[1].route, 'CLAUDE');
  assert.match(plan[1].claude_request.messages[0].content, /सिंचाई कब करें/);
  assert.doesNotMatch(plan[1].claude_request.messages[0].content, /F002: सिंचाई/);
});

test('LOG_ONLY never replies', () => {
  const { plan } = inbound(fx.webhook([fx.msg.text('919876543210', 'hi')]), { SEND_MODE: 'LOG_ONLY' });
  assert.equal(plan[0].route, 'IGNORE');
});

test('QA reply + log row', () => {
  const { plan, nodes } = inbound(fx.webhook([fx.msg.text('919876543211', 'पत्तों पर धब्बे?')]), { SEND_MODE: 'LIVE' });
  const ctx = JSON.parse(plan[0].claude_request.messages[0].content.replace(/^<advisory_input>\n|\n<\/advisory_input>$/g, ''));
  const reply = runCode(SRC.qa, nodes, { input: [fx.claudeResponse(fx.mockDecision(ctx))], mode: 'runOnceForEachItem' });
  assert.equal(reply[0].wa_payload.type, 'interactive');
  assert.equal(reply[0].wa_payload.to, '919876543211');
  nodes['Build QA Reply'] = reply;
  const log = runCode(SRC.qaLog, nodes, { input: [{ messages: [{ id: 'wamid.QA1' }] }], mode: 'runOnceForEachItem', executionId: '77' });
  assert.equal(log[0].trigger_type, 'FARMER_REPLY');
  assert.equal(log[0].wa_message_id, 'wamid.QA1');
  assert.match(log[0].farmer_reply, /^QUESTION:/);

  const failed = runCode(SRC.qa, nodes, { input: [{ type: 'error', error: { message: 'rate limited' } }], mode: 'runOnceForEachItem' });
  assert.match(failed[0].whatsapp_hi, /माफ़ कीजिए/);
  assert.match(failed[0].error, /rate limited/);
});

test('Error workflow builds an admin alert', () => {
  const nodes = {
    Config: [config({ ADMIN_PHONE: '919811111111', SEND_MODE: 'LOG_ONLY' })],
    'Error Trigger': [{ execution: { id: '9', url: 'http://n8n/execution/9', error: { message: 'Sheet not found' }, lastNodeExecuted: 'Read Farmers' }, workflow: { id: 'x', name: 'FPO 1 · Daily Onion Advisory' } }],
  };
  const [a] = runCode(SRC.err, nodes);
  assert.equal(a.wa_payload.to, '919811111111', 'errors reach the admin even in LOG_ONLY');
  assert.equal(a.wa_payload.template.name, 'fpo_system_alert');
  assert.match(a.wa_payload.template.components[0].parameters[1].text, /Read Farmers: Sheet not found/);
});
