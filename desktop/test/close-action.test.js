'use strict';
// What the window's close button does: quit, minimize, tray or ask.
// main.js runs on a fake Electron with a temporary HOME and fake commands; the renderer runs on the
// DOM shim. desktop/close-action.js (the pure decision) has no fixed shape: only behaviour is seen.
// Interface:
//   config.json   close_action: 'quit' | 'minimize' | 'tray' | 'ask'; anything else means 'quit'.
//   main.js       each time the window hides for 'tray', on Linux, it asks for a tray host with
//                 child_process.execFile('busctl', HOST_QUERY, { timeout <= 2000 }, callback), the
//                 callback form run() already uses. Only the reply "b true" counts; otherwise the
//                 window ends minimized, not hidden. Windows and macOS always have a tray.
//                 Asking first and hiding first are both fine here. main-ipc.test.js reads the window
//                 right after close-choice 'tray', with a busctl that answers nothing, and expects it
//                 hidden at that moment: so hide at once, do not make close-choice wait for the
//                 check, and bring the window back minimized when there is no host.
//   close-choice  { choice: 'quit' | 'minimize' | 'tray' | 'cancel', remember }. With remember,
//                 the first three are saved as close_action.
//   index.html    #set-close-action offers the four values, each with a data-i18n label.
//                 #confirm-alt2 (type="button", class "hidden") is the new Minimize button;
//                 #confirm-alt stays "tray" and its fallback text says so.
//   app.js        the close question writes the label of #confirm-alt2 (textContent) and shows it,
//                 as it does for #confirm-alt; other questions keep it hidden.
//                 Enter on a focused button of the question answers that button (today it always
//                 answers quit).
const test = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const { createEnv, RENDERER } = require('./helpers/dom-shim.js');

const DESKTOP = path.resolve(__dirname, '..');
const LANGS = ['en', 'es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
const HOST_QUERY = [
  '--user', 'get-property', 'org.kde.StatusNotifierWatcher', '/StatusNotifierWatcher',
  'org.kde.StatusNotifierWatcher', 'IsStatusNotifierHostRegistered',
];

const settle = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
};

/* ---------------------------------------------------------------- main process */

function fakeWindow() {
  const win = new EventEmitter();
  Object.assign(win, { destroyed: false, visible: true, minimized: false, hides: 0, sent: [] });
  win.isDestroyed = () => win.destroyed;
  win.isVisible = () => win.visible;
  win.isMinimized = () => win.minimized;
  win.show = () => { win.visible = true; win.minimized = false; win.emit('show'); };
  win.showInactive = () => { win.visible = true; };
  win.hide = () => { win.visible = false; win.hides++; win.emit('hide'); };
  win.minimize = () => { win.minimized = true; win.emit('minimize'); };
  win.restore = () => { win.minimized = false; win.emit('restore'); };
  win.focus = () => {};
  // The title bar's close button.
  win.close = () => {
    let prevented = false;
    win.emit('close', { preventDefault: () => { prevented = true; } });
    if (!prevented) { win.destroyed = true; win.emit('closed'); }
  };
  win.loadFile = () => {};
  win.webContents = { send: (ch) => win.sent.push(ch), setBackgroundThrottling: () => {} };
  return win;
}

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = Object.assign(new EventEmitter(), { setEncoding: () => {} });
  child.stderr = Object.assign(new EventEmitter(), { setEncoding: () => {} });
  child.stdin = Object.assign(new EventEmitter(), { write: () => true, end: () => {} });
  child.kill = () => true;
  return child;
}

