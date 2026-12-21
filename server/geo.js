// Places: PIN code lookup, village/mandal/district → coordinates, and mandi
// locations. Free services, no keys: Open-Meteo geocoding and India Post's
// PIN directory (api.postalpincode.in). Results are kept in memory.
'use strict';

const { request } = require('./http');
const { findState, norm } = require('./states');

const memo = new Map();
async function remember(key, fn) {
  if (memo.has(key)) return memo.get(key);
  const p = fn().catch(() => null);
  memo.set(key, p);
  const v = await p;
  if (v === null) memo.delete(key); // retry failures next time
  return v;
}

// Old and new names of districts (Agmarknet, India Post and maps disagree).
const ALIASES = [
  ['ahmednagar', 'ahilyanagar', 'ahmadnagar'],
  ['aurangabad', 'chhatrapatisambhajinagar', 'chattrapatisambhajinagar', 'chatrapatisambhajinagar', 'sambhajinagar'],
  ['osmanabad', 'dharashiv'],
  ['amravati', 'amarawati', 'amaravati'],
  ['gurgaon', 'gurugram'], ['allahabad', 'prayagraj'], ['faizabad', 'ayodhya'],
  ['bangalore', 'bengaluru', 'bangalorerural', 'bengalururural', 'bangaloreurban', 'bengaluruurban'],
  ['mysore', 'mysuru'], ['belgaum', 'belagavi'], ['gulbarga', 'kalaburagi'], ['bellary', 'ballari'],
  ['shimoga', 'shivamogga'], ['tumkur', 'tumakuru'], ['bijapur', 'vijayapura'], ['chikmagalur', 'chikkamagaluru'],
  ['kurnool', 'kurnul'], ['nellore', 'spsrnellore', 'sripottisriramulunellore'], ['kadapa', 'cuddapah', 'ysrkadapa', 'ysr'],
  ['ananthapur', 'anantapur', 'anantapuramu'], ['nasik', 'nashik'], ['poona', 'pune'], ['bombay', 'mumbai'],
  ['baroda', 'vadodara'], ['calcutta', 'kolkata'], ['madras', 'chennai'], ['trichy', 'tiruchirappalli', 'tiruchirapalli'],
];
function districtKey(name) {
  const n = norm(String(name || '').replace(/\b(district|dist\.?|zilla|jilha)\b/gi, ''));
  const a = ALIASES.find((group) => group.includes(n));
  return a ? a[0] : n;
}
const skeleton = (s) => districtKey(s).replace(/sh/g, 's').replace(/w/g, 'v').replace(/[aeiouy]/g, '').replace(/(.)\1+/g, '$1');
function sameDistrict(a, b) {
  if (!a || !b) return false;
  const ka = districtKey(a); const kb = districtKey(b);
  return ka === kb || skeleton(a) === skeleton(b) || (ka.length > 4 && kb.length > 4 && (ka.startsWith(kb) || kb.startsWith(ka)));
}
const plain = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
const sameState = (a, b) => { const x = findState(a); const y = findState(b); return !!x && !!y && x.name === y.name; };

/** Great-circle distance in km. */
function distanceKm(a, b) {
  const r = (d) => (d * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lon - a.lon) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(h));
}

