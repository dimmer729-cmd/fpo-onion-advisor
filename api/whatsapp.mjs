// /api/whatsapp: the WhatsApp Cloud API webhook (Meta App → WhatsApp →
// Configuration → Callback URL = https://<your-app>.vercel.app/api/whatsapp).
// GET  = Meta's verification handshake (WA_VERIFY_TOKEN).
// POST = messages and delivery receipts. Answers 200 at once, then works in the
//        background, so Meta does not retry while the AI is thinking.
import replies from '../server/replies.js';
import web from '../server/vercel.js';
import alerts from '../server/alerts.js';

export default {
  async fetch(request) {
    if (request.method === 'GET') {
      const q = Object.fromEntries(new URL(request.url).searchParams);
      const r = replies.verify(q);
      return new Response(r.body, { status: r.status, headers: { 'content-type': 'text/plain' } });
    }
    if (request.method !== 'POST') return new Response('method not allowed', { status: 405 });
    const raw = await request.text();
    if (!replies.signatureOk(raw, request.headers.get('x-hub-signature-256'))) return new Response('bad signature', { status: 401 });
    let body;
    try { body = JSON.parse(raw); } catch (e) { return new Response('bad json', { status: 400 }); }
    await web.background(
      replies.handleEvents(body)
        .then((s) => console.log('webhook', JSON.stringify(s)))
        .catch(async (e) => {
          console.error('webhook failed', e);
          await alerts.alertAdmin('Vercel · Farmer Replies', e);
        }),
    );
    return new Response('OK', { status: 200 });
  },
};
