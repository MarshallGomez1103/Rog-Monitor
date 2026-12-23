'use strict';
// A refused action in Maintenance or Alerts says why and what to do, in every language.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEnv } = require('./helpers/dom-shim.js');

const LANGS = ['en', 'es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
const SCRIPTS = [
  'i18n.js', 'v25-i18n.js', 'ui-utils.js', 'modal-focus.js', 'cpu-info.js', 'gpu-info.js',
  'drivers-info.js', 'capability-reasons.js', 'process-action-view.js',
  'battery.js', 'sysinfo-view.js', 'disk-depth.js', 'disks.js', 'disk-usage.js',
  'procs-table.js', 'paged-list.js', 'widget-status-view.js',
  'chart-editor-model.js', 'charts-catalog.js', 'fan-curve-model.js',
  'aura-zones-model.js', 'overlay-metrics.js', 'overlay-view.js', 'overlay-prefs.js', 'app.js',
];
const settle = async () => {
  for (let i = 0; i < 8; i += 1) await new Promise((r) => setImmediate(r));
};

// Presses `button` in each language and returns what `status` says, with the text of `key`.
async function pressed(button, status, key, replies) {
  const reply = (value) => () => Promise.resolve(value);
  const env = createEnv({
    localStorage: { wizardDone: '1' },
    rog: {
      getSettings: reply({ ok: true, ui_prefs_migrated: true }),
      appInfo: reply({ appVersion: '1.0.0', coreVersion: '1.0.0', repo: '/opt/rog' }),
      getAura: reply({ available: false, profiles: [], modes: [] }),
      getFans: reply({ available: false, fans: [] }),
      getAlerts: reply({}),
      ...Object.fromEntries(Object.entries(replies).map(([name, value]) => [name, reply(value)])),
    },
  });
  Object.assign(env.window, {
    scrollX: 0,
    scrollY: 0,
    fetch: () => Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) }),
    structuredClone: (x) => JSON.parse(JSON.stringify(x)),
    AbortController: class { constructor() { this.signal = { aborted: false }; } abort() { this.signal.aborted = true; } },
    URLSearchParams,
    CSS: { escape: (s) => String(s) },
    console: { ...console, error() {}, warn() {}, log() {} },
  });
  env.load(...SCRIPTS);
  await settle();
  const said = [];
  for (const lang of LANGS) {
    env.window.i18n.set(lang);
    env.el(button).click();
    await settle();
    said.push({ lang, text: env.el(status).textContent, expected: env.window.t(key) });
  }
  return said;
}

function assertSaid(said, key) {
  for (const { lang, text, expected } of said) {
    assert.notEqual(expected, key, `${key} has no text in ${lang}`);
    assert.equal(text, expected, lang);
  }
  assert.equal(new Set(said.map((s) => s.text)).size, LANGS.length, 'one text per language');
}

for (const [code, key] of [
  ['local_changes', 'dlg.maint_local_changes'],
  ['diverged', 'dlg.maint_diverged'],
  [undefined, 'dlg.maint_update_failed'],
]) {
  test(`an update that ends with ${code || 'no code'} says ${key}`, async () => {
    assertSaid(await pressed('maint-update', 'maint-status', key, {
      checkUpdate: { ok: true, behind: 2 },
      doUpdate: { ok: false, code, err: 'raw reason' },
    }), key);
  });
}

test('alerts that are refused say what to check', async () => {
  const key = 'dlg.alerts_save_failed';
  assertSaid(await pressed('alerts-save', 'alerts-status', key, {
    saveSettings: { ok: false, err: 'raw reason' },
  }), key);
});
