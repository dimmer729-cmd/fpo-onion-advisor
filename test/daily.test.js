'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./fixtures');
const { runCode, config, node } = require('./harness');

const SRC = {
  ctx: node('src/nodes/daily/build-farmer-context.js'),
  price: node('src/nodes/daily/price-history-row.js'),
  parse: node('src/nodes/daily/parse-validate.js'),
  log: node('src/nodes/daily/build-log-row.js'),
  upd: node('src/nodes/daily/build-farmer-update.js'),
  bulk: node('src/nodes/daily/bulk-lot-summary.js'),
};

function upstream(cfgOverrides = {}) {
  return {
    Config: [config(cfgOverrides)],
    'Read Farmers': fx.farmers(),
    'Agmarknet Prices': [fx.agmarknet()],
    'Weather Forecast': [fx.openmeteo()],
    'Read Price History': fx.priceHistory(),
  };
}

function runDaily(cfgOverrides = {}, ai = fx.mockAi) {
  const nodes = upstream(cfgOverrides);
  const ctx = runCode(SRC.ctx, nodes);
  nodes['Build Farmer Context'] = ctx;
  const responses = ctx.map((c) => ai(c.ai_request));
  const parsed = runCode(SRC.parse, nodes, { input: responses, mode: 'runOnceForEachItem' });
  nodes['Parse & Validate'] = parsed;
  return { nodes, ctx, parsed };
}

test('Config node produces the prompt with approved lists filled in', () => {
  const c = config();
  assert.ok(c.SYSTEM_PROMPT.includes('Kisan Saathi'));
  assert.ok(!c.SYSTEM_PROMPT.includes('{{APPROVED_INPUTS}}'));
  assert.ok(c.SYSTEM_PROMPT.includes('Bhima Shakti'));
  assert.equal(c.ADVISORY_SCHEMA.additionalProperties, false);
  assert.equal(c.AI_PROVIDER, 'gemini');
  assert.equal(c.GEMINI_MODEL, 'gemini-3.5-flash-lite');
  assert.equal(c.WEATHER_PROVIDER, 'openmeteo');
});

test('Build Farmer Context: only active + opted-in farmers, correct flags', () => {
  const { ctx } = runDaily();
  assert.deepEqual(ctx.map((c) => c.farmer_id), ['F001', 'F002', 'F003']);
  const [f1, f2, f3] = ctx;
  // FPO stock excludes the opted-out farmer: 8 + 0 + 30
  assert.equal(f1.fpo_stock, 38);
  assert.equal(f1.best_mandi, 'Lasalgaon');
  assert.equal(f1.best_price, 2330);
  // F001 target 2600 > 2330 -> no trigger; F003 target 2300 <= 2330 and 38 >= 25 -> trigger
  assert.equal(f1.aggregation_trigger, false);
  assert.equal(f3.aggregation_trigger, true);
  assert.equal(f2.aggregation_trigger, false, 'no stock, no trigger');
  assert.equal(f2.crop_stage, 'VEGETATIVE');
  assert.equal(f3.phone, '919876543212');
  assert.ok(f1.change_7d_pct > 0);
  assert.match(f1.forecast_summary, /mm/);
});

test('Build Farmer Context: Gemini request is well-formed', () => {
  const { ctx } = runDaily();
  const r = ctx[0].ai_request;
  assert.ok(r.systemInstruction.parts[0].text.includes('Kisan Saathi'));
  assert.equal(r.generationConfig.responseMimeType, 'application/json');
  assert.equal(r.generationConfig.responseJsonSchema.additionalProperties, false);
  assert.equal(r.contents[0].role, 'user');
  const input = fx.adviceInput(r);
  assert.equal(input.mode, 'DAILY_ADVISORY');
  assert.equal(input.farmer.farmer_id, 'F001');
  assert.ok(input.farmer.months_in_storage > 7);
  assert.equal(input.weather_5day.length, 5);
  assert.equal(input.computed_flags.aggregation_trigger, false);
  assert.ok(!('temperature' in r), 'sampling params are rejected by current models');
});

test('Parse & Validate: template outside the 24h window, buttons inside it', () => {
  const { parsed } = runDaily({ SEND_MODE: 'LIVE' });
  const [f1, f2, f3] = parsed;
  assert.equal(f1.action, 'HOLD');
  assert.equal(f1.route, 'TEMPLATE');
  assert.equal(f1.wa_payload.template.name, 'kisan_salah_daily');
  assert.equal(f1.wa_payload.to, '919876543210');
  assert.ok(!/\n/.test(f1.wa_payload.template.components[0].parameters[1].text));
  assert.equal(f2.action, 'FARM_ALERT');
  assert.equal(f2.route, 'INTERACTIVE', 'F002 wrote 3 hours ago');
  assert.equal(f2.wa_payload.interactive.action.buttons[0].reply.id, `DONE|F002|${fx.iso(0)}`);
  assert.equal(f3.action, 'SELL');
  assert.equal(f3.suggested_sell_qty_tonnes, 15);
  assert.equal(f3.aggregation_trigger, true);
  for (const p of parsed) assert.equal(p.needs_review, false);
});

