// ROG Monitor desktop: Electron shell over the Python sensor core.
// The backend is `python -m rog_monitor --json-stream`; one JSON per second.

const { app, BrowserWindow, ipcMain, dialog, shell, screen, Tray, Menu, nativeImage } = require('electron');
const { spawn, spawnSync, execFile } = require('child_process');
const { writeAtomic } = require('./fsutil');
const path = require('path');
const fs = require('fs');
const os = require('os');
const priv = require('./priv');
const flatpakHost = require('./flatpak-host');
const helperClient = require('./helper-client');
const smartCache = require('./smart');
const { createMusicEngine } = require('./aura-music');
const { createExternalRgb } = require('./external-rgb');
const updatePlan = require('./update-plan');
const { settingsNeedBackendRestart } = require('./settings-model');
const mainMessages = require('./main-messages');
/* Message in the language the window uses (config.json "lang", else the system locale). */
const M = (key, params) => mainMessages.msg(mainMessages.configLang(process.env, app.getLocale()), key, params);
const { cleanGpuPending, cleanGpuAction } = require('./gpu-pending');
const { createBackendBridge } = require('./backend-bridge');
const { terminateProcess, readProcessIdentity } = require('./process-actions');
const { text: processActionText } = require('./renderer/process-action-view');
const overlayWin = require('./overlay-window');
const mango = require('./mangohud-block');
const { createDiskScanManager } = require('./disk-usage-runner');
const { createFleetStream } = require('./fleet-stream');
const { switchProfile } = require('./profile-switch');
const closing = require('./close-action');
const startup = require('./startup-mode');

// En dev: la raíz del repo es el padre de desktop/. Empaquetado (AppImage): el
// backend Python, scripts y VERSION viajan como extraResources en resourcesPath.
const REPO = app.isPackaged ? process.resourcesPath : path.resolve(__dirname, '..');
const VENV_PY = path.join(REPO, '.venv', 'bin', 'python');
const PYTHON = fs.existsSync(VENV_PY) ? VENV_PY : 'python3';
const VERSION_FILE = path.join(REPO, 'VERSION');
// Directorios del usuario: se AÑADEN al final del PATH, nunca al principio (un
// ~/.local/bin/git o /python3 plantado no debe ganar a /usr/bin).
const USER_PATH_DIRS = [
  path.join(os.homedir(), '.local', 'bin'),
  path.join(os.homedir(), '.linuxbrew', 'bin'),
  path.join(os.homedir(), '.linuxbrew', 'sbin'),
  '/home/linuxbrew/.linuxbrew/bin',
  '/home/linuxbrew/.linuxbrew/sbin',
];

function augmentEnv(base = process.env) {
  return { ...base, PATH: priv.buildPath(base.PATH, USER_PATH_DIRS) };
}

const APP_ENV = augmentEnv(process.env);
process.env.PATH = APP_ENV.PATH;
const PY_ENV = { ...APP_ENV, PYTHONPATH: path.join(REPO, 'src') };
const CONFIG_DIR_PATH = path.join(os.homedir(), '.config', 'rog-monitor');
const CONFIG_JSON_PATH = path.join(CONFIG_DIR_PATH, 'config.json');
const DATA_DIR_PATH = path.join(os.homedir(), '.local', 'share', 'rog-monitor');
const ERROR_LOG_PATH = path.join(DATA_DIR_PATH, 'errors.jsonl');
const LAST_ISSUE_REPORT_PATH = path.join(DATA_DIR_PATH, 'last-issue-report.txt');

function readVersion() {
  // VERSION es la única fuente (V22-D10); package.json se mantiene con scripts/bump-version.mjs.
  try {
    const version = fs.readFileSync(VERSION_FILE, 'utf-8').trim();
    if (version) return version;
  } catch (_) { /* sin VERSION: 0.0.0-dev, como el núcleo Python */ }
  return '0.0.0-dev';
}

const APP_VERSION = readVersion();

function appendErrorLog(kind, payload = {}) {
  try {
    fs.mkdirSync(DATA_DIR_PATH, { recursive: true });
    const entry = {
      ts: new Date().toISOString(),
      appVersion: APP_VERSION,
      kind,
      host: os.hostname(),
      platform: `${process.platform} ${os.release()}`,
      ...payload,
    };
    fs.appendFileSync(ERROR_LOG_PATH, JSON.stringify(entry) + '\n', 'utf-8');
  } catch (_) { /* logging must never break the app */ }
}

function readErrorLogTail(maxLines = 60) {
  try {
    const lines = fs.readFileSync(ERROR_LOG_PATH, 'utf-8')
      .split('\n')
      .filter(Boolean);
    return lines.slice(-maxLines).join('\n');
  } catch (_) {
    return '';
  }
}

let win = null;
let overlay = null;
let tray = null;
// Salir-de-verdad vs minimizar-a-bandeja: el botón "Salir"/Quit pone esto en
// true para que el handler de `close` deje cerrar la ventana en vez de ocultarla.
let isQuitting = false;
let overlayCfg = overlayWin.normalizeCfg();
// Últimos umbrales [lo, mid, hi] de temperatura recibidos del backend; el
// overlay los usa para colorear por nivel (mismos valores que el dashboard).
let lastTempLimits = null; // espejo de bridge.lastTempLimits (lo lee pushOverlayConfig)
let musicProc = null;
let musicMode = {
  active: false,
  baseState: null,
  engine: null,
};

// Taskbar identity: app name + desktop-file match so KDE/GNOME show
// "ROG Monitor" with its icon instead of a generic "Electron" window.
app.setName('Rog-Monitor');
// Electron names the data folder after the app: keep the one installed copies already use (settings, one-instance lock).
if (!process.argv.some((a) => a.startsWith('--user-data-dir='))) app.setPath?.('userData', path.join(app.getPath('appData'), 'ROG Monitor'));
if (process.platform === 'linux') {
  app.setDesktopName('rog-monitor.desktop');
}

// Modo compatibilidad del overlay (ADR-0007 A2): la plataforma ozone solo cambia desde la línea de
// órdenes (appendSwitch aquí no surte efecto en Electron 44, medido), así que se relanza con la bandera.
// En AppImage process.execPath vive en un montaje temporal: se relanza el propio .AppImage.
function relaunchApp(x11, argv = process.argv.slice(1)) {
  const opts = { args: overlayWin.relaunchArgs(argv, x11) };
  if (process.env.APPIMAGE) opts.execPath = process.env.APPIMAGE;
  app.relaunch(opts);
}
const RELAUNCH_X11 = overlayWin.needsX11Relaunch(readAppConfig(), process.env, process.argv, process.platform);
if (RELAUNCH_X11) {
  relaunchApp(true);
  app.exit(0);
}

const gotSingleInstanceLock = !RELAUNCH_X11 && app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv = []) => {
    // A second start by the login entry must not pop the window up.
    if (!win || win.isDestroyed() || startup.hasStartupFlag(argv)) return;
    bridge.setMainVisible(true);
    try {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
      updateBackendPower();
    } catch (_) { /* window may be mid-destroy */ }
  });
}

function readAppConfig() {
  try {
    return JSON.parse(fs.readFileSync(CONFIG_JSON_PATH, 'utf-8')) || {};
  } catch (_) {
    return {};
  }
}

function writeAppConfig(patch) {
  try {
    const next = { ...readAppConfig(), ...patch };
    fs.mkdirSync(CONFIG_DIR_PATH, { recursive: true });
    writeAtomic(CONFIG_JSON_PATH, JSON.stringify(next, null, 2) + '\n', 'utf-8');
  } catch (_) { /* close behavior must never crash the app */ }
}

const closeAction = () => closing.closeAction(readAppConfig().close_action);

let closePromptOpen = false;

/* ---------- Backend Python: fachada sobre desktop/backend-bridge.js ----------
   El módulo hace spawn, parseo NDJSON, respawn, pausa SIGSTOP/SIGCONT y watchdog
   (ahorro de energía: con la ventana oculta y sin overlay el backend queda congelado).
   Aquí solo se cablean los efectos de Electron: enviar a la ventana y al overlay. */
function overlayNeedsBackend() {
  return !!(overlay && !overlay.isDestroyed()); // si existe, está mostrándose en juego
}

const sendToWin = (channel, ...a) => { if (win && !win.isDestroyed()) win.webContents.send(channel, ...a); };

const bridge = createBackendBridge({
  spawn,
  command: PYTHON,
  args: ['-m', 'rog_monitor', '--json-stream', '--interval', '1', '--telemetry-schema', '2'],
  env: PY_ENV,
  recordError: appendErrorLog,
  hasWindow: () => !!(win && !win.isDestroyed()),
  overlayNeeded: overlayNeedsBackend,
  onStats(stats) {
    lastTempLimits = bridge.lastTempLimits;
    sendToWin('stats', stats);
    if (overlay && !overlay.isDestroyed()) overlay.webContents.send('stats', stats);
  },
  onDown: (code) => sendToWin('backend-down', code),
  onReconnecting: () => sendToWin('backend-reconnecting'), // indicador "reconectando"
});

function updateBackendPower() { bridge.updatePower(); }

function run(cmd, args, timeoutMs = 10000, env = APP_ENV) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, cwd: REPO, env }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: (stdout || '').trim(), err: (stderr || String(err || '')).trim() });
    });
  });
}

/* ---------- frontera de privilegios (ver desktop/priv.js y SECURITY.md) ----------
   Todo pkexec pasa por runPriv: /usr/bin/pkexec (ruta absoluta) + un ayudante
   root:root de /usr/local/libexec/rog-monitor/ con argv validado. Si falta o su
   VERSION no coincide con la de la app => {ok:false, needsInstall:true, err}
   y NO se ejecuta código del repo. Única excepción: installSystemIntegration(),
   el instalador, que el usuario confirma de forma explícita. */
const PRIV_ENV = { ...process.env, PATH: priv.SYSTEM_PATH.join(path.delimiter) };

// Flatpak with the user's opt-in override (desktop/flatpak-host.js): the helpers live on
// the host, so they are checked and started there through flatpak-spawn --host.
const HOST_BRIDGE = flatpakHost.bridgeEnabled();
const HOST_FS = HOST_BRIDGE ? flatpakHost.hostFs() : null;

function privHelper(name) {
  return priv.resolveHelper(name, APP_VERSION, HOST_FS ? { fsImpl: HOST_FS } : {});
}

// A host tool (busctl, supergfxctl): through the bridge when it is on.
function runHost(cmd, args, timeoutMs, env) {
  const h = flatpakHost.hostArgv({ cmd, args }, HOST_BRIDGE);
  return run(h.cmd, h.args, timeoutMs, env);
}

async function runPriv(name, args = [], timeoutMs = 30000) {
  const h = privHelper(name);
  if (!h.ok) return { ok: false, out: '', err: h.err, needsInstall: !!h.needsInstall };
  // Resident helper first (one polkit-checked root process, see helper-client.js);
  // null means it is not there or never answered, so pkexec runs the same helper.
  // Inside the Flatpak sandbox the host socket is not visible, so it goes to pkexec on the host.
  if (helperClient.available(name, args)) {
    const viaDaemon = await helperClient.request(name, args, timeoutMs);
    if (viaDaemon) return viaDaemon;
  }
  const { cmd, args: argv } = flatpakHost.hostArgv(priv.pkexecArgv(h.path, args), HOST_BRIDGE);
  return run(cmd, argv, timeoutMs, PRIV_ENV);
}

