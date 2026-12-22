'use strict';
// The web app (/api/advice, /api/place): places, mandi prices, storage plan,
// language and AI advice. All external services are faked.
const test = require('node:test');
const assert = require('node:assert/strict');
const fx = require('./fixtures');
const advice = require('../server/advice');
const { merge, normalize, market } = require('../server/market');
const { geo, mandiQueries, sameDistrict, distanceKm, _clear: clearGeo } = require('../server/geo');
const { storagePlan, seasonFromMonth } = require('../server/storage');
const { findState, STATES, LANGUAGES } = require('../server/states');
const i18n = require('../public/i18n');
const { webappProblems } = require('../server/config');

const NOW = Date.parse('2026-12-21T06:00:00Z'); // 11:30 IST
const day = (n) => new Date(NOW + 5.5 * 3600e3 - n * 86400e3).toISOString().slice(0, 10);
const P = {
  Lasalgaon: { lat: 20.14, lon: 74.24 }, Nashik: { lat: 20.0, lon: 73.79 }, Manmad: { lat: 20.25, lon: 74.44 },
  Pune: { lat: 18.52, lon: 73.85 }, Kurnool: { lat: 15.83, lon: 78.04 }, Pattikonda: { lat: 15.39, lon: 77.5 }, Davangere: { lat: 14.46, lon: 75.92 },
};

function fakeGeo() {
  const calls = [];
  return {
    calls,
    async pin(code) { return code === '422303' ? { found: true, state: 'Maharashtra', district: 'Nashik', mandal: 'Niphad', villages: ['Lasalgaon'] } : { found: false }; },
    async locate(p) {
      calls.push(p);
      if (Number.isFinite(p.lat)) return { lat: p.lat, lon: p.lon, precision: 'gps', label: 'GPS' };
      const hit = P[p.village] || P[p.mandal];
      if (hit) return { ...hit, precision: 'village', label: p.village };
      return P[p.district] ? { ...P[p.district], precision: 'district', label: p.district } : null;
    },
    async districtCentre(d) { return P[d] || null; },
    async mandi(m) { const k = Object.keys(P).find((x) => m.market.includes(x)); return k ? { ...P[k], approx: false, taluka: k } : null; },
  };
}
const row = (market, district, modal, n, state = 'Maharashtra') => ({ market, district, state, variety: 'Red', date: day(n), min: modal - 300, max: modal + 300, modal });
function fakeMarket(o = {}) {
  const calls = [];
  const data = {
    Maharashtra: [row('APMC Lasalgaon', 'Nashik', 1900, 0), row('APMC Lasalgaon', 'Nashik', 2100, 6), row('APMC Manmad', 'Nashik', 1700, 1), row('APMC Pune', 'Pune', 2400, 0), row('Bad', 'Nashik', 10, 0)],
    'Andhra Pradesh': [row('Kurnool APMC', 'Kurnool', 1750, 2, 'Andhra Pradesh')],
    Karnataka: [row('Davangere APMC', 'Davangere', 3200, 2, 'Karnataka')],
  };
  return {
    calls,
    async prices(state, now) {
      calls.push(state);
      if (o.fail) throw new Error('Agmarknet: HTTP 429');
      return { today: day(0), ...merge(data[state] || [], day(0)) };
    },
  };
}
function fakeSvc(o = {}) {
  const calls = { ai: [], wx: [] };
  return {
    calls,
    weather: async (cfg) => { calls.wx.push([cfg.LAT, cfg.LON]); return fx.openmeteo(); },
    ai: async (cfg, req) => { calls.ai.push(req); return o.ai ? o.ai(req) : gemini({ action: 'HOLD', headline: 'रुको', advice: '1. रखें। 2. बेचें।', best_mandi: 'APMC Lasalgaon', sell_qty_tonnes: 0, hold_until_months: 9, target_price_rs_qtl: 2300, storage_tip: 'हवा', reasoning_en: 'ok' }); },
    whatsapp: async () => { throw new Error('the web app must never send WhatsApp'); },
  };
}
const gemini = (d) => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(d) }] }, finishReason: 'STOP' }], modelVersion: 'test-model' });
const aiInput = (req) => JSON.parse(req.contents[0].parts[0].text.replace(/^<advisory_input>\n|\n<\/advisory_input>$/g, ''));
const run = (body, deps = {}) => advice.getAdvice(body, { env: { GEMINI_API_KEY: 'k' }, deps: { svc: fakeSvc(), geo: fakeGeo(), market: fakeMarket(), now: () => NOW, ...deps } });
const STORED = { state: 'Maharashtra', district: 'Nashik', mandal: 'Niphad', village: 'Lasalgaon', crop_status: 'STORED', qty: 8, storage_type: 'CHAWL', season: 'RABI', months_stored: 3, condition: 'GOOD' };

