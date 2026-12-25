'use strict';
// The words a person reads: the three power profiles, the entries of the ⋮ menu and the message that
// confirms how the app starts. The real renderer scripts run on the DOM shim, in the page's order.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createEnv, RENDERER } = require('./helpers/dom-shim.js');

const LANGS = ['en', 'es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
const PROFILES = [
  ['power-saver', 'power_saver', 'quiet'],
  ['balanced', 'balanced', 'balanced'],
  ['performance', 'performance', 'performance'],
];
const WORDS = {
  en: ['Silent', 'Balanced', 'Performance'],
  es: ['Silencioso', 'Balanceado', 'Rendimiento'],
};
const BACKGROUND = {
  en: 'Done. It will open on its own, with no window, when you sign in.',
  es: 'Listo: se abrirá sola, sin ventana, cuando inicies sesión.',
};
// diagnostics.js and commands.js register menu words after app.js, as in index.html. The Power page
// is loaded after app.js too: the shim cannot mount it, and only its words are read here.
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
const HTML = fs.readFileSync(path.join(RENDERER, 'index.html'), 'utf8');

const settle = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
};

async function openApp() {
  const state = { refuse: false };
  const env = createEnv({
    rogDefault: { ok: true },
    rog: {
      getSettings: () => Promise.resolve({ ok: true, ui_prefs_migrated: true, close_action: 'quit' }),
      getAutostart: () => Promise.resolve({ ok: true, enabled: false, mode: 'off' }),
      setAutostart: () => Promise.resolve(state.refuse ? { ok: false } : { ok: true }),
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
  env.load(...SCRIPTS);
  let shellOptions = null;
  const createShell = win.RogV25Shell.createShell;
  win.RogV25Shell.createShell = (options) => { shellOptions = options; return createShell(options); };
  env.load('app.js', 'diagnostics.js', 'commands.js', 'v25-page-energy.js');
  await settle();
  env.el('config-btn').click();
  await settle();

  const Shell = win.RogV25Shell;
  const markup = () => Shell.renderShellMarkup(
    { t: win.t, document: doc, menuItems: shellOptions.menuItems }, Shell.buildSidebarModel(null, 'sum', win.t, doc),
  );
  const texts = (re) => [...markup().matchAll(re)].map((m) => m[1]);
  return {
    state,
    t: (key) => win.t(key),
    setLanguage: (lang) => win.i18n.set(lang),
    topBar: () => texts(/data-v25-profile="[^"]*"[^>]*>([^<]*)</g),
    menu: () => texts(/role="menuitem"[^>]*>([^<]*)</g),
    sidebarEnergy(profile) {
      const groups = Shell.buildSidebarModel({ ppd_profile: profile }, 'sum', win.t, doc);
      return groups.flatMap((g) => g.items).find((i) => i.id === 'energy').subtitle;
    },
    async startIn(mode) {
      const toast = env.el('toast').querySelector('.toast-msg');
      toast.textContent = '';
      const select = env.el('set-autostart');
      select.value = mode;
      select.dispatchEvent({ type: 'change' });
      await settle();
      return toast.textContent;
    },
  };
}

test('the top bar offers Silent, Balanced and Performance, a word each in the 8 languages', async () => {
  const app = await openApp();
  for (const lang of LANGS) {
    app.setLanguage(lang);
    const words = app.topBar();
    assert.equal(words.length, 3, lang);
    assert.equal(new Set(words).size, 3, `${lang}: ${words.join(' | ')}`);
    for (const word of words) {
      // Chinese, Japanese and Korean have no capitals, so this only bites where it can.
      assert.ok(word && !word.startsWith('profile.'), `${lang}: ${word}`);
      assert.ok(word === word.toLowerCase() || word !== word.toUpperCase(), `${lang}: ${word} is in capitals`);
    }
    if (WORDS[lang]) assert.deepEqual(words, WORDS[lang], lang);
  }
});

test('the sidebar, the Power page and the fan tabs use the same words as the top bar', async () => {
  const app = await openApp();
  for (const lang of LANGS) {
    app.setLanguage(lang);
    const words = app.topBar();
    PROFILES.forEach(([id, key, fan], i) => {
      assert.equal(app.sidebarEnergy(id), words[i], `${lang} sidebar ${id}`);
      assert.equal(app.t(`energy.profile_${key}`), words[i], `${lang} Power page ${id}`);
      assert.match(HTML, new RegExp(`data-pfan="${fan}" data-i18n="fan\\.tab_${fan}"`));
      assert.equal(app.t(`fan.tab_${fan}`), words[i], `${lang} fan tab ${fan}`);
    });
  }
});

test('no entry of the ⋮ menu is written in capitals, in the 8 languages', async () => {
  const app = await openApp();
  for (const lang of LANGS) {
    app.setLanguage(lang);
    const entries = app.menu();
    assert.ok(entries.length > 5, `${lang}: ${entries.length} entries`);
    for (const entry of entries) {
      assert.ok(entry && !/^\w+\.\w+/.test(entry), `${lang}: ${entry}`);
      assert.ok(entry === entry.toLowerCase() || entry !== entry.toUpperCase(), `${lang}: ${entry} is in capitals`);
    }
  }
});

test('the ⋮ menu reads in plain sentence case in Spanish and English', async () => {
  const app = await openApp();
  app.setLanguage('es');
  for (const word of ['Configuración', 'Diagnóstico', 'Comandos del sistema', 'Acerca de', 'Salir']) {
    assert.ok(app.menu().includes(word), `${word} in ${app.menu().join(' | ')}`);
  }
  app.setLanguage('en');
  for (const word of ['Settings', 'Diagnostics', 'System commands', 'About', 'Quit']) {
    assert.ok(app.menu().includes(word), `${word} in ${app.menu().join(' | ')}`);
  }
});

test('starting in the background is confirmed the way a person would say it', async () => {
  const app = await openApp();
  for (const lang of ['es', 'en']) {
    app.setLanguage(lang);
    assert.equal(await app.startIn('background'), BACKGROUND[lang]);
  }
});

test('no startup message names the app, and each choice has its own, in the 8 languages', async () => {
  const app = await openApp();
  for (const lang of LANGS) {
    app.setLanguage(lang);
    const messages = [];
    for (const mode of ['background', 'window', 'off']) messages.push(await app.startIn(mode));
    app.state.refuse = true;
    messages.push(await app.startIn('background'));
    app.state.refuse = false;
    assert.equal(new Set(messages).size, 4, `${lang}: ${messages.join(' | ')}`);
    for (const message of messages) {
      assert.ok(message && !/^\w+\.\w+/.test(message), `${lang}: ${message}`);
      assert.doesNotMatch(message, /rog[ -]?monitor/i, lang);
    }
  }
});
