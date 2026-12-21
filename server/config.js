// Settings for the Vercel functions: the same values the n8n "Config" node
// holds, taken from environment variables (Vercel → Project → Settings →
// Environment Variables) on top of config/settings.example.json.
//
//   FPO_SETTINGS   optional JSON object with any settings, e.g. {"FPO_NAME":"...","MANDIS":["Lasalgaon"]}
//   <SETTING_NAME> any single setting by its own name, e.g. SEND_MODE=LIVE, LAT=20.01,
//                  MANDIS=Lasalgaon,Pimpalgaon (lists: JSON or comma-separated)
// Single variables win over FPO_SETTINGS. Secrets (API keys) are separate
// variables and are read where they are used, never copied into the config.
'use strict';

const { SETTINGS_EXAMPLE, PROMPT_TEMPLATE, ADVISORY_SCHEMA } = require('./generated');

function coerce(example, raw) {
  if (typeof example === 'number') {
    const n = Number(raw);
    if (!Number.isFinite(n)) throw new Error(`expected a number, got "${raw}"`);
    return n;
  }
  if (Array.isArray(example)) {
    const t = String(raw).trim();
    if (t.startsWith('[')) return JSON.parse(t);
    return t.split(',').map((x) => x.trim()).filter(Boolean);
  }
  if (typeof example === 'boolean') return /^(1|true|yes|y)$/i.test(String(raw));
  return String(raw);
}

/** Merged settings (no prompt), plus the list of keys that came from the environment. */
function loadSettings(env = process.env) {
  const s = JSON.parse(JSON.stringify(SETTINGS_EXAMPLE));
  const fromEnv = [];
  if (env.FPO_SETTINGS) {
    let blob;
    try { blob = JSON.parse(env.FPO_SETTINGS); } catch (e) { throw new Error(`FPO_SETTINGS is not valid JSON: ${e.message}`); }
    for (const [k, v] of Object.entries(blob)) {
      if (k.startsWith('_')) continue;
      s[k] = v;
      fromEnv.push(k);
    }
  }
  for (const k of Object.keys(SETTINGS_EXAMPLE)) {
    if (env[k] === undefined || env[k] === '') continue;
    try { s[k] = coerce(SETTINGS_EXAMPLE[k], env[k]); } catch (e) { throw new Error(`setting ${k}: ${e.message}`); }
    if (!fromEnv.includes(k)) fromEnv.push(k);
  }
  return { settings: s, fromEnv };
}

/** The object the n8n Config node outputs: settings + SYSTEM_PROMPT + ADVISORY_SCHEMA. */
function loadConfig(env = process.env) {
  const { settings } = loadSettings(env);
  const SYSTEM_PROMPT = PROMPT_TEMPLATE
    .replace('{{APPROVED_VARIETIES}}', settings.APPROVED_VARIETIES)
    .replace('{{APPROVED_INPUTS}}', settings.APPROVED_INPUTS)
    .trim();
  const cfg = { ...settings, SYSTEM_PROMPT, ADVISORY_SCHEMA };
  delete cfg.APPROVED_VARIETIES;
  delete cfg.APPROVED_INPUTS;
  return cfg;
}

/** Problems that stop the web app (/api/advice) from working. Never includes secret values. */
function webappProblems(env = process.env) {
  let s;
  try { s = loadSettings(env).settings; } catch (e) { return [e.message]; }
  const out = [];
  if (String(s.AI_PROVIDER || 'gemini').toLowerCase() === 'claude') { if (!env.ANTHROPIC_API_KEY) out.push('ANTHROPIC_API_KEY is not set'); }
  else if (!env.GEMINI_API_KEY) out.push('GEMINI_API_KEY is not set');
  if (!env.DATAGOV_API_KEY) out.push('DATAGOV_API_KEY is not set (needed for mandi prices)');
  if (String(s.WEATHER_PROVIDER).toLowerCase() === 'openweather' && !env.OPENWEATHER_API_KEY) out.push('OPENWEATHER_API_KEY is not set');
  return out;
}

/** Problems that stop the WhatsApp features from working. Never includes secret values. */
function configProblems(env = process.env) {
  const out = [];
  let s;
  try { s = loadSettings(env).settings; } catch (e) { return [e.message]; }
  const placeholder = (v) => !v || /PASTE_|change-me|choose-a-long/i.test(String(v));
  if (placeholder(s.GOOGLE_SHEET_ID)) out.push('GOOGLE_SHEET_ID is not set');
  if (placeholder(s.WA_PHONE_NUMBER_ID)) out.push('WA_PHONE_NUMBER_ID is not set');
  if (placeholder(s.WA_VERIFY_TOKEN)) out.push('WA_VERIFY_TOKEN is not set (choose a long random string)');
  if (s.ADMIN_PHONE === SETTINGS_EXAMPLE.ADMIN_PHONE) out.push('ADMIN_PHONE is still the example number');
  if (s.COORDINATOR_PHONE === SETTINGS_EXAMPLE.COORDINATOR_PHONE) out.push('COORDINATOR_PHONE is still the example number');
  const provider = String(s.AI_PROVIDER || 'gemini').toLowerCase();
  const secrets = {
    GEMINI_API_KEY: provider === 'gemini',
    ANTHROPIC_API_KEY: provider === 'claude',
    DATAGOV_API_KEY: true,
    WA_TOKEN: true,
    CRON_SECRET: true,
    OPENWEATHER_API_KEY: String(s.WEATHER_PROVIDER).toLowerCase() === 'openweather',
  };
  for (const [k, needed] of Object.entries(secrets)) if (needed && !env[k]) out.push(`${k} is not set`);
  if (!env.GOOGLE_SERVICE_ACCOUNT_JSON && !(env.GOOGLE_SERVICE_ACCOUNT_EMAIL && env.GOOGLE_PRIVATE_KEY)) {
    out.push('GOOGLE_SERVICE_ACCOUNT_JSON (or GOOGLE_SERVICE_ACCOUNT_EMAIL + GOOGLE_PRIVATE_KEY) is not set');
  }
  return out;
}

module.exports = { loadSettings, loadConfig, configProblems, webappProblems };
