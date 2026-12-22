'use strict';
// Startup and close options are one click away: a gear in the top bar opens the settings dialog.
// The renderer runs on the DOM shim; the dialog starts in the state index.html gives it.
// Interface:
//   v25-shell.js  <button id="v25-settings-btn" class="v25-hb" type="button"> in #v25-topbar, named
//                 by t('topbar.config'); createShell finds it with getElementById, and a click calls
//                 opts.onMenuAction('settings'). The name follows a language change.
//   index.html    in #config-modal: #set-autostart and #set-close-action before Appearance,
//                 #config-status for the load error (textContent), and a new button #config-retry,
//                 shown only after a failed load. Both are hidden and shown on the element itself.
//   app.js        values come from window.rog.getSettings() and window.rog.getAutostart(); a load
//                 has failed when one of them rejects or replies { ok: false }. Until its value
//                 has arrived, #set-autostart, #set-close-action and #set-notifications are disabled.
//                 The dialog opens at the top. What scrolls is its card (style.css .modal-card),
//                 reached as $('config-modal').querySelector('.modal-card'); the position is reset by
//                 assigning card.scrollTop while the dialog is shown (a hidden box ignores it).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createEnv, RENDERER } = require('./helpers/dom-shim.js');
const Shell = require('../renderer/v25-shell.js');

const LANGS = ['en', 'es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
const SCRIPTS = [
  'i18n.js', 'v25-i18n.js', 'ui-utils.js', 'modal-focus.js', 'cpu-info.js', 'gpu-info.js',
  'drivers-info.js', 'capability-reasons.js', 'process-action-view.js',
  'battery.js', 'sysinfo-view.js', 'disk-depth.js', 'disks.js', 'disk-usage.js',
  'procs-table.js', 'paged-list.js', 'widget-status-view.js',
  'chart-editor-model.js', 'charts-catalog.js', 'fan-curve-model.js',
  'aura-zones-model.js', 'overlay-metrics.js', 'overlay-view.js', 'overlay-prefs.js',
  'v25-graph.js', 'v25-shell.js', 'v25-summary.js',
  'v25-page-cpu.js', 'v25-page-mem.js', 'v25-page-gpu.js', 'v25-page-disk.js', 'v25-page-net.js',
  'v25-credits.js',
];
const CONTROLS = ['set-autostart', 'set-close-action', 'set-notifications'];
const SETTINGS = {
  ok: true, ui_prefs_migrated: true, appearance: { theme: 'neon', mode: 'dark' },
  notifications: true, close_action: 'tray',
};
const AUTOSTART = { ok: true, enabled: true, mode: 'background' };
const RAW_ERROR = 'python3 -m rog_monitor.settings exited with status 1';

const HTML = fs.readFileSync(path.join(RENDERER, 'index.html'), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
const DIALOG = HTML.slice(HTML.indexOf('<div id="config-modal"'), HTML.indexOf('<div id="overlay-modal"'));

const settle = async () => {
  for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
};
const visible = (el) => !el.hidden && !el.classList.contains('hidden');

async function openApp(lang = 'en') {
  let hold = false;
  const pending = { getSettings: [], getAutostart: [] };
  const ask = (name, value) => (hold
    ? new Promise((resolve, reject) => pending[name].push({ resolve, reject }))
    : Promise.resolve({ ...value }));
  const env = createEnv({
    rogDefault: { ok: true },
    rog: {
      getSettings: () => ask('getSettings', SETTINGS),
      getAutostart: () => ask('getAutostart', AUTOSTART),
      appInfo: () => Promise.resolve({ appVersion: '1.0.0', coreVersion: '1.0.0', repo: '/tmp/rog' }),
      getAura: () => Promise.resolve({ available: false, profiles: [], modes: [] }),
      getFans: () => Promise.resolve({ available: false, fans: [] }),
      getAlerts: () => Promise.resolve({}),
    },
  });
  const { window: win, document: doc } = env;
  Object.assign(win, {
    scrollX: 0,
    scrollY: 0,
    fetch: () => Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) }),
    structuredClone: (x) => JSON.parse(JSON.stringify(x)),
    AbortController: class { constructor() { this.signal = { aborted: false }; } abort() { this.signal.aborted = true; } },
    URLSearchParams,
    CSS: { escape: (s) => String(s) },
    open: () => {},
    console: { ...console, error() {}, warn() {}, log() {} },
  });
  doc.hidden = false;

  // Give every element of the dialog the classes and states written in index.html.
  for (const [, attrs] of DIALOG.matchAll(/<\w+\b([^>]*)>/g)) {
    const id = /\sid="([^"]+)"/.exec(attrs);
    if (!id) continue;
    const el = env.el(id[1]);
    el.className = (/\sclass="([^"]*)"/.exec(attrs) || ['', ''])[1];
    const bare = attrs.replace(/="[^"]*"/g, '');
    if (/\shidden(\s|\/|$)/.test(bare)) el.hidden = true;
    if (/\sdisabled(\s|\/|$)/.test(bare)) el.disabled = true;
  }

  env.load(...SCRIPTS);
  let shellOptions = null;
  const actions = [];
  const createShell = win.RogV25Shell.createShell;
  win.RogV25Shell.createShell = (options) => {
    shellOptions = options;
    return createShell({ ...options, onMenuAction: (id) => { actions.push(id); options.onMenuAction(id); } });
  };
  env.load('app.js');
  await settle();
  win.i18n.set(lang);
  await settle();

  return {
    env,
    actions,
    t: (key) => win.t(key),
    setLanguage: (l) => win.i18n.set(l),
    menuItems: () => shellOptions.menuItems,
    el: (id) => env.el(id),
    hold() { hold = true; },
    waiting: () => pending.getSettings.length + pending.getAutostart.length,
    // The menu entry "Settings".
    async openDialog() { shellOptions.onMenuAction('settings'); await settle(); },
    async click(id) { env.el(id).click(); await settle(); },
    // One request answered well.
    async answer(name) {
      const value = name === 'getSettings' ? SETTINGS : AUTOSTART;
      pending[name].splice(0).forEach((p) => p.resolve({ ...value }));
      await settle();
    },
    // Every request answered, in whatever order the app makes them. Outcome per method:
    // 'no' replies { ok: false }, 'throw' rejects, anything else is the saved value.
    async run(outcome = {}) {
      for (let round = 0; round < 3; round++) {
        for (const [name, value] of [['getSettings', SETTINGS], ['getAutostart', AUTOSTART]]) {
          for (const p of pending[name].splice(0)) {
            if (outcome[name] === 'throw') p.reject(new Error(RAW_ERROR));
            else p.resolve(outcome[name] === 'no' ? { ok: false, err: RAW_ERROR } : { ...value });
          }
        }
        await settle();
      }
    },
  };
}

