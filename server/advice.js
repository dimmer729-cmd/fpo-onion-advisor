// The web app: one farmer's situation in, live prices + weather + AI advice
// out. No spreadsheet, no WhatsApp, nothing is stored or sent.
//
// It reuses the daily-advisory Code nodes: the form becomes a one-row
// "Farmers" table, then Build Farmer Context → AI → Parse & Validate run
// exactly as in the daily job.
'use strict';

const { NODES } = require('./generated');
const { runCode } = require('./code-runner');
const { loadConfig } = require('./config');
const { services } = require('./services');

const CACHE_MS = 10 * 60 * 1000; // prices and weather are cached 10 minutes
const cache = new Map();
async function cached(key, fn, now = Date.now()) {
  const hit = cache.get(key);
  if (hit && hit.until > now) return hit.value;
  const value = await fn();
  if (!value || !value.error) cache.set(key, { value, until: now + CACHE_MS });
  return value;
}

const clean = (v, max = 60) => String(v ?? '').replace(/[\u0000-\u001f<>]/g, ' ').trim().slice(0, max);
const date = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : '');
function number(v, min, max) {
  if (v === '' || v === null || v === undefined) return '';
  const n = Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw new Error(`value out of range: ${v}`);
  return n;
}

/** Validates the form. Throws Error with a readable message on bad input. */
function parseInput(raw = {}, cfg) {
  const status = String(raw.crop_status || 'STORED').toUpperCase();
  if (!['STORED', 'IN_FIELD', 'NONE'].includes(status)) throw new Error('crop_status must be STORED, IN_FIELD or NONE');
  let mandis = raw.mandis === undefined ? cfg.MANDIS : raw.mandis;
  if (typeof mandis === 'string') mandis = mandis.split(',');
  mandis = (Array.isArray(mandis) ? mandis : []).map((m) => clean(m, 40)).filter(Boolean).slice(0, 10);
  const lat = raw.lat === undefined || raw.lat === '' ? cfg.LAT : number(raw.lat, 6, 38);
  const lon = raw.lon === undefined || raw.lon === '' ? cfg.LON : number(raw.lon, 68, 98);
  return {
    state: clean(raw.state || cfg.STATE, 40),
    mandis,
    lat,
    lon,
    farmer: {
      farmer_id: 'WEB',
      name: clean(raw.name, 40) || 'किसान',
      phone_e164: '',
      village: clean(raw.village, 40),
      land_acres: number(raw.land_acres, 0, 1000),
      variety: clean(raw.variety, 40),
      irrigation_type: clean(raw.irrigation_type, 20),
      soil_type: clean(raw.soil_type, 30),
      nursery_sowing_date: date(raw.nursery_sowing_date),
      transplant_date: date(raw.transplant_date),
      crop_status: status,
      crop_stage_override: '',
      stored_qty_tonnes: status === 'STORED' ? number(raw.stored_qty_tonnes, 0, 10000) || 0 : 0,
      storage_type: clean(raw.storage_type, 30) || 'ventilated_chawl',
      storage_start_date: date(raw.storage_start_date),
      target_sell_price_rs_qtl: number(raw.target_sell_price_rs_qtl, 0, 20000),
      min_acceptable_price_rs_qtl: number(raw.min_acceptable_price_rs_qtl, 0, 20000),
      last_advisory_date: '',
      last_action: '',
      recent_advisories: '',
      opt_in: 'Y',
      active: 'Y',
    },
  };
}

function promptInput(req) {
  const text = req.contents ? req.contents[0].parts[0].text : req.messages[0].content;
  return JSON.parse(text.replace(/^<advisory_input>\n|\n<\/advisory_input>$/g, ''));
}

/** Defaults for the form. */
function defaults(env = process.env) {
  const cfg = loadConfig(env);
  return { state: cfg.STATE, mandis: cfg.MANDIS, lat: cfg.LAT, lon: cfg.LON };
}

async function getAdvice(raw, o = {}) {
  const env = o.env || process.env;
  const base = loadConfig(env);
  const input = parseInput(raw, base);
  const cfg = { ...base, STATE: input.state, MANDIS: input.mandis, LAT: input.lat, LON: input.lon, SEND_MODE: 'LOG_ONLY' };
  const svc = (o.deps && o.deps.svc) || services(env);
  const now = (o.deps && o.deps.now) || Date.now;

  const [agm, wx] = await Promise.all([
    cached(`agm|${cfg.STATE}`, () => svc.agmarknet(cfg), now()),
    cached(`wx|${(+cfg.LAT).toFixed(2)}|${(+cfg.LON).toFixed(2)}`, () => svc.weather(cfg), now()),
  ]);
  const nodes = { Config: [cfg], 'Read Farmers': [input.farmer], 'Agmarknet Prices': [agm], 'Weather Forecast': [wx], 'Read Price History': [] };
  let [c] = runCode(NODES['daily/build-farmer-context'], nodes);
  let notes = [];
  // Chosen mandis have not reported today: use every mandi in the state.
  if (!promptInput(c.ai_request).market.best_mandi && input.mandis.length && (agm.records || []).length) {
    nodes.Config = [{ ...cfg, MANDIS: [] }];
    [c] = runCode(NODES['daily/build-farmer-context'], nodes);
    notes.push(`Your mandis (${input.mandis.join(', ')}) have no price today, so all ${cfg.STATE} mandis are shown.`);
  }
  const ctx = promptInput(c.ai_request);
  const res = await svc.ai(cfg, c.ai_request);
  const [d] = runCode(NODES['daily/parse-validate'], { ...nodes, 'Build Farmer Context': [c] }, { input: [res], mode: 'runOnceForEachItem' });

  if (agm.error) notes.push(`Mandi prices unavailable: ${agm.error.message}`);
  if (wx.error) notes.push(`Weather unavailable: ${wx.error.message}`);
  return {
    date: ctx.today,
    advice: {
      action: d.action,
      priority: d.priority,
      suggested_sell_qty_tonnes: d.suggested_sell_qty_tonnes,
      message_hi: d.whatsapp_hi,
      reasoning_en: d.reasoning_en,
      bulk_sale_possible: !!d.aggregation_trigger,
      needs_review: !!d.needs_review,
      error: d.error || '',
      model: d.model || '',
    },
    crop: { status: ctx.farmer.crop_status, stage: ctx.farmer.crop_stage, days_after_transplant: ctx.farmer.days_after_transplant, months_in_storage: ctx.farmer.months_in_storage },
    market: ctx.market,
    weather: ctx.weather_5day,
    data_gaps: [...new Set([...(ctx.known_data_gaps || []), ...(Array.isArray(d.data_gaps) ? d.data_gaps : [])])],
    notes,
  };
}

module.exports = { getAdvice, parseInput, defaults, _clearCache: () => cache.clear() };
