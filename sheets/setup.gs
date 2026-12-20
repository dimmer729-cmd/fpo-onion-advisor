/**
 * FPO Onion Advisory: one-click spreadsheet setup (generated from sheets/schema.json).
 *
 * 1. Create an empty Google Sheet.
 * 2. Extensions > Apps Script, paste this file, click Run > setupFpoSheet, allow access.
 * 3. Replace the sample farmer rows with your 15 farmers.
 *
 * Safe to run again: existing tabs keep their data; missing columns are added at the end.
 */
const SPEC = {
  "Farmers": {
    "columns": [
      [
        "farmer_id",
        "Unique id, e.g. F001 (key)",
        "text"
      ],
      [
        "name",
        "Farmer name (first word used in greeting)",
        "text"
      ],
      [
        "phone_e164",
        "WhatsApp number, 91XXXXXXXXXX, digits only",
        "text"
      ],
      [
        "village",
        "Village",
        "text"
      ],
      [
        "lat",
        "Optional latitude",
        "number"
      ],
      [
        "lon",
        "Optional longitude",
        "number"
      ],
      [
        "land_acres",
        "Onion area (acres)",
        "number"
      ],
      [
        "variety",
        "Variety sown/stored",
        "text"
      ],
      [
        "seed_source",
        "NHRDF / FPO / own / dealer",
        "text"
      ],
      [
        "irrigation_type",
        "drip / flood / sprinkler",
        "text"
      ],
      [
        "soil_type",
        "e.g. medium black",
        "text"
      ],
      [
        "nursery_sowing_date",
        "YYYY-MM-DD",
        "date"
      ],
      [
        "transplant_date",
        "YYYY-MM-DD",
        "date"
      ],
      [
        "crop_status",
        "IN_FIELD / STORED / NONE",
        "text"
      ],
      [
        "crop_stage_override",
        "Optional manual stage (e.g. MATURITY)",
        "text"
      ],
      [
        "stored_qty_tonnes",
        "Onions in storage now (tonnes)",
        "number"
      ],
      [
        "storage_type",
        "ventilated_chawl / heap / cold",
        "text"
      ],
      [
        "storage_start_date",
        "YYYY-MM-DD",
        "date"
      ],
      [
        "target_sell_price_rs_qtl",
        "Target price, Rs per quintal",
        "number"
      ],
      [
        "min_acceptable_price_rs_qtl",
        "Lowest acceptable price, Rs per quintal",
        "number"
      ],
      [
        "last_advisory_date",
        "Written by workflow",
        "text"
      ],
      [
        "last_action",
        "Written by workflow",
        "text"
      ],
      [
        "recent_advisories",
        "Written by workflow (rolling memory)",
        "text"
      ],
      [
        "last_inbound_at",
        "Written by workflow (24 h window)",
        "text"
      ],
      [
        "qa_date",
        "Written by workflow",
        "text"
      ],
      [
        "qa_count",
        "Written by workflow",
        "number"
      ],
      [
        "opt_in",
        "Y once the farmer agreed to WhatsApp messages",
        "text"
      ],
      [
        "active",
        "Y / N",
        "text"
      ],
      [
        "notes",
        "Free text",
        "text"
      ]
    ],
    "samples": [
      [
        "F001",
        "रमेश पाटील",
        "919876543210",
        "Niphad",
        "",
        "",
        2.5,
        "Bhima Shakti",
        "NHRDF",
        "drip",
        "medium black",
        "",
        "",
        "STORED",
        "",
        8,
        "ventilated_chawl",
        "2026-05-10",
        2600,
        2000,
        "",
        "",
        "",
        "",
        "",
        "",
        "Y",
        "Y",
        "sample row - replace"
      ],
      [
        "F002",
        "सुनीता जाधव",
        "919876543211",
        "Pimpalgaon",
        "",
        "",
        3,
        "Bhima Super",
        "FPO",
        "flood",
        "black",
        "2026-09-15",
        "2026-10-31",
        "IN_FIELD",
        "",
        0,
        "",
        "",
        2400,
        1800,
        "",
        "",
        "",
        "",
        "",
        "",
        "Y",
        "Y",
        "sample row - replace"
      ],
      [
        "F003",
        "Ganesh Shinde",
        "919876543212",
        "Lasalgaon",
        "",
        "",
        4,
        "N-2-4-1",
        "own",
        "sprinkler",
        "medium black",
        "",
        "",
        "STORED",
        "",
        30,
        "ventilated_chawl",
        "2026-07-20",
        2300,
        1900,
        "",
        "",
        "",
        "",
        "",
        "",
        "Y",
        "Y",
        "sample row - replace"
      ]
    ]
  },
  "Advisory_Logs": {
    "columns": [
      [
        "log_id",
        "D-<date>-<farmer> for daily, Q-... for questions (key)",
        "text"
      ],
      [
        "timestamp_ist",
        "",
        "text"
      ],
      [
        "run_id",
        "n8n execution id",
        "text"
      ],
      [
        "trigger_type",
        "DAILY_CRON / FARMER_REPLY",
        "text"
      ],
      [
        "farmer_id",
        "",
        "text"
      ],
      [
        "farmer_name",
        "",
        "text"
      ],
      [
        "phone",
        "",
        "text"
      ],
      [
        "crop_stage",
        "",
        "text"
      ],
      [
        "days_after_transplant",
        "",
        "number"
      ],
      [
        "stored_qty_tonnes",
        "",
        "number"
      ],
      [
        "target_price_rs_qtl",
        "",
        "number"
      ],
      [
        "best_mandi",
        "",
        "text"
      ],
      [
        "best_modal_rs_qtl",
        "",
        "number"
      ],
      [
        "avg_modal_rs_qtl",
        "",
        "number"
      ],
      [
        "price_change_7d_pct",
        "",
        "number"
      ],
      [
        "forecast_summary",
        "",
        "text"
      ],
      [
        "fpo_total_stock_t",
        "",
        "number"
      ],
      [
        "aggregation_trigger",
        "From code (ground truth)",
        "text"
      ],
      [
        "llm_aggregation_flag",
        "What Claude said",
        "text"
      ],
      [
        "aggregation_mismatch",
        "TRUE = review",
        "text"
      ],
      [
        "action",
        "HOLD / SELL / FARM_ALERT",
        "text"
      ],
      [
        "priority",
        "",
        "text"
      ],
      [
        "suggested_sell_qty_tonnes",
        "",
        "number"
      ],
      [
        "reasoning_en",
        "",
        "text"
      ],
      [
        "whatsapp_message_hi",
        "Exactly what was sent",
        "text"
      ],
      [
        "delivery_mode",
        "TEMPLATE / INTERACTIVE / SKIP",
        "text"
      ],
      [
        "wa_message_id",
        "",
        "text"
      ],
      [
        "delivery_status",
        "sent / delivered / read / failed / skipped",
        "text"
      ],
      [
        "farmer_reply",
        "",
        "text"
      ],
      [
        "farmer_reply_at",
        "",
        "text"
      ],
      [
        "needs_review",
        "TRUE when a fallback/send error/mismatch happened",
        "text"
      ],
      [
        "error",
        "",
        "text"
      ],
      [
        "model",
        "",
        "text"
      ],
      [
        "input_tokens",
        "",
        "number"
      ],
      [
        "output_tokens",
        "",
        "number"
      ]
    ],
    "samples": []
  },
  "Price_History": {
    "columns": [
      [
        "date",
        "YYYY-MM-DD (key)",
        "text"
      ],
      [
        "best_mandi",
        "",
        "text"
      ],
      [
        "best_modal",
        "Rs per quintal",
        "number"
      ],
      [
        "avg_modal",
        "Average of watched mandis, Rs per quintal",
        "number"
      ],
      [
        "mandis_json",
        "All watched mandis",
        "text"
      ],
      [
        "context_json",
        "Market + weather context used by the reply workflow",
        "text"
      ]
    ],
    "samples": []
  }
};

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
