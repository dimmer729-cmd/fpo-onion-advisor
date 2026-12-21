#!/usr/bin/env node
// Builds the three importable n8n workflows from:
//   config/settings.json (or settings.example.json), prompts/*, src/lib/helpers.js, src/nodes/**
// Output: n8n/workflows/*.json
//
//   node scripts/build.js            build
//   node scripts/build.js --check    build in memory and fail if the files on disk differ

'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

// ---------------------------------------------------------------- inputs
function loadSettings() {
  const own = path.join(ROOT, 'config/settings.json');
  const file = fs.existsSync(own) ? own : path.join(ROOT, 'config/settings.example.json');
  const s = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const k of Object.keys(s)) if (k.startsWith('_')) delete s[k];
  return { settings: s, file: path.relative(ROOT, file) };
}

const HELPERS = read('src/lib/helpers.js');

/** Inline helpers into a Code node source. */
function code(rel) {
  return inline(read(rel));
}
function inline(src) {
  return src.replace('/* @include helpers */', HELPERS.trim());
}
/** Split a multi-node source file on "// ==== node: <name>" markers. */
function codeParts(rel) {
  const parts = {};
  const chunks = read(rel).split(/^\/\/ ==== node: (.+)$/m);
  for (let i = 1; i < chunks.length; i += 2) parts[chunks[i].trim()] = inline(chunks[i + 1].trim() + '\n');
  return parts;
}

function buildSystemPrompt(s) {
  return read('prompts/system-prompt.md')
    .replace('{{APPROVED_VARIETIES}}', s.APPROVED_VARIETIES)
    .replace('{{APPROVED_INPUTS}}', s.APPROVED_INPUTS)
    .trim();
}

function configCode(s) {
  const schema = JSON.parse(read('prompts/advisory-schema.json'));
  const settings = { ...s };
  delete settings.APPROVED_VARIETIES;
  delete settings.APPROVED_INPUTS;
  return [
    '// n8n Code node "Config" (Run Once for All Items)',
    '// Edit values here after import, or edit config/settings.json and rebuild.',
    '// Nothing here is secret: API keys live in n8n credentials.',
    `const SETTINGS = ${JSON.stringify(settings, null, 2)};`,
    '',
    '// The agent system prompt (prompts/system-prompt.md with the approved lists filled in).',
    `const SYSTEM_PROMPT = ${JSON.stringify(buildSystemPrompt(s))};`,
    '',
    '// Structured-output schema the AI reply must match (prompts/advisory-schema.json).',
    `const ADVISORY_SCHEMA = ${JSON.stringify(schema, null, 2)};`,
    '',
    'return [{ json: { ...SETTINGS, SYSTEM_PROMPT, ADVISORY_SCHEMA } }];',
    '',
  ].join('\n');
}

// ---------------------------------------------------------------- node factory
const CREDS = {
  sheets: { googleSheetsOAuth2Api: { id: 'fpoGoogleSheets1', name: 'FPO Google Sheets' } },
  anthropic: { httpHeaderAuth: { id: 'fpoAnthropicKey1', name: 'Anthropic API Key' } },
  gemini: { httpHeaderAuth: { id: 'fpoGeminiKey0001', name: 'Gemini API Key' } },
  whatsapp: { httpHeaderAuth: { id: 'fpoWhatsAppTok01', name: 'WhatsApp Cloud API Token' } },
  datagov: { httpQueryAuth: { id: 'fpoDataGovKey001', name: 'data.gov.in API Key' } },
  openweather: { httpQueryAuth: { id: 'fpoOpenWeather01', name: 'OpenWeather API Key' } },
};