test.beforeEach(() => advice._clearCache());

test('stored onions: nearest mandis first, storage plan, AI advice in the state language', async () => {
  const svc = fakeSvc();
  const r = await run(STORED, { svc });
  assert.equal(r.lang, 'mr', 'Maharashtra → Marathi');
  assert.equal(r.mandis[0].market, 'APMC Lasalgaon');
  assert.equal(r.mandis[0].distance_km, 0);
  assert.equal(r.mandis[0].per_tonne, 19000);
  assert.equal(r.mandis[0].days_old, 0);
  assert.equal(r.mandis[0].change_7d_pct, -9.5);
  assert.match(r.mandis[0].maps_url, /^https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=APMC%20Lasalgaon/);
  assert.ok(!r.mandis.some((m) => m.market === 'Bad'), 'outlier dropped');
  assert.equal(r.storage.months_left, 3);
  assert.equal(r.storage.scenarios.length, 3);
  assert.equal(r.advice.action, 'HOLD');
  assert.equal(r.advice.hold_until_months, 3, 'capped to the safe months left');
  assert.equal(r.advice.fallback, false);
  const inp = aiInput(svc.calls.ai[0]);
  assert.match(inp.output_language, /Marathi/);
  assert.equal(inp.nearby_mandis[0].name, 'APMC Lasalgaon');
  assert.equal(inp.storage.safe_months_total, 6);
  assert.deepEqual(svc.calls.wx[0], [P.Lasalgaon.lat, P.Lasalgaon.lon]);
});

test('language: Andhra Pradesh → Telugu; English or Hindi when chosen', async () => {
  const a = await run({ state: 'Andhra Pradesh', district: 'Kurnool', crop_status: 'NONE' }, { svc: fakeSvc({ ai: () => ({ error: { message: 'down' } }) }) });
  assert.equal(a.lang, 'te');
  assert.match(a.advice.advice, /క్వింటాలుకు/, 'fallback text in Telugu');
  assert.ok(!/[\u0900-\u097F]/.test(a.advice.advice), 'no Hindi script');
  const svc = fakeSvc({ ai: () => gemini({ action: 'INFO', headline: 'x', advice: 'y', best_mandi: '', sell_qty_tonnes: 0, hold_until_months: 0, target_price_rs_qtl: 0, storage_tip: '', reasoning_en: '' }) });
  const e = await run({ state: 'Andhra Pradesh', district: 'Kurnool', crop_status: 'NONE', lang: 'en' }, { svc });
  assert.equal(e.lang, 'en');
  assert.match(aiInput(svc.calls.ai[0]).output_language, /^English/);
});

test('few mandis nearby → neighbouring states are added', async () => {
  const mkt = fakeMarket();
  const r = await run({ state: 'Andhra Pradesh', district: 'Kurnool', village: 'Pattikonda', crop_status: 'NONE' }, { market: mkt });
  assert.ok(mkt.calls.includes('Karnataka'));
  assert.ok(r.mandis.some((m) => m.market === 'Davangere APMC' && m.state === 'Karnataka'));
});

test('PIN fills district and mandal; GPS coordinates are used as given', async () => {
  const g = fakeGeo();
  const r = await run({ state: 'Maharashtra', pin: '422303', crop_status: 'NONE' }, { geo: g });
  assert.equal(r.place.district, 'Nashik');
  assert.equal(r.place.mandal, 'Niphad');
  const r2 = await run({ state: 'Maharashtra', lat: '20.25', lon: '74.44', crop_status: 'NONE' });
  assert.equal(r2.place.precision, 'gps');
  assert.equal(r2.mandis[0].market, 'APMC Manmad');
});