function assertLoaded(app) {
  for (const id of CONTROLS) assert.equal(app.el(id).disabled, false, `${id} stays disabled after the load`);
  assert.equal(app.el('set-close-action').value, 'tray');
  assert.equal(app.el('set-notifications').checked, true);
  const autostart = app.el('set-autostart'); // a check box today, a choice of modes later
  assert.ok(autostart.checked === true || autostart.value === 'background', 'saved startup choice not shown');
}

function assertNoError(app) {
  const status = app.el('config-status');
  assert.ok(!visible(status) || !status.textContent.trim(), `message shown: ${status.textContent}`);
  assert.ok(!visible(app.el('config-retry')), 'Try again is offered with nothing to retry');
}

function assertLoadError(app) {
  assert.ok(visible(app.el('config-modal')), 'the dialog closed');
  const status = app.el('config-status');
  assert.ok(visible(status), 'the failed load is not announced in the dialog');
  const text = status.textContent.trim();
  assert.ok(text, 'empty message');
  assert.doesNotMatch(text, /^[\w.]+$/, 'raw string key');
  assert.ok(!text.includes(RAW_ERROR) && !/rog_monitor|python3/.test(text), `command error in "${text}"`);
  assert.ok(visible(app.el('config-retry')), 'no way to try again');
  assert.equal(app.el('config-retry').disabled, false);
}

