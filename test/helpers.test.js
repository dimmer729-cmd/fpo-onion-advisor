'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const fx = require('./fixtures');

// Load the helper functions the same way n8n sees them: as plain script text.
const src = fs.readFileSync(path.join(__dirname, '../src/lib/helpers.js'), 'utf8');
// eslint-disable-next-line no-new-func
const H = new Function(`${src}; return { num, todayIST, toISODate, daysBetween, normalizePhone, yes, cropStage, summarizeMandis, priceTrend, dailyForecast, buildAiRequest, parseAiResponse, wordCount, toTemplateText, waTemplate, waInteractive, recipient, inServiceWindow, firstName, BUTTONS };`)();

test('num handles sheet and API values', () => {
  assert.equal(H.num('2,350'), 2350);
  assert.equal(H.num('₹ 1,200'), 1200);
  assert.equal(H.num(''), 0);
  assert.equal(H.num(undefined), 0);
  assert.equal(H.num(7.5), 7.5);
  assert.equal(H.num('abc'), 0);
});

test('toISODate accepts ISO, DD/MM/YYYY and Sheets serials', () => {
  assert.equal(H.toISODate('2026-12-05'), '2026-12-05');
  assert.equal(H.toISODate('05/12/2026'), '2026-12-05');
  assert.equal(H.toISODate('5/1/2026'), '2026-01-05');
  assert.equal(H.toISODate('2026-12-05T10:00:00Z'), '2026-12-05');
  assert.equal(H.toISODate(46361), '2026-12-05');
  assert.equal(H.toISODate(''), null);
  assert.equal(H.toISODate('not a date'), null);
});

test('normalizePhone adds the India prefix', () => {
  assert.equal(H.normalizePhone('9876543210'), '919876543210');
  assert.equal(H.normalizePhone('+91 98765 43210'), '919876543210');
  assert.equal(H.normalizePhone('09876543210'), '919876543210');
});

test('cropStage follows days after transplant', () => {
  const today = '2026-12-18';
  const at = (dat) => H.cropStage({ crop_status: 'IN_FIELD', transplant_date: H.toISODate(new Date(Date.parse(today) - dat * 86400000).toISOString()) }, today);
  assert.equal(at(5), 'ESTABLISHMENT');
  assert.equal(at(40), 'VEGETATIVE');
  assert.equal(at(60), 'BULB_INITIATION');
  assert.equal(at(90), 'BULB_DEVELOPMENT');
  assert.equal(at(110), 'MATURITY');
  assert.equal(at(140), 'HARVEST_DUE');
  assert.equal(H.cropStage({ crop_status: 'IN_FIELD', nursery_sowing_date: '2026-12-01' }, today), 'NURSERY');
  assert.equal(H.cropStage({ crop_status: 'IN_FIELD' }, today), 'PRE_SOWING');
  assert.equal(H.cropStage({ crop_status: 'stored' }, today), 'STORED');
  assert.equal(H.cropStage({ crop_status: 'HARVESTED' }, today), 'STORED');
  assert.equal(H.cropStage({ crop_stage_override: 'maturity' }, today), 'MATURITY');
});

test('summarizeMandis keeps the latest day per watched mandi and averages varieties', () => {
  const { markets, best, avg } = H.summarizeMandis(fx.agmarknet().records, ['Lasalgaon', 'Pimpalgaon', 'Niphad'], 'Maharashtra');
  assert.equal(markets.length, 3);
  assert.equal(best.market, 'Lasalgaon');
  assert.equal(best.modal, 2330); // (2350 + 2310) / 2, older 2100 ignored
  assert.equal(avg, Math.round((2330 + 2300 + 2200) / 3));
  assert.ok(!markets.find((m) => m.market === 'Pune'));
});

test('summarizeMandis copes with capitalised Agmarknet fields and empty input', () => {
  const rec = { State: 'Maharashtra', Market: 'Lasalgaon', Commodity: 'Onion', Arrival_Date: '17/12/2026', Modal_x0020_Price: '2400', Min_x0020_Price: '1000', Max_x0020_Price: '2600' };
  assert.equal(H.summarizeMandis([rec], ['Lasalgaon'], 'Maharashtra').best.modal, 2400);
  assert.equal(H.summarizeMandis(undefined, [], '').best, null);
});

test('priceTrend computes the 7-day change from history', () => {
  const today = fx.iso(0);
  const hist = fx.priceHistory();
  const ref = hist.find((h) => h.date === fx.iso(-7)).avg_modal;
  const t = H.priceTrend(hist, 2277, today);
  assert.equal(t.change_7d_pct, +(((2277 - ref) / ref) * 100).toFixed(1));
  assert.equal(t.last_5_days_avg.length, 5);
  assert.equal(H.priceTrend([], 2277, today).change_7d_pct, null);
});

test('dailyForecast groups 3-hour slots into IST days with rain totals', () => {
  const days = H.dailyForecast(fx.openweather());
  assert.ok(days.length >= 5);
  const rainy = days.find((d) => d.date === fx.iso(2));
  assert.ok(rainy.rain_mm > 0, 'day +2 has rain');
  assert.ok(rainy.rh_max_pct >= 88);
  assert.equal(days.find((d) => d.date === fx.iso(0)).rain_mm, 0);
});

test('dailyForecast reads Open-Meteo daily data and drops past days', () => {
  const days = H.dailyForecast(fx.openmeteo());
  assert.equal(days.length, 5);
  assert.equal(days[0].date, fx.iso(0));
  const rainy = days.find((d) => d.date === fx.iso(2));
  assert.equal(rainy.rain_mm, 6.4);
  assert.equal(rainy.rain_prob_pct, 80);
  assert.equal(rainy.rh_max_pct, 94);
  assert.equal(days[0].rain_mm, 0);
});

