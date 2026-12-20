// n8n Code node "Make Price History Row" (Run Once for All Items)
// One row per day for the Price_History tab. Also stores today's market and
// weather context as JSON so the reply workflow can answer questions without
// calling the APIs again.
/* @include helpers */

const cfg = $('Config').first().json;
const today = todayIST();
const agm = $('Agmarknet Prices').first().json || {};
const wx = $('OpenWeather Forecast').first().json || {};

const { markets, best, avg } = summarizeMandis(agm.records || [], cfg.MANDIS, cfg.STATE);
const forecast = dailyForecast(wx);

let history = [];
try {
  history = $('Read Price History').all().map((i) => i.json).filter((h) => h.date);
} catch (e) {
  history = [];
}
const trend = priceTrend(history, avg, today);

if (!best) return []; // no prices today: don't write an empty row

return [{
  json: {
    date: today,
    best_mandi: best.market,
    best_modal: best.modal,
    avg_modal: avg,
    mandis_json: JSON.stringify(markets),
    context_json: JSON.stringify({
      market: {
        best_mandi: best,
        all_mandis: markets,
        avg_modal_rs_qtl: avg,
        change_7d_pct: trend.change_7d_pct,
        last_5_days_avg: trend.last_5_days_avg,
      },
      weather_5day: forecast,
    }),
  },
}];
