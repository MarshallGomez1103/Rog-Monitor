'use strict';
// The Lighting page when Aura has to be turned on first, and where the keyboard focus goes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Module = require('node:module');

// The page harness is the one of v25-page-lights.test.js: its part before the first test.
const file = require.resolve('./v25-page-lights.test.js');
const [harness, tests] = fs.readFileSync(file, 'utf8').split('/* ---------- cards and look ---------- */');
assert.ok(tests, 'the harness ends where the first group of tests starts');
const mod = new Module(file);
mod.filename = file;
mod.paths = Module._nodeModulePaths(__dirname);
mod._compile(`${harness}
module.exports = { bootApp, auraState, noAsus, shown, pageText, modeTile };`, file);
const { auraState, noAsus, shown, pageText, modeTile } = mod.exports;

// The harness gives app.js one document and the page another; in a browser the focus is the same in both.
async function bootApp(options) {
  const app = await mod.exports.bootApp(options);
  Object.defineProperty(app.env.document, 'activeElement', { get: () => app.page.ownerDocument.activeElement });
  return app;
}

const SETUP = { needsSetup: true };
const TURN_ON = /turned on once|Enable Aura/;

test('without Aura nothing asks to turn it on, although the service is missing', async () => {
  const noTool = { available: false, openrgb: { available: false, sdk_reachable: false, hint: 'install' } };
  for (const extra of [{}, noTool]) {
    const app = await bootApp({ aura: noAsus({ ...extra, setup: SETUP }) });
    assert.match(pageText(app), /Aura is not available on this computer/);
    assert.doesNotMatch(pageText(app), TURN_ON);
    assert.equal(shown(app, app.el('aura-setup')), false, 'no Enable Aura button');
  }
  const app = await bootApp({ aura: auraState({ setup: SETUP }) });
  assert.match(pageText(app), TURN_ON, 'with Aura it is still asked');
  assert.ok(shown(app, app.el('aura-setup')));
});

test('"Turning Aura on" ends when it is on, also with a choice not applied yet or a failed read', async () => {
  const after = {
    'read again': () => Promise.resolve({ ok: true, aura: auraState() }),
    'read fails': () => Promise.resolve({ ok: false }),
  };
  for (const [name, read] of Object.entries(after)) {
    const app = await bootApp({ aura: auraState({ setup: SETUP }) });
    await app.click(modeTile(app, 'breathe'));
    await app.click(app.el('aura-apply'));
    assert.equal(app.calls.apply.length, 0);
    app.reply.read = read;
    app.el('aura-setup').focus();
    await app.click(app.el('aura-setup'));
    assert.equal(app.calls.setup, 1);
    assert.match(app.el('aura-status').textContent, /unapplied/i, name);
    const focus = app.page.ownerDocument.activeElement;
    assert.ok(shown(app, focus), `${name}: the focus is on something visible`);
  }
});

test('the focus stays on the button of a saved profile when the list is drawn again', async () => {
  const state = auraState().profiles[0].state;
  const app = await bootApp({ aura: auraState({ profiles: [{ name: 'Day', state }, { name: 'Night', state }] }) });
  const button = () => app.el('aura-profile-list').querySelector('[data-name="Night"]').querySelector('[data-act="apply"]');
  const before = button();
  before.focus();
  await app.click(before);
  assert.equal(app.calls.apply.length, 1);
  assert.ok(button() !== before, 'the list was drawn again'); // never print a whole page when it fails
  assert.ok(app.page.ownerDocument.activeElement === button(), 'the keyboard stays on the same button');
});

test('lighting applied in the past is not called ready while nothing can be applied', async () => {
  const last = auraState().profiles[0].state;
  const cases = {
    'no Aura': noAsus({ current: last }),
    'to be turned on': auraState({ current: last, setup: SETUP }),
  };
  for (const [name, aura] of Object.entries(cases)) {
    const app = await bootApp({ aura });
    assert.doesNotMatch(pageText(app), /applied and ready/i, name);
    assert.doesNotMatch(app.el('aura-note').textContent, /brightness: \S+ Aura/i, `${name}: two sentences do not run together`);
  }
  const app = await bootApp({ aura: auraState({ current: last }) });
  assert.match(pageText(app), /applied and ready/i, 'it is said when it is true');
});
