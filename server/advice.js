// The web app: a farmer's place and onions in; nearby mandi prices, a
// storage plan, the weather and AI advice in their language out.
// Nothing is stored or sent anywhere.
'use strict';

const { WEB_PROMPT, WEB_SCHEMA } = require('./generated');
const { loadConfig } = require('./config');
const { services } = require('./services');
const { market: marketApi } = require('./market');
const { imd: imdApi } = require('./imd');
const { enam: enamApi, attach: attachEnam } = require('./enam');
const { geo: geoApi, distanceKm } = require('./geo');
const { storagePlan, seasonFromMonth, SEASONS, TYPES, CONDITIONS } = require('./storage');
const { STATES, LANGUAGES, NEIGHBOURS, findState } = require('./states');
const { t } = require('../public/i18n');
const H = require('./helpers');

const ACTIONS = ['SELL', 'SELL_PART', 'HOLD', 'PROTECT_CROP', 'INFO'];
const SHOW_MANDIS = 10; // mandis located exactly and shown first
const AI_MANDIS = 6; // mandis given to the AI
const RS_PER_QTL_KM = 3; // rough transport cost, Rs per quintal per km
const NEAR_KM = 120; // fewer than MIN_NEAR mandis this close → add neighbouring states
const MIN_NEAR = 3;

const weatherCache = new Map();

class InputError extends Error {}
const clean = (v, max = 60) => String(v ?? '').replace(/[\u0000-\u001f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
function number(v, min, max, name) {
  if (v === '' || v === null || v === undefined) return null;
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new InputError(`${name} must be between ${min} and ${max}`);
  return n;
}
const oneOf = (v, list, dflt) => (list.includes(String(v || '').toUpperCase()) ? String(v).toUpperCase() : dflt);

/** Checks the form. Throws InputError with a readable message. */
function parseInput(raw = {}) {
  const st = findState(raw.state);
  if (!st) throw new InputError('state is invalid: choose your state');
  const lat = number(raw.lat, 6, 38, 'lat');
  const lon = number(raw.lon, 68, 98, 'lon');
  const status = oneOf(raw.crop_status, ['STORED', 'IN_FIELD', 'NONE'], 'STORED');
  const lang = LANGUAGES[raw.lang] ? raw.lang : st.lang;
  let qty = number(raw.qty, 0, 100000, 'quantity') || 0;
  if (String(raw.qty_unit || '').toLowerCase().startsWith('q')) qty /= 10; // quintal → tonne
  const transplant = /^\d{4}-\d{2}-\d{2}$/.test(String(raw.transplant_date || '')) ? raw.transplant_date : '';
  const gps = lat !== null && lon !== null;
  return {
    lang,
    place: {
      state: st.name,
      district: clean(raw.district, 50),
      mandal: clean(raw.mandal, 50),
      village: clean(raw.village, 50),
      pin: /^[1-9]\d{5}$/.test(String(raw.pin || '').trim()) ? String(raw.pin).trim() : '',
      lat: gps ? lat : NaN,
      lon: gps ? lon : NaN,
    },
    name: clean(raw.name, 40),
    status,
    stored: status !== 'STORED' ? null : {
      qty_tonnes: Math.round(qty * 100) / 100,
      storage_type: oneOf(raw.storage_type, TYPES, 'CHAWL'),
      season: oneOf(raw.season, SEASONS, ''),
      months_stored: number(raw.months_stored, 0, 24, 'months stored') ?? 0,
      condition: oneOf(raw.condition, CONDITIONS, 'GOOD'),
      expect_rs_qtl: number(raw.expect_price, 0, 20000, 'expected price'),
    },
    field: status !== 'IN_FIELD' ? null : { transplant_date: transplant, land_acres: number(raw.land_acres, 0, 1000, 'land') },
  };
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  }));
  return out;
}

