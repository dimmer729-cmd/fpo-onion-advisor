// n8n Code node "Build QA Log Row" (Run Once for Each Item)
// One Advisory_Logs row per answered question.
/* @include helpers */

const d = $('Build QA Reply').item.json;
const res = $json || {};
const sent = !!(res.messages && res.messages[0] && res.messages[0].id);
const sendError = res.error ? `${res.error.code || ''} ${res.error.message || ''}`.trim() : '';

return {
  json: {
    log_id: `Q-${$execution.id}-${d.farmer_id}-${$itemIndex}`,
    timestamp_ist: nowISTString(),
    run_id: String($execution.id),
    trigger_type: 'FARMER_REPLY',
    farmer_id: d.farmer_id,
    farmer_name: d.farmer_name,
    phone: d.phone,
    action: d.action,
    priority: d.priority,
    reasoning_en: d.reasoning_en,
    whatsapp_message_hi: d.whatsapp_hi,
    delivery_mode: 'INTERACTIVE',
    wa_message_id: sent ? res.messages[0].id : '',
    delivery_status: sent ? 'sent' : 'failed',
    farmer_reply: `QUESTION: ${d.question}`.slice(0, 500),
    farmer_reply_at: nowISTString(),
    needs_review: d.error || sendError ? 'TRUE' : 'FALSE',
    error: [d.error, sendError].filter(Boolean).join(' | '),
    model: d.model,
    input_tokens: d.input_tokens,
    output_tokens: d.output_tokens,
  },
};