async function installSystemIntegration() {
  const installer = path.join(REPO, 'scripts', 'install-system.sh');
  if (!fs.existsSync(installer)) return { ok: false, err: M('installer_missing', { path: installer }) };
  const { response } = await dialog.showMessageBox(win || undefined, {
    type: 'question',
    buttons: ['Instalar / Install', 'Cancelar / Cancel'],
    defaultId: 1,
    cancelId: 1,
    title: 'Rog-Monitor',
    message: 'Instalar la integración de sistema (root) / Install system integration (root)',
    detail:
      `Se ejecutará con permisos de administrador:\n  /usr/bin/pkexec /usr/bin/bash ${installer}\n\n` +
      'Copia los ayudantes a /usr/local/libexec/rog-monitor y el paquete Python a ' +
      '/usr/local/lib/rog-monitor (dueño root), e instala/reinicia el servicio de ventiladores.\n' +
      'Revisa el script antes si quieres: es el único código del repo que corre como root.\n\n' +
      'It runs ' + installer + ' as root: it copies the helpers to /usr/local/libexec/rog-monitor and the ' +
      'Python package to /usr/local/lib/rog-monitor (root-owned). Review it first if you wish.',
  });
  if (response !== 0) return { ok: false, cancelled: true, err: 'cancelado / cancelled' };
  return run(priv.PKEXEC, ['/usr/bin/bash', installer], 180000, PRIV_ENV);
}

// maxBuffer ampliado a 16 MB para soportar sesiones de juego de 100+ min
// (~6 000 samples × ~200 B/sample = ~1,2 MB; el default de Node 1 MB cortaba
// stdout silenciosamente → cmd_stop / cmd_get devolvían string vacío → el
// JSON.parse fallaba → res.ok = false → lastSession = undefined → resumen vacío).
const MODULE_MAX_BUFFER = 16 * 1024 * 1024; // 16 MB

function runPythonModule(module, args, timeoutMs = 10000) {
  return new Promise((resolve) => {
    execFile(PYTHON, ['-m', module, ...args],
      { timeout: timeoutMs, cwd: REPO, env: PY_ENV, maxBuffer: MODULE_MAX_BUFFER },
      (err, stdout, stderr) => {
        resolve({ ok: !err, out: (stdout || '').trim(), err: (stderr || String(err || '')).trim() });
      });
  });
}

async function runJsonModule(module, args, timeoutMs = 10000) {
  const res = await runPythonModule(module, args, timeoutMs);
  if (!res.ok) return res;
  try {
    return JSON.parse(res.out || '{}');
  } catch (err) {
    return { ok: false, err: M('backend_bad_reply', { module, err: err.message }) };
  }
}

// Lista COMPLETA de procesos bajo demanda (modal "ver todos"): el stream 1 Hz
// solo trae el top 5; esto spawnea un one-shot ligero que muestrea dos veces.
ipcMain.handle('get-gpu-apis', () => runJsonModule('rog_monitor.gpu_info', ['--json', '--apis'], 12000));
// Read-only driver inventory on demand (DRIVERS modal): never installs anything.
ipcMain.handle('get-drivers', () => runJsonModule('rog_monitor.drivers', ['--json'], 20000));
// Services and autostart apps, read only. Up to four commands of 5 s each, so more than 20 s.
ipcMain.handle('list-services', () => runJsonModule('rog_monitor.services', ['--json'], 25000));

// Which programs use the RAM or the video memory; asked only while that page is open.
const MEMORY_TARGETS = new Set(['ram', 'integrated', 'dedicated']);
ipcMain.handle('memory-users', (_e, target) => (MEMORY_TARGETS.has(target)
  ? runJsonModule('rog_monitor.memory_users', ['--json', '--target', target], 8000)
  : { ok: false }));

ipcMain.handle('list-all-procs', () =>
  runJsonModule('rog_monitor', ['--procs-all'], 8000));

// Replies only when the profile holds, or with the profile the system really kept.
ipcMain.handle('set-profile', (_e, profile) => switchProfile(profile, {
  run: runHost,
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  now: () => performance.now(),
}));

const GPU_MODES = new Set(['Integrated', 'Hybrid', 'AsusMuxDgpu']);


async function readGpuModeState() {
  const current = await runHost('supergfxctl', ['-g'], 10000);
  if (!current.ok) {
    return { mode: null, pending: null, pending_action: null, err: current.err || current.out };
  }
  const pending = await runHost('supergfxctl', ['-P'], 10000);
  const action = await runHost('supergfxctl', ['-p'], 10000);
  return {
    mode: current.out || null,
    pending: pending.ok ? cleanGpuPending(pending.out, current.out) : null,
    pending_action: action.ok ? cleanGpuAction(action.out) : null,
  };
}

ipcMain.handle('set-gpu-mode', async (_e, mode) => {
  if (!GPU_MODES.has(mode)) {
    return { ok: false, err: `Modo GPU no permitido: ${mode}` };
  }
  const before = await readGpuModeState();
  const res = await runHost('supergfxctl', ['--mode', mode], 90000);
  const after = await readGpuModeState();
  return {
    ...res,
    before,
    after,
    mode: after.mode,
    pending: after.pending,
    pending_action: after.pending_action,
  };
});

// Compares against GitHub's main branch, not the branch the copy tracks (update-plan.js).
ipcMain.handle('check-update', async () => updatePlan.check(run));

// After the pull, desktop/ dependencies are reinstalled only when the lock file changed
// (e.g. a new Electron); `npm ci` needs no root. The shell itself keeps running the old
// binaries until the app is reopened, so the result says so (`restart`).
ipcMain.handle('do-update', async () => {
  const before = await run('git', ['rev-parse', 'HEAD'], 10000);
  const pull = await updatePlan.apply(run);
  if (!pull.ok) return pull;
  await run(path.join(REPO, '.venv', 'bin', 'pip'),
    ['install', '--quiet', '--upgrade', '-r', 'requirements.txt'], 120000);
  const npm = await updateDesktopDeps(before.ok ? before.out : '');
  bridge.restart();
  return { ok: true, out: pull.out, npm, restart: npm === 'updated', branch: pull.branch, switched: pull.switched };
});

// 'skipped' (lock unchanged), 'updated', 'failed' or 'missing' (no npm on PATH).
async function updateDesktopDeps(before) {
  if (!before) return 'skipped';
  const diff = await run('git', ['diff', '--name-only', `${before}..HEAD`, '--', 'desktop/package-lock.json'], 10000);
  if (!diff.ok || !diff.out) return 'skipped';
  const npm = await run('npm', ['--version'], 10000);
  if (!npm.ok) return 'missing';
  const ci = await run('npm', ['--prefix', 'desktop', 'ci', '--no-audit', '--no-fund'], 600000);
  return ci.ok ? 'updated' : 'failed';
}

/* ---------- fan control center ----------
   The fan curves live in the (user-owned) system-scripts repo; the root
   service rog-profile-sync.service applies them. Editing the file needs no
   privileges; restarting the service prompts for the password via pkexec. */

// Solo para usos SIN privilegios (curvas por defecto con --defaults). El código
// que corre como root sale siempre de /usr/local/libexec/rog-monitor (priv.js).
const SYNC_SCRIPT = path.join(process.env.ROG_SCRIPTS_DIR || REPO, 'scripts', 'rog-profile-sync.sh');
// Solo informativo (¿trae el repo el script?); no se ejecuta con privilegios.
const ENABLE_ASUSD = path.join(REPO, 'scripts', 'enable-asusd.sh');
// User-writable curve store; the root service reads it on every profile change.
const FAN_CURVES_JSON = path.join(
  os.homedir(), '.config', 'rog-monitor', 'fan-curves.json');

// The threshold is a firmware setting, so persist it under /etc and apply it
// again at boot. rog-ctl.sh (root-owned helper) validates 20..100 again.
ipcMain.handle('set-battery-limit', async (_e, limit) => {
  const value = priv.validateBatteryLimit(limit);
  if (value === null) {
    return { ok: false, err: M('charge_limit_range') };
  }
  return runPriv('rog-ctl.sh', ['battery-limit', value], 30000);
});

// AMD GPU (amdgpu sysfs, CoreCtrl-style): read without root, change through rog-ctl.sh.
ipcMain.handle('get-amdgpu', () => runJsonModule('rog_monitor.amdgpu_ctl', ['--json'], 8000));
ipcMain.handle('set-amdgpu', async (_e, payload) => {
  const p = payload || {};
  const args = priv.amdgpuArgs(p.card, p.action, p.value);
  if (!args) return { ok: false, err: M('amdgpu_bad_request') };
  return runPriv('rog-ctl.sh', args, 30000);
});

// JSON key per hwmon fan index (mirrors fan_key() in the sync script).
function fanKeyForIndex(i) {
  return ['cpu', 'gpu', 'mid'][i - 1] || `fan${i}`;
}

// How many fans this machine actually has (1, 2, 3, 4…), straight from the
// curve hwmon. Falls back to the classic cpu/gpu/mid trio if unreadable.
function detectFanKeys() {
  try {
    const base = '/sys/class/hwmon';
    for (const dev of fs.readdirSync(base)) {
      const dir = path.join(base, dev);
      let name = '';
      try { name = fs.readFileSync(path.join(dir, 'name'), 'utf-8').trim(); } catch (_) { continue; }
      if (name !== 'asus_custom_fan_curve') continue;
      const keys = [];
      for (let i = 1; i <= 6; i++) {
        if (fs.existsSync(path.join(dir, `pwm${i}_auto_point1_pwm`))) keys.push(fanKeyForIndex(i));
      }
      if (keys.length) return keys;
    }
  } catch (_) { /* fall through */ }
  return ['cpu', 'gpu', 'mid'];
}

// Built-in default curves straight from the system script (--defaults runs
// without root), so the editor shows the same baseline the service applies.
function scriptDefaults(profile) {
  if (!fs.existsSync(SYNC_SCRIPT)) return null;
  const res = spawnSync('bash', [SYNC_SCRIPT, '--defaults', profile], { encoding: 'utf-8', env: APP_ENV, timeout: 10000 });
  if (res.status !== 0 || !res.stdout) return null;
  try {
    const curves = JSON.parse(res.stdout);
    return Object.keys(curves).length ? curves : null;
  } catch (_) {
    return null;
  }
}

function readCurvesStore() {
  try {
    return JSON.parse(fs.readFileSync(FAN_CURVES_JSON, 'utf-8')) || {};
  } catch (_) {
    return {};
  }
}

ipcMain.handle('get-fan-config', (_e, profile) => {
  const store = readCurvesStore();
  const saved = (store.profiles && store.profiles[profile]) || {};
  const defaults = scriptDefaults(profile) || {};
  const keys = detectFanKeys();
  const curves = {};
  for (const key of keys) {
    // extra fans (fan4…) default to the cpu curve, like the sync script
    const curve = saved[key] || defaults[key] || defaults.cpu;
    if (curve) curves[key] = curve;
  }
  if (!Object.keys(curves).length) {
    return { ok: false, err: `No encuentro curvas para "${profile}" (¿está el repo de scripts?)` };
  }
  return {
    ok: true,
    profile,
    curves,
    // Cap por perfil AUTORITATIVO: NUNCA caer al global store.cap_rpm (eso
    // contaminaba todos los perfiles con el del último guardado). Sin cap propio
    // = sin tope para ese perfil.
    cap: (saved && saved.cap_rpm) || {},
    profile_caps: Object.fromEntries(Object.entries(store.profiles || {})
      .map(([name, value]) => [name, (value && value.cap_rpm) || null])),
    max_rpm: store.max_rpm || {},
    calibration: store.calibration || {},
    source: Object.keys(saved).length ? 'guardado' : 'por defecto',
    path: FAN_CURVES_JSON,
  };
});