const mapsUrl = (m) => `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${/apmc|market|mandi|yard/i.test(m.market) ? m.market : `${m.market} APMC`}, ${m.district}, ${m.state}`)}`;

/** Mandis sorted by distance from the farmer; the nearest get exact town locations. */
async function nearbyMandis(all, here, g) {
  const list = all.map((m) => ({ ...m, distance_km: null, approx_distance: true }));
  if (!here || !list.length) return list.sort((a, b) => a.days_old - b.days_old || b.modal - a.modal);
  // 1. rough: district centres
  const districts = [...new Set(list.map((m) => m.district))];
  const centres = new Map(await mapLimit(districts, 8, async (d) => [d, await g.districtCentre(d, list.find((m) => m.district === d).state).catch(() => null)]));
  for (const m of list) {
    const c = centres.get(m.district);
    if (c) m.distance_km = distanceKm(here, c);
  }
  const far = (m) => (m.distance_km === null ? 1e9 : m.distance_km);
  list.sort((a, b) => far(a) - far(b));
  // 2. exact: the town of every mandi in the nearby districts (a district
  //    centre can be far from a mandi at its edge)
  const first = far(list[0]);
  const close = list.filter((m) => far(m) <= Math.max(150, first + 100)).slice(0, 45);
  await mapLimit(close.length >= SHOW_MANDIS ? close : list.slice(0, SHOW_MANDIS + 4), 8, async (m) => {
    const loc = await g.mandi(m).catch(() => null);
    if (!loc) return;
    m.distance_km = distanceKm(here, loc);
    m.approx_distance = loc.approx;
    m.taluka = loc.taluka;
  });
  for (const m of list) if (m.distance_km !== null) m.distance_km = Math.round(m.distance_km);
  return list.sort((a, b) => far(a) - far(b));
}

/** Best mandi for the farmer: price minus transport, among fresh prices of the nearest. */
function bestMandi(mandis) {
  const fresh = mandis.slice(0, AI_MANDIS * 2).filter((m) => m.days_old <= 3);
  const pool = (fresh.length ? fresh : mandis).slice(0, AI_MANDIS);
  if (!pool.length) return null;
  const base = Math.min(...pool.map((m) => m.distance_km ?? 0));
  let best = null;
  for (const m of pool) {
    const net = m.modal - RS_PER_QTL_KM * Math.max(0, (m.distance_km ?? base) - base);
    if (!best || net > best.net) best = { m, net };
  }
  return best.m;
}

async function weatherFor(svc, cfg, here, nowMs) {
  const key = `${here.lat.toFixed(2)}|${here.lon.toFixed(2)}`;
  const hit = weatherCache.get(key);
  if (hit && hit.until > nowMs) return hit.value;
  const wx = await svc.weather({ ...cfg, LAT: here.lat, LON: here.lon });
  if (wx && !wx.error) weatherCache.set(key, { value: wx, until: nowMs + 10 * 60e3 });
  return wx;
}

const rs = (n) => Number(n || 0).toLocaleString('en-IN');

/** Rule-based advice, used when the AI is unavailable or its answer does not fit the facts. */
function ruleAdvice(input, best, storage, trendUp) {
  const lang = input.lang;
  const price = best ? best.modal : 0;
  const expect = input.stored ? input.stored.expect_rs_qtl || 0 : 0;
  let action;
  if (input.status === 'IN_FIELD') action = 'PROTECT_CROP';
  else if (input.status === 'NONE') action = 'INFO';
  else if (storage.status === 'SELL_NOW' || (expect && price >= expect)) action = 'SELL';
  else if (storage.status === 'SELL_SOON' || !trendUp || storage.months_left < 1) action = 'SELL_PART';
  else action = 'HOLD';
  const qty = input.stored ? input.stored.qty_tonnes : 0;
  const sell = action === 'SELL' ? qty : action === 'SELL_PART' ? Math.round(qty * 0.4 * 10) / 10 : 0;
  const hold = action === 'HOLD' ? Math.min(storage.months_left, 2) : 0;
  const target = action === 'HOLD' ? Math.max((storage.scenarios[0] && storage.scenarios[0].break_even_rs_qtl) || 0, expect) : 0;
  const needsPrice = action !== 'PROTECT_CROP';
  const text = needsPrice && !best
    ? t(lang, 'fb_no_price')
    : t(lang, `fb_${action}`, { mandi: best ? best.market : '', price: rs(price), tonne: rs(price * 10), qty: sell, months: hold, target: rs(target) });
  return {
    action,
    headline: t(lang, `a_${action}`),
    advice: text,
    best_mandi: best ? best.market : '',
    sell_qty_tonnes: sell,
    hold_until_months: hold,
    target_price_rs_qtl: target,
    storage_tip: '',
    reasoning_en: 'Rule-based fallback.',
  };
}

// Unicode block of each language's script (Indian scripts are 0x0900-0x0DFF).
const SCRIPT = { hi: 0x0900, mr: 0x0900, kok: 0x0900, bn: 0x0980, as: 0x0980, pa: 0x0a00, gu: 0x0a80, or: 0x0b00, ta: 0x0b80, te: 0x0c00, kn: 0x0c80, ml: 0x0d00 };
/** Removes Cyrillic/Greek letters and letters of other Indian scripts than the language's own. */
function cleanScript(text, lang) {
  const own = SCRIPT[lang];
  return String(text || '')
    .replace(/[\u0370-\u03FF\u0400-\u04FF]/g, '')
    .replace(/[\u0900-\u0DFF]/g, (c) => (own !== undefined && c.charCodeAt(0) >= own && c.charCodeAt(0) < own + 0x80 ? c : ''))
    .replace(/ {2,}/g, ' ');
}

/** Keeps the AI's answer inside the facts; null when it cannot be used. */
function checkDecision(d, input, storage, mandis) {
  if (!d || typeof d !== 'object' || !ACTIONS.includes(d.action) || !String(d.advice || '').trim()) return null;
  const want = input.status === 'STORED' ? ['SELL', 'SELL_PART', 'HOLD'] : input.status === 'IN_FIELD' ? ['PROTECT_CROP'] : ['INFO'];
  if (!want.includes(d.action)) return null;
  if (d.action === 'HOLD' && storage && storage.status === 'SELL_NOW') return null;
  const qty = input.stored ? input.stored.qty_tonnes : 0;
  const out = { ...d };
  // Models sometimes slip a letter or word of another script into the text.
  for (const k of ['headline', 'advice', 'storage_tip']) out[k] = cleanScript(d[k], input.lang);
  out.sell_qty_tonnes = d.action === 'SELL' ? qty : d.action === 'SELL_PART' ? Math.min(Math.max(0, Number(d.sell_qty_tonnes) || 0), qty) : 0;
  out.hold_until_months = d.action === 'HOLD' || d.action === 'SELL_PART' ? Math.min(Math.max(0, Number(d.hold_until_months) || 0), storage ? storage.months_left : 0) : 0;
  out.target_price_rs_qtl = Math.max(0, Number(d.target_price_rs_qtl) || 0);
  const said = String(d.best_mandi || '').trim().toLowerCase();
  const named = said && mandis.find((m) => m.market.toLowerCase() === said || m.market.toLowerCase().includes(said) || said.includes(m.market.toLowerCase()));
  out.best_mandi = named ? named.market : '';
  return out;
}

async function getAdvice(raw, o = {}) {
  const env = o.env || process.env;
  const deps = o.deps || {};
  const nowMs = (deps.now || Date.now)();
  const input = parseInput(raw);
  const cfg = loadConfig(env);
  const svc = deps.svc || services(env);
  const g = deps.geo || geoApi();
  const mkt = deps.market || marketApi(env);
  const imdSvc = deps.imd || imdApi(env);
  const enamSvc = deps.enam || enamApi(env);
  const notes = [];

  // Fill the place from the PIN code when the farmer left fields empty.
  const p = input.place;
  if (p.pin && (!p.district || !p.mandal)) {
    const pin = await g.pin(p.pin).catch(() => null);
    if (pin && pin.found && pin.state === p.state) {
      p.district = p.district || pin.district;
      p.mandal = p.mandal || pin.mandal;
    }
  }

  const enamP = enamSvc.trades(p.state, nowMs).catch((e) => ({ error: e.message }));
  const [prices, here] = await Promise.all([
    mkt.prices(p.state, nowMs).catch((e) => ({ error: e.message, mandis: [], trend: [] })),
    g.locate(p).catch(() => null),
  ]);
  if (prices.error) { notes.push('n_prices_error'); console.warn('prices:', prices.error); }
  if (!here) notes.push('n_place_unknown');
  else if (here.precision === 'district') notes.push('n_place_district');

  const wxP = here ? weatherFor(svc, cfg, here, nowMs) : Promise.resolve(null);
  const imdP = imdSvc.forPlace(p, here, nowMs).catch((e) => ({ error: e.message }));
  let mandis = await nearbyMandis(prices.mandis || [], here, g);
  // Near a state border the closest mandis can be in the next state.
  const closeBy = (list) => list.filter((m) => m.distance_km !== null && m.distance_km <= NEAR_KM).length;
  if (here && closeBy(mandis) < MIN_NEAR && NEIGHBOURS[p.state]) {
    const more = await Promise.all(NEIGHBOURS[p.state].map((s) => mkt.prices(s, nowMs, 3).catch(() => ({ mandis: [] }))));
    const extra = await nearbyMandis(more.flatMap((x) => x.mandis || []), here, g);
    mandis = [...mandis, ...extra.filter((m) => m.distance_km !== null && m.distance_km <= 250)]
      .sort((a, b) => (a.distance_km ?? 1e9) - (b.distance_km ?? 1e9));
  }
  const wx = await wxP;
  const enamRows = await enamP;
  if (enamRows && enamRows.error) { notes.push('n_enam_error'); console.warn(enamRows.error); }
  else attachEnam(mandis, enamRows);
  let imdData = await imdP;
  if (imdData && imdData.error) { notes.push('n_imd_error'); imdData = null; }
  const weather = wx && !wx.error ? H.dailyForecast(wx, nowMs) : [];
  if (here && !weather.length) notes.push('n_weather_error');
  const today = H.todayIST(nowMs);
  const month = Number(today.slice(5, 7));
  const best = bestMandi(mandis);
  const trend = prices.trend || [];
  const trendUp = trend.length >= 2 && trend[trend.length - 1].avg_modal > trend[0].avg_modal * 1.03;

  let storage = null;
  if (input.stored) {
    const s = input.stored;
    const startMonth = ((((month - 1 - Math.floor(s.months_stored)) % 12) + 12) % 12) + 1;
    storage = storagePlan({ ...s, season: s.season || seasonFromMonth(startMonth), price_rs_qtl: best ? best.modal : 0, month, weather });
  }
  let crop = { status: input.status };
  if (input.field) {
    const tp = input.field.transplant_date;
    crop = { status: 'IN_FIELD', stage: H.cropStage({ crop_status: 'IN_FIELD', transplant_date: tp }, today), days_after_transplant: tp ? H.daysBetween(tp, today) : null };
  }

  const near = mandis.slice(0, AI_MANDIS);
  const lang = LANGUAGES[input.lang];
  const aiInput = {
    today,
    farmer: {
      name: input.name || null,
      has: input.status,
      ...(input.stored ? {
        stored_qty_tonnes: input.stored.qty_tonnes,
        storage_type: input.stored.storage_type,
        harvest_season: storage.season,
        months_in_storage: input.stored.months_stored,
        condition: input.stored.condition,
        expected_price_rs_qtl: input.stored.expect_rs_qtl,
      } : {}),
      ...(input.field ? { crop_stage: crop.stage, days_after_transplant: crop.days_after_transplant, land_acres: input.field.land_acres } : {}),
    },
    location: { village: p.village, mandal: p.mandal, district: p.district, state: p.state },
    nearby_mandis: near.map((m) => ({ name: m.market, district: m.district, state: m.state, distance_km: m.distance_km, approx_distance: m.approx_distance, modal_rs_qtl: m.modal, min_rs_qtl: m.min, max_rs_qtl: m.max, price_date: m.price_date, days_old: m.days_old, change_7d_pct: m.change_7d_pct, ...(m.enam ? { enam_modal_rs_qtl: m.enam.modal, enam_date: m.enam.date, enam_traded_qtl: m.enam.traded_qtl } : {}) })),
    suggested_best_mandi_after_transport: best ? best.market : null,
    state_trend: trend.map((x) => ({ date: x.date, avg_rs_qtl: x.avg_modal })),
    storage,
    weather_5day: weather,
    ...(imdData ? { imd_official: imdData } : {}),
    output_language: `${lang.name} (${lang.native})`,
  };

  let decision = null;
  let model = '';
  let aiError = '';
  try {
    const req = H.buildAiRequest({ ...cfg, SYSTEM_PROMPT: WEB_PROMPT, ADVISORY_SCHEMA: WEB_SCHEMA }, `<advisory_input>\n${JSON.stringify(aiInput)}\n</advisory_input>`);
    const parsed = H.parseAiResponse(await svc.ai(cfg, req));
    model = parsed.model;
    decision = checkDecision(parsed.decision, input, storage, near);
    if (!decision) aiError = 'AI answer did not fit the data';
  } catch (e) {
    aiError = String(e.message || e).slice(0, 200);
  }
  const fallback = !decision;
  if (fallback) {
    decision = ruleAdvice(input, best, storage || { status: 'OK', months_left: 0, scenarios: [] }, trendUp);
    notes.push('fb_note');
    console.warn('AI advice not used:', aiError);
  }

  return {
    date: today,
    lang: input.lang,
    place: { state: p.state, district: p.district, mandal: p.mandal, village: p.village, pin: p.pin, lat: here ? here.lat : null, lon: here ? here.lon : null, precision: here ? here.precision : null, label: here ? here.label : '' },
    advice: { ...decision, model, fallback, error: aiError },
    best_mandi: best ? best.market : null,
    mandis: mandis.slice(0, 20).map((m) => ({
      market: m.market,
      district: m.district,
      taluka: m.taluka || '',
      state: m.state,
      distance_km: m.distance_km,
      approx_distance: m.approx_distance,
      modal: m.modal,
      min: m.min,
      max: m.max,
      per_tonne: m.modal * 10,
      price_date: m.price_date,
      days_old: m.days_old,
      change_7d_pct: m.change_7d_pct,
      varieties: m.varieties,
      maps_url: mapsUrl(m),
      enam: m.enam || null,
    })),
    state_trend: trend,
    storage,
    crop,
    weather,
    imd: imdData,
    notes,
  };
}

/** What the form needs: states with their language, and the languages. */
function meta() {
  return { states: STATES.map((s) => ({ name: s.name, lang: s.lang })), languages: LANGUAGES };
}

module.exports = { getAdvice, parseInput, meta, InputError, ruleAdvice, checkDecision, cleanScript, bestMandi, nearbyMandis, _clearCache: () => weatherCache.clear() };