// config: object or raw text for config.json, undefined for no file.
// host: what the tray host query gets: 'yes', 'no', 'error', 'garbage' or 'silent' (no reply).
async function boot(t, { config, host = 'yes', platform } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rog-close-test-'));
  const configPath = path.join(home, '.config', 'rog-monitor', 'config.json');
  if (config !== undefined) {
    fs.mkdirSync(path.dirname(configPath), { recursive: true });
    fs.writeFileSync(configPath, typeof config === 'string' ? config : JSON.stringify(config));
  }

  const env = { ...process.env };
  process.env.HOME = home;
  process.env.XDG_CONFIG_HOME = path.join(home, '.config');
  delete process.env.ROG_FLATPAK_HOST;
  delete process.env.APPIMAGE;
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  if (platform) Object.defineProperty(process, 'platform', { ...realPlatform, value: platform });

  const state = { host, quits: 0, queries: [] };
  const handlers = {};
  const appListeners = {};
  const windows = [];
  let readyNow;
  const ready = new Promise((r) => { readyNow = r; });

  const electron = {
    app: {
      isPackaged: false,
      setName: () => {},
      setDesktopName: () => {},
      getLocale: () => 'en-US',
      getPath: () => home,
      requestSingleInstanceLock: () => true,
      whenReady: () => ready,
      on: (ev, fn) => { (appListeners[ev] = appListeners[ev] || []).push(fn); },
      quit: () => { state.quits++; },
      exit: () => {},
      relaunch: () => {},
    },
    BrowserWindow: class { constructor() { const w = fakeWindow(); windows.push(w); return w; } },
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; }, on: () => {} },
    dialog: {},
    shell: {},
    screen: { getPrimaryDisplay: () => ({}), getAllDisplays: () => [], on: () => {} },
    Tray: class { setToolTip() {} setContextMenu() {} on() {} destroy() {} },
    Menu: { buildFromTemplate: (items) => ({ items }) },
    nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  };

  const real = { execFile: cp.execFile, spawn: cp.spawn, spawnSync: cp.spawnSync };
  cp.execFile = (cmd, args, opts, callback) => {
    const cb = typeof opts === 'function' ? opts : callback;
    const reply = (err, stdout = '') => process.nextTick(() => cb(err, stdout, ''));
    if (path.basename(cmd) === 'busctl' && args.includes('IsStatusNotifierHostRegistered')) {
      const timeout = (typeof opts === 'object' && opts && opts.timeout) || 0;
      state.queries.push({ args: [...args], timeout });
      if (state.host === 'silent') {
        if (timeout) setTimeout(() => reply(new Error('timed out')), timeout);
      } else if (state.host === 'error') reply(new Error('no session bus'));
      else reply(null, { yes: 'b true\n', no: 'b false\n', garbage: 's "true"\n' }[state.host]);
      return;
    }
    reply(null, args.includes('apply-startup') ? '{"ok":true,"skipped":true}' : '');
  };
  cp.spawn = () => fakeChild();
  cp.spawnSync = () => ({ status: 0, stdout: '', stderr: '' });

  const priv = require(path.join(DESKTOP, 'priv.js'));
  const helperClient = require(path.join(DESKTOP, 'helper-client.js'));
  const prevResolve = priv.resolveHelper;
  const prevAvailable = helperClient.available;
  priv.resolveHelper = () => ({ ok: false, err: 'not installed' });
  helperClient.available = () => false;

  const fresh = () => {
    for (const file of ['main.js', 'close-action.js']) delete require.cache[path.join(DESKTOP, file)];
  };
  const load = Module._load;
  Module._load = function (request) {
    if (request === 'electron') return electron;
    return load.apply(this, arguments);
  };
  t.after(() => {
    for (const ev of ['before-quit', 'window-all-closed']) (appListeners[ev] || []).forEach((fn) => fn());
    Object.assign(cp, real);
    priv.resolveHelper = prevResolve;
    helperClient.available = prevAvailable;
    Object.defineProperty(process, 'platform', realPlatform);
    fresh();
    for (const key of ['HOME', 'XDG_CONFIG_HOME', 'ROG_FLATPAK_HOST', 'APPIMAGE', 'PATH']) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
    fs.rmSync(home, { recursive: true, force: true });
  });
  try {
    fresh();
    require(path.join(DESKTOP, 'main.js'));
  } finally {
    Module._load = load;
  }
  readyNow();
  await settle();
  const win = windows[0];

  return {
    win,
    state,
    async close() { win.close(); await settle(); },
    async choose(choice, remember = false) {
      await handlers['close-choice']({}, { choice, remember });
      await settle();
    },
    configText: () => (fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf8') : null),
    saved() { const text = this.configText(); return text && JSON.parse(text).close_action; },
    asked: () => win.sent.filter((ch) => ch === 'close-request').length,
  };
}

function assertQuit(app) {
  assert.ok(app.state.quits > 0, 'the app did not quit');
  assert.equal(app.win.hides, 0);
  assert.equal(app.win.minimized, false);
  assert.equal(app.asked(), 0);
}

