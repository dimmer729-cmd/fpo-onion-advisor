// Sample data shaped exactly like the real APIs / Google Sheets rows.
// Dates are relative to "today" so the fixtures never go stale.
'use strict';

const DAY = 86400000;
const IST = 5.5 * 3600 * 1000;
const iso = (offsetDays, now = Date.now()) => new Date(now + IST + offsetDays * DAY).toISOString().slice(0, 10);
const dmy = (offsetDays, now = Date.now()) => iso(offsetDays, now).split('-').reverse().join('/');

/** Rows as the n8n Google Sheets "Get row(s)" operation returns them. */
function farmers(now = Date.now()) {
  return [
    {
      row_number: 2, farmer_id: 'F001', name: 'रमेश पाटील', phone_e164: '919876543210', village: 'Niphad',
      land_acres: 2.5, variety: 'Bhima Shakti', seed_source: 'NHRDF', irrigation_type: 'drip', soil_type: 'medium black',
      nursery_sowing_date: '', transplant_date: '', crop_status: 'STORED', crop_stage_override: '',
      stored_qty_tonnes: 8, storage_type: 'ventilated_chawl', storage_start_date: iso(-220, now),
      target_sell_price_rs_qtl: 2600, min_acceptable_price_rs_qtl: 2000,
      last_advisory_date: iso(-1, now), last_action: 'HOLD', recent_advisories: `${iso(-1, now)}:HOLD:Price below target, trend rising`,
      last_inbound_at: '', qa_date: '', qa_count: '', opt_in: 'Y', active: 'Y', notes: '',
    },
    {
      row_number: 3, farmer_id: 'F002', name: 'सुनीता जाधव', phone_e164: '919876543211', village: 'Pimpalgaon',
      land_acres: 3, variety: 'Bhima Super', seed_source: 'FPO', irrigation_type: 'flood', soil_type: 'black',
      nursery_sowing_date: iso(-95, now), transplant_date: iso(-48, now), crop_status: 'IN_FIELD', crop_stage_override: '',
      stored_qty_tonnes: 0, storage_type: '', storage_start_date: '',
      target_sell_price_rs_qtl: 2400, min_acceptable_price_rs_qtl: 1800,
      last_advisory_date: iso(-1, now), last_action: 'FARM_ALERT', recent_advisories: '',
      last_inbound_at: new Date(now - 3 * 3600 * 1000).toISOString(), qa_date: iso(0, now), qa_count: 2,
      opt_in: 'Y', active: 'Y', notes: '',
    },
    {
      row_number: 4, farmer_id: 'F003', name: 'Ganesh Shinde', phone_e164: '9876543212', village: 'Lasalgaon',
      land_acres: 4, variety: 'N-2-4-1', seed_source: 'own', irrigation_type: 'sprinkler', soil_type: 'medium black',
      nursery_sowing_date: '', transplant_date: '', crop_status: 'STORED', crop_stage_override: '',
      stored_qty_tonnes: 30, storage_type: 'ventilated_chawl', storage_start_date: dmy(-150, now),
      target_sell_price_rs_qtl: 2300, min_acceptable_price_rs_qtl: 1900,
      last_advisory_date: '', last_action: '', recent_advisories: '',
      last_inbound_at: '', qa_date: '', qa_count: '', opt_in: 'Y', active: 'Y', notes: '',
    },
    {
      row_number: 5, farmer_id: 'F004', name: 'Inactive Farmer', phone_e164: '919876543213', village: 'Yeola',
      stored_qty_tonnes: 50, crop_status: 'STORED', target_sell_price_rs_qtl: 1000,
      opt_in: 'N', active: 'Y',
    },
  ];
}

