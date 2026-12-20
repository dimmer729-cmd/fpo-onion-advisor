// n8n Code node "Bulk Lot Summary" (Run Once for All Items)
// Input: every farmer's validated decision.
// Output: one item; has_lot = true when at least one farmer crossed the
// buyer-aggregation trigger. The coordinator then talks to institutional
// buyers. Nothing is committed to a buyer automatically.
/* @include helpers */

const cfg = $('Config').first().json;
const rows = $input.all().map((i) => i.json).filter((r) => r.aggregation_trigger);

if (!rows.length) return [{ json: { has_lot: false } }];

const eligible = +rows.reduce((s, r) => s + num(r.stock), 0).toFixed(1);
const first = rows[0];
const list = rows
  .sort((a, b) => num(b.stock) - num(a.stock))
  .map((r) => `${r.name} ${num(r.stock)}t (लक्ष्य ₹${num(r.target)})`)
  .join(', ');

const to = recipient(cfg, cfg.COORDINATOR_PHONE);

return [{
  json: {
    has_lot: !!to,
    eligible_tonnes: eligible,
    fpo_stock: first.fpo_stock,
    best_mandi: first.best_mandi,
    best_price: first.best_price,
    farmers: list,
    wa_payload: to
      ? waTemplate(
          to,
          'fpo_bulk_alert',
          [first.best_mandi || '-', String(first.best_price), String(eligible), String(first.fpo_stock), list.slice(0, 700)],
          [],
          'FPO',
          first.today,
        )
      : null,
  },
}];
