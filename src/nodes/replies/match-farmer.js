// n8n Code node "Match Farmer & Plan" (Run Once for All Items)
// For every incoming farmer message: find the farmer, decide what to do, and
// prepare everything downstream nodes need:
//   route: 'CLAUDE' (free-text question) | 'DIRECT' (ready-made reply) | 'IGNORE'
//   wa_payload           reply to the sender (DIRECT)
//   claude_request       question for Claude (CLAUDE)
//   coordinator_payload  template alert to the FPO coordinator (optional)
//   farmer_update        Farmers-tab row (last_inbound_at, question counter)
//   log_update           Advisory_Logs row to mark the farmer's reply (button replies)
/* @include helpers */

const cfg = $('Config').first().json;
const now = Date.now();
const today = todayIST(now);
const dryRun = String(cfg.SEND_MODE).toUpperCase() === 'DRY_RUN';
const logOnly = String(cfg.SEND_MODE).toUpperCase() === 'LOG_ONLY';
const adminPhone = normalizePhone(cfg.ADMIN_PHONE);

const messages = $('Normalize Webhook').all().map((i) => i.json).filter((m) => m.kind === 'message');

// Read Farmers may have run once per input item: de-duplicate.
const farmersById = {};
for (const { json: f } of $('Read Farmers').all()) if (f.farmer_id) farmersById[String(f.farmer_id)] = f;
const farmers = Object.values(farmersById);

// Today's (or latest) market + weather context written by the daily workflow.
let context = { market: null, weather_5day: [] };
const hist = $('Read Price History').all().map((i) => i.json).filter((h) => h.date && h.context_json);
hist.sort((a, b) => String(toISODate(a.date)).localeCompare(String(toISODate(b.date))));
if (hist.length) {
  try { context = JSON.parse(hist[hist.length - 1].context_json); } catch (e) { /* keep empty */ }
}
const fpoStock = +farmers.filter((f) => yes(f.active)).reduce((s, f) => s + num(f.stored_qty_tonnes), 0).toFixed(2);

function findFarmer(m) {
  let f = farmers.find((x) => normalizePhone(x.phone_e164) === m.phone);
  // DRY_RUN: the admin taps buttons / asks questions on behalf of farmers.
  if (!f && dryRun && m.phone === adminPhone) {
    let id = m.farmer_id_hint;
    const prefix = String(m.text || '').match(/^\s*(F\d+)\s*[:\-]\s*/i);
    if (!id && prefix) id = prefix[1].toUpperCase();
    f = (id && farmersById[id]) || farmers.find((x) => yes(x.active));
    if (prefix) m.text = m.text.slice(prefix[0].length);
  }
  return f;
}

const ACK = {
  HOLD_OK: 'ठीक है 👍 हम रोज़ भाव पर नज़र रखेंगे और सही समय पर आपको बताएँगे।',
  SELL_REQ: 'धन्यवाद 🙏 आपकी बेचने की इच्छा दर्ज कर ली गई है। FPO समन्वयक आज आपसे संपर्क करेंगे।',
  DONE: 'बहुत बढ़िया 👏 धन्यवाद! फसल पर नज़र रखते रहें।',
  HELP: 'ठीक है 🙏 FPO समन्वयक जल्द ही आपको फ़ोन करेंगे।',
  ASK: 'अपना सवाल लिखकर भेजें (जैसे: "पत्तों पर बैंगनी धब्बे हैं, क्या करें?")। हम जल्दी जवाब देंगे।',
  MEDIA: 'माफ़ कीजिए, अभी हम केवल लिखे हुए सवाल समझ पाते हैं। कृपया अपना सवाल लिखकर भेजें या FPO समन्वयक को फ़ोन करें।',
  LIMIT: 'आज के सवालों की सीमा पूरी हो गई है 🙏 ज़रूरी बात के लिए FPO समन्वयक को फ़ोन करें। कल फिर पूछ सकते हैं।',
  UNKNOWN: 'नमस्ते 🙏 यह नंबर हमारे FPO में पंजीकृत नहीं है। जुड़ने के लिए FPO कार्यालय से संपर्क करें।',
};