function uuid(seed) {
  const h = crypto.createHash('sha1').update(seed).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

class Flow {
  constructor(name, id) {
    this.name = name;
    this.id = id;
    this.nodes = [];
    this.connections = {};
  }
  add(name, type, typeVersion, parameters, position, extra = {}) {
    this.nodes.push({ parameters, id: uuid(`${this.id}/${name}`), name, type, typeVersion, position, ...extra });
    return name;
  }
  connect(from, to, fromOutput = 0, toInput = 0) {
    const c = (this.connections[from] = this.connections[from] || { main: [] });
    while (c.main.length <= fromOutput) c.main.push([]);
    c.main[fromOutput].push({ node: to, type: 'main', index: toInput });
  }
  chain(...names) {
    for (let i = 0; i < names.length - 1; i++) this.connect(names[i], names[i + 1]);
  }
  toJSON(settings = {}) {
    return {
      id: this.id,
      name: this.name,
      nodes: this.nodes,
      connections: this.connections,
      active: false,
      settings: { executionOrder: 'v1', timezone: 'Asia/Kolkata', saveManualExecutions: true, ...settings },
      pinData: {},
      meta: { templateCredsSetupCompleted: false },
      tags: [],
    };
  }
}

const codeNode = (f, name, jsCode, pos, mode = 'runOnceForAllItems', extra = {}) =>
  f.add(name, 'n8n-nodes-base.code', 2, mode === 'runOnceForEachItem' ? { mode, jsCode } : { jsCode }, pos, extra);

const sheetDoc = { __rl: true, mode: 'id', value: "={{ $('Config').first().json.GOOGLE_SHEET_ID }}" };
const sheetTab = (tab) => ({ __rl: true, mode: 'name', value: tab });

function sheetsRead(f, name, tab, pos, extra = {}) {
  return f.add(name, 'n8n-nodes-base.googleSheets', 4.5,
    { operation: 'read', documentId: sheetDoc, sheetName: sheetTab(tab), options: {} },
    pos, { credentials: CREDS.sheets, ...extra });
}
function sheetsWrite(f, name, operation, tab, pos, matchingColumns = [], extra = {}) {
  return f.add(name, 'n8n-nodes-base.googleSheets', 4.5, {
    operation,
    documentId: sheetDoc,
    sheetName: sheetTab(tab),
    columns: { mappingMode: 'autoMapInputData', value: {}, matchingColumns, schema: [] },
    options: { cellFormat: 'RAW', handlingExtraData: 'ignoreIt' },
  }, pos, { credentials: CREDS.sheets, ...extra });
}
function waSend(f, name, pos, extra = {}) {
  return f.add(name, 'n8n-nodes-base.httpRequest', 4.2, {
    method: 'POST',
    url: "=https://graph.facebook.com/{{ $('Config').first().json.GRAPH_API_VERSION }}/{{ $('Config').first().json.WA_PHONE_NUMBER_ID }}/messages",
    authentication: 'genericCredentialType',
    genericAuthType: 'httpHeaderAuth',
    sendBody: true,
    specifyBody: 'json',
    jsonBody: '={{ JSON.stringify($json.wa_payload) }}',
    options: {
      batching: { batch: { batchSize: 5, batchInterval: 1000 } },
      timeout: 30000,
      response: { response: { neverError: true } },
    },
  }, pos, { credentials: CREDS.whatsapp, retryOnFail: true, maxTries: 2, waitBetweenTries: 3000, onError: 'continueRegularOutput', ...extra });
}
/**
 * The AI call. The request body is built in the Code nodes (buildAiRequest in
 * helpers.js); this node only posts it to the configured provider.
 * Requests are spaced to stay under the provider's per-minute limit (the
 * Gemini free tier is small), and failures are retried, then handed to the
 * parse node, which sends the farmer a safe fallback message.
 */
function aiCall(f, name, pos, s) {
  const provider = String(s.AI_PROVIDER || 'gemini').toLowerCase();
  const rpm = Math.max(1, Number(s.AI_REQUESTS_PER_MINUTE) || 8);
  const common = {
    method: 'POST',
    authentication: 'genericCredentialType',
    genericAuthType: 'httpHeaderAuth',
    sendBody: true,
    specifyBody: 'json',
    jsonBody: '={{ JSON.stringify($json.ai_request) }}',
    options: {
      batching: { batch: { batchSize: 1, batchInterval: Math.ceil(60000 / rpm) } },
      timeout: 180000,
    },
  };
  const extra = { retryOnFail: true, maxTries: 3, waitBetweenTries: 5000, onError: 'continueRegularOutput' };
  if (provider === 'claude') {
    return f.add(name, 'n8n-nodes-base.httpRequest', 4.2, {
      ...common,
      url: 'https://api.anthropic.com/v1/messages',
      sendHeaders: true,
      headerParameters: {
        parameters: [
          { name: 'anthropic-version', value: '2026-10-21' },
          { name: 'anthropic-beta', value: 'server-side-fallback-2026-07-01' },
        ],
      },
    }, pos, { credentials: CREDS.anthropic, ...extra });
  }
  return f.add(name, 'n8n-nodes-base.httpRequest', 4.2, {
    ...common,
    url: "=https://generativelanguage.googleapis.com/v1beta/models/{{ $('Config').first().json.GEMINI_MODEL }}:generateContent",
  }, pos, { credentials: CREDS.gemini, ...extra });
}

/** Weather: Open-Meteo (no key) or OpenWeather (API key credential). */
function weatherNode(f, pos, s) {
  const extra = { executeOnce: true, retryOnFail: true, maxTries: 3, waitBetweenTries: 5000, onError: 'continueRegularOutput', alwaysOutputData: true };
  if (String(s.WEATHER_PROVIDER || 'openmeteo').toLowerCase() === 'openweather') {
    return f.add('Weather Forecast', 'n8n-nodes-base.httpRequest', 4.2, {
      url: 'https://api.openweathermap.org/data/2.5/forecast',
      authentication: 'genericCredentialType',
      genericAuthType: 'httpQueryAuth',
      sendQuery: true,
      queryParameters: {
        parameters: [
          { name: 'lat', value: "={{ $('Config').first().json.LAT }}" },
          { name: 'lon', value: "={{ $('Config').first().json.LON }}" },
          { name: 'units', value: 'metric' },
        ],
      },
      options: { timeout: 30000 },
    }, pos, { credentials: CREDS.openweather, ...extra });
  }
  return f.add('Weather Forecast', 'n8n-nodes-base.httpRequest', 4.2, {
    url: 'https://api.open-meteo.com/v1/forecast',
    sendQuery: true,
    queryParameters: {
      parameters: [
        { name: 'latitude', value: "={{ $('Config').first().json.LAT }}" },
        { name: 'longitude', value: "={{ $('Config').first().json.LON }}" },
        { name: 'daily', value: OPEN_METEO_DAILY },
        { name: 'timezone', value: 'Asia/Kolkata' },
        { name: 'forecast_days', value: '6' },
        { name: 'wind_speed_unit', value: 'ms' },
      ],
    },
    options: { timeout: 30000 },
  }, pos, extra);
}
const OPEN_METEO_DAILY = 'temperature_2m_max,temperature_2m_min,precipitation_sum,precipitation_probability_max,relative_humidity_2m_mean,relative_humidity_2m_max,wind_speed_10m_max';

const stringEquals = (left, right, id) => ({
  id: uuid(`cond/${id}`),
  leftValue: left,
  rightValue: right,
  operator: { type: 'string', operation: 'equals' },
});
function switchNode(f, name, field, outputs, pos) {
  return f.add(name, 'n8n-nodes-base.switch', 3.2, {
    rules: {
      values: outputs.map((o) => ({
        conditions: {
          options: { caseSensitive: true, leftValue: '', typeValidation: 'strict', version: 2 },
          conditions: [stringEquals(`={{ $json.${field} }}`, o, `${name}/${o}`)],
          combinator: 'and',
        },
        renameOutput: true,
        outputKey: o,
      })),
    },
    options: {},
  }, pos);
}
function ifTrue(f, name, expr, pos) {
  return f.add(name, 'n8n-nodes-base.if', 2.2, {
    conditions: {
      options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 },
      conditions: [{ id: uuid(`if/${name}`), leftValue: expr, rightValue: '', operator: { type: 'boolean', operation: 'true', singleValue: true } }],
      combinator: 'and',
    },
    options: {},
  }, pos);
}
function sticky(f, name, content, pos, width = 420, height = 300, color = 7) {
  return f.add(name, 'n8n-nodes-base.stickyNote', 1, { content, width, height, color }, pos);
}

