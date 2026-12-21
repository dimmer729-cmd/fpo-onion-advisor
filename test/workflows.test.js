'use strict';
// Structural checks on the generated n8n workflow JSON.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const DIR = path.join(__dirname, '../n8n/workflows');
const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.json'));
const load = (f) => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));

test('generated workflows are up to date with the sources', () => {
  execFileSync(process.execPath, [path.join(__dirname, '../scripts/build.js'), '--check'], { stdio: 'pipe' });
});

for (const file of files) {
  test(`${file}: connections reference existing nodes, names unique`, () => {
    const wf = load(file);
    const names = new Set(wf.nodes.map((n) => n.name));
    assert.equal(names.size, wf.nodes.length, 'unique node names');
    for (const [from, c] of Object.entries(wf.connections)) {
      assert.ok(names.has(from), `source ${from}`);
      for (const outs of c.main) for (const o of outs) assert.ok(names.has(o.node), `target ${o.node}`);
    }
    assert.equal(wf.settings.timezone, 'Asia/Kolkata');
  });

  test(`${file}: every Code node parses and every $('X') reference exists`, () => {
    const wf = load(file);
    const names = new Set(wf.nodes.map((n) => n.name));
    for (const n of wf.nodes.filter((x) => x.type === 'n8n-nodes-base.code')) {
      // eslint-disable-next-line no-new-func
      assert.doesNotThrow(() => new Function('$', '$input', '$json', '$execution', '$itemIndex', n.parameters.jsCode), n.name);
      for (const [, ref] of n.parameters.jsCode.matchAll(/\$\('([^']+)'\)/g)) assert.ok(names.has(ref), `${n.name} -> ${ref}`);
      assert.ok(!n.parameters.jsCode.includes('@include'), `${n.name} helpers inlined`);
    }
    for (const n of wf.nodes) {
      const text = JSON.stringify(n.parameters);
      for (const [, ref] of text.matchAll(/\$\('([^']+)'\)/g)) assert.ok(names.has(ref), `${n.name} expression -> ${ref}`);
    }
  });

  test(`${file}: no secrets in the workflow`, () => {
    const text = fs.readFileSync(path.join(DIR, file), 'utf8');
    assert.doesNotMatch(text, /sk-ant-[a-zA-Z0-9]/);
    assert.doesNotMatch(text, /EAA[A-Za-z0-9]{20,}/, 'no Meta access token');
  });
}

test('daily workflow wiring', () => {
  const wf = load('01-daily-advisory.json');
  const next = (n) => (wf.connections[n] ? wf.connections[n].main.map((o) => o.map((x) => x.node)) : []);
  assert.deepEqual(next('Every day 06:30 IST'), [['Config']]);
  assert.deepEqual(next('Delivery Router'), [['WhatsApp Interactive'], ['WhatsApp Template'], ['Merge Sends']]);
  assert.deepEqual(next('Parse & Validate'), [['Delivery Router', 'Bulk Lot Summary']]);
  const trig = wf.nodes.find((n) => n.name === 'Every day 06:30 IST');
  assert.equal(trig.parameters.rule.interval[0].expression, '30 6 * * *');
  const ai = wf.nodes.find((n) => n.name === 'AI Advisory');
  assert.match(ai.parameters.url, /^=https:\/\/generativelanguage\.googleapis\.com\/v1beta\/models\/.*:generateContent$/);
  assert.equal(ai.credentials.httpHeaderAuth.id, 'fpoGeminiKey0001');
  assert.ok(ai.parameters.options.batching.batch.batchInterval >= 7000, 'paced for the free tier');
  assert.equal(ai.retryOnFail, true);
  const wx = wf.nodes.find((n) => n.name === 'Weather Forecast');
  assert.equal(wx.parameters.url, 'https://api.open-meteo.com/v1/forecast');
  assert.ok(!wx.credentials, 'Open-Meteo needs no key');
  assert.equal(wf.nodes.find((n) => n.name === 'Update Farmers').parameters.columns.matchingColumns[0], 'farmer_id');
});

test('reply workflow has GET + POST webhooks on the same path', () => {
  const wf = load('02-farmer-replies.json');
  const hooks = wf.nodes.filter((n) => n.type === 'n8n-nodes-base.webhook');
  assert.deepEqual(hooks.map((h) => h.parameters.httpMethod).sort(), ['GET', 'POST']);
  assert.equal(hooks[0].parameters.path, hooks[1].parameters.path);
  assert.notEqual(hooks[0].webhookId, hooks[1].webhookId);
});
