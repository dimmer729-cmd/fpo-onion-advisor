// eNAM (Electronic National Agriculture Market, enam.gov.in): onion trades
// of the last days in the farmer's state, from eNAM's trade-data dashboard
// service. eNAM publishes no official API, so this is off unless
// ENAM_ENABLED=1, and the app works without it (Agmarknet stays the main
// source). ENAM_BASE_URL can point to another address if eNAM gives one.
'use strict';

const { request } = require('./http');
const { findState, norm } = require('./states');

const UA = 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Mobile Safari/537.36';
const DAYS = 3;
const IST = 5.5 * 3600e3;
const cache = new Map();

const enabled = (env) => ['1', 'true', 'yes', 'on'].includes(String(env.ENAM_ENABLED || '').toLowerCase());
const iso = (t) => new Date(t + IST).toISOString().slice(0, 10);
const n = (v) => { const x = Number(String(v ?? '').replace(/,/g, '')); return Number.isFinite(x) ? x : 0; };

/** Price per quintal from eNAM's unit (Qui / Quintal, Kg, Ton / MT). */
function perQuintal(price, unit) {
  const u = String(unit || '').toLowerCase();
  if (/^kg|kilo/.test(u)) return price * 100;
  if (/^(ton|mt|tonne)/.test(u)) return price / 10;
  return price;
}

/** One eNAM trade row → { apmc, state, date, min, modal, max, arrivals_qtl, traded_qtl }. */
function normalize(r) {
  const unit = r.Commodity_Uom || r.commodity_uom || 'Qui';
  const qty = (v) => (/^kg/i.test(unit) ? n(v) / 100 : /^(ton|mt)/i.test(unit) ? n(v) * 10 : n(v));
  return {
    apmc: String(r.apmc || r.apmc_name || '').trim(),
    state: String(r.state || '').trim(),
    date: String(r.created_at || r.date || '').slice(0, 10),
    min: Math.round(perQuintal(n(r.min_price), unit)),
    modal: Math.round(perQuintal(n(r.modal_price), unit)),
    max: Math.round(perQuintal(n(r.max_price), unit)),
    arrivals_qtl: Math.round(qty(r.commodity_arrivals)),
    traded_qtl: Math.round(qty(r.commodity_traded)),
  };
}

/** Names a mandi can go by: "Junnar(Narayangaon)" → junnar, narayangaon; "APMC Lasalgaon" → lasalgaon. */
function keys(name) {
  const s = String(name || '').toLowerCase();
  const inner = (s.match(/\(([^)]*)\)/) || [])[1] || '';
  const outer = s.replace(/\([^)]*\)/g, ' ');
  const strip = (x) => norm(x.replace(/\b(apmc|a\.p\.m\.c\.?|market|yard|mandi|krushi utpanna bazar samiti|sub yard|f&v|fruit|veg\.?|vegetable)\b/g, ' '));
  return [strip(outer), strip(inner)].filter((k) => k.length > 2);
}

function enam(env = process.env, fetchImpl = globalThis.fetch) {
  const base = String(env.ENAM_BASE_URL || 'https://enam.gov.in/').replace(/\/?$/, '/');

  async function session() {
    const r = await fetchImpl(`${base}dashboard/trade-data`, { headers: { 'user-agent': UA } });
    const cookies = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [r.headers.get('set-cookie')].filter(Boolean);
    return cookies.map((c) => c.split(';')[0]).join('; ');
  }

  /** Onion trades in the state over the last DAYS days, latest per APMC. */
  async function trades(stateName, nowMs = Date.now()) {
    if (!enabled(env)) return null;
    const st = findState(stateName);
    const state = (st ? st.name : stateName).toUpperCase();
    const key = `${state}|${iso(nowMs)}`;
    const hit = cache.get(key);
    if (hit && hit.until > nowMs) return hit.value;
    const cookie = await session().catch(() => '');
    const body = new URLSearchParams({ language: 'en', stateName: state, apmcName: '-- Select APMCs --', commodityName: 'ONION', fromDate: iso(nowMs - DAYS * 86400e3), toDate: iso(nowMs) }).toString();
    const r = await request(`${base}Ajax_ctrl/trade_data_list`, {
      method: 'POST',
      body,
      timeout: 20000,
      tries: 1,
      headers: {
        'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
        'x-requested-with': 'XMLHttpRequest',
        accept: 'application/json, text/javascript, */*; q=0.01',
        referer: `${base}dashboard/trade-data`,
        origin: base.replace(/\/$/, ''),
        'user-agent': UA,
        ...(cookie ? { cookie } : {}),
      },
    }, fetchImpl);
    if (!r.ok || !r.json || !Array.isArray(r.json.data)) throw new Error(`eNAM: HTTP ${r.status}${r.json && r.json.raw ? ' (not JSON)' : ''}`);
    const latest = new Map();
    for (const row of r.json.data.map(normalize)) {
      if (!row.apmc || row.modal <= 0) continue;
      const k = row.apmc.toLowerCase();
      if (!latest.has(k) || latest.get(k).date < row.date) latest.set(k, row);
    }
    const value = [...latest.values()];
    cache.set(key, { value, until: nowMs + 15 * 60e3 });
    return value;
  }

  return { trades };
}

/** Adds eNAM prices to Agmarknet mandis with the same name; returns how many matched. */
function attach(mandis, rows) {
  if (!rows || !rows.length) return 0;
  const index = new Map();
  for (const r of rows) for (const k of keys(r.apmc)) if (!index.has(k)) index.set(k, r);
  let matched = 0;
  for (const m of mandis) {
    const hit = keys(m.market).map((k) => index.get(k)).find(Boolean);
    if (hit) { m.enam = { modal: hit.modal, min: hit.min, max: hit.max, date: hit.date, arrivals_qtl: hit.arrivals_qtl, traded_qtl: hit.traded_qtl, apmc: hit.apmc }; matched += 1; }
  }
  return matched;
}

module.exports = { enam, attach, normalize, keys, enabled, perQuintal, _clear: () => cache.clear() };