// ---------------------------------------------------------------- Workflow A
function dailyWorkflow(s) {
  const f = new Flow('FPO 1 · Daily Onion Advisory', 'FpoDailyAdvisr01');
  const X = (i) => 220 * i;

  sticky(f, 'Note: How this works',
    '## Daily onion advisory\nRuns every day at **06:30 IST**.\n\n1. Reads farmers, mandi prices, weather, price history\n2. **Build Farmer Context**: crop stage, trends, FPO stock, buyer-aggregation trigger (code, not AI)\n3. **AI (Gemini by default)** decides HOLD / SELL / FARM_ALERT and writes the Hindi message\n4. **Delivery Router**: template (outside 24 h window) or buttons (inside)\n5. Logs everything to `Advisory_Logs`, updates `Farmers`\n6. Coordinator gets a bulk-lot alert when the trigger fires\n\n`SEND_MODE` in **Config**: DRY_RUN (all to admin) / LIVE / LOG_ONLY',
    [X(0) - 40, -420], 520, 360, 4);

  const trig = f.add('Every day 06:30 IST', 'n8n-nodes-base.scheduleTrigger', 1.2,
    { rule: { interval: [{ field: 'cronExpression', expression: '30 6 * * *' }] } }, [X(0), 0]);
  const cfg = codeNode(f, 'Config', configCode(s), [X(1), 0]);
  const farmers = sheetsRead(f, 'Read Farmers', 'Farmers', [X(2), 0], { executeOnce: true });
  const agm = f.add('Agmarknet Prices', 'n8n-nodes-base.httpRequest', 4.2, {
    url: `=https://api.data.gov.in/resource/{{ $('Config').first().json.AGMARKNET_RESOURCE_ID }}`,
    authentication: 'genericCredentialType',
    genericAuthType: 'httpQueryAuth',
    sendQuery: true,
    queryParameters: {
      parameters: [
        { name: 'format', value: 'json' },
        { name: 'limit', value: '1000' },
        { name: "={{ $('Config').first().json.AGMARKNET_STATE_FILTER }}", value: "={{ $('Config').first().json.STATE }}" },
        { name: "={{ $('Config').first().json.AGMARKNET_COMMODITY_FILTER }}", value: 'Onion' },
      ],
    },
    options: { timeout: 60000 },
  }, [X(3), 0], { credentials: CREDS.datagov, executeOnce: true, retryOnFail: true, maxTries: 3, waitBetweenTries: 5000, onError: 'continueRegularOutput', alwaysOutputData: true });
  const wx = weatherNode(f, [X(4), 0], s);
  const hist = sheetsRead(f, 'Read Price History', 'Price_History', [X(5), 0], { executeOnce: true, alwaysOutputData: true });
  const ctx = codeNode(f, 'Build Farmer Context', code('src/nodes/daily/build-farmer-context.js'), [X(6), 0]);
  const priceRow = codeNode(f, 'Make Price History Row', code('src/nodes/daily/price-history-row.js'), [X(7), -240]);
  const priceSave = sheetsWrite(f, 'Save Price History', 'appendOrUpdate', 'Price_History', [X(8), -240], ['date']);
  const ai = aiCall(f, 'AI Advisory', [X(7), 0], s);
  const parse = codeNode(f, 'Parse & Validate', code('src/nodes/daily/parse-validate.js'), [X(8), 0], 'runOnceForEachItem');
  const router = switchNode(f, 'Delivery Router', 'route', ['INTERACTIVE', 'TEMPLATE', 'SKIP'], [X(9), 0]);
  const sendI = waSend(f, 'WhatsApp Interactive', [X(10), -160]);
  const sendT = waSend(f, 'WhatsApp Template', [X(10), 0]);
  const merge = f.add('Merge Sends', 'n8n-nodes-base.merge', 3, { numberInputs: 3 }, [X(11), 0]);
  const logRow = codeNode(f, 'Build Log Row', code('src/nodes/daily/build-log-row.js'), [X(12), -100], 'runOnceForEachItem');
  const logSave = sheetsWrite(f, 'Append Advisory_Logs', 'append', 'Advisory_Logs', [X(13), -100]);
  const fUpd = codeNode(f, 'Build Farmer Update', code('src/nodes/daily/build-farmer-update.js'), [X(12), 100], 'runOnceForEachItem');
  const fSave = sheetsWrite(f, 'Update Farmers', 'update', 'Farmers', [X(13), 100], ['farmer_id']);
  const bulk = codeNode(f, 'Bulk Lot Summary', code('src/nodes/daily/bulk-lot-summary.js'), [X(9), 300]);
  const hasLot = ifTrue(f, 'Aggregation?', '={{ $json.has_lot }}', [X(10), 300]);
  const sendC = waSend(f, 'WhatsApp Coordinator', [X(11), 280]);

  f.chain(trig, cfg, farmers, agm, wx, hist, ctx, ai, parse, router);
  f.connect(ctx, priceRow);
  f.connect(priceRow, priceSave);
  f.connect(router, sendI, 0);
  f.connect(router, sendT, 1);
  f.connect(router, merge, 2, 2);
  f.connect(sendI, merge, 0, 0);
  f.connect(sendT, merge, 0, 1);
  f.connect(merge, logRow);
  f.connect(logRow, logSave);
  f.connect(merge, fUpd);
  f.connect(fUpd, fSave);
  f.connect(parse, bulk);
  f.connect(bulk, hasLot);
  f.connect(hasLot, sendC, 0);

  return f.toJSON({ errorWorkflow: 'FpoErrorAlerts01' });
}