const out = [];
for (const m of messages) {
  const f = findFarmer(m);
  const replyTo = logOnly ? null : m.phone; // the sender just wrote to us: free-form reply allowed
  const base = { phone: m.phone, msg_type: m.msg_type, button_id: m.button_id, text: m.text, received_at: m.received_at, today };

  if (!f) {
    out.push({ json: { ...base, route: replyTo ? 'DIRECT' : 'IGNORE', farmer_id: '', wa_payload: replyTo ? waText(replyTo, ACK.UNKNOWN) : null } });
    continue;
  }

  const farmerId = String(f.farmer_id);
  const qaToday = toISODate(f.qa_date) === today ? num(f.qa_count) : 0;
  const item = {
    ...base,
    farmer_id: farmerId,
    farmer_name: f.name,
    farmer_phone: normalizePhone(f.phone_e164),
    route: 'DIRECT',
    wa_payload: null,
    claude_request: null,
    coordinator_payload: null,
    farmer_update: { farmer_id: farmerId, last_inbound_at: new Date(now).toISOString(), qa_date: today, qa_count: qaToday },
    log_update: null,
  };

  const coordinatorTo = recipient(cfg, cfg.COORDINATOR_PHONE);
  const coordinatorAlert = (request, details) =>
    coordinatorTo
      ? waTemplate(coordinatorTo, 'fpo_coordinator_alert', [f.name, normalizePhone(f.phone_e164), request, details], [], farmerId, today)
      : null;

  const isButton = ['HOLD_OK', 'SELL_REQ', 'DONE', 'HELP', 'ASK'].includes(m.button_id);
  if (isButton) {
    const advisoryDate = toISODate(m.advisory_date) || toISODate(f.last_advisory_date) || today;
    item.log_update = { log_id: `D-${advisoryDate}-${farmerId}`, farmer_reply: m.button_id, farmer_reply_at: nowISTString(now) };
    item.wa_payload = replyTo ? waText(replyTo, ACK[m.button_id]) : null;
    const price = context.market && context.market.best_mandi
      ? `${context.market.best_mandi.market} ₹${context.market.best_mandi.modal}/क्विंटल`
      : 'भाव उपलब्ध नहीं';
    if (m.button_id === 'SELL_REQ') {
      item.coordinator_payload = coordinatorAlert('बेचना चाहते हैं', `स्टॉक ${num(f.stored_qty_tonnes)} टन, लक्ष्य ₹${num(f.target_sell_price_rs_qtl)}, आज ${price}`);
    } else if (m.button_id === 'HELP') {
      item.coordinator_payload = coordinatorAlert('खेती में मदद चाहिए', `फसल अवस्था: ${cropStage(f, today)}, गाँव: ${f.village || '-'}`);
    }
  } else if (m.button_id === 'TEXT' && m.text.trim()) {
    if (qaToday >= num(cfg.MAX_QUESTIONS_PER_FARMER_PER_DAY || 10)) {
      item.wa_payload = replyTo ? waText(replyTo, ACK.LIMIT) : null;
    } else {
      item.route = 'CLAUDE';
      item.farmer_update.qa_count = qaToday + 1;
      const stock = num(f.stored_qty_tonnes);
      const target = num(f.target_sell_price_rs_qtl);
      const bestPrice = context.market && context.market.best_mandi ? num(context.market.best_mandi.modal) : 0;
      const storageStart = toISODate(f.storage_start_date);
      const ctx = {
        mode: 'FARMER_QUESTION',
        today,
        question: m.text.trim(),
        farmer: {
          farmer_id: farmerId,
          name: f.name,
          village: f.village || '',
          variety: f.variety || '',
          irrigation_type: f.irrigation_type || '',
          crop_status: String(f.crop_status || '').toUpperCase(),
          crop_stage: cropStage(f, today),
          days_after_transplant: daysBetween(f.transplant_date, today),
          days_after_sowing: daysBetween(f.nursery_sowing_date, today),
          stored_qty_tonnes: stock,
          storage_type: f.storage_type || '',
          months_in_storage: storageStart && stock > 0 ? +(daysBetween(storageStart, today) / 30).toFixed(1) : null,
          target_sell_price_rs_qtl: target,
          min_acceptable_price_rs_qtl: num(f.min_acceptable_price_rs_qtl),
          recent_advisories: String(f.recent_advisories || ''),
        },
        market: context.market,
        weather_5day: context.weather_5day || [],
        fpo: {
          name: cfg.FPO_NAME,
          total_stored_tonnes: fpoStock,
          min_bulk_tonnes: num(cfg.MIN_BULK_TONNES),
          storage_loss_pct_per_month: num(cfg.STORAGE_LOSS_PCT_PER_MONTH),
        },
        computed_flags: {
          aggregation_trigger: stock > 0 && target > 0 && bestPrice >= target && fpoStock >= num(cfg.MIN_BULK_TONNES),
        },
      };
      item.claude_request = {
        model: cfg.CLAUDE_MODEL,
        max_tokens: 16000,
        thinking: { type: 'adaptive' },
        output_config: { effort: cfg.CLAUDE_EFFORT || 'medium', format: { type: 'json_schema', schema: cfg.ADVISORY_SCHEMA } },
        fallbacks: 'default',
        system: [{ type: 'text', text: cfg.SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
        messages: [{ role: 'user', content: `<advisory_input>\n${JSON.stringify(ctx, null, 1)}\n</advisory_input>` }],
      };
    }
  } else {
    // audio, image, video, sticker, location, empty text ...
    item.wa_payload = replyTo ? waText(replyTo, ACK.MEDIA) : null;
  }

  if (!replyTo) item.route = 'IGNORE'; // LOG_ONLY: record, never reply
  if (item.route === 'DIRECT' && !item.wa_payload) item.route = 'IGNORE';
  out.push({ json: item });
}
return out;
