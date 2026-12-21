// /api/place?pin=422303 → { found, state, district, mandal, villages } from India Post.
import geoMod from '../server/geo.js';
import web from '../server/vercel.js';

const g = geoMod.geo();

export default {
  async fetch(request) {
    const pin = new URL(request.url).searchParams.get('pin') || '';
    if (!/^[1-9]\d{5}$/.test(pin)) return web.json({ error: 'pin must be 6 digits' }, 400);
    const r = await g.pin(pin);
    if (!r) return web.json({ error: 'PIN lookup is not available right now' }, 502);
    return web.json(r);
  },
};