test('Parse & Validate: DRY_RUN sends everything to the admin, LOG_ONLY sends nothing', () => {
  const dry = runDaily({ SEND_MODE: 'DRY_RUN', ADMIN_PHONE: '919811111111' }).parsed;
  assert.ok(dry.every((p) => p.wa_payload.to === '919811111111'));
  const off = runDaily({ SEND_MODE: 'LOG_ONLY' }).parsed;
  assert.ok(off.every((p) => p.route === 'SKIP' && p.wa_payload === null));
});

test('Parse & Validate: falls back safely on API error, refusal, bad JSON, long text', () => {
  const bad = [
    { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } },
    { content: [], stop_reason: 'refusal', stop_details: { category: 'bio' } },
    { content: [{ type: 'text', text: '{not json' }], stop_reason: 'end_turn' },
  ];
  let i = 0;
  const { parsed } = runDaily({ SEND_MODE: 'LIVE' }, () => bad[i++]);
  for (const p of parsed) {
    assert.equal(p.needs_review, true);
    assert.ok(p.whatsapp_hi.includes('₹2,330'));
    assert.ok(p.wa_payload, 'farmer still gets a message');
  }
  assert.match(parsed[0].error, /overloaded/i);
  assert.match(parsed[1].error, /refusal/);
  // code wins on the aggregation flag even in fallback
  assert.equal(parsed[2].aggregation_trigger, true);

  const long = { ...fx.mockDecision({ farmer: { farmer_id: 'F001', stored_qty_tonnes: 0 }, market: {}, fpo: {}, computed_flags: {} }), whatsapp_hi: 'शब्द '.repeat(200) };
  const r = runDaily({}, (req) => fx.aiResponse(req, long)).parsed[0];
  assert.match(r.error, /too_long/);
});

test('Parse & Validate: overrides a wrong aggregation flag from the model and clamps quantity', () => {
  const lie = (req) => {
    const ctx = fx.adviceInput(req);
    return fx.aiResponse(req, { ...fx.mockDecision(ctx), aggregation_alert: true, action: 'SELL', suggested_sell_qty_tonnes: 999 });
  };
  const { parsed } = runDaily({}, lie);
  assert.equal(parsed[0].aggregation_trigger, false);
  assert.equal(parsed[0].aggregation_mismatch, true);
  assert.equal(parsed[0].suggested_sell_qty_tonnes, 8, 'clamped to stock');
  assert.equal(parsed[1].suggested_sell_qty_tonnes, 0, 'no stock');
});

test('Parse & Validate: Gemini errors and blocks become a safe fallback, not a crash', () => {
  const cases = [
    [{ error: { code: 429, message: 'Resource exhausted', status: 'RESOURCE_EXHAUSTED' } }, /api_error/],
    [{ promptFeedback: { blockReason: 'SAFETY' } }, /blocked/],
    [{ candidates: [{ content: { parts: [{ text: '{"farmer_id":' }] }, finishReason: 'MAX_TOKENS' }] }, /finish_reason/],
    [{ candidates: [{ content: { parts: [{ text: 'not json' }] }, finishReason: 'STOP' }] }, /bad_json/],
  ];
  for (const [res, re] of cases) {
    const r = runDaily({}, () => res).parsed[0];
    assert.match(r.error, re);
    assert.equal(r.needs_review, true);
    assert.ok(r.whatsapp_hi.length > 0, 'fallback message present');
  }
});

test('Claude remains available as an alternative provider', () => {
  const { ctx, parsed } = runDaily({ AI_PROVIDER: 'claude' });
  const r = ctx[0].ai_request;
  assert.equal(r.model, 'claude-opus-5-5');
  assert.equal(r.output_config.format.type, 'json_schema');
  assert.equal(r.system[0].cache_control.type, 'ephemeral');
  assert.ok(!parsed[0].error, parsed[0].error);
  assert.equal(parsed[0].model, 'claude-opus-5-5');
});