function geo(fetchImpl = globalThis.fetch) {
  /** Open-Meteo search; returns places in India. */
  async function search(name) {
    const q = String(name || '').trim();
    if (q.length < 2) return [];
    return (await remember(`s|${q.toLowerCase()}`, async () => {
      const u = `https://geocoding-api.open-meteo.com/v1/search?${new URLSearchParams({ name: q, count: '10', language: 'en', format: 'json', countryCode: 'IN' })}`;
      const r = await request(u, { timeout: 10000, tries: 2, wait: 1000 }, fetchImpl);
      if (!r.ok) throw new Error(`geocoding ${r.status}`);
      return (r.json.results || []).map((x) => ({ name: plain(x.name), lat: x.latitude, lon: x.longitude, state: x.admin1 || '', district: plain(x.admin2).replace(/\s+district$/i, ''), taluka: plain(x.admin3), population: x.population || 0, feature: x.feature_code || '' }));
    })) || [];
  }

  /** Best match for a name inside a state (and district, when given). */
  async function find(name, { state, district, maxKmFrom } = {}) {
    const all = (await search(name)).filter((p) => !state || sameState(p.state, state));
    const nameOk = (p) => norm(p.name) === norm(name) || skeleton(p.name) === skeleton(name) || norm(p.name).startsWith(norm(name)) || norm(name).startsWith(norm(p.name));
    const inDistrict = (p) => sameDistrict(p.district, district) || sameDistrict(p.name, district);
    const near = (p) => maxKmFrom && distanceKm(p, maxKmFrom) <= 60;
    const byPop = (a, b) => b.population - a.population;
    if (district) {
      return all.filter((p) => nameOk(p) && inDistrict(p)).sort(byPop)[0]
        || all.filter((p) => nameOk(p) && near(p)).sort(byPop)[0]
        || null;
    }
    return all.filter(nameOk).sort(byPop)[0] || null;
  }

  /** Centre of a district (its headquarters town), tried under its other names too. */
  async function districtCentre(district, state) {
    const key = districtKey(district);
    if (!key) return null;
    return remember(`d|${key}|${norm(state)}`, async () => {
      const names = [String(district).replace(/\b(district|dist\.?)\b/gi, '').trim(), ...(ALIASES.find((g) => g.includes(key)) || [])];
      for (const n of names) {
        const hits = (await search(n)).filter((p) => sameState(p.state, state));
        const p = hits.find((h) => sameDistrict(h.name, district) && (sameDistrict(h.district, district) || !h.district))
          || hits.find((h) => sameDistrict(h.district, district));
        if (p) return { lat: p.lat, lon: p.lon, district: p.district || p.name, state: p.state };
      }
      return null;
    });
  }

  /** India Post: PIN → state, district, block (mandal/taluka) and post offices (villages). */
  async function pin(code) {
    const c = String(code || '').replace(/\D/g, '');
    if (!/^[1-9]\d{5}$/.test(c)) return null;
    return remember(`p|${c}`, async () => {
      const r = await request(`https://api.postalpincode.in/pincode/${c}`, { timeout: 10000, tries: 2, wait: 1000 }, fetchImpl);
      const po = r.ok && Array.isArray(r.json) && r.json[0] && r.json[0].Status === 'Success' ? r.json[0].PostOffice || [] : [];
      if (!po.length) return { pin: c, found: false };
      const most = (k) => Object.entries(po.reduce((m, p) => ((m[p[k]] = (m[p[k]] || 0) + 1), m), {})).sort((a, b) => b[1] - a[1])[0][0];
      const st = findState(po[0].State);
      const block = most('Block');
      return {
        pin: c,
        found: true,
        state: st ? st.name : po[0].State,
        district: po[0].District,
        mandal: block && !/^na$/i.test(block) ? block : '',
        villages: [...new Set(po.map((p) => p.Name))].slice(0, 40),
      };
    });
  }

  /**
   * Where the farmer is. Tries GPS, then village, mandal, PIN area, district.
   * @returns {{lat, lon, precision, label}|null}
   */
  async function locate(p) {
    if (Number.isFinite(p.lat) && Number.isFinite(p.lon)) return { lat: p.lat, lon: p.lon, precision: 'gps', label: [p.village, p.mandal, p.district].filter(Boolean).join(', ') || 'GPS' };
    const centre = p.district ? await districtCentre(p.district, p.state) : null;
    for (const [name, precision] of [[p.village, 'village'], [p.mandal, 'mandal']]) {
      if (!name) continue;
      const hit = await find(name, { state: p.state, district: p.district, maxKmFrom: centre });
      if (hit) return { lat: hit.lat, lon: hit.lon, precision, label: [hit.name, hit.taluka || p.mandal, hit.district || p.district].filter(Boolean).join(', ') };
    }
    if (centre) return { lat: centre.lat, lon: centre.lon, precision: 'district', label: centre.district };
    return null;
  }

  /** Coordinates of a mandi: its town if found in its district, else the district centre. */
  async function mandi(m) {
    return remember(`m|${norm(m.market)}|${districtKey(m.district)}`, async () => {
      const centre = await districtCentre(m.district, m.state);
      for (const q of mandiQueries(m.market)) {
        const hit = await find(q, { state: m.state, district: m.district, maxKmFrom: centre });
        if (hit) return { lat: hit.lat, lon: hit.lon, approx: false, taluka: hit.taluka || '', place: hit.name };
      }
      return centre ? { lat: centre.lat, lon: centre.lon, approx: true, taluka: '', place: '' } : null;
    });
  }

  return { search, find, districtCentre, pin, locate, mandi };
}

/** Town names to look a mandi up by: "Junnar(Narayangaon)" → Narayangaon, Junnar. */
function mandiQueries(market) {
  const s = String(market || '').trim();
  const out = [];
  const paren = s.match(/\(([^)]*)\)/);
  const generic = /market|veg|fruit|yard|apmc|f&v|mandi|sub|main|onion|potato|grain|krushi|krishi|bazar|bazaar/i;
  if (paren && !generic.test(paren[1])) out.push(paren[1]);
  const outside = s.replace(/\([^)]*\)/g, ' ').replace(/\b(APMC|A\.P\.M\.C\.?|F&V|Mandi|Market|Yard|Krushi Utpanna Bazar Samiti|Sub Yard)\b/gi, ' ').replace(/[^A-Za-z .-]/g, ' ').replace(/\s+/g, ' ').trim();
  if (outside) out.push(outside);
  return [...new Set(out.map((x) => x.trim()).filter((x) => x.length > 2))];
}

module.exports = { geo, distanceKm, districtKey, sameDistrict, mandiQueries, _clear: () => memo.clear() };