// One pkexec: restart the (root-owned, already installed) fan service so it
// re-reads fan-curves.json and reapplies the profile now.
async function applyFanService() {
  return runPriv('rog-ctl.sh', ['fans-restart'], 60000);
}

ipcMain.handle('set-fan-config', async (_e, { profile, curves, cap, capByFan }) => {
  const curveErr = priv.validateFanCurves(curves);
  if (curveErr) return { ok: false, err: curveErr };
  // Merge into the user-writable store (no privileges needed to edit it).
  // The curves are stored PRISTINE: the cap is applied by the root service at
  // write-to-hardware time, so raising/clearing it unlocks instantly.
  const store = readCurvesStore();
  store.profiles = store.profiles || {};
  const profileEntry = { ...curves };
  const caps = {};
  if (capByFan && typeof capByFan === 'object') {
    for (const [fan, raw] of Object.entries(capByFan)) {
      if (!Object.prototype.hasOwnProperty.call(curves, fan)) continue;
      const value = Math.round(+raw);
      if (Number.isFinite(value) && value >= 2000) caps[fan] = value;
    }
  } else if (cap && Number.isFinite(+cap) && +cap > 0) {
    const value = Math.round(+cap);
    for (const key of Object.keys(curves)) caps[key] = value;
  }

  if (!Object.keys(caps).length) {
    delete profileEntry.cap_rpm;
  } else {
    profileEntry.cap_rpm = caps;
  }
  store.profiles[profile] = profileEntry;
  // El cap es SOLO por perfil (profiles.<perfil>.cap_rpm). Eliminamos cualquier
  // cap_rpm global heredado: era la causa del bug donde los 3 perfiles
  // terminaban con el mismo tope. rog-profile-sync.sh ya lee el per-perfil.
  delete store.cap_rpm;
  try {
    fs.mkdirSync(path.dirname(FAN_CURVES_JSON), { recursive: true });
    writeAtomic(FAN_CURVES_JSON, JSON.stringify(store, null, 2) + '\n');
  } catch (err) {
    return { ok: false, err: `No pude guardar ${FAN_CURVES_JSON}: ${err.message}` };
  }
  const res = await applyFanService();
  return res.ok
    ? { ok: true }
    : { ok: false, err: 'Curvas guardadas, pero no se aplicaron (servicio): ' + res.err };
});

// Valida y vuelca un perfil (curvas + cap por ventilador) dentro del store.
// Devuelve un mensaje de error o null si todo bien.
function writeFanProfile(store, { profile, curves, capByFan }) {
  const curveErr = priv.validateFanCurves(curves);
  if (curveErr) return `${curveErr} (${profile})`;
  const entry = { ...curves };
  const caps = {};
  if (capByFan && typeof capByFan === 'object') {
    for (const [fan, raw] of Object.entries(capByFan)) {
      if (!Object.prototype.hasOwnProperty.call(curves, fan)) continue;
      const value = Math.round(+raw);
      if (Number.isFinite(value) && value >= 2000) caps[fan] = value;
    }
  }
  if (Object.keys(caps).length) entry.cap_rpm = caps;
  else delete entry.cap_rpm;
  store.profiles[profile] = entry;
  return null;
}

// Guarda VARIOS perfiles de una sola vez y aplica con UN solo pkexec. Esto
// permite editar ahorro/balance/performance y guardarlos juntos, cada uno con
// su propio tope, sin 3 prompts de contraseña ni contaminación entre perfiles.
ipcMain.handle('set-fan-config-multi', async (_e, { profiles }) => {
  if (!Array.isArray(profiles) || !profiles.length) {
    return { ok: false, err: 'no hay perfiles que guardar' };
  }
  const store = readCurvesStore();
  store.profiles = store.profiles || {};
  for (const p of profiles) {
    const err = writeFanProfile(store, p);
    if (err) return { ok: false, err };
  }
  delete store.cap_rpm; // el cap es solo por perfil (ver set-fan-config)
  try {
    fs.mkdirSync(path.dirname(FAN_CURVES_JSON), { recursive: true });
    writeAtomic(FAN_CURVES_JSON, JSON.stringify(store, null, 2) + '\n');
  } catch (err) {
    return { ok: false, err: `No pude guardar ${FAN_CURVES_JSON}: ${err.message}` };
  }
  const res = await applyFanService();
  return res.ok ? { ok: true } : { ok: false, err: 'Curvas guardadas, pero no se aplicaron (servicio): ' + res.err };
});

// Tope de ventiladores SOLO para el modo Gaming del guardián. Se guarda en
// fan-curves.json (gaming_cap_rpm) y el servicio de ventiladores lo usa cuando
// detecta que el guardián está en gaming activo. No pide contraseña: el servicio
// lo reaplica solo en su próximo ciclo (≤30 s).
ipcMain.handle('get-gaming-cap', () => {
  const store = readCurvesStore();
  const maxes = Object.values(store.max_rpm || {}).map(Number).filter(Number.isFinite);
  return { ok: true, rpm: store.gaming_cap_rpm || null, maxRpm: maxes.length ? Math.max(...maxes) : null };
});

ipcMain.handle('set-gaming-cap', (_e, rpm) => {
  const store = readCurvesStore();
  const v = Math.round(+rpm);
  if (Number.isFinite(v) && v >= 2000) store.gaming_cap_rpm = v;
  else delete store.gaming_cap_rpm;
  try {
    fs.mkdirSync(path.dirname(FAN_CURVES_JSON), { recursive: true });
    writeAtomic(FAN_CURVES_JSON, JSON.stringify(store, null, 2) + '\n');
  } catch (err) {
    return { ok: false, err: String(err.message) };
  }
  return { ok: true, rpm: store.gaming_cap_rpm || null };
});

// Steps the fans through 7 PWM levels and measures real RPM at each one
// (~70 s, loud). The PWM→RPM table is what makes an RPM cap land AT the cap
// instead of 200-400 RPM above (the relation is not linear). Persisted in
// fan-curves.json so the root service, the backend and the UI all share it.
ipcMain.handle('fan-benchmark', async () => {
  const res = await runPriv('calibrate-fans.sh', [], 360000);
  if (!res.ok) return res;
  const lines = res.out.split('\n').map((l) => l.trim()).filter(Boolean);
  const labelLine = lines.find((l) => l.startsWith('labels,'));
  if (!labelLine) return { ok: false, err: 'la calibración no devolvió datos', raw: res.out };
  // hwmon labels (cpu_fan/gpu_fan/mid_fan/fanN) → JSON keys (cpu/gpu/mid/fanN)
  const keys = labelLine.split(',').slice(1).map((label) => {
    const short = label.replace(/_fan$/, '');
    return ['cpu', 'gpu', 'mid'].includes(short) ? short : label;
  });
  const calibration = {};
  const max = {};
  for (const key of keys) calibration[key] = [];
  for (const line of lines) {
    const cells = line.split(',');
    if (cells[0] !== 'pwm') continue;
    const pwm = +cells[1];
    keys.forEach((key, i) => {
      const rpm = +cells[2 + i] || 0;
      if (rpm > 0) calibration[key].push([pwm, rpm]);
      max[key] = Math.max(max[key] || 0, rpm);
    });
  }
  // Sanity: RPM debe crecer con el PWM. Si un ventilador venía girando y no
  // alcanzó a estabilizar, su punto sale alto; se descarta partiendo del
  // punto más confiable (PWM máximo) hacia abajo.
  for (const key of keys) {
    const points = calibration[key].sort((a, b) => b[0] - a[0]);
    const clean = [];
    for (const [pwm, rpm] of points) {
      if (!clean.length || rpm < clean[clean.length - 1][1]) clean.push([pwm, rpm]);
    }
    calibration[key] = clean.reverse();
  }
  if (!Object.values(max).some((v) => v > 0)) {
    return { ok: false, err: 'no se midieron RPM (¿curvas no editables?)', raw: res.out };
  }
  const store = readCurvesStore();
  store.calibration = calibration;
  store.max_rpm = max;
  try {
    fs.mkdirSync(path.dirname(FAN_CURVES_JSON), { recursive: true });
    writeAtomic(FAN_CURVES_JSON, JSON.stringify(store, null, 2) + '\n');
  } catch (err) {
    return { ok: false, err: `Medí los máximos pero no pude guardar: ${err.message}` };
  }
  return { ok: true, max, calibration, raw: res.out };
});

/* ---------- MangoHud: registro de FPS + "modo juego" (capa B, ADR-0007) ----------
   Solo MangoHud (dentro del juego) conoce los FPS reales: con el registro activo escribe CSV y el
   backend lee el más reciente. El modo juego dibuja el HUD de MangoHud con las métricas y el anclaje
   del overlay. Ambos son bloques marcados propios en MangoHud.conf (mangohud-block.js). */

const MANGOHUD_CONF = path.join(os.homedir(), '.config', 'MangoHud', 'MangoHud.conf');
const FPS_LOG_DIR = path.join(os.homedir(), '.local', 'share', 'rog-monitor', 'mangohud-logs');

ipcMain.handle('get-fps-logging', () => ({
  ok: true,
  enabled: mango.readEnabled(MANGOHUD_CONF, mango.FPS_MARKERS),
  mangohud: !!whichBin('mangohud'),
}));

ipcMain.handle('set-fps-logging', (_e, enabled) => {
  if (enabled) { try { fs.mkdirSync(FPS_LOG_DIR, { recursive: true }); } catch (_) { /* lo reporta MangoHud */ } }
  return mango.writeBlock(MANGOHUD_CONF, mango.FPS_MARKERS,
    enabled ? [`output_folder=${FPS_LOG_DIR}`, 'autostart_log=1', 'log_interval=500'] : null);
});

ipcMain.handle('get-game-mode', () => ({
  ok: true,
  enabled: mango.readEnabled(MANGOHUD_CONF, mango.GAME_MARKERS),
  mangohud: !!whichBin('mangohud'),
  missing: mango.missingRows(overlayCfg.metrics),
}));

// Las métricas/anclaje salen de overlayCfg (ya validado en set-overlay), no del renderer.
ipcMain.handle('set-game-mode', (_e, enabled) =>
  mango.writeBlock(MANGOHUD_CONF, mango.GAME_MARKERS, enabled ? mango.gameModeLines(overlayCfg) : null));

/* ---------- config export / import ----------
   Toda la configuración del usuario vive en ~/.config/rog-monitor (curvas y
   cap, perfiles Aura, umbrales). Estos botones la empaquetan en un solo JSON
   para respaldarla o llevarla a otro equipo. */

const CONFIG_FILES = ['fan-curves.json', 'aura.json', 'config.json'];

ipcMain.handle('export-config', async () => {
  const bundle = {
    app: 'rog-monitor',
    version: APP_VERSION,
    exported_at: new Date().toISOString(),
    configs: {},
  };
  for (const name of CONFIG_FILES) {
    try {
      bundle.configs[name] = JSON.parse(fs.readFileSync(path.join(CONFIG_DIR_PATH, name), 'utf-8'));
    } catch (_) { /* config que aún no existe: se omite */ }
  }
  const stamp = new Date().toISOString().slice(0, 10);
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: M('export_title'),
    defaultPath: path.join(app.getPath('documents'), `rog-monitor-config-${stamp}.json`),
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (canceled || !filePath) return { ok: false, err: 'cancelado' };
  try {
    fs.writeFileSync(filePath, JSON.stringify(bundle, null, 2) + '\n');
    return { ok: true, path: filePath, items: Object.keys(bundle.configs) };
  } catch (err) {
    return { ok: false, err: String(err.message) };
  }
});

