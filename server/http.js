// Small fetch wrapper: timeout, JSON in/out, retries on network errors and on
// chosen status codes (429 / 5xx). Never throws for an HTTP error status:
// callers get { ok, status, json } and decide, like n8n's "never error" option.
'use strict';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * @param {string} url
 * @param {object} o  { method, headers, body (object → JSON), timeout, tries, wait, retryOn(status) }
 * @param {Function} [fetchImpl]  injectable for tests
 */
async function request(url, o = {}, fetchImpl = globalThis.fetch) {
  const tries = Math.max(1, o.tries || 1);
  const retryOn = o.retryOn || ((s) => s === 429 || s >= 500);
  let last;
  for (let attempt = 1; attempt <= tries; attempt++) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), o.timeout || 30000);
    try {
      const headers = { ...(o.headers || {}) };
      let body;
      if (o.body !== undefined) {
        body = typeof o.body === 'string' ? o.body : JSON.stringify(o.body);
        if (!Object.keys(headers).some((h) => h.toLowerCase() === 'content-type')) headers['content-type'] = 'application/json';
      }
      const res = await fetchImpl(url, { method: o.method || 'GET', headers, body, signal: ctrl.signal });
      const text = await res.text();
      let json;
      try { json = text ? JSON.parse(text) : {}; } catch (e) { json = { raw: text.slice(0, 500) }; }
      last = { ok: res.ok, status: res.status, json };
      if (res.ok || attempt === tries || !retryOn(res.status)) return last;
    } catch (e) {
      last = { ok: false, status: 0, json: { error: { message: e.name === 'AbortError' ? 'timeout' : String(e.message || e) } } };
      if (attempt === tries) return last;
    } finally {
      clearTimeout(timer);
    }
    await sleep((o.wait || 5000) * attempt);
  }
  return last;
}

/** n8n-style error body for a failed call, so the Code nodes see what they see in n8n. */
function asErrorBody(r) {
  if (r.ok) return r.json;
  if (r.json && r.json.error) return r.json;
  return { error: { code: r.status, message: `HTTP ${r.status}`, body: r.json } };
}

module.exports = { request, asErrorBody, sleep };