// ---------------------------------------------------------------- Workflow B
function repliesWorkflow(s) {
  const f = new Flow('FPO 2 · Farmer Replies (WhatsApp webhook)', 'FpoFarmerReply01');
  const X = (i) => 220 * i;
  const se = codeParts('src/nodes/replies/side-effects.js');

  sticky(f, 'Note: Webhook setup',
    `## WhatsApp webhook\nIn Meta App → WhatsApp → Configuration set the **Callback URL** to the *Production URL* of **WA Inbound (POST)** and the **Verify token** to \`WA_VERIFY_TOKEN\` from Config. Subscribe to the **messages** field.\n\nPath: \`/webhook/${s.WEBHOOK_PATH}\` (GET = verification, POST = events).\n\nButtons → ready replies (+ coordinator alert for SELL / HELP). Free text → AI answers (max \`MAX_QUESTIONS_PER_FARMER_PER_DAY\`). Delivery receipts update \`Advisory_Logs\`.`,
    [-40, -620], 560, 300, 4);

  // GET verification
  const getHook = f.add('WA Verify (GET)', 'n8n-nodes-base.webhook', 2,
    { httpMethod: 'GET', path: s.WEBHOOK_PATH, responseMode: 'responseNode', options: {} },
    [X(0), -260], { webhookId: uuid(`webhook-get/${s.WEBHOOK_PATH}`) });
  const getCfg = codeNode(f, 'Config (GET)', configCode(s), [X(1), -260]);
  const verify = codeNode(f, 'Check Verify Token', code('src/nodes/replies/verify-token.js'), [X(2), -260]);
  const respond = f.add('Respond to Meta', 'n8n-nodes-base.respondToWebhook', 1.1, {
    respondWith: 'text',
    responseBody: '={{ $json.body }}',
    options: { responseCode: '={{ $json.status }}' },
  }, [X(3), -260]);
  f.chain(getHook, getCfg, verify, respond);

  // POST events
  const hook = f.add('WA Inbound (POST)', 'n8n-nodes-base.webhook', 2,
    { httpMethod: 'POST', path: s.WEBHOOK_PATH, responseMode: 'onReceived', options: {} },
    [X(0), 0], { webhookId: uuid(`webhook-post/${s.WEBHOOK_PATH}`) });
  const cfg = codeNode(f, 'Config', configCode(s), [X(1), 0]);
  const norm = codeNode(f, 'Normalize Webhook', code('src/nodes/replies/normalize.js'), [X(2), 0]);
  const kind = switchNode(f, 'Event Type', 'kind', ['message', 'status'], [X(3), 0]);

  const statusRows = codeNode(f, 'Status Rows', code('src/nodes/replies/status-update.js'), [X(4), 260]);
  const statusSave = sheetsWrite(f, 'Update Delivery Status', 'update', 'Advisory_Logs', [X(5), 260], ['wa_message_id'], { onError: 'continueRegularOutput' });

  const farmers = sheetsRead(f, 'Read Farmers', 'Farmers', [X(4), 0], { executeOnce: true });
  const hist = sheetsRead(f, 'Read Price History', 'Price_History', [X(5), 0], { executeOnce: true, alwaysOutputData: true });
  const plan = codeNode(f, 'Match Farmer & Plan', code('src/nodes/replies/match-farmer.js'), [X(6), 0]);
  const intent = switchNode(f, 'Intent Router', 'route', ['AI', 'DIRECT'], [X(7), 0]);

  const ai = aiCall(f, 'AI Answer', [X(8), -160], s);
  const qa = codeNode(f, 'Build QA Reply', code('src/nodes/replies/qa-reply.js'), [X(9), -160], 'runOnceForEachItem');
  const sendQa = waSend(f, 'Send QA Reply', [X(10), -160]);
  const qaLog = codeNode(f, 'Build QA Log Row', code('src/nodes/replies/qa-log-row.js'), [X(11), -160], 'runOnceForEachItem');
  const qaSave = sheetsWrite(f, 'Append QA Log', 'append', 'Advisory_Logs', [X(12), -160]);

  const sendDirect = waSend(f, 'Send Reply', [X(8), 40]);

  const coord = codeNode(f, 'Coordinator Alerts', se['Coordinator Alerts'], [X(7), 260]);
  const sendCoord = waSend(f, 'Send Coordinator Alert', [X(8), 260]);
  const fUpd = codeNode(f, 'Farmer Updates', se['Farmer Updates'], [X(7), 440]);
  const fSave = sheetsWrite(f, 'Update Farmers', 'update', 'Farmers', [X(8), 440], ['farmer_id']);
  const lUpd = codeNode(f, 'Reply Log Updates', se['Reply Log Updates'], [X(7), 620]);
  const lSave = sheetsWrite(f, 'Mark Reply in Log', 'update', 'Advisory_Logs', [X(8), 620], ['log_id'], { onError: 'continueRegularOutput' });

  f.chain(hook, cfg, norm, kind);
  f.connect(kind, farmers, 0);
  f.connect(kind, statusRows, 1);
  f.connect(statusRows, statusSave);
  f.chain(farmers, hist, plan, intent);
  f.connect(intent, ai, 0);
  f.connect(intent, sendDirect, 1);
  f.chain(ai, qa, sendQa, qaLog, qaSave);
  f.connect(plan, coord);
  f.connect(coord, sendCoord);
  f.connect(plan, fUpd);
  f.connect(fUpd, fSave);
  f.connect(plan, lUpd);
  f.connect(lUpd, lSave);

  return f.toJSON({ errorWorkflow: 'FpoErrorAlerts01' });
}

