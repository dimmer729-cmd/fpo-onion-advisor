// The external calls, each matching its n8n HTTP node: Agmarknet prices,
// weather, the AI model and WhatsApp. Failures come back as n8n-style error
// bodies (never thrown), because the Code nodes already handle those.
'use strict';

const { request, asErrorBody } = require('./http');
const { OPEN_METEO_DAILY } = require('./generated');

function services(env = process.env, fetchImpl = globalThis.fetch) {
  const http = (url, o) => request(url, o, fetchImpl);

  async function agmarknet(cfg) {
    if (!env.DATAGOV_API_KEY) return { error: { message: 'DATAGOV_API_KEY is not set' } };
    const q = new URLSearchParams({ 'api-key': env.DATAGOV_API_KEY, format: 'json', limit: '1000' });
    q.set(cfg.AGMARKNET_STATE_FILTER, cfg.STATE);
    q.set(cfg.AGMARKNET_COMMODITY_FILTER, 'Onion');
    const r = await http(`https://api.data.gov.in/resource/${encodeURIComponent(cfg.AGMARKNET_RESOURCE_ID)}?${q}`, { timeout: 60000, tries: 3, wait: 5000 });
    return asErrorBody(r);
  }

  async function weather(cfg) {
    if (String(cfg.WEATHER_PROVIDER || 'openmeteo').toLowerCase() === 'openweather') {
      const q = new URLSearchParams({ lat: cfg.LAT, lon: cfg.LON, units: 'metric', appid: env.OPENWEATHER_API_KEY || '' });
      return asErrorBody(await http(`https://api.openweathermap.org/data/2.5/forecast?${q}`, { timeout: 30000, tries: 3, wait: 5000 }));
    }
    const q = new URLSearchParams({ latitude: cfg.LAT, longitude: cfg.LON, daily: OPEN_METEO_DAILY, timezone: 'Asia/Kolkata', forecast_days: '6', wind_speed_unit: 'ms' });
    return asErrorBody(await http(`https://api.open-meteo.com/v1/forecast?${q}`, { timeout: 30000, tries: 3, wait: 5000 }));
  }

  /** Posts a request built by buildAiRequest (helpers.js) to the configured provider. */
  async function ai(cfg, body, timeout = 60000) {
    const provider = String(cfg.AI_PROVIDER || 'gemini').toLowerCase();
    const o = { method: 'POST', body, timeout, tries: 3, wait: 5000 };
    if (provider === 'claude') {
      if (!env.ANTHROPIC_API_KEY) return { error: { message: 'ANTHROPIC_API_KEY is not set' } };
      o.headers = { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2026-10-21', 'anthropic-beta': 'server-side-fallback-2026-07-01' };
      return asErrorBody(await http('https://api.anthropic.com/v1/messages', o));
    }
    if (!env.GEMINI_API_KEY) return { error: { message: 'GEMINI_API_KEY is not set' } };
    o.headers = { 'x-goog-api-key': env.GEMINI_API_KEY };
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cfg.GEMINI_MODEL)}:generateContent`;
    return asErrorBody(await http(url, o));
  }

  async function whatsapp(cfg, payload) {
    if (!payload) return {};
    if (!env.WA_TOKEN) return { error: { message: 'WA_TOKEN is not set' } };
    const url = `https://graph.facebook.com/${cfg.GRAPH_API_VERSION}/${encodeURIComponent(cfg.WA_PHONE_NUMBER_ID)}/messages`;
    const r = await http(url, { method: 'POST', headers: { authorization: `Bearer ${env.WA_TOKEN}` }, body: payload, timeout: 30000, tries: 2, wait: 3000 });
    return asErrorBody(r);
  }

  return { agmarknet, weather, ai, whatsapp };
}

module.exports = { services };
