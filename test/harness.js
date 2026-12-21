// Test helpers: run n8n Code-node sources outside n8n (server/code-runner.js),
// and build the Config node output from settings.
'use strict';

const path = require('path');
const { code, codeParts, configCode, loadSettings } = require('../scripts/build.js');
const { runCode } = require('../server/code-runner');

function config(overrides = {}) {
  const { settings } = loadSettings();
  return { ...runCode(configCode(settings), {})[0], ...overrides };
}

const node = (rel) => code(rel);
const parts = (rel) => codeParts(rel);

module.exports = { runCode, config, node, parts, root: path.resolve(__dirname, '..') };