ipcMain.handle('import-config', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog(win, {
    title: M('import_title'),
    filters: [{ name: 'JSON', extensions: ['json'] }],
    properties: ['openFile'],
  });
  if (canceled || !filePaths.length) return { ok: false, err: 'cancelado' };
  let bundle;
  try {
    bundle = JSON.parse(fs.readFileSync(filePaths[0], 'utf-8'));
  } catch (err) {
    return { ok: false, err: M('json_invalid', { err: err.message }) };
  }
  if (bundle.app !== 'rog-monitor' || typeof bundle.configs !== 'object') {
    return { ok: false, err: M('config_not_rog') };
  }
  const imported = [];
  try {
    fs.mkdirSync(CONFIG_DIR_PATH, { recursive: true });
    for (const name of CONFIG_FILES) {
      if (!bundle.configs[name]) continue;
      const target = path.join(CONFIG_DIR_PATH, name);
      // respaldo del archivo actual antes de pisarlo
      if (fs.existsSync(target)) fs.copyFileSync(target, `${target}.pre-import`);
      writeAtomic(target, JSON.stringify(bundle.configs[name], null, 2) + '\n');
      imported.push(name);
    }
  } catch (err) {
    return { ok: false, err: String(err.message) };
  }
  if (!imported.length) return { ok: false, err: M('config_empty') };
  bridge.restart(); // recarga umbrales/colores
  return { ok: true, items: imported };
});

ipcMain.handle('report-issue', async (_e, body) => {
  const remote = await run('git', ['remote', 'get-url', 'origin']);
  if (!remote.ok || !remote.out) return { ok: false, err: 'sin remoto git' };
  const url = remote.out
    .replace(/^git@github\.com:/, 'https://github.com/')
    .replace(/\.git$/, '');
  const errorTail = readErrorLogTail(80);
  // Reporte COMPLETO: se guarda en disco; el usuario lo adjunta al issue.
  const fullBody = [
    body || '',
    '',
    '---',
    '**Registro local reciente:**',
    errorTail ? '```jsonl\n' + errorTail + '\n```' : '_Sin errores registrados._',
    '',
    `TXT local completo: ${LAST_ISSUE_REPORT_PATH}`,
  ].join('\n');
  try {
    fs.mkdirSync(DATA_DIR_PATH, { recursive: true });
    fs.writeFileSync(LAST_ISSUE_REPORT_PATH, fullBody + '\n', 'utf-8');
  } catch (_) { /* non-fatal */ }
  // ponytail: GitHub rechaza issues/new si la URL pasa de ~8 KB (414 "URL too long").
  // El prefill lleva la descripción + una cola corta del log; el resto vive en el TXT local.
  const buildUrl = (logTail) => {
    const prefill = [
      body || '',
      '',
      '---',
      logTail ? '**Log reciente (recortado — adjunta el TXT completo):**\n```\n' + logTail + '\n```' : '',
      `\n_Reporte completo guardado en:_ \`${LAST_ISSUE_REPORT_PATH}\``,
    ].join('\n');
    const params = new URLSearchParams({ title: '[bug] ', body: prefill, labels: 'bug' });
    return `${url}/issues/new?${params}`;
  };
  let tailLen = 1500;
  let issueUrl = buildUrl(errorTail ? errorTail.slice(-tailLen) : '');
  // Recortar hasta que la URL entre cómoda bajo el límite de GitHub.
  while (issueUrl.length > 7000 && tailLen > 0) {
    tailLen = Math.max(0, tailLen - 500);
    issueUrl = buildUrl(tailLen ? errorTail.slice(-tailLen) : '');
  }
  shell.openExternal(issueUrl);
  return { ok: true, logPath: LAST_ISSUE_REPORT_PATH };
});

ipcMain.handle('record-error', (_e, payload) => {
  appendErrorLog('renderer', payload && typeof payload === 'object' ? payload : { message: String(payload || '') });
  return { ok: true, path: ERROR_LOG_PATH };
});

ipcMain.handle('get-error-log', () => ({
  ok: true,
  path: ERROR_LOG_PATH,
  text: readErrorLogTail(120),
}));

ipcMain.handle('disk-health', async () => {
  // smartctl needs root: one pkexec prompt for all disks (rog-ctl.sh lists them).
  const res = await runPriv('rog-ctl.sh', ['smart-summary'], 30000);
  if (!res.ok) return res;
  const disks = [];
  for (const part of res.out.split(/^===/m).filter(Boolean)) {
    const [dev, ...lines] = part.trim().split('\n');
    disks.push({ device: dev, info: lines.map((l) => l.trim()).filter(Boolean) });
  }
  return { ok: true, disks };
});

// SMART completo en JSON nativo — bajo demanda, un disco a la vez.
// Usa pkexec para elevar privilegios (igual que fan-benchmark / set-thermal-guardian).
// Devuelve el JSON de smartctl directamente, o {ok:false, err} si falla/cancela.
ipcMain.handle('readSmart', async (_e, device) => {
  // Validar que el dispositivo sea un bloque real y no algo malicioso.
  if (!priv.validateDevice(device)) {
    return { ok: false, err: `Dispositivo no permitido: ${device}` };
  }
  // smartctl -j -a vía rog-ctl.sh (que valida el dispositivo de nuevo).
  const res = await runPriv('rog-ctl.sh', ['smart-json', device], 30000);
  if (res.needsInstall) return { ok: false, needsInstall: true, reason: 'needs_install', err: res.err };
  // smartctl devuelve código ≠ 0 si hay atributos de fallo (bits 2..7): con salida hay JSON útil.
  // Sin salida (pkexec cancelado/denegado, smartctl ausente) no hay nada que mostrar.
  if (!res.out) return { ok: false, reason: smartCache.classifyFailure(res), err: res.err || 'sin salida' };
  let json;
  try {
    json = JSON.parse(res.out);
  } catch (err) {
    return { ok: false, reason: 'invalid', err: M('smart_json_invalid', { err: err.message }) };
  }
  const noData = smartCache.noDataReason(json);
  if (noData) return { ok: false, reason: 'no_data', err: noData };
  // Lectura buena iniciada por el usuario: dejar el resumen en la caché sin root (TUI/backend).
  const cached = smartCache.recordSmart(device, json);
  return {
    ok: true, ...json, rog_ts_epoch: Math.floor(Date.now() / 1000), rog_cached: cached,
    rog_self_test: smartCache.selfTest(json),
  };
});

/* ---------- servers over SSH: add one (a single command, not part of the stream) ---------- */
// Add a server with the checked `--fleet-add` command: an argument list, never a shell. The new
// host key is not accepted here. The reply carries no detail: it could name files of this computer.
ipcMain.handle('fleet-add', async (_e, data) => {
  const { alias, target, identity } = data || {};
  const args = identity ? [alias, target, identity] : [alias, target];
  // a leading "-" would be read as an option of the command
  if (!args.every((v) => typeof v === 'string' && v && !v.startsWith('-'))) return { ok: false };
  const res = await runPythonModule('rog_monitor',
    ['--fleet-add', alias, target, ...(identity ? ['--fleet-key', identity] : [])]);
  return { ok: res.ok };
});

/* ---------- servers over SSH (fleet, read-only) ----------
   Only while the Servers view is open: one `rog_monitor --fleet-json` process holds the SSH
   links (keys only, strict host keys) and sends a frame every 2 s; closing the view stops it. */
const fleetStream = createFleetStream({
  spawn, command: PYTHON, env: PY_ENV, cwd: REPO,
  onFrame: (f) => sendToWin('fleet-update', f),
  onState: (s) => sendToWin('fleet-state', s),
});
ipcMain.handle('fleet-start', () => fleetStream.start());
ipcMain.handle('fleet-stop', () => fleetStream.stop());
ipcMain.handle('fleet-command', (_e, payload) =>
  fleetStream.send(payload && payload.cmd, payload && payload.alias));

/* ---------- disk space usage (WizTree-like view, read-only) ----------
   Only when a button is pressed and a folder picked. The scanner runs in another Python
   process (rog_monitor.disk_usage, nice 10): the telemetry stream never waits. Progress via
   'disk-usage-progress', result via 'disk-usage-done'. Items are only ever moved to the
   trash, one at a time, after the user confirms ('disk-usage-trash'). */
const diskScan = createDiskScanManager({
  spawn, fs, command: PYTHON, env: PY_ENV, cwd: REPO,
  onProgress: (p) => sendToWin('disk-usage-progress', p),
  onDone: (d) => {
    if (d && d.ok && d.result && typeof d.result.root === 'string') diskScanRoots.add(d.result.root);
    sendToWin('disk-usage-done', d);
  },
});
// Folders of the finished scans (every disk is on screen at once): the only places items can be
// looked at or trashed from.
const diskScanRoots = new Set();
function scanRootOf(target) {
  if (/(^|[\\/])\.\.([\\/]|$)/.test(target)) return null;
  // the same rule the page uses to build its paths: the root, then "/"
  const holds = (root) => {
    const base = root === '/' ? '/' : `${root}/`;
    return target.length > base.length && target.startsWith(base);
  };
  return [...diskScanRoots].filter(holds).sort((a, b) => b.length - a.length)[0] || null;
}

ipcMain.handle('disk-usage-pick-folder', async () => {
  const { canceled, filePaths } = await dialog.showOpenDialog(win || undefined, {
    title: 'Rog-Monitor', defaultPath: os.homedir(), properties: ['openDirectory', 'dontAddToRecent'],
  });
  if (canceled || !filePaths || !filePaths[0]) return { ok: false, cancelled: true };
  return { ok: true, path: filePaths[0] };
});

ipcMain.handle('disk-usage-start', (_e, payload) =>
  diskScan.start(payload && typeof payload === 'object' ? payload.path : payload));

ipcMain.handle('disk-usage-cancel', () => diskScan.cancel());

// Moves one item of the last scan to the trash, after the user confirmed it in the view.
// rog_monitor.disk_trash re-checks everything (inside the scanned folder, owned by the user,
// not a system folder) and only renames into the trash: there is no permanent delete.
ipcMain.handle('disk-usage-trash', async (_e, payload) => {
  const target = payload && typeof payload === 'object' ? payload.path : payload;
  if (typeof target !== 'string' || !target || target.length > 4096 || target.includes('\0')) {
    return { ok: false, reason: 'invalid_path' };
  }
  const root = scanRootOf(target);
  if (!root) return { ok: false, reason: 'no_scan' };
  const res = await runJsonModule('rog_monitor.disk_trash', ['--root', root, '--path', target], 30000);
  return res && typeof res === 'object' ? res : { ok: false, reason: 'trash_failed' };
});

// Shows one item of the last scan in the system's file manager ("Show in folder"). Only opens a
// window: rog_monitor.disk_reveal checks the path is inside the scanned folder and still there.
ipcMain.handle('disk-usage-reveal', async (_e, payload) => {
  const target = payload && typeof payload === 'object' ? payload.path : payload;
  if (typeof target !== 'string' || !target || target.length > 4096 || target.includes('\0')) {
    return { ok: false, reason: 'invalid_path' };
  }
  const root = scanRootOf(target);
  if (!root) return { ok: false, reason: 'no_scan' };
  const res = await runJsonModule('rog_monitor.disk_reveal', ['--root', root, '--path', target], 15000);
  return res && typeof res === 'object' ? res : { ok: false, reason: 'no_opener' };
});

