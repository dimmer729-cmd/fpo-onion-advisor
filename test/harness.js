// Runs n8n Code-node sources outside n8n with a minimal mock of the n8n globals
// ($, $input, $json, $execution, $itemIndex). Paired items are matched by index,
// which is what n8n does for these straight-through nodes.
'use strict';

const path = require('path');
const { code, codeParts, configCode, loadSettings } = require('../scripts/build.js');

const toItems = (arr) => (arr || []).map((j) => (j && j.json !== undefined ? j : { json: j }));

function normalize(result) {
  if (result === undefined || result === null) return [];
  const arr = Array.isArray(result) ? result : [result];
  return arr.map((r) => (r && typeof r === 'object' && 'json' in r ? r : { json: r }));
}

/**
 * @param {string} src     Code node source (helpers already inlined)
 * @param {object} nodes   { 'Node Name': [json, ...] } outputs of upstream nodes
 * @param {object} opts    { input: [json], mode: 'runOnceForAllItems'|'runOnceForEachItem', executionId }
 */
function runCode(src, nodes, opts = {}) {
  const input = toItems(opts.input || []);
  const mode = opts.mode || 'runOnceForAllItems';
  const executionId = opts.executionId || 'test-exec-1';
  const makeDollar = (index) => (name) => {
    if (!(name in nodes)) throw new Error(`Referenced node is unexecuted: ${name}`);
    const items = toItems(nodes[name]);
    return {
      all: () => items,
      first: () => items[0] || { json: {} },
      last: () => items[items.length - 1] || { json: {} },
      get item() { return items[index] || items[0] || { json: {} }; },
    };
  };
  // eslint-disable-next-line no-new-func
  const fn = new Function('$', '$input', '$json', '$execution', '$itemIndex', src);
  if (mode === 'runOnceForEachItem') {
    const out = [];
    input.forEach((it, i) => {
      const r = fn(makeDollar(i), { item: it, all: () => input, first: () => input[0] }, it.json, { id: executionId }, i);
      out.push(...normalize(r));
    });
    return out.map((o) => o.json);
  }
  const r = fn(makeDollar(0), { all: () => input, first: () => input[0], item: input[0] }, input[0] ? input[0].json : {}, { id: executionId }, 0);
  return normalize(r).map((o) => o.json);
}

function config(overrides = {}) {
  const { settings } = loadSettings();
  return { ...runCode(configCode(settings), {})[0], ...overrides };
}

const node = (rel) => code(rel);
const parts = (rel) => codeParts(rel);

module.exports = { runCode, config, node, parts, root: path.resolve(__dirname, '..') };
