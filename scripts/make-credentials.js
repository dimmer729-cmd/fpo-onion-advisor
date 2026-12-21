#!/usr/bin/env node
// Writes an n8n credentials file (for `n8n import:credentials`) from environment
// variables, with the same ids the workflows reference, so nodes are linked
// automatically after import. n8n encrypts the values on import.
//
//   GEMINI_API_KEY=... WA_TOKEN=... DATAGOV_API_KEY=... \
//     node scripts/make-credentials.js n8n/credentials/credentials.local.json
//
// Optional: ANTHROPIC_API_KEY (only if AI_PROVIDER=claude) and
// OPENWEATHER_API_KEY (only if WEATHER_PROVIDER=openweather). The default
// weather source, Open-Meteo, needs no key.
//
// Google Sheets needs a browser OAuth sign-in, so it is not created here:
// create it in the n8n UI and pick it in the Google Sheets nodes (see README).
// The output file contains secrets: it is git-ignored; delete it after import.
'use strict';
const fs = require('fs');
const path = require('path');

const env = process.env;
const out = process.argv[2] || path.join(__dirname, '../n8n/credentials/credentials.local.json');
const aiKey = env.GEMINI_API_KEY || env.ANTHROPIC_API_KEY;
const missing = ['WA_TOKEN', 'DATAGOV_API_KEY'].filter((k) => !env[k]);
if (!aiKey) missing.unshift('GEMINI_API_KEY (or ANTHROPIC_API_KEY)');
if (missing.length) {
  console.error(`Missing environment variables: ${missing.join(', ')}`);
  process.exit(2);
}

const creds = [
  { id: 'fpoWhatsAppTok01', name: 'WhatsApp Cloud API Token', type: 'httpHeaderAuth', data: { name: 'Authorization', value: `Bearer ${env.WA_TOKEN}` } },
  { id: 'fpoDataGovKey001', name: 'data.gov.in API Key', type: 'httpQueryAuth', data: { name: 'api-key', value: env.DATAGOV_API_KEY } },
];
if (env.GEMINI_API_KEY) creds.push({ id: 'fpoGeminiKey0001', name: 'Gemini API Key', type: 'httpHeaderAuth', data: { name: 'x-goog-api-key', value: env.GEMINI_API_KEY } });
if (env.ANTHROPIC_API_KEY) creds.push({ id: 'fpoAnthropicKey1', name: 'Anthropic API Key', type: 'httpHeaderAuth', data: { name: 'x-api-key', value: env.ANTHROPIC_API_KEY } });
if (env.OPENWEATHER_API_KEY) creds.push({ id: 'fpoOpenWeather01', name: 'OpenWeather API Key', type: 'httpQueryAuth', data: { name: 'appid', value: env.OPENWEATHER_API_KEY } });

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(creds, null, 2), { mode: 0o600 });
console.log(`wrote ${out} (${creds.map((c) => c.name).join(', ')}). Import with: n8n import:credentials --input=${out}  then delete the file.`);
