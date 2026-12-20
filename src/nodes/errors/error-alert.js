// n8n Code node "Build Error Alert" (Run Once for All Items)
// Input: Error Trigger data. Output: template message to the admin.
/* @include helpers */

const cfg = $('Config').first().json;
const e = $('Error Trigger').first().json || {};
const exec = e.execution || {};
const wfName = (e.workflow && e.workflow.name) || 'unknown workflow';
const node = exec.lastNodeExecuted || (e.trigger && e.trigger.name) || '-';
const message = ((exec.error && exec.error.message) || (e.trigger && e.trigger.error && e.trigger.error.message) || 'unknown error').slice(0, 300);

return [{
  json: {
    workflow: wfName,
    node,
    message,
    url: exec.url || '',
    // Errors always go to the admin, whatever SEND_MODE is.
    wa_payload: waTemplate(
      normalizePhone(cfg.ADMIN_PHONE),
      'fpo_system_alert',
      [wfName, `${node}: ${message}`, nowISTString()],
      [],
      'SYS',
      todayIST(),
    ),
  },
}];
