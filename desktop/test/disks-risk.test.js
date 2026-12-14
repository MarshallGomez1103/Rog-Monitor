'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const file = path.join(__dirname, '..', 'renderer', 'disks.js');

function load() {
  let dict = null;
  const window = { i18n: { register: (d) => { dict = d; } } };
  window.t = (k) => (dict && dict.en[k]) || k;
  const document = { getElementById: () => null, querySelectorAll: () => [], addEventListener: () => {} };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { window, document, console }, { filename: file });
  return { M: window.disksModule, dict };
}

test('SMART risk line: hidden when healthy, warn and crit with reasons and stale note', () => {
  const { M } = load();
  assert.equal(M.riskText({}), '');
  assert.equal(M.riskClass({ smart_risk: { level: 'ok', reasons: [] } }), ' hidden');
  const warn = { smart_risk: { level: 'warn', reasons: ['pending', 'reallocated'], stale: false } };
  assert.equal(M.riskClass(warn), ' risk-warn');
  assert.equal(M.riskText(warn), 'SMART: early signs of wear, a backup is a good idea (pending sectors, reallocated sectors)');
  const crit = { smart_risk: { level: 'crit', reasons: ['health_failed', '<img>'], stale: true } };
  assert.equal(M.riskClass(crit), ' risk-crit');
  assert.equal(M.riskText(crit), 'SMART: signs of failure, back it up now (SMART says it is failing) (SMART reading older than a day)');
});

test('every SMART risk key exists in the 8 languages', () => {
  const { dict } = load();
  assert.deepEqual(Object.keys(dict).sort(), ['en', 'es', 'fr', 'it', 'ja', 'ko', 'pt', 'zh']);
  const keys = Object.keys(dict.en).filter((k) => k.startsWith('disks.risk_') || k.startsWith('disks.r.'));
  assert.equal(keys.length, 15);
  for (const lang of Object.keys(dict)) for (const k of keys) assert.ok(dict[lang][k], `${lang} ${k}`);
});