// Which of the paths on screen are gone. lstat only; "no access" is not "missing".
ipcMain.handle('disk-usage-check', async (_e, payload) => {
  if (!payload || !Array.isArray(payload.paths)) return { ok: false, reason: 'invalid_path' };
  if (!diskScanRoots.size) return { ok: false, reason: 'no_scan' };
  const known = payload.paths.slice(0, 300).filter((p) => typeof p === 'string' && p.length <= 4096
    && !p.includes('\0') && scanRootOf(p));
  const gone = await Promise.all(known.map((p) => fs.promises.lstat(p)
    .then(() => null, (e) => (e.code === 'ENOENT' || e.code === 'ENOTDIR' ? p : null))));
  return { ok: true, missing: gone.filter(Boolean) };
});

/* ---------- settings (alert thresholds / colors) ---------- */

ipcMain.handle('get-settings', async () =>
  runJsonModule('rog_monitor.settings', ['get'], 6000));


ipcMain.handle('save-settings', async (_e, payload) => {
  const res = await runJsonModule('rog_monitor.settings', ['update', '--json', JSON.stringify(payload)], 6000);
  // AlertEngine reads config.json once at startup; restart the backend so the
  // new thresholds, colors, language and notification setting take effect.
  if (res.ok && settingsNeedBackendRestart(payload)) bridge.restart();
  return res;
});

/* ---------- persistent history (SQLite, rog_monitor.history_store) ----------
   The backend writes one row per minute; here it is only read on demand ("Long-term"
   modal). The range is validated against a fixed list before it is passed to Python. */

const HISTORY_RANGES = new Set(['24h', '7d', '30d']);
const historyRange = (range) => (HISTORY_RANGES.has(range) ? range : '24h');

ipcMain.handle('history-query', (_e, range) =>
  runJsonModule('rog_monitor.history_store', ['query', '--range', historyRange(range)], 15000));

ipcMain.handle('history-export', async (_e, range) => {
  const r = historyRange(range);
  const stamp = new Date().toISOString().slice(0, 10);
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: 'Exportar historial (CSV)',
    defaultPath: path.join(app.getPath('documents'), `rog-monitor-history-${r}-${stamp}.csv`),
    filters: [{ name: 'CSV', extensions: ['csv'] }],
  });
  if (canceled || !filePath) return { ok: false, cancelled: true, err: 'cancelado' };
  return runJsonModule('rog_monitor.history_store', ['export', '--range', r, '--out', filePath], 60000);
});

/* ---------- closes for the Events page (rog_monitor.incidents): the page only sends an id ---------- */
const incidents = (...args) => runJsonModule('rog_monitor.incidents', args, 40000);
ipcMain.handle('incidents-list', () => incidents('list'));
ipcMain.handle('incidents-collect', () => incidents('collect'));
ipcMain.handle('incidents-log', (_e, id) => incidents('log', '--id', String(id)));
ipcMain.handle('incidents-preview', (_e, id) => incidents('preview', '--id', String(id)));
ipcMain.handle('incidents-export', async (_e, id) => {
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    defaultPath: path.join(app.getPath('documents'),
      `rog-monitor-incident-${new Date().toISOString().slice(0, 10)}.zip`),
    filters: [{ name: 'Zip', extensions: ['zip'] }],
  });
  if (canceled || !filePath) return { ok: false, code: 'cancelled' };
  const res = await incidents('export', '--id', String(id), '--out', filePath);
  // A run that failed carries its command line in the error: no folder goes back to the page.
  return res.ok ? { ok: true, path_name: res.path_name } : { ok: false, code: res.code || 'failed' };
});

/* ---------- Aura / RGB ---------- */

async function auraSetupStatus() {
  const serviceUnitExists = fs.existsSync('/etc/systemd/system/asusd.service');
  const scriptExists = fs.existsSync(ENABLE_ASUSD);
  const active = await run('systemctl', ['is-active', 'asusd.service'], 4000);
  const enabled = await run('systemctl', ['is-enabled', 'asusd.service'], 4000);
  return {
    scriptExists,
    serviceUnitExists,
    serviceActive: active.ok && active.out === 'active',
    serviceEnabled: enabled.ok && enabled.out === 'enabled',
    needsSetup: !serviceUnitExists || !active.ok || active.out !== 'active',
    statusHint: !serviceUnitExists
      ? M('asusd_missing')
      : (!active.ok || active.out !== 'active')
          ? M('asusd_stopped')
          : M('asusd_active'),
  };
}

ipcMain.handle('get-aura-state', async () => {
  const res = await runJsonModule('rog_monitor.aura', ['state'], 8000);
  if (res.ok === false) return res;
  res.setup = await auraSetupStatus();
  return { ok: true, aura: res };
});

ipcMain.handle('enable-aura-service', async () => {
  const res = await runPriv('enable-asusd.sh', ['--yes'], 120000);
  if (!res.ok) return res;
  return { ok: true, setup: await auraSetupStatus(), out: res.out };
});

ipcMain.handle('apply-aura', async (_e, state) =>
  runJsonModule('rog_monitor.aura', ['apply', '--json', JSON.stringify(state)], 15000));

ipcMain.handle('save-aura-profile', async (_e, { name, state }) =>
  runJsonModule('rog_monitor.aura', ['save-profile', '--name', name, '--json', JSON.stringify(state)], 8000));

ipcMain.handle('delete-aura-profile', async (_e, name) =>
  runJsonModule('rog_monitor.aura', ['delete-profile', '--name', name], 8000));

ipcMain.handle('set-aura-startup', async (_e, { name, enabled }) =>
  runJsonModule('rog_monitor.aura', ['set-startup', '--name', name || '', ...(enabled ? ['--enabled'] : [])], 8000));


// Ruta D-Bus del teclado Aura (para escribir Brightness directo: ~20 ms
// contra ~1 s de spawnear asusctl — la música necesita esa velocidad).
let auraDbusPath = null;
function auraPath() {
  if (auraDbusPath !== null) return auraDbusPath;
  try {
    const res = spawnSync('busctl', ['--system', 'tree', 'xyz.ljones.Asusd'], { encoding: 'utf-8', env: APP_ENV, timeout: 3000 });
    const m = (res.stdout || '').match(/\/xyz\/ljones\/aura\/[A-Za-z0-9_]+/);
    auraDbusPath = m ? m[0] : '';
  } catch (_) {
    auraDbusPath = '';
  }
  return auraDbusPath;
}

const BRIGHTNESS_NUM = { off: 0, low: 1, med: 2, high: 3 };

// Music engine writers (desktop/aura-music.js). They are the SAME two
// usual paths, without root and without USB writes: brightness over asusd D-Bus
// and static colour through `rog_monitor.aura apply` (asusctl). With zones, the colour
// carries --zone N, only for zones asusd announced (CLI `aura zones`).
async function musicWriteBrightness(brightness) {
  const path = auraPath();
  if (!path || !(brightness in BRIGHTNESS_NUM)) return false;
  const res = await run('busctl', ['--system', 'set-property', 'xyz.ljones.Asusd',
    path, 'xyz.ljones.Aura', 'Brightness', 'u', String(BRIGHTNESS_NUM[brightness])], 3000);
  return !!res.ok;
}

async function musicWriteColour({ zone, colour, brightness }) {
  const payload = { ...musicMode.baseState, effect: 'static', brightness, colour, persist: false };
  if (zone) payload.zone = zone;
  else delete payload.zone;
  const res = await runJsonModule('rog_monitor.aura', ['apply', '--json', JSON.stringify(payload)], 8000);
  return { ok: !!res.ok, zoneFailed: !!res.zone_failed };
}

// Sink por defecto (lo que suena por los parlantes). OJO: "<sink>.monitor"
// solo existe en la capa PulseAudio (parec); NO es un nodo PipeWire, así que
// pw-record --target <sink>.monitor no matchea nada y cae EN SILENCIO al
// micrófono (verificado con pw-link: la captura quedaba colgada del
// alsa_input — por eso el modo música reaccionaba a la voz y no a la
// canción). Para pw-record/pw-cat el target es el SINK con
// stream.capture.sink=true.
function resolveDefaultSink() {
  try {
    const res = spawnSync('pactl', ['get-default-sink'], { encoding: 'utf-8', env: APP_ENV, timeout: 3000 });
    const sink = (res.stdout || '').trim();
    if (res.status === 0 && sink) return sink;
  } catch (_) { /* ignore */ }
  return null;
}

function whichBin(bin) {
  try {
    const res = spawnSync('which', [bin], { encoding: 'utf-8', env: APP_ENV, timeout: 3000 });
    return res.status === 0 ? res.stdout.trim() : null;
  } catch (_) {
    return null;
  }
}

// Devuelve [cmd, args] de la primera herramienta de captura instalada,
// SIEMPRE apuntando al monitor del sink (lo que suena), nunca al micrófono:
// - pw-record/pw-cat: target = sink + stream.capture.sink=true (PipeWire).
// - parec: device = <sink>.monitor (nombre de la capa Pulse).
function pickAudioCapture(sink) {
  const sinkProps = ['-P', '{ stream.capture.sink = true }'];
  if (whichBin('pw-record') && sink) {
    return ['pw-record', [...sinkProps, '--target', sink, '--rate', '22050', '--channels', '1', '--format', 's16', '--raw', '-']];
  }
  if (whichBin('pw-cat') && sink) {
    return ['pw-cat', ['--record', '--raw', ...sinkProps, '--target', sink, '--rate', '22050', '--channels', '1', '--format', 's16', '-']];
  }
  if (whichBin('parec')) {
    return ['parec', ['--raw', '--rate=22050', '--format=s16le', '--channels=1', `--device=${sink ? `${sink}.monitor` : '@DEFAULT_MONITOR@'}`]];
  }
  return null;
}

async function startMusicMode(baseState, rawOptions) {
  if (musicProc) await stopMusicMode(false);
  const options = rawOptions && typeof rawOptions === 'object' ? rawOptions : {};
  // The zones come from the backend (D-Bus reads + asusctl help), never from the
  // renderer: that way only zones asusd announced are sent.
  let zoneIds = [];
  if (options.zones === true) {
    const info = await runJsonModule('rog_monitor.aura', ['zones'], 8000);
    if (info && info.supported === true && Array.isArray(info.ids)) zoneIds = info.ids;
  }
  const monitor = resolveDefaultSink();
  const capture = pickAudioCapture(monitor);
  if (!capture) {
    return { ok: false, err: M('audio_capture_missing') };
  }
  let proc = null;
  try {
    proc = spawn(capture[0], capture[1], { stdio: ['ignore', 'pipe', 'ignore'], env: APP_ENV });
    proc.once('error', () => {});
  } catch (err) {
    return { ok: false, err: `No pude abrir la fuente de audio (${capture[0]}): ${err.message || err}` };
  }

  musicProc = proc;
  // External keyboards and mice that OpenRGB drives follow the same frames (on by
  // default; the helper does nothing when OpenRGB is not running or drives none).
  const external = options.external === false ? null : createExternalRgb({
    spawn,
    command: PYTHON,
    args: ['-m', 'rog_monitor.openrgb_music'],
    env: PY_ENV,
    cwd: REPO,
    onStatus: (status) => {
      if (win && !win.isDestroyed()) win.webContents.send('music-external', status);
    },
  });
  const engine = createMusicEngine({
    baseState: baseState || {},
    options,
    zoneIds,
    writeBrightness: musicWriteBrightness,
    writeColour: musicWriteColour,
    // The keyboard rejected --zone: the engine continues with 1 zone; it stays in the log.
    onZonesDisabled: () => appendErrorLog('music-zones-disabled', { zones: zoneIds }),
    // Band and tempo for the readout under the music options (on change only).
    onStatus: (status) => {
      if (win && !win.isDestroyed()) win.webContents.send('music-status', status);
    },
    // Live bars of the Lighting page.
    onLevels: (message) => {
      if (win && !win.isDestroyed()) win.webContents.send('music-levels', message);
    },
    onFrame: external ? (frame) => external.send(frame) : undefined,
  });
  musicMode = { active: true, baseState: baseState || {}, engine, external };

  let buffer = Buffer.alloc(0);
  proc.stdout.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    if (buffer.length < engine.blockBytes) return;
    const block = buffer;
    buffer = Buffer.alloc(0);
    if (!musicMode.active || musicMode.engine !== engine) return;
    const pending = engine.feed(block);
    if (pending) pending.catch(() => {});
  });
  proc.on('exit', () => {
    // An old process that dies after the mode restarts does not turn off the new one.
    if (musicProc !== proc) return;
    musicProc = null;
    musicMode.active = false;
    if (external) external.stop();
    if (win && !win.isDestroyed()) win.webContents.send('music-stopped');
  });
  return {
    ok: true, active: true, zones: engine.zoneIds.length, rainbow: engine.options.rainbow, band: engine.options.band,
  };
}

