'use strict';
// How the app starts with the computer: off, in the background, or with its window.
// main.js runs on a fake Electron with a temporary HOME and fake commands; the renderer runs on the
// DOM shim. desktop/startup-mode.js (the pure text of the entry) has no fixed shape: only behaviour
// is seen.
// Interface:
//   the file        HOME/.config/autostart/rog-monitor.desktop. It alone says the mode: no file is
//                   'off'; --background or the older --minimized in its Exec is 'background';
//                   neither is 'window'.
//   get-autostart   { ok: true, enabled, mode: 'off' | 'background' | 'window' }.
//   set-autostart   'off' | 'background' | 'window', or a boolean (true is 'background'). Anything
//                   else replies { ok: false, code: 'invalid_mode' } and leaves the file as it was.
//   the Exec line   the command in double quotes (APPIMAGE when set and not empty, else
//                   desktop/start.sh), then --background for 'background', nothing for 'window'.
//   first launch    read from process.argv. --background: hidden in the tray when there is a tray
//                   host (the busctl query the close button already uses, 2 s at most; Windows and
//                   macOS always have one), else minimized; never shown or focused. --minimized:
//                   minimized, as before, whatever the tray and close settings say. Both leave the
//                   backend paused (SIGSTOP); a window that was never shown emits no 'hide' here, so
//                   do not count on that event to pause it.
//   second launch   the 'second-instance' listener gets (event, argv, workingDirectory). With either
//                   flag in argv the window stays as it is; without them, or with no arguments at
//                   all, it comes up.
//   index.html      #set-autostart is a <select> with the values off, background and window, each
//                   with a data-i18n label, and a <label for="set-autostart"> naming it.
//   app.js          shows getAutostart().mode; a change calls setAutostart(value), a refusal puts the
//                   previous value back, and a message says what was chosen.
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
const START_SH = path.join(DESKTOP, 'start.sh');
const APPIMAGE = '/opt/My Apps/ROG Monitor.AppImage';
const LANGS = ['en', 'es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
const MODES = ['off', 'background', 'window'];
const CJK = /[\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]/;
const HOST_QUERY = [
  '--user', 'get-property', 'org.kde.StatusNotifierWatcher', '/StatusNotifierWatcher',
  'org.kde.StatusNotifierWatcher', 'IsStatusNotifierHostRegistered',
];

const settle = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
};

/* ---------------------------------------------------------------- main process */

// `raised` records every call that puts the window in front of the user.
function fakeWindow(options) {
  const win = new EventEmitter();
  Object.assign(win, { destroyed: false, visible: options.show !== false, minimized: false, raised: [] });
  win.isDestroyed = () => win.destroyed;
  win.isVisible = () => win.visible;
  win.isMinimized = () => win.minimized;
  win.show = () => { win.raised.push('show'); win.visible = true; win.minimized = false; win.emit('show'); };
  win.showInactive = () => { win.raised.push('showInactive'); win.visible = true; };
  win.hide = () => { if (!win.visible) return; win.visible = false; win.emit('hide'); };
  win.minimize = () => { win.minimized = true; win.emit('minimize'); };
  win.restore = () => { win.raised.push('restore'); win.minimized = false; win.emit('restore'); };
  win.focus = () => { win.raised.push('focus'); };
  win.loadFile = () => {};
  win.webContents = { send: () => {}, setBackgroundThrottling: () => {} };
  return win;
}

function fakeChild(signals) {
  const child = new EventEmitter();
  child.stdout = Object.assign(new EventEmitter(), { setEncoding: () => {} });
  child.stderr = Object.assign(new EventEmitter(), { setEncoding: () => {} });
  child.stdin = Object.assign(new EventEmitter(), { write: () => true, end: () => {} });
  child.exitCode = null;
  child.signalCode = null;
  child.kill = (signal) => { signals.push(signal || 'SIGTERM'); return true; };
  return child;
}