test('AI answers outside the facts are corrected or replaced by rules', async () => {
  // HOLD although storage time is over → rules say SELL
  const svc = fakeSvc();
  const r = await run({ ...STORED, months_stored: 7 }, { svc });
  assert.equal(r.storage.status, 'SELL_NOW');
  assert.equal(r.advice.action, 'SELL');
  assert.equal(r.advice.fallback, true);
  assert.equal(r.advice.sell_qty_tonnes, 8);
  assert.ok(r.notes.includes('fb_note'));
  // unknown mandi and too much to sell are fixed
  const d = advice.checkDecision({ action: 'SELL_PART', advice: 'x', best_mandi: 'Nowhere', sell_qty_tonnes: 99, hold_until_months: 1 }, { status: 'STORED', stored: { qty_tonnes: 8 } }, { status: 'OK', months_left: 2 }, [{ market: 'APMC Pune' }]);
  assert.equal(d.sell_qty_tonnes, 8);
  assert.equal(d.best_mandi, '');
  assert.equal(advice.checkDecision({ action: 'SELL', advice: 'x' }, { status: 'IN_FIELD' }, null, []), null);
  assert.equal(advice.checkDecision({ action: 'INFO', advice: 'तातडीने ताтаडीने' }, { status: 'NONE', lang: 'mr' }, null, []).advice, 'तातडीने ताडीने');
  assert.equal(advice.cleanScript('గరిష్టంగా அரை నెల APMC ₹2,300', 'te'), 'గరిష్టంగా నెల APMC ₹2,300');
});

test('crop in the field and failures of prices/weather/place', async () => {
  const t = new Date(NOW - 48 * 86400e3).toISOString().slice(0, 10);
  const svc = fakeSvc({ ai: () => ({ error: { message: 'quota' } }) });
  const r = await run({ state: 'Maharashtra', district: 'Nowhere', crop_status: 'IN_FIELD', transplant_date: t }, { svc, market: fakeMarket({ fail: true }) });
  assert.equal(r.crop.stage, 'VEGETATIVE');
  assert.equal(r.advice.action, 'PROTECT_CROP');
  assert.deepEqual(r.mandis, []);
  assert.ok(r.notes.includes('n_prices_error'));
  assert.ok(r.notes.includes('n_place_unknown'));
  assert.equal(svc.calls.wx.length, 0);
});

test('bad input is rejected with a clear message', () => {
  assert.throws(() => advice.parseInput({}), advice.InputError);
  assert.throws(() => advice.parseInput({ state: 'Maharashtra', lat: 99, lon: 74 }), /lat/);
  assert.throws(() => advice.parseInput({ state: 'Maharashtra', qty: -1 }), /quantity/);
  const ok = advice.parseInput({ state: 'maharashtra', village: '<b>x</b>', qty: 50, qty_unit: 'quintal', storage_type: 'weird', pin: '12' });
  assert.equal(ok.place.state, 'Maharashtra');
  assert.ok(!/[<>]/.test(ok.place.village));
  assert.equal(ok.stored.qty_tonnes, 5);
  assert.equal(ok.stored.storage_type, 'CHAWL');
  assert.equal(ok.place.pin, '');
});

test('storage plan: season, type, condition and weather', () => {
  const p = storagePlan({ qty_tonnes: 10, season: 'RABI', storage_type: 'CHAWL', months_stored: 2, price_rs_qtl: 2000, month: 12 });
  assert.equal(p.months_left, 4);
  assert.equal(p.monthly_loss_pct, 4);
  assert.deepEqual(p.scenarios[0], { months: 1, qty_left_tonnes: 9.6, loss_pct: 4, break_even_rs_qtl: 2080 });
  assert.equal(storagePlan({ season: 'KHARIF', storage_type: 'HEAP', months_stored: 1 }).status, 'SELL_NOW');
  assert.equal(storagePlan({ season: 'RABI', storage_type: 'CHAWL', condition: 'SPROUTING' }).months_left, 0.5);
  assert.equal(storagePlan({ season: 'RABI', storage_type: 'CHAWL', month: 7 }).monthly_loss_pct, 6, 'monsoon');
  assert.equal(seasonFromMonth(4), 'RABI');
  assert.equal(seasonFromMonth(11), 'KHARIF');
});