/** data.gov.in Agmarknet resource response (prices in Rs/quintal). */
function agmarknet(now = Date.now()) {
  const rec = (market, district, variety, min, max, modal, day = -1) => ({
    state: 'Maharashtra', district, market, commodity: 'Onion', variety, grade: 'FAQ',
    arrival_date: dmy(day, now), min_price: String(min), max_price: String(max), modal_price: String(modal),
  });
  return {
    index_name: '9ef84268-d588-465a-a308-a864a43d0070',
    title: 'Current Daily Price of Various Commodities from Various Markets (Mandi)',
    total: 7, count: 7, limit: '1000', offset: '0',
    records: [
      rec('Lasalgaon', 'Nashik', 'Red', 1500, 2611, 2350),
      rec('Lasalgaon', 'Nashik', 'Local', 1400, 2500, 2310),
      rec('Lasalgaon', 'Nashik', 'Red', 1300, 2400, 2100, -3), // older day: ignored
      rec('Pimpalgaon', 'Nashik', 'Red', 1400, 2550, 2300),
      rec('Niphad', 'Nashik', 'Red', 1200, 2400, 2200),
      rec('Pune', 'Pune', 'Red', 1500, 2700, 2500), // not a watched mandi
      { ...rec('Lasalgaon', 'Nashik', 'Red', 1, 1, 1), commodity: 'Tomato' },
    ],
  };
}

/** OpenWeather 5 day / 3 hour forecast: dry today, light rain on day +2. */
function openweather(now = Date.now()) {
  const start = Math.floor(now / 1000 / 10800) * 10800;
  const list = [];
  for (let i = 0; i < 40; i++) {
    const dt = start + i * 10800;
    const dayOf = (ms) => Math.floor((ms + IST) / DAY);
    const dayIdx = dayOf(dt * 1000) - dayOf(now);
    const rainy = dayIdx === 2 && i % 2 === 0;
    list.push({
      dt,
      main: { temp: 22 + (i % 8) * 1.2, temp_min: 17 + (i % 8), temp_max: 23 + (i % 8) * 1.1, humidity: rainy ? 88 : 62 + (i % 5) * 3 },
      weather: [{ main: rainy ? 'Rain' : 'Clouds', description: rainy ? 'light rain' : 'broken clouds' }],
      wind: { speed: 2.5 + (i % 3) },
      pop: rainy ? 0.75 : 0.1,
      ...(rainy ? { rain: { '3h': 1.6 } } : {}),
    });
  }
  return { cod: '200', cnt: 40, list, city: { name: 'Niphad', timezone: 19800 } };
}

/** Open-Meteo daily forecast (no key needed): dry today, rain on day +2. */
function openmeteo(now = Date.now()) {
  const days = [-1, 0, 1, 2, 3, 4, 5];
  const rainy = (d) => d === 2;
  return {
    latitude: 20.08, longitude: 74.11, timezone: 'Asia/Kolkata',
    daily_units: { temperature_2m_max: '°C', precipitation_sum: 'mm', wind_speed_10m_max: 'm/s' },
    daily: {
      time: days.map((d) => iso(d, now)),
      temperature_2m_max: days.map((d) => 29 + d * 0.4),
      temperature_2m_min: days.map((d) => 16 + d * 0.3),
      precipitation_sum: days.map((d) => (rainy(d) ? 6.4 : 0)),
      precipitation_probability_max: days.map((d) => (rainy(d) ? 80 : 10)),
      relative_humidity_2m_mean: days.map((d) => (rainy(d) ? 82 : 58)),
      relative_humidity_2m_max: days.map((d) => (rainy(d) ? 94 : 72)),
      wind_speed_10m_max: days.map(() => 3.4),
    },
  };
}

/** Price_History rows; 7 days ago the average was ~1,990. */
function priceHistory(now = Date.now()) {
  const rows = [];
  for (let d = -10; d <= -1; d++) {
    const avg = 1950 + (d + 10) * 35;
    rows.push({ row_number: rows.length + 2, date: iso(d, now), best_mandi: 'Lasalgaon', best_modal: avg + 40, avg_modal: avg, mandis_json: '[]', context_json: '' });
  }
  rows[rows.length - 1].context_json = JSON.stringify({
    market: { best_mandi: { market: 'Lasalgaon', modal: 2330, min: 1500, max: 2600, arrival_date: iso(-2, now) }, avg_modal_rs_qtl: 2270, change_7d_pct: 15.2 },
    weather_5day: [{ date: iso(0, now), tmax_c: 30, tmin_c: 17, rain_mm: 0, rain_prob_pct: 10, rh_avg_pct: 60, rh_max_pct: 70, wind_max_ms: 3 }],
  });
  return rows;
}