test('parseAiResponse handles Gemini, Claude and error shapes', () => {
  const d = { farmer_id: 'F001', action: 'HOLD' };
  const g = H.parseAiResponse(fx.geminiResponse(d));
  assert.deepEqual(g.decision, d);
  assert.equal(g.model, 'gemini-3.5-flash-lite');
  assert.equal(g.input_tokens, 3100);
  assert.equal(g.output_tokens, 820);
  const c = H.parseAiResponse(fx.claudeResponse(d));
  assert.deepEqual(c.decision, d);
  assert.equal(c.model, 'claude-opus-5-5');
  const fenced = { candidates: [{ content: { parts: [{ text: '```json\n' + JSON.stringify(d) + '\n```' }] }, finishReason: 'STOP' }] };
  assert.deepEqual(H.parseAiResponse(fenced).decision, d);
  assert.throws(() => H.parseAiResponse({ error: { message: 'quota' } }), /api_error/);
  assert.throws(() => H.parseAiResponse({ candidates: [] }), /no_candidate/);
  assert.throws(() => H.parseAiResponse({ candidates: [{ finishReason: 'SAFETY', content: { parts: [] } }] }), /finish_reason/);
});

test('buildAiRequest builds Gemini by default and Claude on request', () => {
  const cfg = { SYSTEM_PROMPT: 'sys', ADVISORY_SCHEMA: { type: 'object' }, CLAUDE_MODEL: 'claude-opus-5-5' };
  const g = H.buildAiRequest(cfg, 'hi');
  assert.equal(g.systemInstruction.parts[0].text, 'sys');
  assert.equal(g.contents[0].parts[0].text, 'hi');
  assert.deepEqual(g.generationConfig.responseJsonSchema, { type: 'object' });
  const c = H.buildAiRequest({ ...cfg, AI_PROVIDER: 'claude' }, 'hi');
  assert.equal(c.messages[0].content, 'hi');
});

test('summarizeMandis ignores data-entry errors like Rs 10/qtl', () => {
  const rec = (market, variety, modal) => ({ state: 'Maharashtra', district: 'Pune', market, commodity: 'Onion', variety, arrival_date: '21/12/2026', min_price: modal, max_price: modal, modal_price: modal });
  const live = [rec('APMC Pune', 'Local', 2100), rec('Pune(Pimpri) ', 'Local', 2300), rec('APMC Pune', 'Other', 10), rec('APMC Mumbai', 'Other', 850)];
  const r = H.summarizeMandis(live, [], 'Maharashtra');
  assert.equal(r.markets.find((m) => m.market === 'APMC Pune').modal, 2100);
  assert.equal(r.best.market, 'Pune(Pimpri)');
  assert.ok(r.markets.some((m) => m.market === 'APMC Mumbai'), 'low but plausible price kept');
  assert.equal(H.summarizeMandis([rec('X', 'Red', 60)], [], '').markets.length, 0, 'under Rs 100/qtl dropped');
});

test('toTemplateText strips newlines and enforces length', () => {
  const t = H.toTemplateText('पहली लाइन\nदूसरी\t\tलाइन     अंत');
  assert.ok(!/[\n\t]/.test(t));
  assert.ok(!/ {4,}/.test(t));
  const long = H.toTemplateText('अ। '.repeat(600));
  assert.ok(long.length <= 880);
});

test('WhatsApp payload builders follow Cloud API limits', () => {
  const p = H.waInteractive('919876543210', 'body', H.BUTTONS.HOLD, 'F001', '2026-12-18', 'हेडर', 'footer');
  assert.equal(p.type, 'interactive');
  assert.equal(p.interactive.action.buttons.length, 3);
  for (const b of p.interactive.action.buttons) assert.ok(b.reply.title.length <= 20);
  assert.equal(p.interactive.action.buttons[0].reply.id, 'HOLD_OK|F001|2026-12-18');
  const t = H.waTemplate('919876543210', 'kisan_salah_daily', ['रमेश', 'a\nb'], ['SELL_REQ', 'HOLD_OK', 'ASK'], 'F001', '2026-12-18');
  assert.equal(t.template.language.code, 'hi');
  assert.equal(t.template.components[0].parameters[1].text, 'a • b');
  assert.equal(t.template.components[3].parameters[0].payload, 'ASK|F001|2026-12-18');
});

test('recipient obeys SEND_MODE', () => {
  assert.equal(H.recipient({ SEND_MODE: 'DRY_RUN', ADMIN_PHONE: '9811111111' }, '919876543210'), '919811111111');
  assert.equal(H.recipient({ SEND_MODE: 'LIVE' }, '9876543210'), '919876543210');
  assert.equal(H.recipient({ SEND_MODE: 'LOG_ONLY' }, '919876543210'), null);
});

test('inServiceWindow is 23.5 hours', () => {
  const now = Date.now();
  assert.equal(H.inServiceWindow(new Date(now - 3600e3).toISOString(), now), true);
  assert.equal(H.inServiceWindow(new Date(now - 24 * 3600e3).toISOString(), now), false);
  assert.equal(H.inServiceWindow('', now), false);
});

test('dailyForecast never includes a day that is already over', () => {
  const now = Date.now();
  const wx = fx.openweather(now);
  wx.list.unshift({ ...wx.list[0], dt: wx.list[0].dt - 86400 }); // a slot from yesterday
  const days = H.dailyForecast(wx, now);
  assert.ok(days.every((d) => d.date >= fx.iso(0, now)));
});