test('market: both Agmarknet spellings, latest price per mandi and 7-day change', async () => {
  const a = normalize({ Market: 'Junnar(Narayangaon) ', District: 'Pune', State: 'Maharashtra', Arrival_Date: '20/12/2026', Min_Price: 1000, Max_Price: 3500, Modal_Price: 2300, Variety: 'Other' });
  const b = normalize({ market: 'Junnar(Narayangaon)', district: 'Pune', state: 'Maharashtra', arrival_date: '14/12/2026', min_price: 1500, max_price: 2500, modal_price: 2000 });
  assert.equal(a.market, 'Junnar(Narayangaon)');
  assert.equal(a.date, '2026-12-20');
  const m = merge([a, b], '2026-12-21');
  assert.equal(m.mandis.length, 1);
  assert.equal(m.mandis[0].modal, 2300);
  assert.equal(m.mandis[0].days_old, 1);
  assert.equal(m.mandis[0].change_7d_pct, 15);
  // fetches today + 7 days with the state's Agmarknet spelling
  const urls = [];
  const fetchImpl = async (u) => { urls.push(u); return new Response(JSON.stringify({ records: [] }), { status: 200 }); };
  await market({ DATAGOV_API_KEY: 'k' }, fetchImpl).prices('Chhattisgarh', NOW);
  assert.equal(urls.length, 9);
  assert.ok(urls.every((u) => u.includes('Chattisgarh')));
});

test('geo: mandi names, district aliases, PIN lookup', async () => {
  assert.deepEqual(mandiQueries('Junnar(Narayangaon) '), ['Narayangaon', 'Junnar']);
  assert.deepEqual(mandiQueries('Amrawati(Frui & Veg. Market)'), ['Amrawati']);
  assert.deepEqual(mandiQueries('Yerraguntla APMC'), ['Yerraguntla']);
  assert.ok(sameDistrict('Ahmednagar', 'Ahilyanagar'));
  assert.ok(sameDistrict('Chattrapati Sambhajinagar', 'Aurangabad'));
  assert.ok(sameDistrict('Amarawati', 'Amravati'));
  assert.ok(!sameDistrict('Nashik', 'Pune'));
  assert.ok(Math.abs(distanceKm(P.Nashik, P.Pune) - 167) < 10);
  clearGeo();
  const fetchImpl = async (u) => new Response(JSON.stringify(u.includes('postalpincode')
    ? [{ Status: 'Success', PostOffice: [{ Name: 'Lasalgaon', Block: 'Niphad', District: 'Nashik', State: 'Maharashtra' }, { Name: 'Vinchur', Block: 'Niphad', District: 'Nashik', State: 'Maharashtra' }] }]
    : { results: [{ name: 'Lāsalgaon', latitude: 20.14, longitude: 74.24, admin1: 'Maharashtra', admin2: 'Nashik', admin3: 'Niphad' }, { name: 'Nashik', latitude: 20, longitude: 73.79, admin1: 'Maharashtra', admin2: 'Nashik' }] }), { status: 200 });
  const g = geo(fetchImpl);
  assert.deepEqual(await g.pin('422303'), { pin: '422303', found: true, state: 'Maharashtra', district: 'Nashik', mandal: 'Niphad', villages: ['Lasalgaon', 'Vinchur'] });
  const here = await g.locate({ state: 'Maharashtra', district: 'Nashik', village: 'Lasalgaon' });
  assert.equal(here.precision, 'village');
  assert.equal(here.label, 'Lasalgaon, Niphad, Nashik');
});

test('states and translations are complete', () => {
  assert.equal(findState('Andhra Pradesh').lang, 'te');
  assert.equal(findState('Maharashtra').lang, 'mr');
  assert.equal(findState('Chattisgarh').name, 'Chhattisgarh');
  assert.equal(findState('Orissa').name, 'Odisha');
  for (const s of STATES) assert.ok(LANGUAGES[s.lang], s.name);
  const keys = Object.keys(i18n.T.en);
  for (const l of i18n.UI_LANGS) assert.deepEqual(Object.keys(i18n.T[l]).filter((k) => !keys.includes(k)), [], l);
  for (const l of i18n.UI_LANGS) assert.deepEqual(keys.filter((k) => !(k in i18n.T[l])), [], l);
  assert.equal(i18n.t('te', 'days_ago', { n: 3 }), '3 రోజుల క్రితం');
  assert.equal(i18n.t('pa', 'today'), 'Today', 'no UI translation → English');
});

test('web app needs only the AI key and the data.gov.in key', () => {
  assert.deepEqual(webappProblems({ GEMINI_API_KEY: 'k', DATAGOV_API_KEY: 'k' }), []);
  assert.equal(webappProblems({}).length, 2);
});