/** A realistic Claude Messages API response (adaptive thinking block, then the JSON text). */
function claudeResponse(decision, model = 'claude-opus-5-5') {
  return {
    id: 'msg_test', type: 'message', role: 'assistant', model,
    content: [
      { type: 'thinking', thinking: '', signature: 'sig' },
      { type: 'text', text: JSON.stringify(decision) },
    ],
    stop_reason: 'end_turn', stop_details: null,
    usage: { input_tokens: 3100, output_tokens: 820, cache_read_input_tokens: 2400 },
  };
}

/** A realistic Gemini generateContent response (a thought part, then the JSON text). */
function geminiResponse(decision, model = 'gemini-3.5-flash-lite') {
  return {
    candidates: [{ content: { role: 'model', parts: [{ text: 'thinking…', thought: true }, { text: JSON.stringify(decision) }] }, finishReason: 'STOP', index: 0 }],
    usageMetadata: { promptTokenCount: 3100, candidatesTokenCount: 820, totalTokenCount: 3920 },
    modelVersion: model,
  };
}

/** The user prompt inside an AI request, in either provider's format. */
function promptOf(req) {
  return req.contents ? req.contents[0].parts[0].text : req.messages[0].content;
}

/** The advisory_input JSON the model sees. */
function adviceInput(req) {
  return JSON.parse(promptOf(req).replace(/^<advisory_input>\n|\n<\/advisory_input>$/g, ''));
}

/** Answer an AI request with `decision` in the format of the provider it was built for. */
function aiResponse(req, decision) {
  return req.contents ? geminiResponse(decision, 'gemini-3.5-flash-lite') : claudeResponse(decision, req.model);
}

/** Mock model: deterministic decision, in the right response format. */
function mockAi(req) {
  return aiResponse(req, mockDecision(adviceInput(req)));
}