function assertMinimized(app) {
  assert.equal(app.win.minimized, true, 'the window is not minimized');
  assert.equal(app.win.visible, true, 'the window is left hidden');
  assert.equal(app.win.destroyed, false);
  assert.equal(app.state.quits, 0);
}

function assertInTray(app) {
  assert.equal(app.win.visible, false, 'the window is not hidden');
  assert.equal(app.win.minimized, false);
  assert.equal(app.win.destroyed, false);
  assert.equal(app.state.quits, 0);
}

for (const [name, config] of [
  ['there is no config file', undefined],
  ['close_action is missing', { lang: 'en' }],
  ['close_action is quit', { close_action: 'quit' }],
  ['close_action is unknown', { close_action: 'formatear' }],
  ['close_action has the wrong case', { close_action: 'MINIMIZE' }],
  ['the config file is broken', '{ not json'],
]) {
  test(`closing quits and writes nothing when ${name}`, async (t) => {
    const app = await boot(t, { config });
    const before = app.configText();
    await app.close();
    assertQuit(app);
    assert.equal(app.configText(), before);
  });
}

test('minimize: closing minimizes the window and keeps the app running', async (t) => {
  const app = await boot(t, { config: { close_action: 'minimize' }, host: 'no' });
  await app.close();
  assertMinimized(app);
  assert.equal(app.asked(), 0);
});

test('tray with a tray host: closing hides the window, after asking the bus', async (t) => {
  const app = await boot(t, { config: { close_action: 'tray' }, host: 'yes' });
  await app.close();
  assertInTray(app);
  assert.ok(app.state.queries.length > 0, 'the tray host was not checked');
  for (const query of app.state.queries) {
    assert.deepEqual(query.args, HOST_QUERY);
    assert.ok(query.timeout <= 2000, `timeout ${query.timeout}`);
  }
});

for (const [how, host] of [['says there is none', 'no'], ['fails', 'error'], ['replies something else', 'garbage']]) {
  test(`tray with no tray host: the check ${how} and the window is minimized`, async (t) => {
    const app = await boot(t, { config: { close_action: 'tray' }, host });
    await app.close();
    assertMinimized(app);
  });
}

test('tray with a check that never answers: the window is minimized within 2 s', async (t) => {
  const app = await boot(t, { config: { close_action: 'tray' }, host: 'silent' });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await app.close();
  assert.equal(app.win.destroyed, false, 'the window closed while the check was pending');
  assert.equal(app.state.quits, 0);
  t.mock.timers.tick(2000);
  await settle();
  assertMinimized(app);
});

test('the tray host is checked again each time the window hides', async (t) => {
  const app = await boot(t, { config: { close_action: 'tray' }, host: 'no' });
  let asked = 0;
  for (const [host, check] of [['no', assertMinimized], ['yes', assertInTray], ['no', assertMinimized]]) {
    app.win.show();
    app.state.host = host;
    await app.close();
    check(app);
    assert.ok(app.state.queries.length > asked, `no new check with host ${host}`);
    asked = app.state.queries.length;
  }
});

for (const platform of ['win32', 'darwin']) {
  test(`tray on ${platform}: the tray counts as available`, async (t) => {
    const app = await boot(t, { config: { close_action: 'tray' }, host: 'error', platform });
    await app.close();
    assertInTray(app);
  });
}

test('ask: closing keeps the window and asks, each time until something is remembered', async (t) => {
  const app = await boot(t, { config: { close_action: 'ask' } });
  await app.close();
  assert.equal(app.asked(), 1);
  assert.equal(app.win.destroyed, false);
  assert.equal(app.win.minimized, false);
  assert.equal(app.win.hides, 0);
  assert.equal(app.state.quits, 0);
  await app.choose('cancel', true);
  await app.close();
  assert.equal(app.asked(), 2);
  assert.equal(app.saved(), 'ask', 'cancel was remembered');
});

