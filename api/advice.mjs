// /api/advice: the web app's only endpoint.
// GET  → form defaults (state, mandis, location).
// POST → { crop_status, stored_qty_tonnes, ... } → live prices + weather + AI advice.
// Nothing is stored or sent anywhere. If APP_PASSWORD is set, requests must
// send it in the x-app-password header (keeps strangers off your AI quota).
import advice from '../server/advice.js';
import web from '../server/vercel.js';
import crypto from 'node:crypto';

function passwordOk(request) {
  const want = process.env.APP_PASSWORD;
  if (!want) return true;
  const got = Buffer.from(String(request.headers.get('x-app-password') || ''));
  const w = Buffer.from(want);
  return got.length === w.length && crypto.timingSafeEqual(got, w);
}

export default {
  async fetch(request) {
    if (request.method === 'GET') return web.json({ ...advice.defaults(), password_required: !!process.env.APP_PASSWORD });
    if (request.method !== 'POST') return web.json({ error: 'method not allowed' }, 405);
    if (!passwordOk(request)) return web.json({ error: 'wrong password' }, 401);
    let body;
    try { body = await request.json(); } catch (e) { return web.json({ error: 'send JSON' }, 400); }
    try {
      return web.json(await advice.getAdvice(body));
    } catch (e) {
      const bad = /range|must be|invalid/i.test(e.message);
      if (!bad) console.error('advice failed', e);
      return web.json({ error: e.message }, bad ? 400 : 500);
    }
  },
};
