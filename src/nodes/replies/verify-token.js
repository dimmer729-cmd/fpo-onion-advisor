// n8n Code node "Check Verify Token" (Run Once for All Items)
// Meta calls GET <webhook>?hub.mode=subscribe&hub.verify_token=...&hub.challenge=...
// once, when you register the callback URL. Echo the challenge if the token matches.

const cfg = $('Config (GET)').first().json;
const q = $('WA Verify (GET)').first().json.query || {};
const ok = q['hub.mode'] === 'subscribe' && q['hub.verify_token'] === cfg.WA_VERIFY_TOKEN;

return [{ json: { status: ok ? 200 : 403, body: ok ? String(q['hub.challenge'] || '') : 'forbidden' } }];
