// n8n Code node "Build Log Row" (Run Once for Each Item)
// Input: WhatsApp API response (or the skipped item itself).
// Output: one row for the Advisory_Logs tab, columns exactly as the sheet.
/* @include helpers */

const d = $('Parse & Validate').item.json;
const res = $json || {};
const sent = !!(res.messages && res.messages[0] && res.messages[0].id);
const sendError = res.error ? `${res.error.code || ''} ${res.error.message || ''}`.trim() : '';

let deliveryStatus = 'skipped';
if (d.route !== 'SKIP') deliveryStatus = sent ? 'sent' : 'failed';

return {
  json: {
    log_id: `D-${d.today}-${d.farmer_id}`,
    timestamp_ist: nowISTString(),
    run_id: String($execution.id),
    trigger_type: 'DAILY_CRON',
    farmer_id: d.farmer_id,
    farmer_name: d.name,
    phone: d.phone,
    crop_stage: d.crop_stage,
    days_after_transplant: d.days_after_transplant ?? '',
    stored_qty_tonnes: d.stock,
    target_price_rs_qtl: d.target,
    best_mandi: d.best_mandi,
    best_modal_rs_qtl: d.best_price,
    avg_modal_rs_qtl: d.avg_modal ?? '',
    price_change_7d_pct: d.change_7d_pct ?? '',
    forecast_summary: d.forecast_summary,
    fpo_total_stock_t: d.fpo_stock,
    aggregation_trigger: d.aggregation_trigger ? 'TRUE' : 'FALSE',
    llm_aggregation_flag: d.llm_aggregation_flag ? 'TRUE' : 'FALSE',
    aggregation_mismatch: d.aggregation_mismatch ? 'TRUE' : 'FALSE',
    action: d.action,
    priority: d.priority,
    suggested_sell_qty_tonnes: d.suggested_sell_qty_tonnes,
    reasoning_en: d.reasoning_en,
    whatsapp_message_hi: d.whatsapp_hi,
    delivery_mode: d.route,
    wa_message_id: sent ? res.messages[0].id : '',
    delivery_status: deliveryStatus,
    farmer_reply: '',
    farmer_reply_at: '',
    needs_review: d.needs_review || !!sendError || d.aggregation_mismatch ? 'TRUE' : 'FALSE',
    error: [d.error, sendError].filter(Boolean).join(' | '),
    model: d.model,
    input_tokens: d.input_tokens,
    output_tokens: d.output_tokens,
  },
};