async function stopMusicMode(restore = true) {
  if (musicProc) {
    musicProc.kill('SIGTERM');
    musicProc = null;
  }
  const previous = musicMode.baseState;
  const external = musicMode.external;
  musicMode.active = false;
  musicMode.engine = null;
  musicMode.external = null;
  if (external) await external.stop();
  if (restore && previous) {
    await runJsonModule('rog_monitor.aura', ['apply', '--json', JSON.stringify(previous)], 10000);
  }
  return { ok: true, active: false };
}

ipcMain.handle('set-music-mode', async (_e, { enabled, state, options }) => {
  if (!enabled) return stopMusicMode(true);
  return startMusicMode(state, options);
});

// Changes the running engine; the audio capture is never touched. Values are bounded in the engine.
ipcMain.handle('set-music-options', async (_e, options) => {
  const engine = musicMode.active ? musicMode.engine : null;
  if (!engine) return { ok: true, active: false };
  engine.setOptions(options);
  if (engine.needsZoneIds) {
    const info = await runJsonModule('rog_monitor.aura', ['zones'], 8000);
    if (musicMode.engine === engine && info?.supported === true) engine.setZoneIds(info.ids);
  }
  return { ok: true, active: true };
});

/* ---------- thermal benchmarks ---------- */

// opts opcional {warmup, reps}: enteros acotados (el CLI Python aplica los mismos defaults).
// Plazo = reps × (warm-up + medido + enfriamiento 10 s) + margen de arranque.
// CPU: after the measured phase the int/float/bulk sub-tests run per core group
// (≤ 2 P/E groups × 6 types (int, float, bulk + scalar / AVX2 / AVX-512 native kernels)
// × (1 s start-up + BENCH_SPLIT_SECONDS + ~1 s of spawn/stop)) + building the native kernel once.
const BENCH_SPLIT_SECONDS = 3;
const BENCH_SPLIT_BUILD_S = 30;
const BENCH_SPLIT_BUDGET_S = 2 * 6 * (1 + BENCH_SPLIT_SECONDS + 1) + 5 + BENCH_SPLIT_BUILD_S;
function runBenchmarkModule(kind, seconds, opts) {
  const clamp = (v, lo, hi, d) => (Number.isInteger(v) && v >= lo && v <= hi ? v : d);
  const sec = clamp(seconds, 5, 600, 45);
  const warmup = clamp(opts && opts.warmup, 0, 60, 5);
  const reps = clamp(opts && opts.reps, 1, 10, 1);
  const args = [kind, '--seconds', String(sec), '--warmup', String(warmup), '--reps', String(reps)];
  const split = kind === 'cpu';
  if (split) args.push('--split-seconds', String(BENCH_SPLIT_SECONDS));
  return runJsonModule('rog_monitor.benchmarks', args,
    (reps * (sec + warmup + 12) + 25 + (split ? BENCH_SPLIT_BUDGET_S : 0)) * 1000);
}

ipcMain.handle('cpu-benchmark', async (_e, seconds = 45, opts) => runBenchmarkModule('cpu', seconds, opts));

ipcMain.handle('gpu-benchmark', async (_e, seconds = 45, opts) => runBenchmarkModule('gpu', seconds, opts));

/* ---------- game session (v11) ----------
   Timeouts generosos en stop/get/compare: sesiones de 100 min tienen
   ~6 000 samples; serializar + leer puede tomar 2-3 s en disco lento.
   maxBuffer ya está en 16 MB (runPythonModule), suficiente para ~80 min. */
// Mientras se graba una sesión, el renderer sondea cada 1 s con un proceso
// aparte. Si la ventana se minimiza, Electron throttlearía ese timer (~1/min)
// y la grabación se cortaría. Al grabar, desactivamos el throttling del
// renderer para que siga muestreando aunque esté oculta (el backend en stream
// sí se congela: la grabación no lo usa, así que igual se ahorra energía).
ipcMain.handle('set-recording', (_e, on) => {
  try {
    if (win && !win.isDestroyed() && win.webContents.setBackgroundThrottling) {
      win.webContents.setBackgroundThrottling(!on);
    }
  } catch (_) { /* API no disponible: no pasa nada grave */ }
  return { ok: true };
});

ipcMain.handle('game-session-start', async () =>
  runJsonModule('rog_monitor.game_session', ['start'], 8000));
ipcMain.handle('game-session-sample', async (_e, id) =>
  runJsonModule('rog_monitor.game_session', ['sample', '--id', id], 12000));
ipcMain.handle('game-session-stop', async (_e, id) =>
  runJsonModule('rog_monitor.game_session', ['stop', '--id', id], 30000));
ipcMain.handle('game-session-list', async () =>
  runJsonModule('rog_monitor.game_session', ['list'], 15000));
ipcMain.handle('game-session-get', async (_e, id) =>
  runJsonModule('rog_monitor.game_session', ['get', '--id', id], 30000));
ipcMain.handle('game-session-compare', async (_e, { a, b }) =>
  runJsonModule('rog_monitor.game_session', ['compare', '--a', a, '--b', b], 20000));
ipcMain.handle('game-session-baseline', async () =>
  runJsonModule('rog_monitor.game_session', ['baseline'], 8000));
ipcMain.handle('game-session-delete', async (_e, id) =>
  runJsonModule('rog_monitor.game_session', ['delete', '--id', id], 8000));
ipcMain.handle('game-session-note', async (_e, { id, text }) =>
  runJsonModule('rog_monitor.game_session', ['note', '--id', id, '--text', String(text == null ? '' : text)], 8000));

// `csv` opcional (serie por muestra): se guarda junto al JSON con el mismo nombre base y .csv.
ipcMain.handle('export-benchmark', async (_e, { kind, text, csv }) => {
  const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 16);
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: 'Exportar benchmark',
    defaultPath: path.join(app.getPath('documents'),
      `rog-monitor-benchmark-${kind || 'termico'}-${stamp}.json`),
    filters: [{ name: 'JSON', extensions: ['json'] }],
  });
  if (canceled || !filePath) return { ok: false, err: 'cancelado' };
  try {
    fs.writeFileSync(filePath, text, 'utf-8');
    let csvPath = null;
    if (typeof csv === 'string' && csv) {
      csvPath = filePath.replace(/\.json$/i, '') + '.csv';
      fs.writeFileSync(csvPath, csv, 'utf-8');
    }
    return { ok: true, path: filePath, csvPath };
  } catch (err) {
    return { ok: false, err: String(err.message) };
  }
});

ipcMain.handle('kill-process', (_e, pid) => terminateProcess(pid, {
  uid: typeof process.getuid === 'function' ? process.getuid() : undefined,
  readIdentity: readProcessIdentity,
  confirm: async (target) => {
    const configured = readAppConfig().lang;
    const lang = configured && configured !== 'auto' ? configured : app.getLocale();
    const { response } = await dialog.showMessageBox(win || undefined, {
      type: 'warning', title: 'Rog-Monitor',
      message: processActionText('confirm.kill_proc', lang, target),
      buttons: [processActionText('common.ok', lang), processActionText('common.cancel', lang)],
      defaultId: 1, cancelId: 1, noLink: true,
    });
    return response === 0;
  },
  sendSignal: (target, signal) => process.kill(target, signal),
}));

ipcMain.handle('export-events', async (_e, text) => {
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: 'Exportar eventos',
    defaultPath: path.join(app.getPath('documents'),
      `rog-monitor-eventos-${new Date().toISOString().slice(0, 10)}.txt`),
    filters: [{ name: 'Texto', extensions: ['txt'] }],
  });
  if (canceled || !filePath) return { ok: false, err: 'cancelado' };
  try {
    fs.writeFileSync(filePath, text, 'utf-8');
    return { ok: true, path: filePath };
  } catch (err) {
    return { ok: false, err: String(err.message) };
  }
});

ipcMain.handle('app-info', () => ({
  appVersion: APP_VERSION,
  coreVersion: APP_VERSION,
  repo: REPO,
}));

/* ---------- start with the computer (XDG autostart) ----------
   No daemon: one .desktop entry in ~/.config/autostart, and it alone says the mode. In the
   background the backend stays frozen (SIGSTOP) until the window is opened. */
const AUTOSTART_DESKTOP = path.join(
  os.homedir(), '.config', 'autostart', 'rog-monitor.desktop');

function readStartupMode() {
  try {
    return startup.entryMode(fs.readFileSync(AUTOSTART_DESKTOP, 'utf-8'));
  } catch (e) {
    if (e.code === 'ENOENT') return 'off';
    throw e;
  }
}

ipcMain.handle('get-autostart', () => {
  try {
    const mode = readStartupMode();
    return { ok: true, enabled: mode !== 'off', mode };
  } catch (e) { return { ok: false, err: String((e && e.message) || e) }; }
});

/* ---------- mantenimiento: reinstalar / desinstalar ---------- */
ipcMain.handle('reinstall-app', async () => {
  // Reinstala dependencias de usuario (venv) y reinicia el backend. Sin sudo.
  const res = await run('bash', [path.join(REPO, 'scripts', 'install.sh')], 180000);
  if (res.ok) bridge.restart();
  if (!res.ok || privHelper('rog-ctl.sh').ok) return res;
  // Integración de sistema ausente o de otra versión: se ofrece instalarla
  // (diálogo nativo explícito; es la única acción que ejecuta el repo como root).
  const sys = await installSystemIntegration();
  if (sys.cancelled) return { ...res, systemSkipped: true };
  return sys.ok ? res : { ok: false, err: M('system_integration', { err: sys.err || sys.out }), out: res.out };
});

