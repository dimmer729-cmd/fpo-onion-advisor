#!/usr/bin/env node
// Writes an n8n credentials file (for `n8n import:credentials`) from environment
// variables, with the same ids the workflows reference, so nodes are linked
// automatically after import. n8n encrypts the values on import.
//
//   ANTHROPIC_API_KEY=... WA_TOKEN=... DATAGOV_API_KEY=... OPENWEATHER_API_KEY=... \
//     node scripts/make-credentials.js n8n/credentials/credentials.local.json
//
// Google Sheets needs a browser OAuth sign-in, so it is not created here:
// create it in the n8n UI and pick it in the Google Sheets nodes (see README).
// The output file contains secrets: it is git-ignored; delete it after import.
'use strict';
const fs = require('fs');
const path = require('path');

const out = process.argv[2] || path.join(__dirname, '../n8n/credentials/credentials.local.json');
const need = ['ANTHROPIC_API_KEY', 'WA_TOKEN', 'DATAGOV_API_KEY', 'OPENWEATHER_API_KEY'];
const missing = need.filter((k) => !process.env[k]);
if (missing.length) {
  console.error(`Missing environment variables: ${missing.join(', ')}`);
  process.exit(2);
}

const creds = [
  { id: 'fpoAnthropicKey1', name: 'Anthropic API Key', type: 'httpHeaderAuth', data: { name: 'x-api-key', value: process.env.ANTHROPIC_API_KEY } },
  { id: 'fpoWhatsAppTok01', name: 'WhatsApp Cloud API Token', type: 'httpHeaderAuth', data: { name: 'Authorization', value: `Bearer ${process.env.WA_TOKEN}` } },
  { id: 'fpoDataGovKey001', name: 'data.gov.in API Key', type: 'httpQueryAuth', data: { name: 'api-key', value: process.env.DATAGOV_API_KEY } },
  { id: 'fpoOpenWeather01', name: 'OpenWeather API Key', type: 'httpQueryAuth', data: { name: 'appid', value: process.env.OPENWEATHER_API_KEY } },
];

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(creds, null, 2), { mode: 0o600 });
console.log(`wrote ${out} (${creds.length} credentials). Import with: n8n import:credentials --input=${out}  then delete the file.`);