test('Build Log Row + Build Farmer Update produce sheet rows', () => {
  const { nodes, parsed } = runDaily({ SEND_MODE: 'LIVE' });
  const sendResults = parsed.map((p, i) => (i === 1 ? { error: { code: 131047, message: 'Re-engagement message' } } : { messaging_product: 'whatsapp', messages: [{ id: `wamid.OUT${i}` }] }));
  const logs = runCode(SRC.log, nodes, { input: sendResults, mode: 'runOnceForEachItem', executionId: '42' });
  assert.equal(logs[0].log_id, `D-${fx.iso(0)}-F001`);
  assert.equal(logs[0].wa_message_id, 'wamid.OUT0');
  assert.equal(logs[0].delivery_status, 'sent');
  assert.equal(logs[1].delivery_status, 'failed');
  assert.equal(logs[1].needs_review, 'TRUE');
  assert.match(logs[1].error, /131047/);
  assert.equal(logs[2].aggregation_trigger, 'TRUE');
  assert.equal(logs[0].run_id, '42');

  const upd = runCode(SRC.upd, nodes, { input: sendResults, mode: 'runOnceForEachItem' });
  assert.deepEqual(Object.keys(upd[0]).sort(), ['farmer_id', 'last_action', 'last_advisory_date', 'recent_advisories']);
  assert.ok(upd[0].recent_advisories.startsWith(`${fx.iso(0)}:HOLD:`));
  assert.ok(upd[0].recent_advisories.includes(`${fx.iso(-1)}:HOLD:`), 'keeps yesterday');
  assert.ok(upd[0].recent_advisories.length <= 400);
  // re-running on the same day replaces today's entry instead of duplicating it
  nodes['Parse & Validate'][0].recent_advisories = upd[0].recent_advisories;
  const again = runCode(SRC.upd, nodes, { input: sendResults, mode: 'runOnceForEachItem' })[0];
  assert.equal(again.recent_advisories.split(fx.iso(0)).length - 1, 1);
});

test('Skipped sends are logged as skipped', () => {
  const { nodes, parsed } = runDaily({ SEND_MODE: 'LOG_ONLY' });
  const logs = runCode(SRC.log, nodes, { input: parsed, mode: 'runOnceForEachItem' });
  assert.ok(logs.every((l) => l.delivery_status === 'skipped' && l.delivery_mode === 'SKIP'));
});

test('Bulk Lot Summary alerts the coordinator only when the trigger fires', () => {
  const { nodes, parsed } = runDaily({ SEND_MODE: 'LIVE', COORDINATOR_PHONE: '919800000000' });
  const [lot] = runCode(SRC.bulk, nodes, { input: parsed });
  assert.equal(lot.has_lot, true);
  assert.equal(lot.eligible_tonnes, 30);
  assert.equal(lot.wa_payload.template.name, 'fpo_bulk_alert');
  assert.equal(lot.wa_payload.to, '919800000000');
  assert.equal(lot.wa_payload.template.components[0].parameters.length, 5);

  const none = runCode(SRC.bulk, nodes, { input: parsed.map((p) => ({ ...p, aggregation_trigger: false })) });
  assert.deepEqual(none, [{ has_lot: false }]);
});

test('Price history row stores context for the reply workflow', () => {
  const nodes = upstream();
  const [row] = runCode(SRC.price, nodes);
  assert.equal(row.date, fx.iso(0));
  assert.equal(row.best_mandi, 'Lasalgaon');
  const ctx = JSON.parse(row.context_json);
  assert.equal(ctx.market.best_mandi.modal, 2330);
  assert.equal(ctx.weather_5day.length, 5);
  nodes['Agmarknet Prices'] = [{ error: { message: 'timeout' } }];
  assert.deepEqual(runCode(SRC.price, nodes), []);
});

test('Missing prices and weather still produce a context (with data gaps)', () => {
  const nodes = upstream();
  nodes['Agmarknet Prices'] = [{ error: { message: 'timeout' } }];
  nodes['Weather Forecast'] = [{}];
  nodes['Read Price History'] = [{}];
  const ctx = runCode(SRC.ctx, nodes);
  assert.equal(ctx.length, 3);
  const input = fx.adviceInput(ctx[0].ai_request);
  assert.deepEqual(input.known_data_gaps, ['no_mandi_price', 'no_weather_forecast']);
  assert.equal(ctx[2].aggregation_trigger, false, 'no price, no trigger');
});

test('Build Farmer Context: empty Agmarknet falls back to the last saved market, flagged as stale', () => {
  const nodes = upstream();
  nodes['Agmarknet Prices'] = [{ status: 'ok', total: 0, records: [] }];
  const ctx = runCode(SRC.ctx, nodes);
  const input = fx.adviceInput(ctx[0].ai_request);
  assert.equal(input.market.best_mandi.market, 'Lasalgaon');
  assert.equal(input.market.best_mandi.modal, 2330);
  assert.ok(input.known_data_gaps.some((g) => g.startsWith('stale_mandi_price_from_')), input.known_data_gaps);
  assert.ok(!input.known_data_gaps.includes('no_mandi_price'));
  // nothing saved within 3 days -> a plain data gap, no made-up price
  nodes['Read Price History'] = [];
  const bare = fx.adviceInput(runCode(SRC.ctx, nodes)[0].ai_request);
  assert.equal(bare.market.best_mandi, null);
  assert.ok(bare.known_data_gaps.includes('no_mandi_price'));
});
