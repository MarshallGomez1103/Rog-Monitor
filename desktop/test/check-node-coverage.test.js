'use strict';
// Unit tests for the dual Node coverage gate (scripts/check-node-coverage.mjs).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..', '..');
const load = () => import(pathToFileURL(path.join(ROOT, 'scripts', 'check-node-coverage.mjs')).href);

test('isCore: desktop/*.js (not main.js) and renderer/v25-*.js are core', async () => {
  const { isCore } = await load();
  assert.equal(isCore('desktop/priv.js'), true);
  assert.equal(isCore('desktop/main.js'), false);
  assert.equal(isCore('desktop/renderer/v25-shell.js'), true);
  assert.equal(isCore('desktop/renderer/app.js'), false);
});

test('parseLcov keys files by repo-relative path', async () => {
  const { parseLcov } = await load();
  const abs = path.join(ROOT, 'desktop', 'priv.js');
  const cov = parseLcov(`TN:\nSF:${abs}\nLF:10\nLH:9\nend_of_record\n`);
  assert.deepEqual(cov['desktop/priv.js'], { lf: 10, lh: 9 });
});

test('evaluate fails on unloaded files, low core coverage and ratchet regressions', async () => {
  const { evaluate } = await load();
  const runtime = ['desktop/priv.js', 'desktop/renderer/app.js'];
  const ok = evaluate(runtime, { 'desktop/priv.js': { lf: 100, lh: 95 }, 'desktop/renderer/app.js': { lf: 100, lh: 50 } }, 70);
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.tree.toFixed(1), '72.5');

  const missing = evaluate(runtime, { 'desktop/priv.js': { lf: 100, lh: 95 } }, null);
  assert.match(missing.errors[0], /not loaded.*app\.js/);

  const low = evaluate(runtime, { 'desktop/priv.js': { lf: 100, lh: 80 }, 'desktop/renderer/app.js': { lf: 100, lh: 90 } }, null);
  assert.match(low.errors[0], /core\/v25 line coverage 80\.00%/);

  const regress = evaluate(runtime, { 'desktop/priv.js': { lf: 100, lh: 95 }, 'desktop/renderer/app.js': { lf: 100, lh: 50 } }, 80);
  assert.match(regress.errors[0], /fell below the baseline 80%/);
});