/** Deterministic stand-in for Claude, so tests and dry runs need no API key. */
function mockDecision(ctx) {
  const f = ctx.farmer;
  const best = ctx.market && ctx.market.best_mandi;
  const price = best ? best.modal : 0;
  const first = String(f.name || '').split(/\s+/)[0];
  if (ctx.mode === 'FARMER_QUESTION') {
    return {
      farmer_id: f.farmer_id, action: 'FARM_ALERT', priority: 'MEDIUM', suggested_sell_qty_tonnes: 0, aggregation_alert: !!ctx.computed_flags.aggregation_trigger,
      reasoning_en: 'Answered a farmer question about leaf spots; humid weather favours purple blotch.',
      whatsapp_hi: `${first} जी, पत्तों पर बैंगनी धब्बे पर्पल ब्लॉच रोग हो सकता है।\n✅ सलाह: प्रभावित पत्ते देखें और KVK/कृषि सहायक से सलाह लें।\n1. खेत में पानी जमा न होने दें।\n2. बारिश से पहले छिड़काव न करें।`,
      data_gaps: [],
    };
  }
  if (f.stored_qty_tonnes > 0) {
    const sell = ctx.computed_flags.aggregation_trigger || price >= f.target_sell_price_rs_qtl;
    return {
      farmer_id: f.farmer_id, action: sell ? 'SELL' : 'HOLD', priority: 'MEDIUM',
      suggested_sell_qty_tonnes: sell ? Math.round(f.stored_qty_tonnes / 2) : 0,
      aggregation_alert: !!ctx.computed_flags.aggregation_trigger,
      reasoning_en: `Best modal Rs ${price}/qtl vs target Rs ${f.target_sell_price_rs_qtl}; 7-day change ${ctx.market.change_7d_pct}%. ${sell ? 'Target reached: staggered sale.' : 'Below target with rising trend: hold, protect storage before rain.'}`,
      whatsapp_hi: sell
        ? `राम राम ${first} जी 🌱\nआज ${best.market} में प्याज़ ₹${price.toLocaleString('en-IN')}/क्विंटल रहा, आपके लक्ष्य से ऊपर।\n✅ सलाह: अपना आधा स्टॉक (${Math.round(f.stored_qty_tonnes / 2)} टन) बेचें।\nFPO ${ctx.fpo.total_stored_tonnes} टन का बड़ा लॉट सीधे खरीदार के लिए जोड़ रहा है, समन्वयक आपसे बात करेंगे।`
        : `राम राम ${first} जी 🌱\nआज ${best ? best.market : 'मंडी'} में प्याज़ ₹${price.toLocaleString('en-IN')}/क्विंटल रहा, भाव बढ़ रहा है पर लक्ष्य से कम है।\n✅ सलाह: अभी प्याज़ चाळ में रोककर रखें।\n1. परसों बारिश से पहले चाळ की बारिश वाली तरफ़ तिरपाल लगाएँ, हवा आने दें।\n2. सड़े और अंकुरित प्याज़ आज ही छाँटें।`,
      data_gaps: [],
    };
  }
  return {
    farmer_id: f.farmer_id, action: 'FARM_ALERT', priority: 'HIGH', suggested_sell_qty_tonnes: 0, aggregation_alert: false,
    reasoning_en: `Crop at ${f.crop_stage} (${f.days_after_transplant} DAT); rain and RH above 85% forecast on day 2 raise purple blotch risk; last N dose window closes at 60 DAT.`,
    whatsapp_hi: `नमस्ते ${first} जी 🌱\nपरसों हल्की बारिश और ज़्यादा नमी रहेगी, बैंगनी धब्बा रोग का खतरा है।\n✅ सलाह: कल ही बचाव के उपाय करें।\n1. छिड़काव के लिए KVK/कृषि सहायक से सलाह लें।\n2. बारिश हो तो अगली सिंचाई न करें।\n3. आखिरी नाइट्रोजन खाद 60 दिन से पहले, मिट्टी जाँच के अनुसार दें।`,
    data_gaps: [],
  };
}

/** WhatsApp webhook POST bodies. */
function webhook(messages = [], statuses = [], phoneNumberId = 'PASTE_PHONE_NUMBER_ID') {
  return {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'WABA_ID',
      changes: [{
        field: 'messages',
        value: {
          messaging_product: 'whatsapp',
          metadata: { display_phone_number: '15550000000', phone_number_id: phoneNumberId },
          ...(messages.length ? { contacts: messages.map((m) => ({ wa_id: m.from, profile: { name: 'Test' } })), messages } : {}),
          ...(statuses.length ? { statuses } : {}),
        },
      }],
    }],
  };
}
const ts = () => String(Math.floor(Date.now() / 1000));
const msg = {
  text: (from, body) => ({ from, id: `wamid.in.${Math.random().toString(36).slice(2)}`, timestamp: ts(), type: 'text', text: { body } }),
  button: (from, payload, text) => ({ from, id: 'wamid.in.btn', timestamp: ts(), type: 'button', button: { payload, text } }),
  interactive: (from, id, title) => ({ from, id: 'wamid.in.int', timestamp: ts(), type: 'interactive', interactive: { type: 'button_reply', button_reply: { id, title } } }),
  audio: (from) => ({ from, id: 'wamid.in.audio', timestamp: ts(), type: 'audio', audio: { id: 'media1', mime_type: 'audio/ogg' } }),
};
const status = (id, s) => ({ id, status: s, timestamp: ts(), recipient_id: '919876543210' });

module.exports = { iso, dmy, farmers, agmarknet, openweather, openmeteo, priceHistory, claudeResponse, geminiResponse, promptOf, adviceInput, aiResponse, mockAi, mockDecision, webhook, msg, status };
