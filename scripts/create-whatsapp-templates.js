#!/usr/bin/env node
// Submits the message templates in whatsapp/templates.json to Meta for approval.
//
//   WA_TOKEN=<system-user token> WA_WABA_ID=<WhatsApp Business Account id> node scripts/create-whatsapp-templates.js
//   add --dry-run to print the requests without sending them
//
// Templates that already exist are reported and skipped. Approval usually
// takes minutes to a day; check status in WhatsApp Manager.
'use strict';
const fs = require('fs');
const path = require('path');

const dryRun = process.argv.includes('--dry-run');
const token = process.env.WA_TOKEN;
const waba = process.env.WA_WABA_ID;
const version = process.env.GRAPH_API_VERSION || 'v23.0';
const { templates } = JSON.parse(fs.readFileSync(path.join(__dirname, '../whatsapp/templates.json'), 'utf8'));

async function main() {
  if (!dryRun && (!token || !waba)) {
    console.error('Set WA_TOKEN and WA_WABA_ID (or use --dry-run).');
    process.exit(2);
  }
  const url = `https://graph.facebook.com/${version}/${waba || '<WABA_ID>'}/message_templates`;
  let failed = 0;
  for (const t of templates) {
    if (dryRun) {
      console.log(`POST ${url}\n${JSON.stringify(t, null, 2)}\n`);
      continue;
    }
    const res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(t),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok) {
      console.log(`✔ ${t.name}: submitted (id ${body.id}, status ${body.status})`);
    } else if (body.error && /already exists|duplicate/i.test(`${body.error.message} ${body.error.error_user_msg || ''}`)) {
      console.log(`• ${t.name}: already exists`);
    } else {
      failed += 1;
      console.log(`✘ ${t.name}: ${res.status} ${body.error ? `${body.error.message} ${body.error.error_user_msg || ''}` : ''}`);
    }
  }
  process.exit(failed ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
