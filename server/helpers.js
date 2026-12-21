// The shared helper functions (src/lib/helpers.js) as a module, for the web app.
'use strict';
const { HELPERS_SRC } = require('./generated');

// eslint-disable-next-line no-new-func
module.exports = new Function(`${HELPERS_SRC}
return { num, todayIST, toISODate, daysBetween, cropStage, pick, dailyForecast, buildAiRequest, parseAiResponse, wordCount };`)();