// Exec arguments of a desktop entry. The command itself has to be quoted.
function execArgs(text) {
  const line = /^Exec=(.*)$/m.exec(text)[1];
  assert.ok(line.startsWith('"'), `the command path is not quoted: ${line}`);
  return [...line.matchAll(/"((?:\\.|[^"\\])*)"|(\S+)/g)]
    .map(([, quoted, bare]) => (bare === undefined ? quoted.replace(/\\(.)/g, '$1') : bare));
}

const entryWith = (exec) => ['[Desktop Entry]', 'Type=Application', 'Name=ROG Monitor', `Exec=${exec}`, 'Terminal=false', ''].join('\n');
const OLD_ENTRY = entryWith('/opt/rog/desktop/start.sh --minimized');

// Starts the app as `electron desktop <flags>` and lets the window finish loading.
// entry: the autostart file before the start. host: what the tray host query gets:
// 'yes', 'no', 'error', 'garbage' or 'silent' (no reply).
async function boot(t, { flags = [], host = 'yes', config, entry, appimage, platform, mockTimers = false } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rog-startup-test-'));
  const entryPath = path.join(home, '.config', 'autostart', 'rog-monitor.desktop');
  const configPath = path.join(home, '.config', 'rog-monitor', 'config.json');
  for (const [file, text] of [[entryPath, entry], [configPath, config && JSON.stringify(config)]]) {
    if (text === undefined) continue;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }

  const env = { ...process.env };
  const argv = process.argv;
  const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
  const real = { execFile: cp.execFile, spawn: cp.spawn, spawnSync: cp.spawnSync };
  const priv = require(path.join(DESKTOP, 'priv.js'));
  const helperClient = require(path.join(DESKTOP, 'helper-client.js'));
  const prevResolve = priv.resolveHelper;
  const prevAvailable = helperClient.available;
  const fresh = () => {
    for (const file of ['main.js', 'close-action.js', 'startup-mode.js']) delete require.cache[path.join(DESKTOP, file)];
  };
  const appListeners = {};
  t.after(() => {
    for (const ev of ['before-quit', 'window-all-closed']) (appListeners[ev] || []).forEach((fn) => fn());
    Object.assign(cp, real);
    priv.resolveHelper = prevResolve;
    helperClient.available = prevAvailable;
    Object.defineProperty(process, 'platform', realPlatform);
    process.argv = argv;
    fresh();
    for (const key of ['HOME', 'USERPROFILE', 'XDG_CONFIG_HOME', 'ROG_FLATPAK_HOST', 'APPIMAGE', 'PATH']) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
    fs.rmSync(home, { recursive: true, force: true });
  });

  process.env.HOME = home;
  process.env.USERPROFILE = home;
  process.env.XDG_CONFIG_HOME = path.join(home, '.config');
  delete process.env.ROG_FLATPAK_HOST;
  delete process.env.APPIMAGE;
  if (appimage !== undefined) process.env.APPIMAGE = appimage;
  assert.equal(os.homedir(), home, 'the real autostart folder must stay out of reach');
  process.argv = ['/usr/bin/electron', DESKTOP, '--class=rog-monitor', '--name=rog-monitor', ...flags];
  if (platform) Object.defineProperty(process, 'platform', { ...realPlatform, value: platform });

  const state = { trays: 0, queries: [], signals: [] };
  const handlers = {};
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
      quit: () => {},
      exit: () => {},
      relaunch: () => {},
    },
    BrowserWindow: class { constructor(options) { const w = fakeWindow(options); windows.push(w); return w; } },
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; }, on: () => {} },
    dialog: {},
    shell: {},
    screen: { getPrimaryDisplay: () => ({}), getAllDisplays: () => [], on: () => {} },
    Tray: class { constructor() { state.trays++; } setToolTip() {} setContextMenu() {} on() {} destroy() {} },
    Menu: { buildFromTemplate: (items) => ({ items }) },
    nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  };

  cp.execFile = (cmd, args, opts, callback) => {
    const cb = typeof opts === 'function' ? opts : callback;
    const reply = (err, stdout = '') => process.nextTick(() => cb(err, stdout, ''));
    if (path.basename(cmd) === 'busctl' && args.includes('IsStatusNotifierHostRegistered')) {
      const timeout = (typeof opts === 'object' && opts && opts.timeout) || 0;
      state.queries.push({ args: [...args], timeout });
      if (host === 'silent') {
        if (timeout) setTimeout(() => reply(new Error('timed out')), timeout);
      } else if (host === 'error') reply(new Error('no session bus'));
      else reply(null, { yes: 'b true\n', no: 'b false\n', garbage: 's "true"\n' }[host]);
      return;
    }
    reply(null, args.includes('apply-startup') ? '{"ok":true,"skipped":true}' : '');
  };
  cp.spawn = () => fakeChild(state.signals);
  cp.spawnSync = () => ({ status: 0, stdout: '', stderr: '' });
  priv.resolveHelper = () => ({ ok: false, err: 'not installed' });
  helperClient.available = () => false;

  const load = Module._load;
  Module._load = function (request) {
    if (request === 'electron') return electron;
    return load.apply(this, arguments);
  };
  try {
    fresh();
    require(path.join(DESKTOP, 'main.js'));
  } finally {
    Module._load = load;
  }
  if (mockTimers) t.mock.timers.enable({ apis: ['setTimeout'] });
  readyNow();
  await settle();
  const win = windows[0];
  const onScreenBeforeLoad = win.visible;
  win.emit('ready-to-show');
  await settle();

  const entryText = () => (fs.existsSync(entryPath) ? fs.readFileSync(entryPath, 'utf8') : null);
  return {
    win,
    state,
    onScreenBeforeLoad,
    entryPath,
    entryText,
    configText: () => (fs.existsSync(configPath) ? fs.readFileSync(configPath, 'utf8') : null),
    exec: () => {
      const text = entryText();
      assert.ok(text, 'no autostart entry was written');
      assert.match(text, /^\[Desktop Entry\]$/m);
      assert.match(text, /^Type=Application$/m);
      return execArgs(text);
    },
    get: () => handlers['get-autostart']({}),
    async set(value) {
      const reply = await handlers['set-autostart']({}, value);
      await settle();
      return reply;
    },
    paused: () => state.signals.filter((s) => s === 'SIGSTOP' || s === 'SIGCONT').at(-1) === 'SIGSTOP',
    // Another start while the app runs. With no list of flags the listener gets no arguments.
    async startAgain(extra) {
      win.raised.length = 0;
      const args = extra ? [{}, ['/usr/bin/electron', DESKTOP, '--class=rog-monitor', ...extra], home] : [];
      for (const fn of appListeners['second-instance']) fn(...args);
      await settle();
    },
  };
}

