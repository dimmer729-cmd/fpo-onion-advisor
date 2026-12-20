// n8n Code node "Parse & Validate" (Run Once for Each Item)
// Input: Claude Messages API response for one farmer.
// Output: the decision, a safe fallback if Claude failed, and the WhatsApp
// payload plus the route the Delivery Router should take.
/* @include helpers */

const cfg = $('Config').first().json;
const ctx = $('Build Farmer Context').item.json;
const res = $json || {};
const MAX_WORDS = 135; // prompt asks for 120; small tolerance

let out = null;
let error = null;

try {
  if (res.error) throw new Error(`api_error: ${res.error.type || ''} ${res.error.message || JSON.stringify(res.error)}`);
  if (res.stop_reason === 'refusal') throw new Error(`refusal: ${JSON.stringify(res.stop_details || {})}`);
  if (res.stop_reason === 'max_tokens') throw new Error('max_tokens');
  const textBlock = (res.content || []).find((b) => b.type === 'text'); // thinking blocks come first
  if (!textBlock) throw new Error('no_text_block');
  out = JSON.parse(textBlock.text);
  if (!['HOLD', 'SELL', 'FARM_ALERT'].includes(out.action)) throw new Error(`bad_action: ${out.action}`);
  if (!out.whatsapp_hi || !String(out.whatsapp_hi).trim()) throw new Error('empty_message');
  const words = wordCount(out.whatsapp_hi);
  if (words > MAX_WORDS) throw new Error(`message_too_long: ${words} words`);
} catch (e) {
  error = String(e.message || e);
  const priceLine = ctx.best_price
    ? `आज ${ctx.best_mandi} मंडी में प्याज़ का भाव ₹${Number(ctx.best_price).toLocaleString('en-IN')}/क्विंटल रहा।`
    : 'आज मंडी भाव उपलब्ध नहीं हो पाया।';
  out = {
    farmer_id: ctx.farmer_id,
    action: ctx.last_action && ['HOLD', 'SELL', 'FARM_ALERT'].includes(ctx.last_action) ? ctx.last_action : 'HOLD',
    priority: 'LOW',
    suggested_sell_qty_tonnes: 0,
    aggregation_alert: ctx.aggregation_trigger,
    reasoning_en: `FALLBACK message sent because the AI step failed: ${error}`,
    whatsapp_hi: `नमस्ते ${firstName(ctx.name)} जी 🙏\n${priceLine}\nआज की पूरी सलाह थोड़ी देर में भेजेंगे। कोई ज़रूरी बात हो तो FPO समन्वयक से बात करें।`,
    data_gaps: ['llm_failure'],
  };
}

// Code is the source of truth for the buyer aggregation flag.
const llmFlag = !!out.aggregation_alert;
out.aggregation_alert = !!ctx.aggregation_trigger;

// Keep the sell quantity sane.
let qty = num(out.suggested_sell_qty_tonnes);
if (out.action !== 'SELL') qty = 0;
qty = Math.max(0, Math.min(qty, num(ctx.stock)));

// ---- WhatsApp payload ----
const to = recipient(cfg, ctx.phone);
const inWindow = inServiceWindow(ctx.last_inbound_at);
let route = 'SKIP';
let waPayload = null;
let templateName = '';

if (to) {
  if (inWindow) {
    route = 'INTERACTIVE';
    waPayload = waInteractive(
      to,
      out.whatsapp_hi,
      BUTTONS[out.action] || BUTTONS.HOLD,
      ctx.farmer_id,
      ctx.today,
      out.action === 'FARM_ALERT' ? 'खेती अलर्ट' : 'आज की प्याज़ सलाह',
      cfg.FPO_NAME,
    );
  } else {
    route = 'TEMPLATE';
    templateName = out.action === 'FARM_ALERT' ? 'kisan_kheti_alert' : 'kisan_salah_daily';
    waPayload = waTemplate(
      to,
      templateName,
      [firstName(ctx.name), out.whatsapp_hi],
      TEMPLATE_BUTTON_IDS[templateName],
      ctx.farmer_id,
      ctx.today,
    );
  }
}

return {
  json: {
    farmer_id: ctx.farmer_id,
    name: ctx.name,
    phone: ctx.phone,
    today: ctx.today,
    crop_stage: ctx.crop_stage,
    days_after_transplant: ctx.days_after_transplant,
    stock: ctx.stock,
    target: ctx.target,
    fpo_stock: ctx.fpo_stock,
    best_mandi: ctx.best_mandi,
    best_price: ctx.best_price,
    avg_modal: ctx.avg_modal,
    change_7d_pct: ctx.change_7d_pct,
    forecast_summary: ctx.forecast_summary,
    recent_advisories: ctx.recent_advisories,
    aggregation_trigger: !!ctx.aggregation_trigger,
    llm_aggregation_flag: llmFlag,
    aggregation_mismatch: llmFlag !== !!ctx.aggregation_trigger,
    action: out.action,
    priority: out.priority,
    suggested_sell_qty_tonnes: qty,
    reasoning_en: out.reasoning_en,
    whatsapp_hi: out.whatsapp_hi,
    data_gaps: (out.data_gaps || []).join(', '),
    needs_review: !!error,
    error: error || '',
    route,
    template_name: templateName,
    wa_payload: waPayload,
    model: res.model || '',
    input_tokens: res.usage ? res.usage.input_tokens : '',
    output_tokens: res.usage ? res.usage.output_tokens : '',
  },
};
