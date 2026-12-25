'use strict';
// One name on screen, "Rog-Monitor", while settings and packages stay where they already are.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const DESKTOP = path.resolve(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(DESKTOP, ...p), 'utf-8');
const LANGS = ['es', 'en', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
// The folder name installed copies already use: theme, overlay, settings and the one-instance lock live there.
const DATA_FOLDER = 'ROG Monitor';

// Runs main.js in its own process over a fake Electron: nothing real is started, read or written.
function harness() {
  const Module = require('node:module');
  const cp = require('node:child_process');
  const path = require('node:path');
  const { EventEmitter } = require('node:events');
  const { desktop, home, appData, platform, flags, actions } = JSON.parse(process.argv[1]);

  const stream = () => Object.assign(new EventEmitter(), { setEncoding() {}, write: () => true, end() {} });
  cp.spawn = () => Object.assign(new EventEmitter(), { stdout: stream(), stderr: stream(), stdin: stream(), kill: () => true, pid: 1 });
  cp.spawnSync = () => ({ status: 1, stdout: '', stderr: '' });
  cp.execFile = (cmd, args, opts, cb) => {
    const done = typeof opts === 'function' ? opts : cb;
    process.nextTick(() => done(new Error('not run in tests'), '', ''));
  };

  const deep = () => new Proxy(function () {}, {
    get: (_t, k) => (k === 'then' ? undefined : (k === Symbol.toPrimitive ? () => '' : deep())),
    apply: () => deep(),
    construct: () => deep(),
  });
  const or = (target) => new Proxy(target, { get: (t, k) => (k in t ? t[k] : deep()) });

  const seen = { calls: [], windows: [], tooltips: [], menus: [], dialogs: [], paths: {}, replies: [] };
  const handlers = {};
  let name = 'rog-monitor';
  const hasSwitch = (s) => process.argv.some((a) => a === `--${s}` || a.startsWith(`--${s}=`));
  const app = or({
    isPackaged: false,
    commandLine: { hasSwitch, appendSwitch() {} },
    setName: (n) => { name = n; seen.calls.push('setName'); },
    setPath: (key, value) => { seen.paths[key] = value; seen.calls.push(`setPath:${key}`); },
    getPath: (key) => seen.paths[key]
      || (key === 'appData' ? appData : key === 'userData' ? path.join(appData, name) : home),
    getLocale: () => 'en-US',
    requestSingleInstanceLock: () => { seen.calls.push('lock'); return true; },
    whenReady: () => Promise.resolve(),
    on() {},
  });
  const open = async (a, b) => { seen.dialogs.push((b || a).title); return { canceled: true, filePaths: [], response: 1 }; };
  const electron = or({
    app,
    BrowserWindow: class { constructor(options) { seen.windows.push(options.title); return deep(); } },
    ipcMain: { handle: (channel, fn) => { handlers[channel] = fn; }, on() {} },
    dialog: { showOpenDialog: open, showMessageBox: open, showSaveDialog: open },
    Tray: class { setToolTip(t) { seen.tooltips.push(t); } setContextMenu() {} on() {} destroy() {} },
    Menu: { buildFromTemplate: (items) => { seen.menus.push(items.map((i) => i.label).filter(Boolean)); return {}; } },
    nativeImage: { createFromPath: () => ({ isEmpty: () => true }) },
  });
  const load = Module._load;
  Module._load = function (request, ...rest) {
    return request === 'electron' ? electron : load.call(this, request, ...rest);
  };

  Object.defineProperty(process, 'platform', { value: platform });
  process.argv = ['electron', desktop, ...flags];
  require(path.join(desktop, 'main.js'));
  setImmediate(async () => {
    for (const [channel, arg] of actions) seen.replies.push(await handlers[channel](null, arg));
    seen.name = name;
    seen.userData = app.getPath('userData');
    process.stdout.write(`\n@@${JSON.stringify(seen)}`, () => process.exit(0));
  });
}

function boot(t, { platform = 'linux', appData = '.config', flags = [], actions = [], files = {} } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rog-name-test-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(home, rel)), { recursive: true });
    fs.writeFileSync(path.join(home, rel), text);
  }
  const input = { desktop: DESKTOP, home, appData: path.join(home, appData), platform, flags, actions };
  const out = execFileSync(process.execPath, ['-e', `(${harness})()`, JSON.stringify(input)], {
    encoding: 'utf-8', timeout: 30000,
    env: { ...process.env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'), APPIMAGE: '' },
  });
  return { home, appData: input.appData, ...JSON.parse(out.slice(out.lastIndexOf('\n@@') + 3)) };
}

test('the window, the tray and its menu say Rog-Monitor', (t) => {
  const seen = boot(t);
  assert.deepEqual(seen.windows, ['Rog-Monitor']);
  assert.deepEqual(seen.tooltips, ['Rog-Monitor']);
  assert.equal(seen.menus[0][0], 'Rog-Monitor');
  assert.match(read('renderer', 'index.html'), /<title>Rog-Monitor<\/title>/);
});