async function assertMode(app, mode) {
  const reply = await app.get();
  assert.equal(reply.ok, true);
  assert.equal(reply.mode, mode);
  assert.equal(reply.enabled, mode !== 'off');
}

function assertHidden(app) {
  assert.equal(app.win.visible, false, 'the window is on screen');
  assert.equal(app.win.minimized, false);
  assert.equal(app.win.destroyed, false);
}

function assertMinimized(app) {
  assert.equal(app.win.minimized, true, 'the window is not minimized');
  assert.equal(app.win.visible, true, 'the window is left hidden');
  assert.ok(!app.win.raised.includes('show') && !app.win.raised.includes('focus'), `it popped up: ${app.win.raised}`);
}

test('no autostart file reads as off', async (t) => {
  const app = await boot(t);
  await assertMode(app, 'off');
});

for (const [what, exec, mode] of [
  ['the older --minimized entry', '/opt/rog/desktop/start.sh --minimized', 'background'],
  ['a quoted --minimized entry', '"/opt/rog monitor/rog-monitor" --minimized', 'background'],
  ['a --background entry', '"/opt/rog monitor/desktop/start.sh" --background', 'background'],
  ['an entry with no flag', '"/opt/rog monitor/desktop/start.sh"', 'window'],
]) {
  test(`${what} reads as ${mode}`, async (t) => {
    const app = await boot(t, { entry: entryWith(exec) });
    await assertMode(app, mode);
  });
}