test('the top bar has a gear button with a name for screen readers', () => {
  const markup = Shell.renderShellMarkup({ t: (k) => `T:${k}` }, Shell.buildSidebarModel(null, 'sum'));
  const topBar = /<header id="v25-topbar"[\s\S]*?<\/header>/.exec(markup)[0];
  const tag = (/<button\b[^>]*\bid="v25-settings-btn"[^>]*>/.exec(topBar) || [])[0];
  assert.ok(tag, 'no #v25-settings-btn in the top bar');
  assert.match(tag, /\bclass="v25-hb"/);
  assert.match(tag, /\btype="button"/);
  assert.match(tag, /\baria-label="T:topbar\.config"/);
});

test('the gear keeps its name in the chosen language', async () => {
  const markup = Shell.renderShellMarkup({}, Shell.buildSidebarModel(null, 'sum'));
  const tag = (/<button\b[^>]*\bid="v25-settings-btn"[^>]*>/.exec(markup) || [])[0];
  assert.ok(tag, 'no #v25-settings-btn');
  if (/data-i18n-attr="aria-label:topbar\.config/.test(tag)) return; // i18n.apply() renames it
  const app = await openApp();
  for (const lang of LANGS) {
    app.setLanguage(lang);
    await settle();
    assert.equal(app.el('v25-settings-btn').getAttribute('aria-label'), app.t('topbar.config'), lang);
  }
});

test('the gear opens the settings dialog through the settings menu action', async () => {
  const app = await openApp();
  assert.ok(!visible(app.el('config-modal')));
  await app.click('v25-settings-btn');
  assert.deepEqual(app.actions, ['settings']);
  assert.ok(visible(app.el('config-modal')), 'the dialog did not open');
});

test('the menu entry and the old settings button still open the dialog', async () => {
  const app = await openApp();
  assert.ok(app.menuItems().some((m) => m.id === 'settings' && m.labelKey === 'topbar.config'));
  assert.match(HTML, /id="config-btn"/);
  await app.openDialog();
  assert.ok(visible(app.el('config-modal')));
  await app.click('config-close');
  assert.ok(!visible(app.el('config-modal')));
  await app.click('config-btn');
  assert.ok(visible(app.el('config-modal')));
});

test('the dialog appears at once, with the controls disabled until the values load', async () => {
  const app = await openApp();
  app.hold();
  await app.openDialog();
  assert.ok(visible(app.el('config-modal')), 'the dialog waits for the settings');
  for (const id of CONTROLS) assert.equal(app.el(id).disabled, true, `${id} can be changed before it loads`);
  assert.equal(app.el('config-close').disabled, false);
  assertNoError(app);
  await app.run();
  assertLoaded(app);
  assertNoError(app);
});

test('a control stays disabled while its own value is still loading', async () => {
  const settingsFirst = await openApp();
  settingsFirst.hold();
  await settingsFirst.openDialog();
  await settingsFirst.answer('getSettings');
  assert.equal(settingsFirst.el('set-autostart').disabled, true);

  const autostartFirst = await openApp();
  autostartFirst.hold();
  await autostartFirst.openDialog();
  await autostartFirst.answer('getAutostart');
  assert.equal(autostartFirst.el('set-close-action').disabled, true);
  assert.equal(autostartFirst.el('set-notifications').disabled, true);
});

for (const [name, lost] of [
  ['getSettings', ['set-close-action', 'set-notifications']],
  ['getAutostart', ['set-autostart']],
]) {
  for (const [how, outcome] of [['replies ok: false', 'no'], ['rejects', 'throw']]) {
    test(`when ${name} ${how}, the dialog says so and Try again loads the values`, async () => {
      const app = await openApp();
      app.hold();
      await app.openDialog();
      await app.run({ [name]: outcome });
      assertLoadError(app);
      for (const id of lost) assert.equal(app.el(id).disabled, true, `${id} enabled with no value`);

      await app.click('config-retry');
      assert.ok(app.waiting() > 0, 'Try again asks for nothing');
      for (const id of lost) assert.equal(app.el(id).disabled, true, `${id} enabled while loading again`);
      await app.run();
      assertLoaded(app);
      assertNoError(app);
      const calls = app.env.rogCalls.map(([method]) => method);
      assert.ok(!calls.includes('saveSettings') && !calls.includes('setAutostart'), 'loading wrote a value');
    });
  }
}

test('a second failure is reported again, and reopening later starts clean', async () => {
  const app = await openApp();
  app.hold();
  await app.openDialog();
  await app.run({ getSettings: 'no' });
  await app.click('config-retry');
  await app.run({ getSettings: 'no' });
  assertLoadError(app);
  await app.click('config-close');
  await app.openDialog();
  await app.run();
  assertLoaded(app);
  assertNoError(app);
});

test('the load error and Try again exist in the 8 languages', async () => {
  const tag = /<button\b[^>]*\bid="config-retry"[^>]*>/.exec(DIALOG);
  assert.ok(tag, 'no #config-retry button in the settings dialog');
  const key = (/\bdata-i18n="([^"]+)"/.exec(tag[0]) || [])[1];
  const messages = [];
  const labels = [];
  for (const lang of LANGS) {
    const app = await openApp(lang);
    app.hold();
    await app.openDialog();
    await app.run({ getSettings: 'no' });
    assertLoadError(app);
    messages.push(app.el('config-status').textContent.trim());
    const label = key ? app.t(key) : app.el('config-retry').textContent.trim();
    assert.ok(label && label !== key, `${lang}: no label for Try again`);
    labels.push(label);
  }
  assert.equal(new Set(messages).size, LANGS.length, messages.join(' | '));
  assert.equal(new Set(labels).size, LANGS.length, labels.join(' | '));
});

