// Onion prices of every mandi in a state: today's list (Agmarknet "current
// daily price") plus the last days from the variety-wise dataset, merged
// into the latest price per mandi with a 7-day change.
'use strict';

const { request } = require('./http');
const { findState } = require('./states');

const TODAY_RESOURCE = '9ef84268-d588-465a-a308-a864a43d0070';
const DAILY_RESOURCE = '35985678-0d79-46b4-9ed6-6f13308a1d24';
const DAYS_BACK = 7;
const IST = 5.5 * 3600e3;

const isoIST = (t) => new Date(t + IST).toISOString().slice(0, 10);
const dmy = (iso) => iso.split('-').reverse().join('/');
const fromDmy = (s) => { const m = String(s || '').match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/); return m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : ''; };
const dayDiff = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / 86400e3);
const cleanName = (s) => String(s || '').replace(/\s+/g, ' ').trim();

/** One record in either dataset's spelling → { market, district, state, date, min, max, modal, variety }. */
function normalize(r) {
  const g = (k) => r[k] ?? r[k.toLowerCase()] ?? r[k.charAt(0).toUpperCase() + k.slice(1)];
  return {
    market: cleanName(g('Market')),
    district: cleanName(g('District')),
    state: cleanName(g('State')),
    variety: cleanName(g('Variety')),
    date: fromDmy(g('Arrival_Date')),
    min: Number(g('Min_Price')) || 0,
    max: Number(g('Max_Price')) || 0,
    modal: Number(g('Modal_Price')) || 0,
  };
}

/** Drops typing mistakes such as Rs 10/quintal next to Rs 2,000. */
function withoutOutliers(rows) {
  const v = rows.map((r) => r.modal).filter((x) => x > 0).sort((a, b) => a - b);
  if (!v.length) return [];
  const median = (v[(v.length - 1) >> 1] + v[v.length >> 1]) / 2;
  const lo = Math.max(100, v.length >= 3 ? median / 5 : 0);
  const hi = v.length >= 3 ? median * 5 : Infinity;
  return rows.filter((r) => r.modal >= lo && r.modal <= hi && r.date && r.market);
}

/**
 * Latest price per mandi.
 * @returns {{ mandis: Array, trend: Array<{date, avg_modal, mandis}> }}
 */
function merge(rows, today) {
  const clean = withoutOutliers(rows);
  const byMarket = new Map();
  for (const r of clean) {
    const k = r.market.toLowerCase();
    if (!byMarket.has(k)) byMarket.set(k, []);
    byMarket.get(k).push(r);
  }
  const mandis = [];
  for (const list of byMarket.values()) {
    const days = [...new Set(list.map((r) => r.date))].sort();
    const latest = days[days.length - 1];
    const on = (d) => list.filter((r) => r.date === d);
    const avg = (rs) => Math.round(rs.reduce((s, r) => s + r.modal, 0) / rs.length);
    const last = on(latest);
    const first = days[0];
    const modal = avg(last);
    const firstModal = avg(on(first));
    mandis.push({
      market: last[0].market,
      district: last[0].district,
      state: last[0].state,
      modal,
      min: Math.min(...last.map((r) => r.min || r.modal)),
      max: Math.max(...last.map((r) => r.max || r.modal)),
      varieties: [...new Set(last.map((r) => r.variety).filter(Boolean))].slice(0, 4),
      price_date: latest,
      days_old: Math.max(0, dayDiff(today, latest)),
      change_7d_pct: first !== latest && firstModal ? Math.round(((modal - firstModal) / firstModal) * 1000) / 10 : null,
      history: days.map((d) => ({ date: d, modal: avg(on(d)) })),
    });
  }
  const dates = [...new Set(clean.map((r) => r.date))].sort();
  const trend = dates.map((d) => {
    const rs = clean.filter((r) => r.date === d);
    return { date: d, avg_modal: Math.round(rs.reduce((s, r) => s + r.modal, 0) / rs.length), mandis: new Set(rs.map((r) => r.market)).size };
  });
  return { mandis, trend };
}

const cache = new Map();
function market(env = process.env, fetchImpl = globalThis.fetch) {
  async function fetchRows(resource, filters, ttlMs, nowMs) {
    const key = `${resource}|${JSON.stringify(filters)}`;
    const hit = cache.get(key);
    if (hit && hit.until > nowMs) return hit.rows;
    const q = new URLSearchParams({ 'api-key': env.DATAGOV_API_KEY, format: 'json', limit: '1000', ...filters });
    const r = await request(`https://api.data.gov.in/resource/${resource}?${q}`, { timeout: 25000, tries: 2, wait: 2000 }, fetchImpl);
    if (!r.ok || !Array.isArray(r.json.records)) {
      const msg = (r.json && (r.json.message || (r.json.error && r.json.error.message))) || `HTTP ${r.status}`;
      throw new Error(`Agmarknet: ${msg}`);
    }
    const rows = r.json.records.map(normalize);
    cache.set(key, { rows, until: nowMs + ttlMs });
    return rows;
  }

  /** All onion prices of a state for today and the last daysBack days. */
  async function prices(stateName, nowMs = Date.now(), daysBack = DAYS_BACK) {
    if (!env.DATAGOV_API_KEY) throw new Error('DATAGOV_API_KEY is not set');
    const st = findState(stateName);
    const names = st ? st.agmark : [stateName];
    const today = isoIST(nowMs);
    const jobs = [];
    const errors = [];
    for (const name of names) {
      jobs.push(fetchRows(TODAY_RESOURCE, { 'filters[state.keyword]': name, 'filters[commodity]': 'Onion' }, 10 * 60e3, nowMs));
      for (let d = 0; d <= daysBack; d++) {
        const day = isoIST(nowMs - d * 86400e3);
        // Older days do not change: keep them longer.
        jobs.push(fetchRows(DAILY_RESOURCE, { 'filters[State]': name, 'filters[Commodity]': 'Onion', 'filters[Arrival_Date]': dmy(day) }, d === 0 ? 10 * 60e3 : 3 * 3600e3, nowMs));
      }
    }
    const settled = await Promise.allSettled(jobs);
    const rows = [];
    for (const s of settled) {
      if (s.status === 'fulfilled') rows.push(...s.value);
      else errors.push(s.reason.message);
    }
    if (!rows.length && errors.length) throw new Error(errors[0]);
    // The same report can be in both datasets: keep one.
    const seen = new Set();
    const unique = rows.filter((r) => {
      const k = [r.market.toLowerCase(), r.date, r.variety.toLowerCase(), r.modal, r.min, r.max].join('|');
      return seen.has(k) ? false : seen.add(k);
    });
    return { today, ...merge(unique, today), partial: errors.length > 0 };
  }

  return { prices };
}

module.exports = { market, merge, normalize, withoutOutliers, _clear: () => cache.clear() };