test('the file alone says the mode: what changes it outside the app is what is read', async (t) => {
  const app = await boot(t);
  await app.set('window');
  fs.writeFileSync(app.entryPath, OLD_ENTRY);
  await assertMode(app, 'background');
  fs.rmSync(app.entryPath);
  await assertMode(app, 'off');
});

test('starting, reading and a second launch never rewrite an existing entry', async (t) => {
  const app = await boot(t, { entry: OLD_ENTRY, flags: ['--minimized'] });
  await app.get();
  await app.startAgain([]);
  await app.get();
  assert.equal(app.entryText(), OLD_ENTRY);
});

for (const [name, appimage, command] of [
  ['desktop/start.sh', undefined, START_SH],
  ['desktop/start.sh when APPIMAGE is empty', '', START_SH],
  ['the AppImage, path with spaces', APPIMAGE, APPIMAGE],
]) {
  test(`background and window write a quoted command: ${name}`, async (t) => {
    const app = await boot(t, { appimage });
    assert.equal((await app.set('background')).ok, true);
    assert.deepEqual(app.exec(), [command, '--background']);
    await assertMode(app, 'background');
    assert.equal((await app.set('window')).ok, true);
    assert.deepEqual(app.exec(), [command]);
    await assertMode(app, 'window');
  });
}

test('off removes the entry, also when there is none, and no other setting is written', async (t) => {
  const app = await boot(t, { entry: OLD_ENTRY, config: { lang: 'es' } });
  const config = app.configText();
  for (let i = 0; i < 2; i++) {
    assert.equal((await app.set('off')).ok, true);
    assert.equal(app.entryText(), null);
    await assertMode(app, 'off');
  }
  await app.set('window');
  assert.equal(app.configText(), config);
});

test('the old booleans still work: true is background, false is off', async (t) => {
  const app = await boot(t);
  assert.equal((await app.set(true)).ok, true);
  assert.deepEqual(app.exec(), [START_SH, '--background']);
  await assertMode(app, 'background');
  assert.equal((await app.set(false)).ok, true);
  assert.equal(app.entryText(), null);
  await assertMode(app, 'off');
});

test('choosing background replaces an older --minimized entry', async (t) => {
  const app = await boot(t, { entry: OLD_ENTRY });
  await app.set('background');
  assert.deepEqual(app.exec(), [START_SH, '--background']);
});

for (const [name, value] of [
  ["'minimized'", 'minimized'], ["'Background'", 'Background'], ["'OFF'", 'OFF'], ['an empty string', ''],
  ['null', null], ['undefined', undefined], ['0', 0], ['1', 1], ['an object', {}], ['a list', ['window']],
]) {
  test(`set-autostart refuses ${name} and leaves the file as it was`, async (t) => {
    const app = await boot(t);
    for (const before of [null, OLD_ENTRY]) {
      if (before) {
        fs.mkdirSync(path.dirname(app.entryPath), { recursive: true });
        fs.writeFileSync(app.entryPath, before);
      }
      const reply = await app.set(value);
      assert.equal(reply.ok, false);
      assert.equal(reply.code, 'invalid_mode');
      assert.equal(app.entryText(), before);
    }
  });
}

test('a launch with no flag shows the window', async (t) => {
  const app = await boot(t);
  assert.equal(app.win.visible, true);
  assert.equal(app.win.minimized, false);
});

for (const host of ['yes', 'no']) {
  test(`--minimized starts minimized and paused, as before (tray host: ${host})`, async (t) => {
    const app = await boot(t, { flags: ['--minimized'], host, entry: OLD_ENTRY, config: { close_action: 'tray' } });
    assertMinimized(app);
    assert.ok(app.paused(), 'the backend keeps running');
  });
}

test('--background is not on screen while the page loads', async (t) => {
  const app = await boot(t, { flags: ['--background'] });
  assert.equal(app.onScreenBeforeLoad, false);
});

