// Error alerts on Vercel: the n8n workflow "FPO 3 · Error Alerts". Sends the
// admin the fpo_system_alert template when a function fails.
'use strict';

const { NODES } = require('./generated');
const { runCode } = require('./code-runner');
const { loadConfig } = require('./config');
const { services } = require('./services');

async function alertAdmin(where, err, o = {}) {
  const env = o.env || process.env;
  try {
    const cfg = loadConfig(env);
    const svc = (o.deps && o.deps.svc) || services(env);
    const event = { workflow: { name: where }, execution: { lastNodeExecuted: 'vercel', error: { message: String((err && err.message) || err) } } };
    const [a] = runCode(NODES['errors/error-alert'], { Config: [cfg], 'Error Trigger': [event] });
    return await svc.whatsapp(cfg, a.wa_payload);
  } catch (e) {
    console.error('alertAdmin failed:', e.message);
    return null;
  }
}

module.exports = { alertAdmin };