// ---------------------------------------------------------------- Workflow C
function errorWorkflow(s) {
  const f = new Flow('FPO 3 · Error Alerts', 'FpoErrorAlerts01');
  const trig = f.add('Error Trigger', 'n8n-nodes-base.errorTrigger', 1, {}, [0, 0]);
  const cfg = codeNode(f, 'Config', configCode(s), [220, 0]);
  const build = codeNode(f, 'Build Error Alert', code('src/nodes/errors/error-alert.js'), [440, 0]);
  const send = waSend(f, 'WhatsApp Admin', [660, 0]);
  f.chain(trig, cfg, build, send);
  return f.toJSON();
}

// ---------------------------------------------------------------- sheets
function sheetFiles() {
  const { tabs } = JSON.parse(read('sheets/schema.json'));
  const files = {};
  const csvCell = (v) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  for (const [tab, def] of Object.entries(tabs)) {
    const rows = [def.columns.map((c) => c[0]), ...def.samples];
    files[`sheets/${tab}.csv`] = rows.map((r) => r.map(csvCell).join(',')).join('\n') + '\n';
  }
  const spec = Object.fromEntries(Object.entries(tabs).map(([tab, def]) => [tab, { columns: def.columns, samples: def.samples }]));
  files['sheets/setup.gs'] = `/**
 * FPO Onion Advisory: one-click spreadsheet setup (generated from sheets/schema.json).
 *
 * 1. Create an empty Google Sheet.
 * 2. Extensions > Apps Script, paste this file, click Run > setupFpoSheet, allow access.
 * 3. Replace the sample farmer rows with your 15 farmers.
 *
 * Safe to run again: existing tabs keep their data; missing columns are added at the end.
 */
const SPEC = ${JSON.stringify(spec, null, 2)};

function setupFpoSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  Object.keys(SPEC).forEach(function (tab) {
    const def = SPEC[tab];
    let sh = ss.getSheetByName(tab);
    const isNew = !sh;
    if (isNew) sh = ss.insertSheet(tab);
    const headers = def.columns.map(function (c) { return c[0]; });
    const existing = sh.getLastColumn() > 0 ? sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].filter(String) : [];
    const missing = headers.filter(function (h) { return existing.indexOf(h) === -1; });
    const finalHeaders = existing.concat(missing);
    sh.getRange(1, 1, 1, finalHeaders.length).setValues([finalHeaders]).setFontWeight('bold').setBackground('#e8f0e3');
    sh.setFrozenRows(1);
    def.columns.forEach(function (c) {
      const col = finalHeaders.indexOf(c[0]) + 1;
      if (c[1]) sh.getRange(1, col).setNote(c[1]);
      const body = sh.getRange(2, col, Math.max(sh.getMaxRows() - 1, 1), 1);
      if (c[2] === 'date') body.setNumberFormat('yyyy-mm-dd');
      else if (c[2] === 'text') body.setNumberFormat('@');
    });
    if (isNew && def.samples.length) {
      sh.getRange(2, 1, def.samples.length, headers.length).setValues(def.samples.map(function (r) { return r.map(String); }));
    }
    sh.autoResizeColumns(1, Math.min(finalHeaders.length, 12));
  });
  const first = ss.getSheets()[0];
  if (first.getName() === 'Sheet1' && first.getLastRow() === 0) ss.deleteSheet(first);
  SpreadsheetApp.getUi().alert('FPO sheet ready. Spreadsheet ID for n8n Config: ' + ss.getId());
}
`;
  return files;
}