for (const [choice, check] of [['quit', assertQuit], ['minimize', assertMinimized], ['tray', assertInTray]]) {
  const carried = (app) => {
    if (choice === 'quit') assert.ok(app.state.quits > 0, 'the app did not quit');
    else check(app);
  };

  test(`ask: ${choice} without remember does it and saves nothing`, async (t) => {
    const app = await boot(t, { config: { close_action: 'ask' } });
    const before = app.configText();
    await app.close();
    await app.choose(choice, false);
    carried(app);
    assert.equal(app.configText(), before);
  });

  test(`ask: ${choice} with remember saves it and keeps the other settings`, async (t) => {
    const app = await boot(t, { config: { close_action: 'ask', lang: 'es' } });
    await app.close();
    await app.choose(choice, true);
    carried(app);
    assert.equal(app.saved(), choice);
    assert.equal(JSON.parse(app.configText()).lang, 'es');
  });

  if (choice !== 'quit') {
    test(`ask: a remembered ${choice} applies at the next close without asking`, async (t) => {
      const app = await boot(t, { config: { close_action: 'ask' } });
      await app.close();
      await app.choose(choice, true);
      app.win.show();
      await app.close();
      assert.equal(app.asked(), 1);
      check(app);
    });
  }
}

test('ask: choosing tray with no tray host minimizes and still remembers tray', async (t) => {
  const app = await boot(t, { config: { close_action: 'ask' }, host: 'no' });
  await app.close();
  await app.choose('tray', true);
  assertMinimized(app);
  assert.equal(app.saved(), 'tray');
});

/* ---------------------------------------------------------------- renderer */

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
const HTML = fs.readFileSync(path.join(RENDERER, 'index.html'), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
const BUTTONS = { quit: 'confirm-ok', minimize: 'confirm-alt2', tray: 'confirm-alt', cancel: 'confirm-cancel' };
const tagOf = (id) => (new RegExp(`<\\w+\\b[^>]*\\sid="${id}"[^>]*>`).exec(HTML) || [''])[0];

function closeOptions() {
  const select = /<select\b[^>]*\sid="set-close-action"[^>]*>([\s\S]*?)<\/select>/.exec(HTML)[1];
  return [...select.matchAll(/<option\b([^>]*)>/g)].map(([, attrs]) => ({
    value: (/\svalue="([^"]*)"/.exec(attrs) || [])[1],
    key: (/\sdata-i18n="([^"]*)"/.exec(attrs) || [])[1],
  }));
}

