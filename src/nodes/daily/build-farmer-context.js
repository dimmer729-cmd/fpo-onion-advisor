// n8n Code node "Build Farmer Context" (Run Once for All Items)
// Inputs (by node name): Config, Read Farmers, Agmarknet Prices, OpenWeather Forecast, Read Price History
// Output: one item per active, opted-in farmer, carrying the ready-to-send Claude request.
/* @include helpers */

const cfg = $('Config').first().json;
const today = todayIST();

const farmers = $('Read Farmers').all()
  .map((i) => i.json)
  .filter((f) => f.farmer_id && yes(f.active) && yes(f.opt_in));

const agm = $('Agmarknet Prices').first().json || {};
const wx = $('OpenWeather Forecast').first().json || {};
let history = [];
try {
  history = $('Read Price History').all().map((i) => i.json).filter((h) => h.date);
} catch (e) {
  history = [];
}

// ---- market ----
const { markets, best, avg } = summarizeMandis(agm.records || [], cfg.MANDIS, cfg.STATE);
const trend = priceTrend(history, avg, today);
const market = {
  best_mandi: best,
  all_mandis: markets,
  avg_modal_rs_qtl: avg,
  change_7d_pct: trend.change_7d_pct,
  last_5_days_avg: trend.last_5_days_avg,
  price_unit: 'Rs per quintal (100 kg)',
};

// ---- weather ----
const forecast = dailyForecast(wx);

// ---- FPO totals & deterministic aggregation trigger ----
const fpoStock = +farmers.reduce((s, f) => s + num(f.stored_qty_tonnes), 0).toFixed(2);
const bestPrice = best ? best.modal : 0;

const dataGaps = [];
if (!best) dataGaps.push('no_mandi_price');
if (!forecast.length) dataGaps.push('no_weather_forecast');

return farmers.map((f) => {
  const stock = num(f.stored_qty_tonnes);
  const target = num(f.target_sell_price_rs_qtl);
  const aggregationTrigger = stock > 0 && target > 0 && bestPrice >= target && fpoStock >= num(cfg.MIN_BULK_TONNES);
  const storageStart = toISODate(f.storage_start_date);

  const ctx = {
    mode: 'DAILY_ADVISORY',
    today,
    farmer: {
      farmer_id: String(f.farmer_id),
      name: f.name,
      village: f.village || '',
      land_acres: num(f.land_acres),
      variety: f.variety || '',
      irrigation_type: f.irrigation_type || '',
      soil_type: f.soil_type || '',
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
    market,
    weather_5day: forecast,
    fpo: {
      name: cfg.FPO_NAME,
      total_stored_tonnes: fpoStock,
      min_bulk_tonnes: num(cfg.MIN_BULK_TONNES),
      storage_loss_pct_per_month: num(cfg.STORAGE_LOSS_PCT_PER_MONTH),
    },
    computed_flags: { aggregation_trigger: aggregationTrigger },
    known_data_gaps: dataGaps,
  };

  const userPrompt = `<advisory_input>\n${JSON.stringify(ctx, null, 1)}\n</advisory_input>`;

  return {
    json: {
      farmer_id: String(f.farmer_id),
      name: f.name,
      phone: normalizePhone(f.phone_e164),
      last_inbound_at: f.last_inbound_at || '',
      last_action: f.last_action || '',
      recent_advisories: String(f.recent_advisories || ''),
      today,
      crop_stage: ctx.farmer.crop_stage,
      days_after_transplant: ctx.farmer.days_after_transplant,
      stock,
      target,
      fpo_stock: fpoStock,
      aggregation_trigger: aggregationTrigger,
      best_mandi: best ? best.market : '',
      best_price: bestPrice,
      avg_modal: avg,
      change_7d_pct: trend.change_7d_pct,
      forecast_summary: forecastSummary(forecast),
      claude_request: {
        model: cfg.CLAUDE_MODEL,
        max_tokens: 16000,
        thinking: { type: 'adaptive' },
        output_config: {
          effort: cfg.CLAUDE_EFFORT || 'medium',
          format: { type: 'json_schema', schema: cfg.ADVISORY_SCHEMA },
        },
        fallbacks: 'default',
        system: [{ type: 'text', text: cfg.SYSTEM_PROMPT, cache_control: { type: 'ephemeral' } }],
        messages: [{ role: 'user', content: userPrompt }],
      },
    },
  };
});