test('dialogs are titled Rog-Monitor', (t) => {
  assert.deepEqual(boot(t, { actions: [['disk-usage-pick-folder']] }).dialogs, ['Rog-Monitor']);
  const titles = [...read('main.js').matchAll(/title:\s*'([^']*)'/g)].map((m) => m[1]).filter((s) => /monitor/i.test(s));
  assert.ok(titles.length >= 4, `titles found: ${titles.length}`);
  assert.deepEqual([...new Set(titles)], ['Rog-Monitor']);
});

test('settings stay in the folder they are already in, on Linux, Windows and macOS', (t) => {
  const places = { linux: '.config', win32: 'AppData/Roaming', darwin: 'Library/Application Support' };
  for (const [platform, appData] of Object.entries(places)) {
    const seen = boot(t, { platform, appData });
    assert.equal(seen.name, 'Rog-Monitor', platform);
    assert.equal(seen.userData, path.join(seen.appData, DATA_FOLDER), platform);
    const pinned = seen.calls.indexOf('setPath:userData');
    assert.ok(pinned >= 0 && pinned < seen.calls.indexOf('lock'), `${platform}: ${seen.calls}`);
  }
});

test('a data folder given on the command line is left alone', (t) => {
  const seen = boot(t, { flags: ['--user-data-dir=/tmp/elsewhere'] });
  assert.equal(seen.name, 'Rog-Monitor');
  assert.ok(!seen.calls.includes('setPath:userData'), `${seen.calls}`);
});

test('the start-with-the-computer entry says Rog-Monitor; its file and an older entry still work', (t) => {
  const file = path.join('.config', 'autostart', 'rog-monitor.desktop');
  const old = '[Desktop Entry]\nType=Application\nName=ROG Monitor\nExec="/opt/rog/start.sh" --background\n';
  const seen = boot(t, { files: { [file]: old }, actions: [['get-autostart']] });
  assert.equal(seen.replies[0].mode, 'background');
  const { entryText } = require('../startup-mode.js');
  const entry = entryText('window', { command: '/opt/rog/start.sh', icon: 'rog-monitor' });
  assert.match(entry, /^Name=Rog-Monitor$/m);
  assert.match(entry, /^StartupWMClass=rog-monitor$/m);
  const menu = fs.readFileSync(path.join(DESKTOP, '..', 'scripts', 'install-desktop.sh'), 'utf-8');
  assert.match(menu, /^Name=Rog-Monitor$/m);
  assert.match(menu, /\$APPS_DIR\/rog-monitor\.desktop/);
  assert.match(menu, /^StartupWMClass=rog-monitor$/m);
});

test('the Tauri shell names its window, tray and dialogs Rog-Monitor', () => {
  const app = read('src-tauri', 'src', 'app.rs');
  assert.ok(app.includes('.title("Rog-Monitor")'), 'main window');
  assert.ok(app.includes('.title("Rog-Monitor Overlay")'), 'overlay window');
  assert.ok(app.includes('"title", "Rog-Monitor"'), 'tray menu');
  assert.ok(app.includes('.tooltip("Rog-Monitor")'), 'tray tooltip');
  for (const file of ['app.rs', 'commands.rs']) {
    const old = read('src-tauri', 'src', file).match(/"(Name=)?ROG Monitor"/g);
    assert.equal(old, null, `${file}: ${old}`);
  }
  assert.ok(read('src-tauri', 'src', 'commands.rs').includes('"Name=Rog-Monitor"'), 'start-up entry');
});

test('the product is Rog-Monitor; package, program and identifier names do not move', () => {
  const pkg = JSON.parse(read('package.json'));
  const tauri = JSON.parse(read('src-tauri', 'tauri.conf.json'));
  assert.deepEqual([pkg.productName, pkg.build.productName, tauri.productName], Array(3).fill('Rog-Monitor'));
  // the Linux package name is the product name in kebab case; electron-builder takes "name"
  assert.equal(tauri.productName.toLowerCase().replace(/[^a-z0-9]+/g, '-'), 'rog-monitor');
  assert.equal(pkg.name, 'rog-monitor');
  assert.deepEqual([pkg.build.appId, tauri.identifier], Array(2).fill('org.rogmonitor.app'));
  assert.match(read('src-tauri', 'Cargo.toml'), /\[\[bin\]\]\r?\nname = "rog-monitor"/);
});

test('messages that name the app say Rog-Monitor in every language', () => {
  const messages = JSON.parse(read('main-messages.json'));
  const named = Object.values(messages).filter((m) => typeof m.en === 'string' && /rog.monitor configuration/i.test(m.en));
  assert.equal(named.length, 1);
  for (const lang of LANGS) assert.ok(named[0][lang].includes('Rog-Monitor'), `${lang}: ${named[0][lang]}`);
  assert.ok(!read('main-messages.json').includes('ROG Monitor'));
  for (const file of [['priv.js'], ['src-tauri', 'src', 'privb.rs']]) {
    const text = read(...file);
    assert.ok(text.includes('integración de sistema de Rog-Monitor'), file.join('/'));
    assert.ok(text.includes('Rog-Monitor system integration'), file.join('/'));
  }
});
