// n8n Code node "Build QA Reply" (Run Once for Each Item)
// Input: Claude response to a farmer's free-text question.
// Output: interactive WhatsApp reply (the farmer is inside the 24 h window) + data for the log.
/* @include helpers */

const cfg = $('Config').first().json;
const p = $('Match Farmer & Plan').item.json;
const res = $json || {};

let out = null;
let error = '';
try {
  if (res.error) throw new Error(`api_error: ${res.error.message || JSON.stringify(res.error)}`);
  if (res.stop_reason === 'refusal') throw new Error('refusal');
  if (res.stop_reason === 'max_tokens') throw new Error('max_tokens');
  const textBlock = (res.content || []).find((b) => b.type === 'text');
  if (!textBlock) throw new Error('no_text_block');
  out = JSON.parse(textBlock.text);
  if (!out.whatsapp_hi || wordCount(out.whatsapp_hi) > 135) throw new Error('bad_message');
} catch (e) {
  error = String(e.message || e);
  out = {
    action: 'HOLD',
    priority: 'LOW',
    reasoning_en: `FALLBACK: ${error}`,
    whatsapp_hi: 'माफ़ कीजिए 🙏 अभी आपके सवाल का जवाब नहीं दे पाए। थोड़ी देर बाद फिर पूछें या FPO समन्वयक को फ़ोन करें।',
  };
}

const buttons = out.action === 'FARM_ALERT'
  ? [['DONE', 'काम हो गया'], ['HELP', 'मदद चाहिए']]
  : out.action === 'SELL'
    ? [['SELL_REQ', 'हाँ, बेचना है'], ['HOLD_OK', 'अभी नहीं']]
    : [['HOLD_OK', 'ठीक है'], ['ASK', 'और सवाल']];

return {
  json: {
    farmer_id: p.farmer_id,
    farmer_name: p.farmer_name,
    phone: p.farmer_phone,
    question: p.text,
    action: out.action,
    priority: out.priority,
    reasoning_en: out.reasoning_en,
    whatsapp_hi: out.whatsapp_hi,
    error,
    model: res.model || '',
    input_tokens: res.usage ? res.usage.input_tokens : '',
    output_tokens: res.usage ? res.usage.output_tokens : '',
    wa_payload: waInteractive(p.phone, out.whatsapp_hi, buttons, p.farmer_id, p.today, null, cfg.FPO_NAME),
  },
};
