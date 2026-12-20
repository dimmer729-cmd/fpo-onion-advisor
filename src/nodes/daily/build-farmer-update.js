// n8n Code node "Build Farmer Update" (Run Once for Each Item)
// Output: the Farmers-tab columns this workflow owns, matched on farmer_id.
/* @include helpers */

const d = $('Parse & Validate').item.json;

// Rolling memory fed back into tomorrow's prompt (newest first, ~400 chars).
const entry = `${d.today}:${d.action}:${String(d.reasoning_en || '').replace(/\s+/g, ' ').slice(0, 90)}`;
const previous = String(d.recent_advisories || '')
  .split(' || ')
  .filter((e) => e && !e.startsWith(d.today)); // re-runs on the same day replace, not duplicate
const recent = [entry, ...previous].join(' || ').slice(0, 400);

return {
  json: {
    farmer_id: d.farmer_id,
    last_advisory_date: d.today,
    last_action: d.action,
    recent_advisories: recent,
  },
};