async function openRenderer(lang = 'en') {
  const answers = [];
  const saves = [];
  let onClose = null;
  const env = createEnv({
    rogDefault: { ok: true },
    rog: {
      getSettings: () => Promise.resolve({ ok: true, ui_prefs_migrated: true, close_action: 'quit' }),
      saveSettings: (patch) => { saves.push({ ...patch }); return Promise.resolve({ ok: true }); },
      onCloseRequest: (cb) => { onClose = cb; },
      closeChoice: (payload) => { answers.push({ ...payload }); return Promise.resolve({ ok: true }); },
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
  // The question's elements start with the classes written in index.html.
  for (const id of ['confirm-modal', 'confirm-remember-row', ...Object.values(BUTTONS)]) {
    env.el(id).className = (/\sclass="([^"]*)"/.exec(tagOf(id)) || ['', ''])[1];
  }
  env.load(...SCRIPTS, 'app.js');
  await settle();
  win.i18n.set(lang);
  await settle();

  const el = (id) => env.el(id);
  return {
    env,
    el,
    saves,
    t: (key) => win.t(key),
    shown: (id) => !el(id).classList.contains('hidden'),
    // The main process asks what to do; act(el) answers it on screen.
    async ask(act) {
      const done = onClose();
      await settle();
      act(el);
      await settle();
      await Promise.race([done, settle()]);
      return answers.splice(0);
    },
  };
}

test('the close question offers quit, minimize, tray and cancel', async () => {
  assert.ok(tagOf('confirm-alt2'), 'no #confirm-alt2 button'); // the shim would invent it
  const app = await openRenderer();
  await app.ask((el) => {
    for (const id of Object.values(BUTTONS)) assert.ok(app.shown(id), `#${id} is hidden`);
    assert.ok(app.shown('confirm-remember-row'), 'no way to remember');
    el('confirm-cancel').click();
  });
});

for (const remember of [false, true]) {
  for (const [choice, id] of Object.entries(BUTTONS)) {
    test(`the ${choice} button answers ${choice}${remember ? ' with remember' : ''}`, async () => {
      const app = await openRenderer();
      const answers = await app.ask((el) => {
        el('confirm-remember').checked = remember;
        el(id).click();
      });
      assert.deepEqual(answers, [{ choice, remember }]);
    });
  }
}

for (const [choice, id] of Object.entries(BUTTONS)) {
  test(`Enter on the ${choice} button answers ${choice}`, async () => {
    const app = await openRenderer();
    const answers = await app.ask((el) => {
      const button = el(id);
      button.focus();
      // As a browser does: the key reaches the document first, then it presses the focused button.
      if (app.env.document.dispatchEvent({ type: 'keydown', key: 'Enter', target: button })) button.click();
    });
    assert.deepEqual(answers, [{ choice, remember: false }]);
  });
}

test('a held Enter key never answers a question', async () => {
  const app = await openRenderer();
  const answers = await app.ask((el) => {
    const { document } = app.env;
    const held = (target) => document.dispatchEvent({ type: 'keydown', key: 'Enter', repeat: true, target });
    held(document.body);
    if (held(el('confirm-ok'))) el('confirm-ok').click();
    el('confirm-cancel').click();
  });
  assert.deepEqual(answers, [{ choice: 'cancel', remember: false }]);
});

test('another question does not show the Minimize button', async () => {
  assert.ok(tagOf('confirm-alt2'), 'no #confirm-alt2 button');
  const app = await openRenderer();
  await app.ask((el) => el('confirm-cancel').click());
  const other = app.env.window.rogConfirm('Proceed?');
  await settle();
  assert.ok(!app.shown('confirm-alt2'), '#confirm-alt2 is left on screen');
  app.el('confirm-cancel').click();
  assert.equal(await other, false);
});

test('the Minimize button is hidden in the page and #confirm-alt no longer says Minimize alone', () => {
  const alt2 = tagOf('confirm-alt2');
  assert.match(alt2, /^<button\b/, 'no #confirm-alt2 button');
  assert.match(alt2, /\btype="button"/);
  assert.match(alt2, /\bclass="[^"]*\bhidden\b/);
  const fallback = /id="confirm-alt"[^>]*>([^<]*)</.exec(HTML)[1];
  assert.match(fallback, /bandeja|tray/i);
});

test('Minimize is named in the 8 languages, apart from tray', async () => {
  const labels = [];
  for (const lang of LANGS) {
    const app = await openRenderer(lang);
    await app.ask((el) => {
      const label = el('confirm-alt2').textContent.trim();
      assert.ok(label && !/^\w+\.\w+/.test(label), `${lang}: label "${label}"`);
      assert.notEqual(label, el('confirm-alt').textContent.trim(), lang);
      if (['zh', 'ja', 'ko'].includes(lang)) assert.doesNotMatch(label, /[A-Za-z]/, lang);
      labels.push(label);
      el('confirm-cancel').click();
    });
  }
  // Spanish and Portuguese share the word, and so may Chinese and Japanese.
  assert.ok(new Set(labels).size >= LANGS.length - 2, labels.join(' | '));
});

test('the settings list offers the four values with distinct names in the 8 languages', async () => {
  const options = closeOptions();
  assert.deepEqual(options.map((o) => o.value).sort(), ['ask', 'minimize', 'quit', 'tray']);
  const app = await openRenderer();
  const minimize = [];
  for (const lang of LANGS) {
    app.env.window.i18n.set(lang);
    const names = options.map((o) => {
      const name = app.t(o.key);
      assert.ok(o.key && name && name !== o.key, `${lang}: no name for ${o.value}`);
      return name;
    });
    assert.equal(new Set(names).size, names.length, `${lang}: ${names.join(' | ')}`);
    minimize.push(app.t(options.find((o) => o.value === 'minimize').key));
  }
  assert.ok(new Set(minimize).size >= LANGS.length - 2, minimize.join(' | '));
});

test('choosing a value saves it and says what the close button now does, in the 8 languages', async () => {
  const app = await openRenderer();
  const select = app.el('set-close-action');
  const pick = async (value) => {
    select.value = value;
    select.dispatchEvent({ type: 'change' });
    await settle();
    return app.el('toast').querySelector('.toast-msg').textContent.trim();
  };
  for (const lang of LANGS) {
    app.env.window.i18n.set(lang);
    const messages = [];
    for (const value of ['quit', 'minimize', 'tray', 'ask']) {
      const message = await pick(value);
      assert.ok(message && !/^\w+\.\w+/.test(message), `${lang}: message "${message}"`);
      assert.deepEqual(app.saves.splice(0), [{ close_action: value }]);
      messages.push(message);
    }
    assert.equal(new Set(messages).size, 4, `${lang}: ${messages.join(' | ')}`);
  }
});