test('startup and close come first, before Appearance', () => {
  const at = (needle) => {
    const i = DIALOG.indexOf(needle);
    assert.ok(i >= 0, `${needle} is not in the settings dialog`);
    return i;
  };
  const appearance = ['data-i18n="modal.theme"', 'id="mode-seg"', 'id="theme-grid"', 'id="size-seg"'].map(at);
  for (const id of ['set-autostart', 'set-close-action']) {
    assert.ok(at(`id="${id}"`) < Math.min(...appearance), `${id} comes after Appearance`);
  }
});

test('the subtitle names startup and closing in the 8 languages', async () => {
  const words = {
    en: [/start/i, /clos/i],
    es: [/inici|arran/i, /cerr|cierr/i],
    fr: [/démarr|lancement/i, /ferm/i],
    it: [/avvi/i, /chius|chiud/i],
    pt: [/in[ií]ci|arranq/i, /fech|encerr/i],
    zh: [/启动|开机/, /关闭/],
    ja: [/起動/, /閉じ|終了/],
    ko: [/시작|실행/, /닫|종료/],
  };
  const key = /<p class="sub" data-i18n="([^"]+)"/.exec(DIALOG)[1];
  const app = await openApp();
  for (const lang of LANGS) {
    app.setLanguage(lang);
    for (const word of words[lang]) assert.match(app.t(key), word, lang);
  }
});

test('the dialog reopens at the top, with startup and close on screen', async () => {
  const app = await openApp();
  const modal = app.el('config-modal');
  const card = modal.querySelector('.modal-card'); // the part that scrolls
  // As in a browser: the position survives hiding, and a hidden box reads 0 and ignores writes.
  let top = 0;
  Object.defineProperty(card, 'scrollTop', {
    get: () => (visible(modal) ? top : 0),
    set: (value) => { if (visible(modal)) top = value; },
  });
  // Close button, then a click on the backdrop.
  for (const closer of ['config-close', 'config-modal']) {
    await app.click('v25-settings-btn');
    card.scrollTop = 240;
    assert.equal(card.scrollTop, 240);
    await app.click(closer);
    assert.ok(!visible(modal), `${closer} did not close the dialog`);
    await app.click('v25-settings-btn');
    assert.ok(visible(modal), 'the dialog did not reopen');
    assert.equal(card.scrollTop, 0, `after ${closer} the dialog reopens where it was left`);
    await app.click('config-close');
  }
});