test('--background with a tray host stays in the tray, paused and never raised', async (t) => {
  const app = await boot(t, { flags: ['--background'], host: 'yes' });
  assertHidden(app);
  assert.deepEqual(app.win.raised, []);
  assert.ok(app.state.trays > 0, 'there is no tray icon to open it from');
  assert.ok(app.paused(), 'the backend keeps running');
  assert.ok(app.state.queries.length > 0, 'the tray host was not checked');
  for (const query of app.state.queries) {
    assert.deepEqual(query.args, HOST_QUERY);
    assert.ok(query.timeout <= 2000, `timeout ${query.timeout}`);
  }
});

for (const [how, host] of [['says there is none', 'no'], ['fails', 'error'], ['replies something else', 'garbage']]) {
  test(`--background with no tray host starts minimized: the check ${how}`, async (t) => {
    const app = await boot(t, { flags: ['--background'], host });
    assertMinimized(app);
    assert.ok(app.paused(), 'the backend keeps running');
  });
}

test('--background with a check that never answers ends minimized within 2 s', async (t) => {
  const app = await boot(t, { flags: ['--background'], host: 'silent', mockTimers: true });
  t.mock.timers.tick(2000);
  await settle();
  assertMinimized(app);
});

for (const platform of ['win32', 'darwin']) {
  test(`--background on ${platform}: the tray counts as available`, async (t) => {
    const app = await boot(t, { flags: ['--background'], host: 'error', platform });
    assertHidden(app);
    assert.deepEqual(app.win.raised, []);
  });
}

const STATES = [
  ['in the tray', (win) => win.hide()],
  ['minimized', (win) => win.minimize()],
  ['open', () => {}],
];

for (const flag of ['--background', '--minimized']) {
  for (const [name, arrange] of STATES) {
    test(`a second launch with ${flag} leaves a window that is ${name} as it is`, async (t) => {
      const app = await boot(t);
      arrange(app.win);
      const before = [app.win.visible, app.win.minimized];
      await app.startAgain([flag]);
      assert.deepEqual([app.win.visible, app.win.minimized], before);
      assert.deepEqual(app.win.raised, []);
    });
  }
}

for (const [how, extra] of [['without flags', []], ['with no arguments', null]]) {
  for (const [name, arrange] of STATES.slice(0, 2)) {
    test(`a second launch ${how} brings up a window that is ${name}`, async (t) => {
      const app = await boot(t);
      arrange(app.win);
      await app.startAgain(extra);
      assert.equal(app.win.visible, true);
      assert.equal(app.win.minimized, false);
      assert.ok(app.win.raised.includes('focus'), 'not focused');
    });
  }
}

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

function startupOptions() {
  const select = /<select\b[^>]*\sid="set-autostart"[^>]*>([\s\S]*?)<\/select>/.exec(HTML);
  assert.ok(select, '#set-autostart is not a <select>');
  return [...select[1].matchAll(/<option\b([^>]*)>/g)].map(([, attrs]) => ({
    value: (/\svalue="([^"]*)"/.exec(attrs) || [])[1],
    key: (/\sdata-i18n="([^"]*)"/.exec(attrs) || [])[1],
  }));
}

function labelKey() {
  const label = /<label\b[^>]*\sfor="set-autostart"[\s\S]*?<\/label>/.exec(HTML);
  assert.ok(label, 'no <label for="set-autostart">');
  return (/\sdata-i18n="([^"]+)"/.exec(label[0]) || [])[1];
}

