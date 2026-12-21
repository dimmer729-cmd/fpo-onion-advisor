// Google Sheets client for the Vercel functions, with no SDK: a service
// account signs a JWT (Node's crypto), gets an access token, and calls the
// Sheets REST API. Mirrors the n8n Google Sheets node as the workflows use it:
//   read(tab)                       → rows as objects (+ row_number), header = row 1
//   append(tab, rows)               → new rows; keys that aren't columns are ignored
//   update(tab, rows, key)          → writes only the given columns of the row whose `key` matches
//   appendOrUpdate(tab, rows, key)  → update when the key exists, else append
// Values are written RAW (no formula or date parsing), as in the workflows.
//
// Setup: create a service account in Google Cloud, enable the Google Sheets
// API, create a JSON key, and share the spreadsheet with the service account's
// e-mail as Editor. Put the JSON key in GOOGLE_SERVICE_ACCOUNT_JSON.
'use strict';

const crypto = require('crypto');
const { request } = require('./http');

const SCOPE = 'https://www.googleapis.com/auth/spreadsheets';
const API = 'https://sheets.googleapis.com/v4/spreadsheets';

function serviceAccount(env) {
  if (env.GOOGLE_SERVICE_ACCOUNT_JSON) {
    let sa;
    try { sa = JSON.parse(env.GOOGLE_SERVICE_ACCOUNT_JSON); } catch (e) { throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON is not valid JSON'); }
    return { email: sa.client_email, key: sa.private_key, tokenUri: sa.token_uri || 'https://oauth2.googleapis.com/token' };
  }
  if (env.GOOGLE_SERVICE_ACCOUNT_EMAIL && env.GOOGLE_PRIVATE_KEY) {
    return { email: env.GOOGLE_SERVICE_ACCOUNT_EMAIL, key: env.GOOGLE_PRIVATE_KEY, tokenUri: 'https://oauth2.googleapis.com/token' };
  }
  throw new Error('Google service account not configured (GOOGLE_SERVICE_ACCOUNT_JSON)');
}

const b64url = (b) => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

function signJwt(sa, now = Date.now()) {
  const iat = Math.floor(now / 1000);
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claims = b64url(JSON.stringify({ iss: sa.email, scope: SCOPE, aud: sa.tokenUri, iat, exp: iat + 3600 }));
  const key = String(sa.key).replace(/\\n/g, '\n');
  const sig = crypto.createSign('RSA-SHA256').update(`${head}.${claims}`).sign(key);
  return `${head}.${claims}.${b64url(sig)}`;
}

let tokenCache = { token: '', exp: 0, email: '' };

async function accessToken(env, fetchImpl) {
  const sa = serviceAccount(env);
  if (tokenCache.token && tokenCache.email === sa.email && tokenCache.exp > Date.now() + 60000) return tokenCache.token;
  const body = new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: signJwt(sa) }).toString();
  const r = await request(sa.tokenUri, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, tries: 3, wait: 2000 }, fetchImpl);
  if (!r.ok || !r.json.access_token) throw new Error(`Google sign-in failed (${r.status}): ${JSON.stringify(r.json).slice(0, 200)}`);
  tokenCache = { token: r.json.access_token, exp: Date.now() + (r.json.expires_in || 3600) * 1000, email: sa.email };
  return tokenCache.token;
}

function colLetter(i) { // 0 → A
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}
const quote = (tab) => `'${String(tab).replace(/'/g, "''")}'`;
function cell(v) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'object') return JSON.stringify(v);
  return v;
}

function createSheets(env, spreadsheetId, fetchImpl = globalThis.fetch) {
  if (!spreadsheetId || /PASTE_/.test(spreadsheetId)) throw new Error('GOOGLE_SHEET_ID is not set');
  const base = `${API}/${encodeURIComponent(spreadsheetId)}`;

  async function call(path, o = {}) {
    const token = await accessToken(env, fetchImpl);
    const r = await request(`${base}${path}`, { ...o, headers: { authorization: `Bearer ${token}`, ...(o.headers || {}) }, tries: 3, wait: 2000 }, fetchImpl);
    if (!r.ok) throw new Error(`Sheets ${o.method || 'GET'} ${path.split('?')[0]} failed (${r.status}): ${JSON.stringify(r.json).slice(0, 300)}`);
    return r.json;
  }

  async function table(tab) {
    const j = await call(`/values/${encodeURIComponent(quote(tab))}?valueRenderOption=FORMATTED_VALUE&dateTimeRenderOption=FORMATTED_STRING`);
    const values = j.values || [];
    const header = (values[0] || []).map((h) => String(h).trim());
    const rows = [];
    for (let i = 1; i < values.length; i++) {
      const r = values[i] || [];
      if (!r.some((v) => v !== '' && v !== null && v !== undefined)) continue;
      const o = { row_number: i + 1 };
      header.forEach((h, c) => { if (h) o[h] = r[c] === undefined ? '' : r[c]; });
      rows.push(o);
    }
    return { header, rows };
  }

  async function read(tab) {
    return (await table(tab)).rows;
  }

  async function append(tab, rows) {
    if (!rows.length) return 0;
    const { header } = await table(tab);
    if (!header.length) throw new Error(`tab ${tab} has no header row`);
    const values = rows.map((r) => header.map((h) => (h in r ? cell(r[h]) : '')));
    await call(`/values/${encodeURIComponent(`${quote(tab)}!A1`)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, { method: 'POST', body: { values } });
    return rows.length;
  }

  async function upsert(tab, rows, key, appendMissing) {
    if (!rows.length) return { updated: 0, appended: 0 };
    const { header, rows: existing } = await table(tab);
    const keyCol = header.indexOf(key);
    if (keyCol < 0) throw new Error(`tab ${tab} has no column ${key}`);
    const data = [];
    const missing = [];
    let updated = 0;
    for (const r of rows) {
      const want = String(r[key] ?? '');
      const hit = want && existing.find((e) => String(e[key]) === want);
      if (!hit) { if (appendMissing) missing.push(r); continue; }
      updated += 1;
      for (const [k, v] of Object.entries(r)) {
        const c = header.indexOf(k);
        if (c < 0 || k === key) continue;
        data.push({ range: `${quote(tab)}!${colLetter(c)}${hit.row_number}`, values: [[cell(v)]] });
      }
    }
    if (data.length) await call('/values:batchUpdate', { method: 'POST', body: { valueInputOption: 'RAW', data } });
    if (missing.length) await append(tab, missing);
    return { updated, appended: missing.length };
  }

  return {
    read,
    append,
    update: (tab, rows, key) => upsert(tab, rows, key, false),
    appendOrUpdate: (tab, rows, key) => upsert(tab, rows, key, true),
  };
}

module.exports = { createSheets, signJwt, colLetter, _resetToken: () => { tokenCache = { token: '', exp: 0, email: '' }; } };
