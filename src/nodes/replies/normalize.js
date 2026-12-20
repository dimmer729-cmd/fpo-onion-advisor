// n8n Code node "Normalize Webhook" (Run Once for All Items)
// Turns one WhatsApp webhook POST into flat items:
//   { kind: 'status', wa_message_id, delivery_status, error }
//   { kind: 'message', phone, msg_type, button_id, farmer_id_hint, advisory_date, text, wa_inbound_id, received_at }
/* @include helpers */

const cfg = $('Config').first().json;
const raw = $('WA Inbound (POST)').first().json;
const payload = raw.body || raw; // Webhook node puts the JSON in .body

if (payload.object && payload.object !== 'whatsapp_business_account') return [];

const out = [];
for (const entry of payload.entry || []) {
  for (const change of entry.changes || []) {
    const v = change.value || {};
    const pnid = v.metadata && v.metadata.phone_number_id;
    // Ignore events for other numbers on the same Meta app.
    if (cfg.WA_PHONE_NUMBER_ID && pnid && String(pnid) !== String(cfg.WA_PHONE_NUMBER_ID)) continue;

    for (const s of v.statuses || []) {
      out.push({
        json: {
          kind: 'status',
          wa_message_id: s.id,
          delivery_status: s.status, // sent | delivered | read | failed
          error: s.errors && s.errors[0] ? `${s.errors[0].code || ''} ${s.errors[0].title || ''}`.trim() : '',
        },
      });
    }

    for (const m of v.messages || []) {
      let buttonRaw = '';
      let text = '';
      if (m.type === 'interactive') {
        buttonRaw = (m.interactive && (m.interactive.button_reply || m.interactive.list_reply) || {}).id || '';
      } else if (m.type === 'button') {
        buttonRaw = (m.button && (m.button.payload || m.button.text)) || ''; // template quick reply
      } else if (m.type === 'text') {
        text = (m.text && m.text.body) || '';
      }
      const [buttonId = '', farmerIdHint = '', advisoryDate = ''] = String(buttonRaw).split('|');
      const contact = (v.contacts || []).find((c) => c.wa_id === m.from) || {};
      out.push({
        json: {
          kind: 'message',
          phone: normalizePhone(m.from),
          profile_name: (contact.profile && contact.profile.name) || '',
          msg_type: m.type,
          button_id: buttonId ? buttonId.toUpperCase() : text ? 'TEXT' : String(m.type || 'UNKNOWN').toUpperCase(),
          farmer_id_hint: farmerIdHint,
          advisory_date: advisoryDate,
          text: text.slice(0, 1000),
          wa_inbound_id: m.id,
          received_at: m.timestamp ? new Date(Number(m.timestamp) * 1000).toISOString() : new Date().toISOString(),
        },
      });
    }
  }
}
return out;
