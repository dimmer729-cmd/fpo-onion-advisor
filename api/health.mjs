// GET /api/health: is everything configured? Lists missing settings and keys
// by name (never values). Open it in a browser after deploying.
import config from '../server/config.js';
import web from '../server/vercel.js';

export default {
  async fetch() {
    const problems = config.configProblems();
    let s = {};
    try { s = config.loadSettings().settings; } catch (e) { /* reported in problems */ }
    return web.json({
      ok: problems.length === 0,
      problems,
      send_mode: s.SEND_MODE,
      ai: s.AI_PROVIDER === 'claude' ? `claude (${s.CLAUDE_MODEL})` : `gemini (${s.GEMINI_MODEL})`,
      weather: s.WEATHER_PROVIDER,
      signature_check: process.env.WA_APP_SECRET ? 'on' : 'off (set WA_APP_SECRET)',
      webhook_url: '/api/whatsapp',
    }, problems.length ? 503 : 200);
  },
};