// ---------------------------------------------------------------- Vercel
/**
 * server/generated.js: everything the Vercel functions need from this repo
 * (Code-node sources with helpers inlined, prompt template, schema, example
 * settings), as one module, so nothing is read from disk at runtime. Always
 * built from settings.example.json: real settings come from environment
 * variables on Vercel, so phone numbers never end up in the repository.
 */
function serverModule() {
  const nodes = {};
  for (const dir of ['daily', 'replies', 'errors']) {
    for (const f of fs.readdirSync(path.join(ROOT, 'src/nodes', dir)).sort()) {
      if (!f.endsWith('.js')) continue;
      const rel = `src/nodes/${dir}/${f}`;
      if (f === 'side-effects.js') Object.assign(nodes, codeParts(rel));
      else nodes[`${dir}/${f.replace(/\.js$/, '')}`] = code(rel);
    }
  }
  const example = JSON.parse(read('config/settings.example.json'));
  for (const k of Object.keys(example)) if (k.startsWith('_')) delete example[k];
  return [
    '// GENERATED by scripts/build.js from src/, prompts/ and config/settings.example.json. Do not edit.',
    "'use strict';",
    `exports.NODES = ${JSON.stringify(nodes, null, 1)};`,
    `exports.PROMPT_TEMPLATE = ${JSON.stringify(read('prompts/system-prompt.md'))};`,
    `exports.ADVISORY_SCHEMA = ${JSON.stringify(JSON.parse(read('prompts/advisory-schema.json')))};`,
    `exports.SETTINGS_EXAMPLE = ${JSON.stringify(example, null, 1)};`,
    `exports.OPEN_METEO_DAILY = ${JSON.stringify(OPEN_METEO_DAILY)};`,
    `exports.HELPERS_SRC = ${JSON.stringify(HELPERS)};`,
    `exports.WEB_PROMPT = ${JSON.stringify(read('prompts/web-system-prompt.md').trim())};`,
    `exports.WEB_SCHEMA = ${JSON.stringify(JSON.parse(read('prompts/web-advice-schema.json')))};`,
    '',
  ].join('\n');
}