// The settings dialog, opened with the given startup mode saved.
async function openSettings(mode) {
  const sets = [];
  const saves = [];
  const state = { refuse: false };
  const env = createEnv({
    rogDefault: { ok: true },
    rog: {
      getSettings: () => Promise.resolve({ ok: true, ui_prefs_migrated: true, close_action: 'quit' }),
      saveSettings: (patch) => { saves.push({ ...patch }); return Promise.resolve({ ok: true }); },
      getAutostart: () => Promise.resolve({ ok: true, enabled: mode !== 'off', mode }),
      setAutostart: (value) => {
        sets.push(value);
        return Promise.resolve(state.refuse ? { ok: false, err: 'read-only folder' } : { ok: true, enabled: value !== 'off' });
      },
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
  env.load(...SCRIPTS, 'app.js');
  await settle();
  env.el('config-btn').click();
  await settle();

  const select = env.el('set-autostart');
  return {
    select,
    sets,
    saves,
    state,
    t: (key) => win.t(key),
    setLanguage: (lang) => win.i18n.set(lang),
    // Choose a mode; returns the message shown.
    async pick(value) {
      env.el('toast').querySelector('.toast-msg').textContent = '';
      select.value = value;
      select.dispatchEvent({ type: 'change' });
      await settle();
      return env.el('toast').querySelector('.toast-msg').textContent.trim();
    },
  };
}

test('the startup setting is a named list of off, background and window', () => {
  assert.deepEqual(startupOptions().map((o) => o.value).sort(), [...MODES].sort());
  assert.ok(labelKey(), 'the label has no translation key');
});

for (const mode of MODES) {
  test(`the settings dialog shows the saved mode: ${mode}`, async () => {
    const app = await openSettings(mode);
    assert.equal(app.select.value, mode);
    assert.equal(app.select.disabled, false);
    assert.deepEqual(app.sets, [], 'loading wrote the entry');
  });
}

test('choosing a mode writes that mode and no other setting', async () => {
  const app = await openSettings('off');
  for (const mode of ['background', 'window', 'off']) {
    await app.pick(mode);
    assert.deepEqual(app.sets.splice(0), [mode]);
    assert.equal(app.select.value, mode);
  }
  assert.deepEqual(app.saves, []);
});

test('a refused choice puts the previous one back and says so', async () => {
  const app = await openSettings('window');
  app.state.refuse = true;
  const message = await app.pick('background');
  assert.equal(app.select.value, 'window');
  assert.ok(message && !/^\w+\.\w+/.test(message), `message "${message}"`);
  app.state.refuse = false;
  await app.pick('off');
  app.state.refuse = true;
  await app.pick('background');
  assert.equal(app.select.value, 'off');
});

test('the setting and its three choices are named in the 8 languages', async () => {
  const options = startupOptions();
  const key = labelKey();
  const app = await openSettings('off');
  const seen = new Map(options.map((o) => [o.value, new Set()]));
  const labels = new Set();
  for (const lang of LANGS) {
    app.setLanguage(lang);
    const names = options.map((o) => {
      const name = app.t(o.key);
      assert.ok(o.key && name && name !== o.key, `${lang}: no name for ${o.value}`);
      if (['zh', 'ja', 'ko'].includes(lang)) assert.match(name, CJK, `${lang}: ${name}`);
      seen.get(o.value).add(name);
      return name;
    });
    assert.equal(new Set(names).size, names.length, `${lang}: ${names.join(' | ')}`);
    const label = app.t(key);
    assert.ok(label && label !== key, `${lang}: no label`);
    if (['zh', 'ja', 'ko'].includes(lang)) assert.match(label, CJK, `${lang}: ${label}`);
    if (['en', 'es'].includes(lang)) assert.doesNotMatch(label, /minimi/i, `the label names one mode: ${label}`);
    labels.add(label);
  }
  // A short word may be shared by two related languages.
  for (const [value, names] of seen) assert.ok(names.size >= LANGS.length - 2, `${value}: ${[...names].join(' | ')}`);
  assert.ok(labels.size >= LANGS.length - 2, [...labels].join(' | '));
  app.setLanguage('en');
  const background = app.t(options.find((o) => o.value === 'background').key);
  assert.match(background, /background/i);
  assert.doesNotMatch(background, /minimi|silent/i);
});

test('each choice is confirmed with its own message, in the 8 languages', async () => {
  const app = await openSettings('off');
  for (const lang of LANGS) {
    app.setLanguage(lang);
    const messages = [];
    for (const mode of ['background', 'window', 'off']) {
      const message = await app.pick(mode);
      assert.ok(message && !/^\w+\.\w+/.test(message), `${lang}: message "${message}"`);
      if (['zh', 'ja', 'ko'].includes(lang)) assert.match(message, CJK, `${lang}: ${message}`);
      messages.push(message);
    }
    assert.equal(new Set(messages).size, 3, `${lang}: ${messages.join(' | ')}`);
  }
});
