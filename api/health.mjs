// GET /api/health: is the web app configured? Lists missing keys by name
// (never values). The WhatsApp features are optional and reported separately.
import config from '../server/config.js';
import web from '../server/vercel.js';
import imd from '../server/imd.js';
import enam from '../server/enam.js';

export default {
  async fetch() {
    const problems = config.webappProblems();
    let s = {};
    try { s = config.loadSettings().settings; } catch (e) { /* reported in problems */ }
    const wa = config.configProblems();
    return web.json({
      ok: problems.length === 0,
      problems,
      ai: s.AI_PROVIDER === 'claude' ? `claude (${s.CLAUDE_MODEL})` : `gemini (${s.GEMINI_MODEL})`,
      weather: s.WEATHER_PROVIDER,
      prices: enam.enabled(process.env) ? 'Agmarknet (APMC) + eNAM' : 'Agmarknet (APMC); eNAM off (set ENAM_ENABLED=1)',
      imd: imd.configured(process.env) ? 'configured' : 'not set up (needs IMD_API_KEY and IMD_TOKEN)',
      password_protected: !!process.env.APP_PASSWORD,
      whatsapp_features: wa.length ? 'not set up (optional)' : 'configured',
    }, problems.length ? 503 : 200);
  },
};