// ---------------------------------------------------------------- main
function main() {
  const { settings, file } = loadSettings();
  const outputs = {
    'n8n/workflows/01-daily-advisory.json': dailyWorkflow(settings),
    'n8n/workflows/02-farmer-replies.json': repliesWorkflow(settings),
    'n8n/workflows/03-error-alerts.json': errorWorkflow(settings),
    ...sheetFiles(),
    'server/generated.js': serverModule(),
  };
  const serverOnly = process.argv.includes('--check-server'); // used by Vercel's build step
  if (serverOnly) for (const k of Object.keys(outputs)) if (k !== 'server/generated.js') delete outputs[k];
  const check = serverOnly || process.argv.includes('--check');
  let stale = false;
  for (const [rel, wf] of Object.entries(outputs)) {
    const text = typeof wf === 'string' ? wf : JSON.stringify(wf, null, 2) + '\n';
    const abs = path.join(ROOT, rel);
    if (check) {
      if (!fs.existsSync(abs) || fs.readFileSync(abs, 'utf8') !== text) { console.error(`stale: ${rel}`); stale = true; }
    } else {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, text);
      console.log(`wrote ${rel}${wf.nodes ? ` (${wf.nodes.length} nodes)` : ''}`);
    }
  }
  if (serverOnly && !stale) console.log('server/generated.js is up to date');
  if (!check) {
    console.log(`settings: ${file}`);
    if (file.endsWith('example.json')) console.log('note: built with example settings; copy config/settings.example.json to config/settings.json and edit it');
  }
  if (stale) process.exit(1);
}

if (require.main === module) main();
module.exports = { serverModule, configCode, code, codeParts, buildSystemPrompt, loadSettings, dailyWorkflow, repliesWorkflow, errorWorkflow, sheetFiles };
