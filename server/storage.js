// How long stored onions can still be kept, how much is lost while waiting,
// and the price needed to break even. Rule-of-thumb numbers from Indian
// onion storage practice (ventilated chawl, NHRDF / ICAR-DOGR guidance);
// shown to the farmer as approximate.
'use strict';

// Safe storage months by harvest season and storage type.
const SAFE_MONTHS = {
  RABI: { CHAWL: 6, HOUSE: 4, HEAP: 2, COLD: 8 },
  LATE_KHARIF: { CHAWL: 3, HOUSE: 2, HEAP: 1, COLD: 4 },
  KHARIF: { CHAWL: 1, HOUSE: 1, HEAP: 0.5, COLD: 2 },
};
// Weight loss + rot + sprouting per month in good conditions.
const MONTHLY_LOSS_PCT = { CHAWL: 4, HOUSE: 6, HEAP: 9, COLD: 1.5 };
const CONDITION_CAP = { GOOD: Infinity, SPROUTING: 0.5, ROTTING: 0.25 };

const SEASONS = Object.keys(SAFE_MONTHS);
const TYPES = Object.keys(MONTHLY_LOSS_PCT);
const CONDITIONS = Object.keys(CONDITION_CAP);
const round1 = (x) => Math.round(x * 10) / 10;

/** Harvest season guessed from the month storage started (IST month 1-12). */
function seasonFromMonth(m) {
  if (m >= 3 && m <= 6) return 'RABI'; // harvested Mar-May
  if (m >= 1 && m <= 2) return 'LATE_KHARIF'; // harvested Jan-Feb
  return 'KHARIF'; // harvested Oct-Dec
}

/** Hot or humid weather speeds up rot and sprouting. */
function harshWeather(weather = [], month) {
  const monsoon = month >= 6 && month <= 9;
  const humid = weather.some((d) => (d.rh_max_pct ?? 0) >= 90 || (d.rain_mm ?? 0) >= 10);
  const hot = weather.some((d) => (d.tmax_c ?? 0) >= 38);
  return { monsoon, humid, hot, harsh: monsoon || humid || hot };
}

/**
 * @param {object} s { qty_tonnes, season, storage_type, months_stored, condition, price_rs_qtl, month, weather }
 */
function storagePlan(s) {
  const season = SEASONS.includes(s.season) ? s.season : 'RABI';
  const type = TYPES.includes(s.storage_type) ? s.storage_type : 'CHAWL';
  const condition = CONDITIONS.includes(s.condition) ? s.condition : 'GOOD';
  const stored = Math.max(0, Number(s.months_stored) || 0);
  const qty = Math.max(0, Number(s.qty_tonnes) || 0);
  const w = harshWeather(s.weather, s.month);

  const safeTotal = SAFE_MONTHS[season][type];
  const monthsLeft = round1(Math.max(0, Math.min(safeTotal - stored, CONDITION_CAP[condition])));
  let loss = MONTHLY_LOSS_PCT[type];
  if (w.harsh) loss *= 1.5;
  if (stored >= 4) loss *= 1.3;
  if (condition === 'SPROUTING') loss *= 1.5;
  if (condition === 'ROTTING') loss *= 2.5;
  loss = round1(Math.min(loss, 30));

  const price = Number(s.price_rs_qtl) || 0;
  const scenarios = [1, 2, 3].filter((m) => m <= Math.max(monthsLeft, 0) + 1e-9).map((m) => {
    const keep = (1 - loss / 100) ** m;
    return {
      months: m,
      qty_left_tonnes: round1(qty * keep),
      loss_pct: round1((1 - keep) * 100),
      break_even_rs_qtl: price ? Math.round(price / keep / 10) * 10 : null,
    };
  });

  let status = 'OK';
  if (monthsLeft <= 0.25 || condition === 'ROTTING') status = 'SELL_NOW';
  else if (monthsLeft <= 1 || condition === 'SPROUTING') status = 'SELL_SOON';

  return {
    season,
    storage_type: type,
    condition,
    months_stored: round1(stored),
    safe_months_total: safeTotal,
    months_left: monthsLeft,
    monthly_loss_pct: loss,
    status,
    weather_risk: w,
    scenarios,
    approximate: true,
  };
}

module.exports = { storagePlan, seasonFromMonth, harshWeather, SAFE_MONTHS, MONTHLY_LOSS_PCT, SEASONS, TYPES, CONDITIONS };
