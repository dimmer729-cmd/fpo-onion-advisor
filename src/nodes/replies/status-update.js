// n8n Code node "Status Rows" (Run Once for All Items)
// Delivery receipts -> rows to update in Advisory_Logs (matched on wa_message_id).
// Only the most advanced status per message is kept from this batch.

const rank = { sent: 1, delivered: 2, read: 3, failed: 4 };
const best = {};
for (const { json: s } of $input.all()) {
  if (s.kind !== 'status' || !s.wa_message_id || !rank[s.delivery_status]) continue;
  const cur = best[s.wa_message_id];
  if (!cur || rank[s.delivery_status] > rank[cur.delivery_status]) best[s.wa_message_id] = s;
}
return Object.values(best).map((s) => ({
  json: {
    wa_message_id: s.wa_message_id,
    delivery_status: s.delivery_status,
    ...(s.error ? { error: s.error } : {}),
  },
}));