ipcMain.handle('uninstall-app', async (_e, { purge } = {}) => {
  // Nivel usuario (sin privilegios): launcher, entrada de menú, autostart.
  const userTargets = [
    path.join(os.homedir(), '.local', 'bin', 'monitor'),
    path.join(os.homedir(), '.local', 'share', 'applications', 'rog-monitor.desktop'),
    AUTOSTART_DESKTOP,
  ];
  for (const f of userTargets) { try { fs.rmSync(f, { force: true }); } catch (_) {} }

  // Nivel sistema (pkexec, una sola contraseña): servicios/units/udev/scripts.
  const sys = await runPriv('rog-monitor-safe-mode.sh', ['uninstall'], 60000);

  if (purge) {
    for (const d of [CONFIG_DIR_PATH, DATA_DIR_PATH]) {
      try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {}
    }
  }
  // Cerrar la app tras desinstalar.
  setTimeout(() => { try { app.quit(); } catch (_) {} }, 800);
  return { ok: true, systemRemoved: sys.ok, systemErr: sys.ok ? '' : sys.err };
});

ipcMain.handle('set-autostart', (_e, value) => {
  const mode = startup.requestedMode(value);
  if (!mode) return { ok: false, code: 'invalid_mode' };
  try {
    if (mode === 'off') {
      fs.rmSync(AUTOSTART_DESKTOP, { force: true });
    } else {
      const content = startup.entryText(mode, {
        command: process.env.APPIMAGE || path.join(__dirname, 'start.sh'),
        icon: path.join(__dirname, 'assets', 'icon.png'),
      });
      fs.mkdirSync(path.dirname(AUTOSTART_DESKTOP), { recursive: true });
      writeAtomic(AUTOSTART_DESKTOP, content);
    }
    return { ok: true, enabled: mode !== 'off', mode };
  } catch (e) {
    return { ok: false, err: String((e && e.message) || e) };
  }
});

/* ---------- overlay para juegos (S11 / ADR-0007) ----------
   Ventana transparente, click-through y sin foco con stats de solo lectura. La geometría
   (monitor por índice, 7 anclajes sobre bounds, tamaño) vive en overlay-window.js. En Wayland
   nativo KWin ignora la posición: el modo compatibilidad (XWayland) la respeta (medido en S10). */

let overlayFitSize = null; // tamaño medido de la tarjeta (lo manda overlay.js)

function overlayMode() {
  return { ...overlayWin.sessionInfo(process.env, process.argv), compat: readAppConfig().overlay_xwayland === true };
}

function positionOverlay() {
  if (!overlay || overlay.isDestroyed()) return;
  const pick = overlayWin.pickDisplay(screen.getAllDisplays(), overlayCfg, screen.getPrimaryDisplay().id);
  if (!pick) return;
  const size = overlayWin.fitSize(overlayFitSize);
  const pos = overlayWin.overlayPosition(pick.display.bounds, size, overlayCfg.corner,
    { x: overlayCfg.offsetX, y: overlayCfg.offsetY });
  overlay.setBounds({ ...pos, ...size });
}

function createOverlay() {
  const size = overlayWin.fitSize(overlayFitSize);
  overlay = new BrowserWindow(overlayWin.windowOptions(size, path.join(__dirname, 'preload.js')));
  // encima de juegos a pantalla completa en todos los escritorios virtuales
  overlay.setAlwaysOnTop(true, 'screen-saver');
  overlay.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  overlay.setIgnoreMouseEvents(true); // click-through: nunca se queda con el ratón del juego
  overlay.loadFile(path.join(__dirname, 'renderer', 'overlay.html'));
  overlay.once('ready-to-show', () => {
    positionOverlay();
    pushOverlayConfig();
    overlay.showInactive(); // sin robar el foco
  });
  overlay.on('closed', () => { overlay = null; });
}

// The overlay paints the chosen metrics at the S/M/L/XL scale (S11b), in the chosen row order and
// skin (same overlay-config channel: nothing new per tick).
function pushOverlayConfig() {
  if (overlay && !overlay.isDestroyed()) {
    overlay.webContents.send('overlay-config', {
      metrics: overlayCfg.metrics,
      scale: overlayCfg.scale,
      order: overlayCfg.order,
      skin: overlayCfg.skin,
      // Umbrales de color por nivel (cpu/gpu); sin stats aún va null y el overlay usa sus defaults.
      temp_colors: lastTempLimits || null,
    });
  }
}

function applyOverlay() {
  if (overlayCfg.enabled) {
    if (!overlay || overlay.isDestroyed()) createOverlay();
    else { positionOverlay(); pushOverlayConfig(); overlay.showInactive(); }
  } else if (overlay && !overlay.isDestroyed()) {
    overlay.close();
    overlay = null;
  }
  // el overlay puede necesitar el backend aunque la ventana esté minimizada
  updateBackendPower();
}

function toggleOverlay() {
  overlayCfg = { ...overlayCfg, enabled: !overlayCfg.enabled };
  applyOverlay();
  sendToWin('overlay-state', { enabled: overlayCfg.enabled });
}

ipcMain.handle('list-displays', () => {
  const primaryId = screen.getPrimaryDisplay().id;
  const all = screen.getAllDisplays();
  const pick = overlayWin.pickDisplay(all, overlayCfg, primaryId);
  // offset limits for the editor (measured card size, or the default one)
  const size = overlayWin.fitSize(overlayFitSize);
  const offsetRange = pick ? overlayWin.offsetRange(pick.display.bounds, size, overlayCfg.corner) : null;
  const placement = pick ? overlayWin.placement(pick.display.bounds, size, overlayCfg.corner) : null;
  return { ok: true, displays: overlayWin.displaySummary(all, primaryId), current: overlayCfg,
    active: pick && pick.index, fallback: !!(pick && pick.fallback), mode: overlayMode(), offsetRange, placement };
});

ipcMain.handle('set-overlay', (_e, cfg) => {
  overlayCfg = overlayWin.normalizeCfg(cfg, overlayCfg);
  applyOverlay();
  // el modo juego refleja las mismas métricas/anclaje (solo si ya estaba activo)
  if (mango.readEnabled(MANGOHUD_CONF, mango.GAME_MARKERS)) {
    mango.writeBlock(MANGOHUD_CONF, mango.GAME_MARKERS, mango.gameModeLines(overlayCfg));
  }
  return { ok: true, current: overlayCfg };
});

ipcMain.on('overlay-fit', (e, size) => {
  if (!overlay || overlay.isDestroyed() || e.sender !== overlay.webContents) return;
  overlayFitSize = size;
  positionOverlay();
});

ipcMain.handle('set-overlay-compat', (_e, on) => {
  const mode = overlayMode();
  if (on && !mode.xwayland) return { ok: false, code: 'no_xwayland' };
  writeAppConfig({ overlay_xwayland: !!on });
  return { ok: true, compat: !!on, restart: mode.session === 'wayland' && !!on !== mode.x11Active };
});

// Reinicio pedido por la UI tras cambiar el modo compatibilidad (con confirmación del usuario).
ipcMain.handle('relaunch-app', () => {
  // Asked from an open window: the login flags must not hide the app that comes back.
  relaunchApp(overlayMode().compat, process.argv.slice(1).filter((a) => !startup.hasStartupFlag([a])));
  realQuit();
  return { ok: true };
});

// How the login entry starts the app: --background (tray, or minimized without a tray host) or the
// older --minimized. Either way the backend stays in SIGSTOP (0 % CPU) until the window is opened.
const START_BACKGROUND = process.argv.includes('--background');
const START_MINIMIZED = process.argv.includes('--minimized');

function createWindow() {
  win = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 980,
    minHeight: 640,
    show: !startup.hasStartupFlag(process.argv),
    backgroundColor: '#0b0d10',
    autoHideMenuBar: true,
    title: 'Rog-Monitor',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: true, // throttlea timers/rAF del renderer al ocultarse
    },
  });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => {
    if (START_BACKGROUND) {
      if (win.isVisible()) return; // opened while the page was loading
      bridge.setMainVisible(false); // never shown: no 'hide' event will say it
      hideToTray();
    } else if (START_MINIMIZED) {
      bridge.setMainVisible(false);
      win.showInactive();   // aparece en la barra de tareas…
      win.minimize();        // …pero minimizada, sin robar foco
      updateBackendPower();  // congela el backend hasta que la abras
    } else {
      win.show();
    }
  });
  // Ahorro: congelar/reanudar el backend según se vea o no la ventana.
  // OJO: al ocultar a bandeja se dispara `hide` → mainVisible=false → SIGSTOP
  // del backend. Así la app en bandeja NO consume CPU (comportamiento preservado).
  ['minimize', 'hide'].forEach((ev) => win.on(ev, () => bridge.setMainVisible(false)));
  ['restore', 'show', 'focus'].forEach((ev) => win.on(ev, () => bridge.setMainVisible(true)));

  // El botón X respeta la preferencia del usuario. Por defecto sale de verdad;
  // quien quiera comportamiento tipo Steam puede elegir "bandeja" en Config.
  win.on('close', async (e) => {
    if (isQuitting) return;
    e.preventDefault();
    const action = closeAction();
    if (action !== 'ask') {
      leaveWindow(action);
      return;
    }
    if (closePromptOpen) return;
    closePromptOpen = true;
    win.webContents.send('close-request');
  });
  // closing the main window tears down the overlay too
  win.on('closed', () => {
    if (overlay && !overlay.isDestroyed()) overlay.close();
  });
}

/* What a close does, from the preference or from the answer to the question. */
function leaveWindow(action) {
  if (action === 'quit') realQuit();
  else if (!win || win.isDestroyed()) return;
  else if (action === 'minimize') win.minimize();
  else if (action === 'tray') hideToTray();
}

/* Hides at once. With no tray host on Linux the window comes back minimized, so it never
   disappears without a way back. Asked on every close: the host can come and go. */
function hideToTray() {
  win.hide();
  if (process.platform !== 'linux') return;
  runHost('busctl', closing.TRAY_HOST_QUERY, 2000).then((reply) => {
    // Meanwhile the app may be leaving, or the user may have brought the window back.
    if (closing.hasTrayHost(reply) || isQuitting || !win || win.isDestroyed() || win.isVisible()) return;
    win.showInactive();
    win.minimize();
    bridge.setMainVisible(false);
  });
}

/* ---------- bandeja del sistema (Tray) + salir de verdad ----------
   Click izquierdo: muestra/oculta la ventana. Menú contextual: "Salir".
   Reusamos el icono de la app (no hay icono de bandeja dedicado en assets/). */
function toggleMainWindow() {
  if (!win || win.isDestroyed()) return;
  if (win.isVisible() && !win.isMinimized()) {
    win.hide();
  } else {
    win.show();
    win.restore();
    win.focus();
  }
}

function createTray() {
  if (tray) return;
  const iconPath = path.join(__dirname, 'assets', 'icon.png');
  let image = nativeImage.createFromPath(iconPath);
  // Algunos entornos exigen un icono pequeño para la bandeja.
  if (!image.isEmpty()) image = image.resize({ width: 24, height: 24 });
  try {
    tray = new Tray(image.isEmpty() ? iconPath : image);
  } catch (_) {
    return; // sin bandeja disponible: la app sigue funcionando normalmente
  }
  tray.setToolTip('Rog-Monitor');
  const menu = Menu.buildFromTemplate([
    { label: 'Rog-Monitor', enabled: false },
    { type: 'separator' },
    { label: 'Mostrar / Ocultar', click: toggleMainWindow },
    { label: 'Overlay: mostrar / ocultar', click: toggleOverlay },
    { label: 'Salir / Quit', click: realQuit },
  ]);
  tray.setContextMenu(menu);
  tray.on('click', toggleMainWindow);
}

