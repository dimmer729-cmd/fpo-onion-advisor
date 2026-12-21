// Bits shared by the Vercel function files in api/.
'use strict';

const crypto = require('crypto');

/** Keep work running after the response is sent (Vercel's waitUntil); else just await it. */
async function background(promise) {
  try {
    const mod = await import('@vercel/functions');
    if (mod && typeof mod.waitUntil === 'function') { mod.waitUntil(promise); return; }
  } catch (e) { /* not on Vercel or package missing */ }
  const ctx = globalThis[Symbol.for('@vercel/request-context')];
  const c = ctx && typeof ctx.get === 'function' ? ctx.get() : null;
  if (c && typeof c.waitUntil === 'function') { c.waitUntil(promise); return; }
  await promise;
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data, null, 2), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
}

/** Authorization: Bearer <CRON_SECRET> (Vercel Cron sends this when CRON_SECRET is set). */
function authorized(request, env = process.env) {
  if (!env.CRON_SECRET) return false;
  const got = Buffer.from(String(request.headers.get('authorization') || ''));
  const want = Buffer.from(`Bearer ${env.CRON_SECRET}`);
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

module.exports = { background, json, authorized };
