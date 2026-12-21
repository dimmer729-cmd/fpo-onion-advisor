// Runs n8n Code-node sources outside n8n, with the n8n globals the nodes use
// ($, $input, $json, $execution, $itemIndex). Used by the Vercel functions and
// by the tests, so both run exactly the code that the n8n workflows run.
// Paired items ($('Node').item) are matched by index; callers that process one
// item at a time pass single-item upstream outputs.
'use strict';

const toItems = (arr) => (arr || []).map((j) => (j && j.json !== undefined ? j : { json: j }));

function normalize(result) {
  if (result === undefined || result === null) return [];
  const arr = Array.isArray(result) ? result : [result];
  return arr.map((r) => (r && typeof r === 'object' && 'json' in r ? r : { json: r }));
}

const compiled = new Map();
function compile(src) {
  let fn = compiled.get(src);
  if (!fn) {
    // eslint-disable-next-line no-new-func
    fn = new Function('$', '$input', '$json', '$execution', '$itemIndex', src);
    compiled.set(src, fn);
  }
  return fn;
}

/**
 * @param {string} src     Code node source (helpers already inlined)
 * @param {object} nodes   { 'Node Name': [json, ...] } outputs of upstream nodes
 * @param {object} opts    { input: [json], mode: 'runOnceForAllItems'|'runOnceForEachItem', executionId, itemIndex }
 * @returns {object[]}     the node's output items (json only)
 */
function runCode(src, nodes, opts = {}) {
  const input = toItems(opts.input || []);
  const mode = opts.mode || 'runOnceForAllItems';
  const executionId = opts.executionId || 'test-exec-1';
  const base = opts.itemIndex || 0;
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
  const fn = compile(src);
  if (mode === 'runOnceForEachItem') {
    const out = [];
    input.forEach((it, i) => {
      const r = fn(makeDollar(i), { item: it, all: () => input, first: () => input[0] }, it.json, { id: executionId }, base + i);
      out.push(...normalize(r));
    });
    return out.map((o) => o.json);
  }
  const r = fn(makeDollar(0), { all: () => input, first: () => input[0], item: input[0] }, input[0] ? input[0].json : {}, { id: executionId }, base);
  return normalize(r).map((o) => o.json);
}

module.exports = { runCode };
