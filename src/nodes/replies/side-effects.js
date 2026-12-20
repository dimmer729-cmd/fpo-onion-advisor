// This file holds three small n8n Code nodes (Run Once for All Items). The
// build script splits them on the "// ==== node:" markers.

// ==== node: Coordinator Alerts
return $('Match Farmer & Plan').all()
  .map((i) => i.json)
  .filter((p) => p.coordinator_payload)
  .map((p) => ({ json: { farmer_id: p.farmer_id, wa_payload: p.coordinator_payload } }));

// ==== node: Farmer Updates
// One row per farmer even if they sent several messages in one webhook.
const byFarmer = {};
for (const { json: p } of $('Match Farmer & Plan').all()) {
  if (!p.farmer_update) continue;
  const cur = byFarmer[p.farmer_id];
  if (!cur || p.farmer_update.qa_count >= cur.qa_count) byFarmer[p.farmer_id] = p.farmer_update;
}
return Object.values(byFarmer).map((u) => ({ json: u }));

// ==== node: Reply Log Updates
return $('Match Farmer & Plan').all()
  .map((i) => i.json)
  .filter((p) => p.log_update)
  .map((p) => ({ json: p.log_update }));