test('/api/advice and /api/place: states, password, bad input', async () => {
  const saved = { ...process.env };
  try {
    process.env.APP_PASSWORD = 'pw-1';
    const api = (await import('../api/advice.mjs')).default;
    const d = await (await api.fetch(new Request('https://x/api/advice'))).json();
    assert.ok(d.states.some((s) => s.name === 'Telangana' && s.lang === 'te'));
    assert.equal(d.password_required, true);
    const post = (body, pw) => api.fetch(new Request('https://x/api/advice', { method: 'POST', body: JSON.stringify(body), headers: { 'x-app-password': pw || '' } }));
    assert.equal((await post({}, 'nope')).status, 401);
    const bad = await post({ state: 'Atlantis' }, 'pw-1');
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /state/);
    const place = (await import('../api/place.mjs')).default;
    assert.equal((await place.fetch(new Request('https://x/api/place?pin=12'))).status, 400);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

test('IMD: warnings, district rain and nearest station from the documented formats', async () => {
  const { imd, configured, _clear } = require('../server/imd');
  _clear();
  assert.equal(configured({}), false);
  assert.equal(await imd({}).forPlace({ district: 'Nashik', state: 'Maharashtra' }, P.Nashik), null, 'no keys → no IMD');
  const seen = [];
  const body = {
    districtwarning: [{ Obj_id: '1', Date: '2026-12-22', District: 'NASHIK', Day_1: '1', Day_2: '2,4', Day_3: '5', Day_4: '1', Day_5: '1', Day1_Color: '4', Day2_Color: '2', Day3_Color: '1', Day4_Color: '4', Day5_Color: '4' }],
    state_district_rainfall_forecast: [{ date_obs: '2026-12-22', Obj_id: '1', District: 'NASHIK', State: 'MAHARASHTRA', day1_distribution: 'Dry', day2_distribution: 'Scattered', day3_distribution: 'Fairly Widespread', day4_distribution: 'Dry', day5_distribution: 'Dry' }],
    cityforecastloc: { data: [
      { Station_Name: 'Nashik ', Latitude: '20.0', Longitude: '73.79', Date: '2026-12-22', Past_24_hrs_Rainfall: '0', Todays_Forecast_Max_Temp: '29', Todays_Forecast_Min_temp: '14', Todays_Forecast: 'Mainly Clear sky', Day_2_Max_Temp: '30', Day_2_Min_temp: '15', Day_2_Forecast: 'Thunderstorm with rain' },
      { Station_Name: 'Pune', Latitude: '18.52', Longitude: '73.85' },
    ] },
  };
  const fetchImpl = async (u, o) => {
    seen.push(o.headers);
    const k = u.split('/v1/')[1];
    return new Response(JSON.stringify(body[k]), { status: 200 });
  };
  const r = await imd({ IMD_API_KEY: 'key', IMD_TOKEN: 'tok' }, fetchImpl).forPlace({ district: 'Nashik', state: 'Maharashtra' }, P.Lasalgaon, NOW);
  assert.equal(seen[0]['x-api-key'], 'key');
  assert.equal(seen[0].authorization, 'Bearer tok');
  assert.deepEqual(r.warnings.days[1], { day: 2, warnings: ['HEAVY_RAIN', 'THUNDERSTORM'], color: 'ORANGE' });
  assert.deepEqual(r.warnings.days[2].warnings, ['HAILSTORM']);
  assert.equal(r.warnings.days[0].warnings.length, 0, 'code 1 = no warning');
  assert.equal(r.rainfall.days[1].distribution, 'Scattered');
  assert.equal(r.station.station, 'Nashik');
  assert.equal(r.station.days.length, 7);
  assert.deepEqual(r.station.days[1], { tmax_c: 30, tmin_c: 15, forecast: 'Thunderstorm with rain' });
  // far from any station → no station forecast; an IMD error is not fatal
  _clear();
  const r2 = await imd({ IMD_API_KEY: 'k', IMD_TOKEN: 't' }, async (u) => (u.includes('cityforecastloc') ? new Response(JSON.stringify(body.cityforecastloc), { status: 200 }) : new Response('{"error":"Invalid token"}', { status: 401 }))).forPlace({ district: 'Nashik', state: 'Maharashtra' }, P.Kurnool, NOW);
  assert.match(r2.error, /Invalid token/);
});

test('IMD data reaches the AI and the page; failures add a note', async () => {
  const svc = fakeSvc();
  const fakeImd = { forPlace: async () => ({ warnings: { district: 'NASHIK', days: [{ day: 1, warnings: ['HAILSTORM'], color: 'RED' }] }, rainfall: null, station: null }) };
  const r = await run(STORED, { svc, imd: fakeImd });
  assert.equal(r.imd.warnings.days[0].warnings[0], 'HAILSTORM');
  assert.equal(aiInput(svc.calls.ai[0]).imd_official.warnings.days[0].color, 'RED');
  const r2 = await run(STORED, { imd: { forPlace: async () => ({ error: 'IMD down' }) } });
  assert.equal(r2.imd, null);
  assert.ok(r2.notes.includes('n_imd_error'));
});

test('eNAM: off by default; when on, trades are matched to mandis by name', async () => {
  const E = require('../server/enam');
  E._clear();
  assert.equal(await E.enam({}).trades('Maharashtra', NOW), null, 'off without ENAM_ENABLED');
  assert.deepEqual(E.keys('Junnar(Narayangaon) '), ['junnar', 'narayangaon']);
  assert.deepEqual(E.keys('APMC Lasalgaon'), ['lasalgaon']);
  assert.equal(E.perQuintal(25, 'Kg'), 2500);
  assert.equal(E.perQuintal(20000, 'Ton'), 2000);
  const calls = [];
  const fetchImpl = async (u, o) => {
    calls.push([u, o.method || 'GET', o.body, o.headers]);
    if (u.endsWith('dashboard/trade-data')) return new Response('<html>', { status: 200, headers: { 'set-cookie': 'ci_session=abc; path=/' } });
    return new Response(JSON.stringify({ status: 200, data: [
      { state: 'MAHARASHTRA', apmc: 'LASALGAON', commodity: 'ONION', min_price: '1500', modal_price: '2050', max_price: '2400', commodity_arrivals: '12000', commodity_traded: '11500', created_at: '2026-12-21', Commodity_Uom: 'Qui' },
      { state: 'MAHARASHTRA', apmc: 'LASALGAON', commodity: 'ONION', min_price: '1400', modal_price: '1900', max_price: '2300', created_at: '2026-12-19', Commodity_Uom: 'Qui' },
      { state: 'MAHARASHTRA', apmc: 'NARAYANGAON', commodity: 'ONION', min_price: '20', modal_price: '24', max_price: '30', created_at: '2026-12-21', Commodity_Uom: 'Kg' },
    ] }), { status: 200 });
  };
  const rows = await E.enam({ ENAM_ENABLED: '1' }, fetchImpl).trades('Maharashtra', NOW);
  const post = calls.find((c) => c[1] === 'POST');
  assert.match(post[0], /Ajax_ctrl\/trade_data_list$/);
  assert.match(post[2], /stateName=MAHARASHTRA/);
  assert.match(post[2], /commodityName=ONION/);
  assert.equal(post[3].cookie, 'ci_session=abc');
  assert.equal(rows.length, 2, 'latest row per APMC');
  const mandis = [{ market: 'APMC Lasalgaon' }, { market: 'Junnar(Narayangaon)' }, { market: 'APMC Pune' }];
  assert.equal(E.attach(mandis, rows), 2);
  assert.deepEqual(mandis[0].enam, { modal: 2050, min: 1500, max: 2400, date: '2026-12-21', arrivals_qtl: 12000, traded_qtl: 11500, apmc: 'LASALGAON' });
  assert.equal(mandis[1].enam.modal, 2400, 'Rs/kg → Rs/quintal');
  assert.equal(mandis[2].enam, undefined);
  // eNAM failing (as it does today from outside its own page) is only a note
  E._clear();
  await assert.rejects(E.enam({ ENAM_ENABLED: '1' }, async () => new Response('', { status: 500 })).trades('Maharashtra', NOW), /eNAM: HTTP 500/);
});

test('eNAM prices reach the page and the AI; failures add a note', async () => {
  const svc = fakeSvc();
  const fakeEnam = { trades: async () => [{ apmc: 'LASALGAON', modal: 2050, min: 1500, max: 2400, date: day(1), arrivals_qtl: 100, traded_qtl: 90 }] };
  const r = await run(STORED, { svc, enam: fakeEnam });
  assert.equal(r.mandis[0].enam.modal, 2050);
  assert.equal(aiInput(svc.calls.ai[0]).nearby_mandis[0].enam_modal_rs_qtl, 2050);
  const r2 = await run(STORED, { enam: { trades: async () => { throw new Error('eNAM: HTTP 500'); } } });
  assert.ok(r2.notes.includes('n_enam_error'));
  assert.equal(r2.mandis[0].enam, null);
});