// Salir DE VERDAD: cierra el overlay, mata el backend Python y termina la app.
function realQuit() {
  isQuitting = true;
  if (overlay && !overlay.isDestroyed()) { try { overlay.close(); } catch (_) {} }
  bridge.stop(); // SIGCONT antes de SIGTERM si estaba congelado; sin respawn
  diskScan.cancel(); // a running disk scan does not outlive the app
  stopMusicMode(false);
  if (tray) { try { tray.destroy(); } catch (_) {} tray = null; }
  app.quit();
}

ipcMain.handle('app-quit', () => { realQuit(); return { ok: true }; });

ipcMain.handle('close-choice', (_e, { choice, remember } = {}) => {
  closePromptOpen = false;
  if (remember && ['quit', 'minimize', 'tray'].includes(choice)) writeAppConfig({ close_action: choice });
  leaveWindow(choice);
  return { ok: true };
});

/* ---------- power control (A6) ----------
   Lectura vía rog_monitor.power_control CLI; escritura:
   - pl1/pl2/dynamic_boost/thermal_target → pkexec libexec/apply-power-control.sh
   - base_clock_offset/mem_clock_offset   → pkexec libexec/apply-gpu-clocks.sh (NVML, Wayland OK)
   power_control.py ya hace el dispatch correcto al recibir changes con cualquier mezcla.
   Canales IPC: get-power-control / set-power-control / reset-power-control. */


ipcMain.handle('get-power-control', async () =>
  runJsonModule('rog_monitor.power_control', ['state'], 8000));

/* Centro de Poder — modo Avanzado: base de datos de rangos seguros + enlaces a
   documentación oficial por marca/componente. Solo lectura de un JSON del repo. */
const DEVICE_DOCS = path.join(REPO, 'src', 'rog_monitor', 'device_docs.json');
ipcMain.handle('get-device-docs', async () => {
  try {
    const json = JSON.parse(fs.readFileSync(DEVICE_DOCS, 'utf8'));
    // Exponer como `docs` (array) para que power.js use la vía IPC directa.
    return { ok: true, docs: json.entries || json.docs || [], schema: json._schema };
  } catch (e) {
    return { ok: false, err: String((e && e.message) || e) };
  }
});

/* Abrir un enlace de documentación en el navegador del sistema. Solo http(s). */
ipcMain.handle('open-external', async (_e, url) => {
  try {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
      await shell.openExternal(url);
      return { ok: true };
    }
    return { ok: false, err: 'URL no permitida' };
  } catch (e) {
    return { ok: false, err: String((e && e.message) || e) };
  }
});

ipcMain.handle('set-power-control', async (_e, payload) => {
  // Allowlist de claves: las 4 de asus-armoury + 2 de GPU clocks (NVML).
  // power_control.py se encarga del dispatch al script correcto.
  const ALLOWED_ATTRS = ['pl1', 'pl2', 'dynamic_boost', 'thermal_target'];
  const ALLOWED_CLOCKS = ['base_clock_offset', 'mem_clock_offset'];
  const ALL_ALLOWED = [...ALLOWED_ATTRS, ...ALLOWED_CLOCKS];

  // Sin coerción: null/true/"" ya no se vuelven 0. Un valor que no sea número
  // finito se RECHAZA; los rangos los valida power_control.py (y el script root).
  const changes = {};
  for (const key of ALL_ALLOWED) {
    if (!payload || payload[key] === undefined) continue;
    const v = payload[key];
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      return { ok: false, err: M('power_value_invalid', { key }) };
    }
    changes[key] = Math.round(v);
  }
  if (!Object.keys(changes).length) {
    return { ok: false, err: M('power_no_values') };
  }

  // Verificar que los scripts existan antes de llamar al módulo Python.
  const hasAttrs = ALLOWED_ATTRS.some((k) => k in changes);
  const hasClocks = ALLOWED_CLOCKS.some((k) => k in changes);

  if (hasAttrs) {
    const h = privHelper('apply-power-control.sh');
    if (!h.ok) return h;
  }
  if (hasClocks) {
    const h = privHelper('apply-gpu-clocks.sh');
    if (!h.ok) return h;
  }

  // Delegar todo a power_control.py (que internamente hace pkexec a cada script).
  // apply() devuelve {ok, applied, state:{...snapshot...}} — lo aplanamos para
  // que el renderer vea la MISMA forma que get-power-control (controls/available
  // a nivel raíz), consistente con el contrato canónico.
  const res = await runJsonModule('rog_monitor.power_control',
    ['apply', '--json', JSON.stringify(changes)], 25000);
  if (!res || res.ok === false) return res;
  const flat = res.state && typeof res.state === 'object' ? res.state : res;
  return { ...flat, ok: true, applied: res.applied };
});

ipcMain.handle('reset-power-control', async () => {
  // Lee los defaults y aplica solo los attrs de asus-armoury (no se resetean offsets GPU).
  const state = await runJsonModule('rog_monitor.power_control', ['state'], 8000);
  if (!state || state.ok === false) return state;
  const controls = state.controls || {};
  const ALLOWED = ['pl1', 'pl2', 'dynamic_boost', 'thermal_target'];
  const defaults = {};
  for (const key of ALLOWED) {
    const ctrl = controls[key];
    if (ctrl && ctrl.writable && ctrl.default !== null && ctrl.default !== undefined) {
      defaults[key] = Math.round(ctrl.default);
    }
  }
  const args = priv.powerArgs(defaults);
  if (!args) return { ok: false, err: 'No hay defaults que restaurar.' };
  const res = await runPriv('apply-power-control.sh', args, 20000);
  if (!res.ok) return res;
  return runJsonModule('rog_monitor.power_control', ['state'], 8000);
});

/* ---------- guardián térmico CPU/GPU ----------
   rog-thermal-guardian.sh: loop que sube ventiladores primero y, si el techo
   se supera, recorta dynamic_boost / PL2 suavemente. Se instala como servicio
   systemd. En runtime: start/stop vía pkexec + rog-ctl.sh; estado vía is-active. */

const THERMAL_GUARDIAN_SERVICE = 'rog-thermal-guardian.service';
// Solo informativo (¿trae el repo el script?); el que corre como root es el de libexec.
const THERMAL_GUARDIAN_SCRIPT = path.join(REPO, 'scripts', 'rog-thermal-guardian.sh');

function readGuardianOverride() {
  const overridePath = `/etc/systemd/system/${THERMAL_GUARDIAN_SERVICE}.d/override.conf`;
  const out = { cpuCeiling: 92, gpuCeiling: 83, mode: 'protection', dry: false };
  try {
    const text = fs.readFileSync(overridePath, 'utf-8');
    const cpu = text.match(/ROG_THERMAL_CPU_CEILING=(\d+)/);
    const gpu = text.match(/ROG_THERMAL_GPU_CEILING=(\d+)/);
    const legacy = text.match(/ROG_THERMAL_CEILING=(\d+)/);
    const mode = text.match(/ROG_THERMAL_MODE=(\w+)/);
    const dry = text.match(/ROG_THERMAL_DRY=(\d)/);
    if (dry) out.dry = dry[1] === '1';
    if (cpu) out.cpuCeiling = parseInt(cpu[1], 10);
    if (gpu) out.gpuCeiling = parseInt(gpu[1], 10);
    else if (legacy) out.gpuCeiling = parseInt(legacy[1], 10);
    if (mode && (mode[1] === 'gaming' || mode[1] === 'protection')) out.mode = mode[1];
  } catch (_) { /* no override */ }
  out.cpuCeiling = Math.max(70, Math.min(100, out.cpuCeiling));
  out.gpuCeiling = Math.max(70, Math.min(87, out.gpuCeiling));
  out.ceiling = out.gpuCeiling;
  return out;
}

// Última decisión del guardián (solo lectura, del JSON que publica el servicio).
function readGuardianLastDecision() {
  try {
    const f = path.join(os.homedir(), '.local', 'share', 'rog-monitor', 'thermal-guardian-state.json');
    const st = JSON.parse(fs.readFileSync(f, 'utf-8'));
    if (!st || !st.last_decision || typeof st.last_decision !== 'object') return null;
    const stale = !(Date.now() / 1000 - Number(st.updated || 0) < 30);
    return { ...st.last_decision, stale };
  } catch (_) { return null; }
}

ipcMain.handle('get-thermal-guardian', async () => {
  const active = await run('systemctl', ['is-active', THERMAL_GUARDIAN_SERVICE], 4000);
  const enabled = await run('systemctl', ['is-enabled', THERMAL_GUARDIAN_SERVICE], 4000);
  const scriptExists = fs.existsSync(THERMAL_GUARDIAN_SCRIPT);
  const ceilings = readGuardianOverride();

  return {
    ok: true,
    active: active.out === 'active',
    enabled: enabled.out === 'enabled',
    scriptExists,
    ...ceilings,
    serviceUnit: THERMAL_GUARDIAN_SERVICE,
    status: active.out || 'unknown',
    lastDecision: readGuardianLastDecision(),
  };
});

ipcMain.handle('set-thermal-guardian', async (_e, { enabled, cpuCeiling, gpuCeiling, ceiling, mode, dry }) => {
  const guardianMode = mode === 'gaming' ? 'gaming' : 'protection';
  // En modo Gaming los techos por defecto suben (95/87): la meta es jugar sin
  // throttling, solo subiendo ventiladores. El usuario igual puede ajustarlos.
  const defCpu = guardianMode === 'gaming' ? 95 : 92;
  const defGpu = guardianMode === 'gaming' ? 87 : 83;
  const cpu = Math.max(70, Math.min(100, Math.round(Number(cpuCeiling) || defCpu)));
  const gpu = Math.max(70, Math.min(87, Math.round(Number(gpuCeiling || ceiling) || defGpu)));
  const argv = priv.guardianArgs({ enabled: !!enabled, mode: guardianMode, cpu, gpu, dry: !!dry });
  if (!argv) return { ok: false, err: M('guardian_params_invalid') };
  // rog-ctl.sh escribe el override.conf, recarga systemd y habilita/deshabilita.
  const res = await runPriv('rog-ctl.sh', argv, 30000);
  if (!res.ok) return { ok: false, err: res.err, needsInstall: res.needsInstall };

  // Releer estado después de la acción.
  const active = await run('systemctl', ['is-active', THERMAL_GUARDIAN_SERVICE], 4000);
  return {
    ok: true,
    active: active.out === 'active',
    enabled,
    cpuCeiling: cpu,
    gpuCeiling: gpu,
    ceiling: gpu,
    mode: guardianMode,
    dry: !!dry,
  };
});

async function applyAuraStartupWithRetry(attempt = 1) {
  const res = await runJsonModule('rog_monitor.aura', ['apply-startup'], 10000);
  if (res && (res.ok || res.skipped)) return;
  if (attempt >= 6) {
    appendErrorLog('aura-startup-failed', {
      attempt,
      err: res && (res.err || res.error || res.out),
    });
    return;
  }
  setTimeout(() => applyAuraStartupWithRetry(attempt + 1), 5000);
}

if (gotSingleInstanceLock) {
  app.whenReady().then(() => {
    createWindow();
    createTray();
    // monitores conectados/desconectados o reescalados: recolocar el overlay (cae al primario)
    for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(ev, positionOverlay);
    bridge.start();
    bridge.startWatchdog();
    applyAuraStartupWithRetry().catch(() => {});
  });
}

// Cualquier ruta de salida (Cmd+Q, logout, etc.) marca isQuitting para que el
// handler de `close` no vuelva a esconder la ventana e impida cerrar.
app.on('before-quit', () => { isQuitting = true; fleetStream.stop(); });

app.on('window-all-closed', () => {
  bridge.stop();
  stopMusicMode(false);
  app.quit();
});
