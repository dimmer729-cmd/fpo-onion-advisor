// ---------------------------------------------------------------------------
// Shared helpers. scripts/build.js copies this file into every n8n Code node
// that contains the include marker (see build.js). n8n Code nodes cannot
// import local files, so this is how the logic stays in one place.
// ---------------------------------------------------------------------------

const IST_OFFSET_MS = 5.5 * 3600 * 1000;

/** Number from a sheet cell or API string ("2,350" -> 2350). Empty -> 0. */
function num(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  const n = Number(String(v ?? '').replace(/[,₹\s]/g, ''));
  return Number.isFinite(n) ? n : 0;
}

/** YYYY-MM-DD for "now" in India. */
function todayIST(now = Date.now()) {
  return new Date(now + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** ISO timestamp with +05:30 offset, for logs a person reads. */
function nowISTString(now = Date.now()) {
  return new Date(now + IST_OFFSET_MS).toISOString().replace('Z', '+05:30').replace(/\.\d{3}/, '');
}

/**
 * Parse a date from Google Sheets or Agmarknet into "YYYY-MM-DD".
 * Accepts: 2026-12-05, 05/12/2026 (DD/MM/YYYY), 2026-12-05T10:00..., and
 * Sheets serial numbers (days since 1899-12-30). Returns null if empty/invalid.
 */
function toISODate(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'number' && v > 20000 && v < 80000) {
    return new Date(Date.UTC(1899, 11, 30) + v * 86400000).toISOString().slice(0, 10);
  }
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return null;
}

/** Whole days from date a to date b (both YYYY-MM-DD). null if either missing. */
function daysBetween(a, b) {
  const da = toISODate(a), db = toISODate(b);
  if (!da || !db) return null;
  return Math.round((Date.parse(db) - Date.parse(da)) / 86400000);
}

/** Digits only, Indian numbers get the 91 prefix. */
function normalizePhone(v) {
  let d = String(v ?? '').replace(/\D/g, '');
  if (d.length === 10) d = '91' + d;
  if (d.length === 11 && d.startsWith('0')) d = '91' + d.slice(1);
  return d;
}

function yes(v) {
  return ['Y', 'YES', 'TRUE', '1'].includes(String(v ?? '').trim().toUpperCase());
}

/** Crop stage from sowing/transplant dates (rabi/kharif transplanted onion). */
function cropStage(f, today) {
  if (f.crop_stage_override) return String(f.crop_stage_override).trim().toUpperCase();
  const status = String(f.crop_status || '').trim().toUpperCase();
  if (status === 'STORED' || status === 'NONE' || status === 'HARVESTED') return status === 'HARVESTED' ? 'STORED' : status;
  const dat = daysBetween(f.transplant_date, today);
  const das = daysBetween(f.nursery_sowing_date, today);
  if (dat === null || dat < 0) return das !== null && das >= 0 ? 'NURSERY' : 'PRE_SOWING';
  if (dat <= 20) return 'ESTABLISHMENT';
  if (dat <= 50) return 'VEGETATIVE';
  if (dat <= 75) return 'BULB_INITIATION';
  if (dat <= 100) return 'BULB_DEVELOPMENT';
  if (dat <= 125) return 'MATURITY';
  return 'HARVEST_DUE';
}

/** Read a field that may come in several spellings (Agmarknet changed case over time). */
function pick(r, ...keys) {
  for (const k of keys) if (r[k] !== undefined && r[k] !== null && r[k] !== '') return r[k];
  return undefined;
}

/**
 * Latest price per watched mandi. When a mandi reports several varieties on the
 * same day, the modal prices are averaged. Implausible prices are ignored.
 * Prices are Rs per quintal.
 */
function summarizeMandis(records, mandis, state) {
  const watched = (mandis || []).map((m) => m.toLowerCase());
  const rows = [];
  for (const r of records || []) {
    const commodity = String(pick(r, 'commodity', 'Commodity') || '');
    if (!/onion/i.test(commodity)) continue;
    const rState = String(pick(r, 'state', 'State') || '');
    if (state && rState && rState.toLowerCase() !== state.toLowerCase()) continue;
    const market = String(pick(r, 'market', 'Market') || '').trim();
    if (!market) continue;
    const date = toISODate(pick(r, 'arrival_date', 'Arrival_Date'));
    const modal = num(pick(r, 'modal_price', 'Modal_Price', 'Modal_x0020_Price'));
    if (!date || !modal) continue;
    rows.push({
      market,
      district: pick(r, 'district', 'District') || '',
      arrival_date: date,
      variety: pick(r, 'variety', 'Variety') || '',
      min: num(pick(r, 'min_price', 'Min_Price', 'Min_x0020_Price')),
      max: num(pick(r, 'max_price', 'Max_Price', 'Max_x0020_Price')),
      modal,
      _n: 1,
    });
  }
  // Agmarknet has data-entry errors (e.g. Rs 10/qtl). Drop prices under
  // Rs 100/qtl, and, with 3+ records, under a fifth of the median.
  const sorted = rows.map((x) => x.modal).sort((a, b) => a - b);
  const median = sorted.length ? (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2 : 0;
  const floor = Math.max(100, sorted.length >= 3 ? median / 5 : 0);
  const latest = {};
  for (const row of rows) {
    if (row.modal < floor) continue;
    if (watched.length && !watched.some((w) => row.market.toLowerCase().includes(w))) continue;
    const cur = latest[row.market];
    if (!cur || row.arrival_date > cur.arrival_date) latest[row.market] = row;
    else if (row.arrival_date === cur.arrival_date) {
      cur.modal = Math.round((cur.modal * cur._n + row.modal) / (cur._n + 1));
      cur.min = Math.min(cur.min || row.min, row.min || cur.min);
      cur.max = Math.max(cur.max, row.max);
      cur._n += 1;
    }
  }
  const markets = Object.values(latest)
    .map(({ _n, ...m }) => m)
    .sort((a, b) => b.modal - a.modal);
  const avg = markets.length ? Math.round(markets.reduce((s, m) => s + m.modal, 0) / markets.length) : null;
  return { markets, best: markets[0] || null, avg };
}

/** 7-day change and last 5 days from Price_History rows ({date, avg_modal}). */
function priceTrend(history, todayAvg, today) {
  const rows = (history || [])
    .map((h) => ({ date: toISODate(h.date), avg_modal: num(h.avg_modal) }))
    .filter((h) => h.date && h.avg_modal && h.date < today)
    .sort((a, b) => a.date.localeCompare(b.date));
  // Reference row: the one closest to 7 days ago (6-9 days accepted).
  const ref = rows
    .map((h) => ({ ...h, d: daysBetween(h.date, today) }))
    .filter((h) => h.d >= 6 && h.d <= 9)
    .sort((a, b) => Math.abs(a.d - 7) - Math.abs(b.d - 7))[0];
  const change7d = ref && todayAvg ? +(((todayAvg - ref.avg_modal) / ref.avg_modal) * 100).toFixed(1) : null;
  return { change_7d_pct: change7d, last_5_days_avg: rows.slice(-5) };
}

/**
 * Weather -> one row per IST day, for the next 5 days.
 * Accepts Open-Meteo (`daily` arrays, requested with timezone=Asia/Kolkata)
 * or OpenWeather 5-day/3-hour (`list`).
 */
function dailyForecast(wx, now = Date.now()) {
  const today = todayIST(now);
  if (wx && wx.daily && Array.isArray(wx.daily.time)) {
    const D = wx.daily;
    const at = (key, i) => (Array.isArray(D[key]) && D[key][i] !== null && D[key][i] !== undefined ? Number(D[key][i]) : null);
    const round1 = (v) => (v === null ? null : +v.toFixed(1));
    return D.time
      .map((date, i) => ({
        date,
        tmax_c: round1(at('temperature_2m_max', i)),
        tmin_c: round1(at('temperature_2m_min', i)),
        rain_mm: round1(at('precipitation_sum', i) ?? 0),
        rain_prob_pct: at('precipitation_probability_max', i) ?? 0,
        rh_avg_pct: at('relative_humidity_2m_mean', i) === null ? null : Math.round(at('relative_humidity_2m_mean', i)),
        rh_max_pct: at('relative_humidity_2m_max', i) === null ? null : Math.round(at('relative_humidity_2m_max', i)),
        wind_max_ms: round1(at('wind_speed_10m_max', i)),
      }))
      .filter((d) => d.date >= today)
      .slice(0, 5);
  }
  const days = {};
  for (const s of (wx && wx.list) || []) {
    const day = new Date(s.dt * 1000 + IST_OFFSET_MS).toISOString().slice(0, 10);
    const d = (days[day] = days[day] || { date: day, tmax: -99, tmin: 99, rain: 0, rhSum: 0, rhMax: 0, n: 0, pop: 0, wind: 0 });
    const m = s.main || {};
    d.tmax = Math.max(d.tmax, m.temp_max ?? m.temp ?? -99);
    d.tmin = Math.min(d.tmin, m.temp_min ?? m.temp ?? 99);
    d.rain += (s.rain && s.rain['3h']) || 0;
    d.rhSum += m.humidity || 0;
    d.rhMax = Math.max(d.rhMax, m.humidity || 0);
    d.n += 1;
    d.pop = Math.max(d.pop, s.pop || 0);
    d.wind = Math.max(d.wind, (s.wind && s.wind.speed) || 0);
  }
  return Object.values(days)
    .filter((d) => d.date >= today) // the first slot can belong to a day that is already over
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, 5)
    .map((d) => ({
      date: d.date,
      tmax_c: +d.tmax.toFixed(1),
      tmin_c: +d.tmin.toFixed(1),
      rain_mm: +d.rain.toFixed(1),
      rain_prob_pct: Math.round(d.pop * 100),
      rh_avg_pct: Math.round(d.rhSum / d.n),
      rh_max_pct: d.rhMax,
      wind_max_ms: +d.wind.toFixed(1),
    }));
}

function forecastSummary(forecast) {
  return (forecast || [])
    .slice(0, 3)
    .map((d) => `${d.date.slice(5)}: ${d.tmin_c}-${d.tmax_c}C, ${d.rain_mm}mm (${d.rain_prob_pct}%), RH${d.rh_avg_pct}%`)
    .join(' | ');
}

// ---------------------------------------------------------------------------
// AI provider: Gemini (default) or Claude. The request body is built here and
// the HTTP node only posts it, so switching provider is one setting.
// ---------------------------------------------------------------------------

/** Request body for the configured AI provider. */
function buildAiRequest(cfg, userPrompt) {
  const provider = String(cfg.AI_PROVIDER || 'gemini').toLowerCase();
  if (provider === 'claude') {
    return {
      model: cfg.CLAUDE_MODEL,
      max_tokens: 16000,
      thinking: { type: 'adaptive' },
      output_config: { effort: cfg.CLAUDE_EFFORT || 'medium', format: { type: 'json_schema', schema: cfg.ADVISORY_SCHEMA } },
      fallbacks: 'default',
      system: [{ type: 'text', text: cfg.SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: userPrompt }],
    };
  }
  return {
    systemInstruction: { parts: [{ text: cfg.SYSTEM_PROMPT }] },
    contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
    generationConfig: {
      responseMimeType: 'application/json',
      responseJsonSchema: cfg.ADVISORY_SCHEMA,
      maxOutputTokens: 8192,
    },
  };
}

/**
 * Parse a Gemini or Claude response (or an n8n error item) into
 * { decision, model, input_tokens, output_tokens }. Throws with a short reason.
 */
function parseAiResponse(res) {
  res = res || {};
  if (res.error) {
    const e = res.error;
    const msg = typeof e === 'string' ? e : `${e.status || e.type || e.code || ''} ${e.message || JSON.stringify(e)}`;
    throw new Error(`api_error: ${msg.trim()}`.slice(0, 300));
  }
  let text = '';
  let model = res.modelVersion || res.model || '';
  let input = '';
  let output = '';
  if (Array.isArray(res.candidates) || res.promptFeedback) {
    // Gemini generateContent
    if (res.promptFeedback && res.promptFeedback.blockReason) throw new Error(`blocked: ${res.promptFeedback.blockReason}`);
    const c = (res.candidates || [])[0];
    if (!c) throw new Error('no_candidate');
    if (c.finishReason && !['STOP', 'FINISH_REASON_UNSPECIFIED'].includes(c.finishReason)) throw new Error(`finish_reason: ${c.finishReason}`);
    text = ((c.content && c.content.parts) || []).filter((p) => !p.thought && typeof p.text === 'string').map((p) => p.text).join('');
    const u = res.usageMetadata || {};
    input = u.promptTokenCount ?? '';
    output = (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0) || '';
  } else {
    // Claude Messages API
    if (res.stop_reason === 'refusal') throw new Error(`refusal: ${JSON.stringify(res.stop_details || {})}`);
    if (res.stop_reason === 'max_tokens') throw new Error('max_tokens');
    const block = (res.content || []).find((b) => b.type === 'text');
    text = block ? block.text : '';
    if (res.usage) { input = res.usage.input_tokens; output = res.usage.output_tokens; }
  }
  if (!text.trim()) throw new Error('empty_response');
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let decision;
  try { decision = JSON.parse(cleaned); } catch (e) { throw new Error('bad_json'); }
  return { decision, model, input_tokens: input, output_tokens: output };
}

function wordCount(s) {
  return String(s || '').trim().split(/\s+/).filter(Boolean).length;
}

/**
 * WhatsApp template variables may not contain newlines, tabs or more than 4
 * spaces in a row, and the whole body must stay under 1024 characters.
 */
function toTemplateText(s, maxLen = 880) {
  let t = String(s || '')
    .replace(/[\r\n\t]+/g, ' • ')
    .replace(/ {2,}/g, ' ')
    .trim();
  if (t.length > maxLen) {
    const cut = t.slice(0, maxLen);
    const stop = Math.max(cut.lastIndexOf('।'), cut.lastIndexOf('•'), cut.lastIndexOf('.'));
    t = (stop > maxLen * 0.6 ? cut.slice(0, stop + 1) : cut).trim();
  }
  return t;
}

const BUTTONS = {
  HOLD: [['HOLD_OK', 'रोकना है'], ['SELL_REQ', 'बेचना है'], ['ASK', 'सवाल पूछना है']],
  SELL: [['SELL_REQ', 'हाँ, बेचना है'], ['HOLD_OK', 'अभी नहीं'], ['ASK', 'सवाल पूछना है']],
  FARM_ALERT: [['DONE', 'काम हो गया'], ['HELP', 'मदद चाहिए'], ['ASK', 'सवाल पूछना है']],
};

/** Approved template buttons are fixed in the template; these are their payload ids, in order. */
const TEMPLATE_BUTTON_IDS = {
  kisan_salah_daily: ['SELL_REQ', 'HOLD_OK', 'ASK'],
  kisan_kheti_alert: ['DONE', 'HELP', 'ASK'],
};

function buttonPayloadId(id, farmerId, date) {
  return `${id}|${farmerId}|${date}`;
}

function waInteractive(to, bodyText, buttons, farmerId, date, headerText, footerText) {
  const interactive = {
    type: 'button',
    body: { text: String(bodyText).slice(0, 1024) },
    action: {
      buttons: buttons.slice(0, 3).map(([id, title]) => ({
        type: 'reply',
        reply: { id: buttonPayloadId(id, farmerId, date), title: title.slice(0, 20) },
      })),
    },
  };
  if (headerText) interactive.header = { type: 'text', text: headerText.slice(0, 60) };
  if (footerText) interactive.footer = { text: footerText.slice(0, 60) };
  return { messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'interactive', interactive };
}

function waText(to, body) {
  return { messaging_product: 'whatsapp', recipient_type: 'individual', to, type: 'text', text: { preview_url: false, body: String(body).slice(0, 4096) } };
}

/** Template message. params = body variables in order; buttonIds = quick-reply payload ids. */
function waTemplate(to, name, params, buttonIds, farmerId, date) {
  const components = [
    { type: 'body', parameters: params.map((p) => ({ type: 'text', text: toTemplateText(p) || '-' })) },
  ];
  (buttonIds || []).forEach((id, index) => {
    components.push({
      type: 'button',
      sub_type: 'quick_reply',
      index: String(index),
      parameters: [{ type: 'payload', payload: buttonPayloadId(id, farmerId, date) }],
    });
  });
  return { messaging_product: 'whatsapp', to, type: 'template', template: { name, language: { code: 'hi' }, components } };
}

/** Where a message really goes, given SEND_MODE. Returns null when nothing should be sent. */
function recipient(cfg, phone) {
  const mode = String(cfg.SEND_MODE || 'DRY_RUN').toUpperCase();
  if (mode === 'LOG_ONLY') return null;
  if (mode === 'DRY_RUN') return normalizePhone(cfg.ADMIN_PHONE);
  return normalizePhone(phone) || null;
}

/** True if the farmer wrote to us in the last 23.5 h (free-form messages allowed). */
function inServiceWindow(lastInboundAt, now = Date.now()) {
  if (!lastInboundAt) return false;
  const t = Date.parse(String(lastInboundAt));
  return Number.isFinite(t) && now - t < 23.5 * 3600 * 1000;
}

function firstName(name) {
  return String(name || '').trim().split(/\s+/)[0] || 'किसान';
}
