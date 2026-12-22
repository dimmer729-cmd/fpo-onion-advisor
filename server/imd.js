// India Meteorological Department (api.imd.gov.in): district warnings, the
// 5-day district rainfall forecast and the 7-day forecast of the nearest IMD
// city station. Needs a free IMD API account: IMD_API_KEY (sent as
// x-api-key) and IMD_TOKEN (sent as Authorization: Bearer). Without them the
// app uses Open-Meteo alone.
'use strict';

const { request } = require('./http');
const { sameDistrict, distanceKm } = require('./geo');
const { findState } = require('./states');

const BASE = 'https://api.imd.gov.in/api/v1/';
const STATION_KM = 60; // a city station further away than this is not "your" forecast

// IMD warning codes (District-wise Warnings API)
const WARNINGS = {
  2: 'HEAVY_RAIN', 3: 'HEAVY_SNOW', 4: 'THUNDERSTORM', 5: 'HAILSTORM', 6: 'DUST_STORM', 7: 'DUST_WINDS',
  8: 'STRONG_WINDS', 9: 'HEAT_WAVE', 10: 'HOT_DAY', 11: 'WARM_NIGHT', 12: 'COLD_WAVE', 13: 'COLD_DAY',
  14: 'GROUND_FROST', 15: 'FOG', 16: 'VERY_HEAVY_RAIN', 17: 'EXTREMELY_HEAVY_RAIN',
};
const COLORS = { 1: 'RED', 2: 'ORANGE', 3: 'YELLOW', 4: 'GREEN' };

const cache = new Map();
const configured = (env) => !!(env.IMD_API_KEY && env.IMD_TOKEN);
const rows = (json) => (Array.isArray(json) ? json : Array.isArray(json && json.data) ? json.data : []);
const num = (v) => (v === '' || v === null || v === undefined || Number.isNaN(Number(v)) ? null : Number(v));
const pick = (r, ...keys) => { for (const k of keys) if (r[k] !== undefined && r[k] !== '') return r[k]; return undefined; };

function imd(env = process.env, fetchImpl = globalThis.fetch) {
  async function get(path, ttlMs, nowMs) {
    const hit = cache.get(path);
    if (hit && hit.until > nowMs) return hit.value;
    const r = await request(BASE + path, { timeout: 20000, tries: 2, wait: 2000, headers: { 'x-api-key': env.IMD_API_KEY, authorization: `Bearer ${env.IMD_TOKEN}` } }, fetchImpl);
    if (!r.ok) throw new Error(`IMD ${path}: ${(r.json && (r.json.error || r.json.message)) || `HTTP ${r.status}`}`);
    const value = rows(r.json);
    cache.set(path, { value, until: nowMs + ttlMs });
    return value;
  }

  /** Warnings for the next 5 days in the farmer's district. */
  async function warnings(district, nowMs) {
    const all = await get('districtwarning', 60 * 60e3, nowMs);
    const r = all.find((x) => sameDistrict(x.District || x.district, district));
    if (!r) return null;
    const days = [1, 2, 3, 4, 5].map((d) => {
      const codes = String(pick(r, `Day_${d}`, `day_${d}`) ?? '').split(',').map((c) => Number(c.trim())).filter((c) => WARNINGS[c]);
      return { day: d, warnings: codes.map((c) => WARNINGS[c]), color: COLORS[num(pick(r, `Day${d}_Color`, `day${d}_color`))] || 'GREEN' };
    });
    return { district: r.District || r.district, issued: r.Date || r.date || '', days };
  }

  /** 5-day rainfall forecast (how widespread) for the district. */
  async function rainfall(district, state, nowMs) {
    const all = await get('state_district_rainfall_forecast', 3 * 3600e3, nowMs);
    const st = findState(state);
    const r = all.find((x) => sameDistrict(x.District, district) && (!st || !x.State || (findState(x.State) || {}).name === st.name))
      || all.find((x) => sameDistrict(x.District, district));
    if (!r) return null;
    return {
      date: r.date_obs || '',
      days: [1, 2, 3, 4, 5].map((d) => ({ day: d, distribution: r[`day${d}_distribution`] || '', stations_pct: r[`day${d}_distribution_percentage`] || '' })),
    };
  }

  /** 7-day forecast of the nearest IMD city station (if one is close). */
  async function station(here, nowMs) {
    const all = await get('cityforecastloc', 3 * 3600e3, nowMs);
    let best = null;
    for (const r of all) {
      const lat = num(r.Latitude); const lon = num(r.Longitude);
      if (lat === null || lon === null) continue;
      const km = distanceKm(here, { lat, lon });
      if (!best || km < best.km) best = { r, km };
    }
    if (!best || best.km > STATION_KM) return null;
    const r = best.r;
    const day = (max, min, text) => ({ tmax_c: num(r[max]), tmin_c: num(r[min]), forecast: String(r[text] || '').trim() });
    return {
      station: String(r.Station_Name || '').trim(),
      distance_km: Math.round(best.km),
      date: r.Date || '',
      past_24h_rain_mm: num(r.Past_24_hrs_Rainfall),
      days: [day('Todays_Forecast_Max_Temp', 'Todays_Forecast_Min_temp', 'Todays_Forecast'),
        ...[2, 3, 4, 5, 6, 7].map((d) => day(`Day_${d}_Max_Temp`, `Day_${d}_Min_temp`, `Day_${d}_Forecast`))],
    };
  }

  /** Everything IMD has for the farmer; parts that fail are left out. */
  async function forPlace(place, here, nowMs = Date.now()) {
    if (!configured(env)) return null;
    const [w, rf, st] = await Promise.allSettled([
      place.district ? warnings(place.district, nowMs) : null,
      place.district ? rainfall(place.district, place.state, nowMs) : null,
      here ? station(here, nowMs) : null,
    ]);
    const val = (s) => (s.status === 'fulfilled' ? s.value : null);
    const errors = [w, rf, st].filter((s) => s.status === 'rejected').map((s) => s.reason.message);
    if (errors.length) console.warn('IMD:', errors.join('; '));
    const out = { warnings: val(w), rainfall: val(rf), station: val(st) };
    if (!out.warnings && !out.rainfall && !out.station) return errors.length ? { error: errors[0] } : null;
    return out;
  }

  return { forPlace, warnings, rainfall, station };
}

module.exports = { imd, configured, WARNINGS, _clear: () => cache.clear() };
