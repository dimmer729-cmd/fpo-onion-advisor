'use strict';
// The web app (/api/advice): live data + AI advice, nothing stored or sent.
const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./fixtures');
const advice = require('../server/advice');
const { webappProblems } = require('../server/config');

function svc(o = {}) {
  const calls = { agm: 0, wx: 0, ai: [] };
  return {
    calls,
    agmarknet: async () => { calls.agm += 1; return o.agm ? o.agm() : fx.agmarknet(); },
    weather: async (cfg) => { calls.wx += 1; calls.lat = cfg.LAT; return fx.openmeteo(); },
    ai: async (cfg, req) => { calls.ai.push(req); return o.ai ? o.ai(req) : fx.mockAi(req); },
    whatsapp: async () => { throw new Error('the web app must never send WhatsApp'); },
  };
}

test('stored onions: prices, weather and AI advice come back; nothing is sent', async () => {
  advice._clearCache();
  const s = svc();
  const r = await advice.getAdvice({ crop_status: 'STORED', stored_qty_tonnes: 8, storage_start_date: '2026-05-15', target_sell_price_rs_qtl: 2600, name: 'Ramesh' }, { env: {}, deps: { svc: s } });
  assert.equal(r.advice.action, 'HOLD');
  assert.match(r.advice.message_hi, /Ramesh/);
  assert.equal(r.market.best_mandi.market, 'Lasalgaon');
  assert.equal(r.weather.length, 5);
  assert.equal(r.crop.status, 'STORED');
  assert.ok(r.crop.months_in_storage > 7);
  assert.equal(s.calls.ai.length, 1);
  assert.ok(s.calls.ai[0].contents, 'Gemini request');
});

test('crop in field: stage from the transplant date', async () => {
  advice._clearCache();
  const t = new Date(Date.now() - 48 * 86400e3).toISOString().slice(0, 10);
  const r = await advice.getAdvice({ crop_status: 'IN_FIELD', transplant_date: t }, { env: {}, deps: { svc: svc() } });
  assert.equal(r.crop.status, 'IN_FIELD');
  assert.equal(r.crop.stage, 'VEGETATIVE');
  assert.equal(r.advice.action, 'FARM_ALERT');
});

test('chosen mandis without a price today → all mandis of the state are used', async () => {
  advice._clearCache();
  const r = await advice.getAdvice({ crop_status: 'NONE', mandis: 'Nowhere' }, { env: {}, deps: { svc: svc() } });
  assert.ok(r.market.best_mandi, 'falls back to the state');
  assert.match(r.notes.join(' '), /all Maharashtra mandis/);
});

test('location from the form is used for the weather, and results are cached', async () => {
  advice._clearCache();
  const s = svc();
  await advice.getAdvice({ crop_status: 'NONE', lat: '19.1', lon: '73.5' }, { env: {}, deps: { svc: s } });
  await advice.getAdvice({ crop_status: 'NONE', lat: '19.1', lon: '73.5' }, { env: {}, deps: { svc: s } });
  assert.equal(s.calls.lat, 19.1);
  assert.equal(s.calls.agm, 1);
  assert.equal(s.calls.wx, 1);
});

test('AI or price failures still give an answer with notes', async () => {
  advice._clearCache();
  const s = svc({ agm: () => ({ error: { message: 'HTTP 429' } }), ai: () => ({ error: { code: 429, message: 'quota' } }) });
  const r = await advice.getAdvice({ crop_status: 'STORED', stored_qty_tonnes: 5 }, { env: {}, deps: { svc: s } });
  assert.match(r.advice.error, /api_error/);
  assert.ok(r.advice.message_hi.length > 0);
  assert.match(r.notes.join(' '), /Mandi prices unavailable/);
  assert.ok(r.data_gaps.includes('no_mandi_price'));
});

test('bad input is rejected with a clear message', () => {
  const cfg = { MANDIS: [], LAT: 20, LON: 74, STATE: 'Maharashtra' };
  assert.throws(() => advice.parseInput({ crop_status: 'X' }, cfg), /crop_status/);
  assert.throws(() => advice.parseInput({ lat: 99 }, cfg), /range/);
  assert.throws(() => advice.parseInput({ stored_qty_tonnes: -1 }, cfg), /range/);
  const ok = advice.parseInput({ mandis: 'A, B,,<x>', name: '<b>x</b>', transplant_date: 'nope' }, cfg);
  assert.deepEqual(ok.mandis, ['A', 'B', 'x']);
  assert.ok(!/[<>]/.test(ok.farmer.name));
  assert.equal(ok.farmer.transplant_date, '');
});

test('web app needs only the AI key and the data.gov.in key', () => {
  assert.deepEqual(webappProblems({ GEMINI_API_KEY: 'k', DATAGOV_API_KEY: 'k' }), []);
  assert.equal(webappProblems({}).length, 2);
});

test('/api/advice: defaults, password, bad input', async () => {
  const saved = { ...process.env };
  try {
    process.env.APP_PASSWORD = 'pw-1';
    const api = (await import('../api/advice.mjs')).default;
    const d = await (await api.fetch(new Request('https://x/api/advice'))).json();
    assert.equal(d.state, 'Maharashtra');
    assert.equal(d.password_required, true);
    const post = (body, pw) => api.fetch(new Request('https://x/api/advice', { method: 'POST', body: JSON.stringify(body), headers: { 'x-app-password': pw || '' } }));
    assert.equal((await post({}, 'nope')).status, 401);
    assert.equal((await post({ crop_status: 'X' }, 'pw-1')).status, 400);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});
