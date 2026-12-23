'use strict';
// The six pages Thermal, Battery, Power, Processes, Startup & Services and System Info in the app.
//
// Interface these tests rely on:
//  - index.html loads every script a page needs before app.js, in a working order.
//  - app.js creates each page with window.RogV25Page<Name>.create<Name>Page() and draws it in
//    #page-<id> of the shell (shell markup or ensurePageHost).
//  - A page is shown before it is updated, so its first read starts with the visit, not with a tick.
//  - update(null) means the readings were lost. It is never sent before the first snapshot.
//  - The app is exiting on the window "pagehide" event (beforeunload can be cancelled).
//  - With ?fixture=v25-demo the pages show the demo snapshots. Their calls are answered by
//    PRELOAD_STUB_JS in scripts/visual-regression.py, whose IMPLEMENTED_PAGES lists them.
//    Nothing on them stays empty: the demo snapshots carry sensors, the throttling fields and the
//    battery cycles, energy and voltage; the replies carry the guardian ceilings, drivers and displays.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { createEnv, RENDERER } = require('./helpers/dom-shim.js');

const LANGS = ['en', 'es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
const IDS = ['thermal', 'bat', 'energy', 'procs', 'svc', 'info'];
const NAMES = { thermal: 'Thermal', bat: 'Battery', energy: 'Energy', procs: 'Procs', svc: 'Services', info: 'Info' };
const FILES = { thermal: 'thermal', bat: 'battery', energy: 'energy', procs: 'procs', svc: 'services', info: 'info' };
const PAGE_CALLS = ['listAllProcs', 'listServices', 'getDrivers', 'listDisplays', 'getThermalGuardian'];
const FIRST_READ = {
  thermal: ['getThermalGuardian'], bat: [], energy: [], procs: ['listAllProcs'], svc: ['listServices'], info: ['getDrivers', 'listDisplays'],
};

const REPLIES = {
  listAllProcs: {
    ok: true,
    procs: [
      { pid: 500, ppid: 1, uid: 1000, user: 'ana', name: 'shell-parent', cpu: 1, mem_mb: 40, starttime: 10 },
      { pid: 812, ppid: 500, uid: 1000, user: 'ana', name: 'node-child', cpu: 2, mem_mb: 210, starttime: 20 },
    ],
  },
  listServices: {
    ok: true,
    partial: [],
    services: [{ id: 'sshd.service', scope: 'system', description: 'OpenSSH server', active: 'active', sub: 'running', enabled: 'enabled' }],
    autostart: [{ id: 'example.desktop', name: 'Example', enabled: true, scope: 'user' }],
  },
  getDrivers: { ok: true, drivers: [{ device: 'Graphics', driver: 'nvidia', version: '580' }], distro: { name: 'Bazzite' }, kernel: { release: '7.3.9' } },
  listDisplays: { ok: true, displays: [{ name: 'eDP-1', width: 2560, height: 1600 }] },
  getThermalGuardian: { ok: true, active: true, cpuCeiling: 95, gpuCeiling: 83 },
};

function stats(extra = {}) {
  return {
    version: '25.0.0',
    ppd_profile: 'balanced',
    cpu: { package: 61, max: 61, avg: 55, throttled_now: false, throttle_count: 0 },
    cpu_watts: 31,
    rapl_available: true,
    gpu: { mode: 'Hybrid', active: { vendor: 'nvidia', temp: 52, power: 12 } },
    sys: { disks: [{ block_dev: 'nvme0n1', mount: '/', label: 'root', used_gb: 500, total_gb: 1000, percent: 50, temp: 40 }] },
    sensors: [{ chip: 'iwlwifi_1', label: 'temp1', temp_c: 47, kind: 'wifi' }],
    battery: {
      capacity: 80, on_ac: false, status: 'Discharging', watts: 22, charge_limit: 80, health_percent: 90, voltage_v: 15.9,
    },
    fans: [],
    events: [],
    procs: [],
    ...extra,
  };
}

/* ---------- a small DOM for the shell and the pages ---------- */

const decode = (s) => String(s)
  .replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&');

// One compound selector: tag, #id, .class and [attr] or [attr="value"].
function matchesOne(el, part) {
  const tag = /^[a-zA-Z][\w-]*/.exec(part);
  if (tag && el.tagName !== tag[0].toUpperCase()) return false;
  const rest = part.slice(tag ? tag[0].length : 0);
  const attrs = [...rest.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)];
  const bare = rest.replace(/\[[^\]]*\]/g, '');
  return [...bare.matchAll(/#([\w-]+)/g)].every((x) => el.attrs.id === x[1])
    && [...bare.matchAll(/\.([\w-]+)/g)].every((x) => el.classes().includes(x[1]))
    && attrs.every((x) => el.getAttribute(x[1]) !== null && (x[2] === undefined || el.getAttribute(x[1]) === x[2]));
}

function createDom() {
  let doc;
  class El {
    constructor(tag, attrs = {}) {
      this.tagName = String(tag).toUpperCase();
      this.attrs = { ...attrs };
      this.nodes = []; // elements and { text } entries, in order
      this.parentNode = null;
      this.listeners = {};
      this.style = { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } };
      this.value = this.attrs.value || '';
      this.classList = {
        contains: (c) => this.classes().includes(c),
        add: (...cs) => { this.attrs.class = [...new Set([...this.classes(), ...cs])].join(' '); },
        remove: (...cs) => { this.attrs.class = this.classes().filter((c) => !cs.includes(c)).join(' '); },
        toggle: (c, force) => {
          const on = force === undefined ? !this.classList.contains(c) : Boolean(force);
          this.classList[on ? 'add' : 'remove'](c);
          return on;
        },
      };
    }
    classes() { return (this.attrs.class || '').split(/\s+/).filter(Boolean); }
    get ownerDocument() { return doc; }
    get children() { return this.nodes.filter((n) => n instanceof El); }
    get parentElement() { return this.parentNode; }
    get isConnected() { for (let c = this; c; c = c.parentNode) if (c === doc.body) return true; return false; }
    get hidden() { return 'hidden' in this.attrs; }
    set hidden(v) { if (v) this.attrs.hidden = ''; else delete this.attrs.hidden; }
    get disabled() { return 'disabled' in this.attrs; }
    set disabled(v) { if (v) this.attrs.disabled = ''; else delete this.attrs.disabled; }
    get id() { return this.attrs.id || ''; }
    set id(v) { this.attrs.id = String(v); }
    get className() { return this.attrs.class || ''; }
    set className(v) { this.attrs.class = String(v); }
    getAttribute(n) { return Object.prototype.hasOwnProperty.call(this.attrs, n) ? this.attrs[n] : null; }
    setAttribute(n, v) { this.attrs[n] = String(v); }
    hasAttribute(n) { return this.getAttribute(n) !== null; }
    removeAttribute(n) { delete this.attrs[n]; }
    detach(node) { if (node.parentNode && node.parentNode.nodes) node.parentNode.nodes = node.parentNode.nodes.filter((n) => n !== node); }
    insertBefore(node, ref) {
      this.detach(node);
      node.parentNode = this;
      const at = this.nodes.indexOf(ref);
      this.nodes.splice(at < 0 ? this.nodes.length : at, 0, node);
      return node;
    }
    appendChild(node) { return this.insertBefore(node, null); }
    append(...nodes) { for (const n of nodes) if (typeof n === 'string') this.nodes.push({ text: n }); else this.appendChild(n); }
    removeChild(node) { this.detach(node); node.parentNode = null; return node; }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    replaceChildren(...nodes) {
      for (const n of this.nodes) n.parentNode = null;
      this.nodes = [];
      this.append(...nodes);
    }
    get textContent() { return this.nodes.map((n) => (n instanceof El ? n.textContent : (n.text ?? n.textContent ?? ''))).join(''); }
    set textContent(v) { this.replaceChildren(); const s = String(v ?? ''); if (s) this.nodes.push({ text: s }); }
    set innerHTML(html) {
      this.replaceChildren();
      const stack = [this];
      const re = /<(\/)?([a-zA-Z][\w-]*)([^>]*)>|([^<]+)/g;
      let m;
      while ((m = re.exec(String(html || '')))) {
        const top = stack[stack.length - 1];
        if (m[4] !== undefined) { top.nodes.push({ text: decode(m[4]) }); continue; }
        if (m[1]) { if (stack.length > 1 && top.tagName === m[2].toUpperCase()) stack.pop(); continue; }
        const attrs = {};
        const attrRe = /([\w-]+)(?:="([^"]*)")?/g;
        let a;
        while ((a = attrRe.exec(m[3]))) attrs[a[1]] = a[2] !== undefined ? decode(a[2]) : '';
        const el = top.appendChild(new El(m[2], attrs));
        if (!/\/\s*$/.test(m[3]) && m[2].toLowerCase() !== 'input') stack.push(el);
      }
    }
    matches(selector) {
      return selector.split(',').some((chain) => {
        const parts = chain.trim().split(/\s+(?![^[]*\])/);
        if (!matchesOne(this, parts.pop())) return false;
        for (let c = this.parentNode; c && parts.length; c = c.parentNode) if (matchesOne(c, parts[parts.length - 1])) parts.pop();
        return parts.length === 0;
      });
    }
    closest(selector) { for (let c = this; c; c = c.parentNode) if (c.matches(selector)) return c; return null; }
    contains(node) { for (let c = node; c; c = c.parentNode) if (c === this) return true; return false; }
    querySelectorAll(selector) {
      const out = [];
      const walk = (el) => el.children.forEach((c) => { if (c.matches(selector)) out.push(c); walk(c); });
      walk(this);
      return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
    removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn); }
    focus() { doc.activeElement = this; }
    blur() {}
    scrollIntoView() {}
  }

  const body = new El('body');
  doc = {
    body,
    documentElement: new El('html', { lang: 'en' }),
    activeElement: body,
    hidden: false,
    createElement: (tag) => new El(tag),
    createElementNS: (_ns, tag) => new El(tag),
    getElementById: (id) => body.querySelector(`#${id}`),
    querySelectorAll: (s) => body.querySelectorAll(s),
    querySelector: (s) => body.querySelector(s),
    addEventListener() {},
    removeEventListener() {},
  };
  const container = body.appendChild(new El('div', { id: 'shell-root' }));
  const win = { location: { href: 'http://localhost/index.html', search: '' }, history: { replaceState() {} } };
  const store = new Map();
  const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
  const click = (target) => {
    const ev = { type: 'click', target, preventDefault() {}, stopPropagation() {} };
    for (let c = target; c; c = c.parentNode) for (const fn of c.listeners.click || []) fn(ev);
  };
  return { doc, win, container, storage, click };
}

/* ---------- the real app.js with the real page modules ---------- */

// Date and timers of the renderer follow one clock that only the test moves.
function installClock(win) {
  let now = Date.parse('2026-01-01T12:00:00Z');
  let id = 0;
  const timers = new Map();
  win.Date = class extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  };
  win.setTimeout = (fn, ms = 0, ...args) => { timers.set(++id, { at: now + ms, every: 0, fn: () => fn(...args) }); return id; };
  win.setInterval = (fn, ms = 1, ...args) => {
    timers.set(++id, { at: now + ms, every: Math.max(1, ms), fn: () => fn(...args) });
    return id;
  };
  win.clearTimeout = (t) => { timers.delete(t); };
  win.clearInterval = win.clearTimeout;
  win.performance = { now: () => now };
  return (ms) => {
    const end = now + ms;
    for (;;) {
      let next = null;
      for (const [key, timer] of timers) if (timer.at <= end && (!next || timer.at < next[1].at)) next = [key, timer];
      if (!next) break;
      const [key, timer] = next;
      now = timer.at;
      if (timer.every) timer.at += timer.every;
      else timers.delete(key);
      timer.fn();
    }
    now = end;
  };
}

const settle = async () => {
  for (let i = 0; i < 4; i += 1) await new Promise((r) => setImmediate(r));
};

const HTML = fs.readFileSync(path.join(RENDERER, 'index.html'), 'utf8');
const ALL_SCRIPTS = [...HTML.matchAll(/<script\s+src="([^"]+)"/g)].map((m) => m[1]);
// tauri-bridge.js builds window.rog for one shell; the test brings its own.
const BOOT_SCRIPTS = ALL_SCRIPTS.slice(0, ALL_SCRIPTS.indexOf('app.js') + 1).filter((s) => s !== 'tauri-bridge.js');

async function bootApp({ search = '', replies = REPLIES } = {}) {
  const calls = Object.fromEntries(PAGE_CALLS.map((name) => [name, 0]));
  const pageRog = Object.fromEntries(PAGE_CALLS.map((name) => [name, () => {
    calls[name] += 1;
    return Promise.resolve(replies[name]);
  }]));
  const env = createEnv({
    rogDefault: { ok: true },
    rog: {
      ...pageRog,
      getSettings: () => Promise.resolve({ appearance: { theme: 'neon', mode: 'dark' } }),
      appInfo: () => Promise.resolve({ appVersion: '1.0.0', coreVersion: '1.0.0', repo: '/tmp/rog' }),
      getAura: () => Promise.resolve({ available: false, profiles: [], modes: [] }),
      getFans: () => Promise.resolve({ available: false, fans: [] }),
      getAlerts: () => Promise.resolve({}),
    },
  });
  const win = env.window;
  Object.assign(win, {
    scrollX: 0,
    scrollY: 0,
    fetch: () => Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) }),
    structuredClone: (x) => JSON.parse(JSON.stringify(x)),
    AbortController: class { constructor() { this.signal = {}; } abort() {} },
    URLSearchParams,
    CSS: { escape: String },
    open: () => {},
    console: { ...console, error() {}, warn() {}, log() {} },
  });
  env.document.hidden = false;
  env.document.querySelectorAll = () => [];
  const advance = installClock(win);

  const dom = createDom();
  win.location.search = search;
  dom.win.location.search = search;
  // Page sections live in the shell, which is drawn into the parsing DOM.
  const stubById = env.document.getElementById.bind(env.document);
  env.document.getElementById = (id) => (IDS.some((p) => id === `page-${p}`) ? dom.doc.getElementById(id) : stubById(id));

  env.load(...BOOT_SCRIPTS.slice(0, -1));
  let shell = null;
  let shellOptions = null;
  const shellApi = win.RogV25Shell;
  win.RogV25Shell = {
    ...shellApi,
    createShell(opts) {
      shellOptions = opts;
      shell = shellApi.createShell({
        ...opts, document: dom.doc, window: dom.win, container: dom.container, storage: dom.storage,
      });
      return shell;
    },
  };
  for (const id of IDS) {
    const key = `RogV25Page${NAMES[id]}`;
    const api = win[key];
    if (!api) continue; // the script is not loaded: the tests say so
    const factory = `create${NAMES[id]}Page`;
    win[key] = { ...api, [factory]: (opts) => api[factory]({ ...opts, document: dom.doc }) };
  }
  env.load('app.js');
  await settle();
  win.i18n.set('en');
  assert.ok(shell, 'app.js created the shell');

  const section = (id) => dom.doc.getElementById(`page-${id}`);
  const find = (id, selector) => section(id)?.querySelector(selector) || null;
  const text = (id, selector) => {
    const el = find(id, selector);
    return el ? el.textContent.trim() : null;
  };
  const sidebarItem = (id) => dom.doc.getElementById('v25-sidebar').querySelector(`[data-v25-page="${id}"]`);
  return {
    env,
    win,
    dom,
    calls,
    section,
    find,
    text,
    sidebarItem,
    t: (key) => win.t(key),
    shell: () => shell,
    menu: (action) => shellOptions.onMenuAction(action),
    async open(id) {
      const item = sidebarItem(id);
      assert.ok(item, `"${id}" is in the sidebar`);
      dom.click(item);
      await settle();
    },
    async tick(extra, ms = 1000) {
      advance(ms);
      env.pushStats(stats(extra));
      await settle();
    },
    async wait(ms) {
      advance(ms);
      await settle();
    },
  };
}

const clicksOn = (app, id) => {
  const seen = { n: 0 };
  app.env.el(id).addEventListener('click', () => { seen.n += 1; });
  return seen;
};

// What a page shows when it has its data.
function assertShowsData(app, id, what = '') {
  const note = `${id} ${what}`.trim();
  if (id === 'thermal') assert.match(app.text(id, '[data-v25-thermal-row="cpu"]') ?? '', /61 °C/, note);
  if (id === 'bat') assert.equal(app.text(id, '[data-v25-battery="charge"]'), '80 %', note);
  if (id === 'energy') assert.match(app.text(id, '[data-v25-energy="cpu-watts"]') ?? '', /31/, note);
  if (id === 'procs') assert.ok(app.find(id, '[data-pid="812"]'), `${note}: the process is listed`);
  if (id === 'svc') assert.ok(app.find(id, '[data-v25-svc-row="sshd.service"]'), `${note}: the service is listed`);
  if (id === 'info') assert.match(app.section(id)?.textContent ?? '', /Bazzite/, note);
}

/* ---------- tests ---------- */

test('index.html loads the pages and the process tree before app.js', () => {
  const at = (name) => ALL_SCRIPTS.indexOf(name);
  for (const file of ['procs-groups.js', ...IDS.map((id) => `v25-page-${FILES[id]}.js`)]) {
    assert.ok(at(file) >= 0 && at(file) < at('app.js'), `${file} is loaded before app.js`);
  }
  for (const id of IDS) assert.ok(at(`v25-page-${FILES[id]}.js`) > at('v25-graph.js'), `${id} loads after the graph`);
  assert.ok(at('v25-page-info.js') > at('sysinfo-view.js'), 'System Info loads after the view it reuses');
});

for (const id of IDS) {
  test(`${id}: the sidebar opens its own page, which reads and shows its data at once`, async () => {
    const app = await bootApp();
    const power = clicksOn(app, 'power-btn');
    const sysinfo = clicksOn(app, 'sysinfo-btn');
    await app.tick();
    await app.open(id);

    assert.equal(app.shell().activePage, id);
    assert.ok(app.section(id), `#page-${id} exists`);
    assert.equal(app.section(id).hidden, false, `#page-${id} is shown`);
    assert.equal(app.dom.doc.getElementById('legacy-workspace').hidden, true, 'the old layout is not shown');
    for (const other of ['sum', ...IDS.filter((x) => x !== id)]) {
      assert.ok(!app.section(other) || app.section(other).hidden, `#page-${other} is not shown`);
    }
    assert.equal(app.text(id, '.v25-page-title'), app.t(`v25.page.${id}`));
    assert.equal(power.n + sysinfo.n, 0, 'no dialog opens instead of the page');
    for (const call of FIRST_READ[id]) assert.equal(app.calls[call], 1, `${call} without waiting for a tick`);
    assertShowsData(app, id);
  });

  test(`${id}: started on its own address it shows its data`, async () => {
    const app = await bootApp({ search: `?page=${id}` });
    await app.tick();
    await app.wait(100);

    assert.equal(app.shell().activePage, id);
    assert.ok(app.section(id), `#page-${id} exists`);
    assert.equal(app.section(id).hidden, false);
    assertShowsData(app, id);
  });
}

// Guard: these already hold and must keep holding.
test('the Power Center stays in the menu, and Servers and Disk Usage are pages', async () => {
  const app = await bootApp();
  const power = clicksOn(app, 'power-btn');
  const servers = clicksOn(app, 'servers-btn');
  const disks = clicksOn(app, 'disk-usage-btn');
  await app.tick();
  app.menu('power');
  await app.open('srv');
  await app.open('map');
  assert.deepEqual([power.n, servers.n, disks.n], [1, 0, 0]);
  assert.equal(app.dom.doc.getElementById('page-map').hidden, false);
});

test('a page off screen makes no calls, before the first visit and after leaving', async () => {
  const app = await bootApp();
  for (let i = 0; i < 8; i += 1) await app.tick();
  assert.equal(JSON.stringify(app.calls), JSON.stringify(Object.fromEntries(PAGE_CALLS.map((n) => [n, 0]))), 'nothing was opened');

  for (const id of IDS) await app.open(id);
  await app.open('sum');
  const seen = JSON.stringify(app.calls);
  for (const call of PAGE_CALLS) assert.equal(app.calls[call], 1, `${call} ran for its visit`);
  for (let i = 0; i < 8; i += 1) await app.tick({}, 4000);
  assert.equal(JSON.stringify(app.calls), seen, 'nothing is read after leaving');
});

test('each tick reaches the open page', async () => {
  const app = await bootApp();
  await app.tick();

  await app.open('energy');
  await app.tick({ cpu_watts: 42 });
  assert.match(app.text('energy', '[data-v25-energy="cpu-watts"]') ?? '', /42/);

  await app.open('bat');
  await app.tick({ battery: { ...stats().battery, capacity: 73 } });
  assert.equal(app.text('bat', '[data-v25-battery="charge"]'), '73 %');

  await app.open('thermal');
  await app.tick({ cpu: { ...stats().cpu, package: 77 } });
  await app.tick({ cpu: { ...stats().cpu, package: 77 } });
  assert.match(app.text('thermal', '[data-v25-thermal-row="cpu"]') ?? '', /77 °C/);
  assert.equal(app.calls.getThermalGuardian, 1, 'the guardian is asked per visit, not per tick');

  await app.open('info');
  await app.tick({ version: '25.9.9' });
  assert.equal(app.text('info', '[data-v25-info-row="version"] [data-v25-info-value]'), '25.9.9');

  await app.open('procs');
  const before = app.calls.listAllProcs;
  await app.tick({}, 3500);
  assert.equal(app.calls.listAllProcs, before + 1, 'the open list is read again');

  await app.open('svc');
  await app.tick({}, 4000);
  await app.tick({}, 4000);
  assert.equal(app.calls.listServices, 1, 'services are read once, then only on demand');
  assert.equal(app.calls.getDrivers + app.calls.listDisplays, 2);
});

test('Thermal and Battery graphs keep one sample per tick while hidden; the Power graph follows open ticks', async () => {
  const app = await bootApp();
  for (let i = 0; i < 6; i += 1) {
    await app.tick({
      cpu: { ...stats().cpu, package: 50 + i },
      cpu_watts: 20 + i,
      battery: { ...stats().battery, capacity: 60 + i },
    });
  }
  // n samples draw a line of n - 1 segments
  const line = (id) => app.find(id, 'path.v25-graph-line')?.getAttribute('d') ?? '';
  const segments = (id) => (line(id).match(/L/g) || []).length;

  for (const id of ['thermal', 'bat']) {
    await app.open(id);
    assert.equal(segments(id), 5, `${id} drew the six readings`);
    const drawn = line(id);
    await app.open('sum');
    await app.open(id);
    app.win.i18n.set('es');
    app.win.i18n.set('en');
    assert.equal(line(id), drawn, `${id}: a visit or a language change adds no sample`);
  }
  // Power is only required to get ticks while it is on screen.
  await app.open('energy');
  const before = segments('energy');
  await app.tick({ cpu_watts: 30 });
  await app.tick({ cpu_watts: 33 });
  assert.ok(segments('energy') >= before + 1, 'the Power graph follows the ticks');
});

test('before the first snapshot the pages are loading, never "No data"', async () => {
  const app = await bootApp();
  for (const id of ['thermal', 'bat']) await app.open(id);
  await app.wait(30000);
  assert.equal(app.text('thermal', '[data-v25-thermal="notice"]'), '');
  assert.equal(app.text('bat', '[data-v25-battery="notice"]'), '');
});

test('stale readings leave no old value on the pages, and a new tick recovers', async () => {
  const app = await bootApp();
  await app.tick();
  await app.open('thermal');
  await app.wait(20000);

  assert.equal(app.text('thermal', '[data-v25-thermal="notice"]'), app.t('v25.thermal.no_data'));
  assert.doesNotMatch(app.text('thermal', '[data-v25-thermal-row="cpu"]') ?? '', /61/);
  assert.equal(app.text('bat', '[data-v25-battery="notice"]'), app.t('batpage.no_data'), 'a hidden page is told too');
  assert.equal(app.text('bat', '[data-v25-battery="charge"]'), '—');
  assert.equal(app.text('energy', '[data-v25-energy="cpu-watts"]'), '—');

  await app.open('bat');
  await app.wait(1000);
  assert.equal(app.text('bat', '[data-v25-battery="notice"]'), app.t('batpage.no_data'), 'opened while stale');
  assert.equal(app.text('bat', '[data-v25-battery="charge"]'), '—');

  await app.tick();
  assert.equal(app.text('thermal', '[data-v25-thermal="notice"]'), '');
  assert.equal(app.text('bat', '[data-v25-battery="notice"]'), '');
  assertShowsData(app, 'thermal', 'after recovery');
  assertShowsData(app, 'bat', 'after recovery');
  assertShowsData(app, 'energy', 'after recovery');
});

test('a language change reaches all six pages, hidden ones included, in eight languages', async () => {
  const app = await bootApp();
  await app.tick();
  for (const id of IDS) await app.open(id);
  await app.open('sum');

  const texts = [
    ['thermal', '.v25-page-title', 'v25.page.thermal'],
    ['thermal', '[data-v25-thermal="lbl-throttle"]', 'v25.thermal.now'],
    ['bat', '.v25-page-title', 'v25.page.bat'],
    ['bat', '[data-v25-battery="lbl-charge"]', 'batpage.charge'],
    ['energy', '.v25-page-title', 'v25.page.energy'],
    ['procs', '.v25-page-title', 'v25.page.procs'],
    ['procs', '[data-v25-procs="end"]', 'procspage.end'],
    ['svc', '.v25-page-title', 'v25.page.svc'],
    ['svc', '[data-v25-svc="refresh"]', 'svcpage.refresh'],
    ['info', '.v25-page-title', 'v25.page.info'],
    ['info', '[data-v25-info="head-software"]', 'info.software'],
  ];
  for (const lang of [...LANGS.slice(1), 'en']) {
    app.win.i18n.set(lang);
    for (const [id, selector, key] of texts) {
      assert.notEqual(app.t(key), key, `${key} has a text in ${lang}`);
      assert.equal(app.text(id, selector), app.t(key), `${id} ${key} in ${lang}`);
    }
  }
});

test('the Processes tree of the app follows the parent of each process', async () => {
  const app = await bootApp();
  await app.tick();
  await app.open('procs');
  const tree = app.find('procs', '[data-v25-procs-view="tree"]');
  assert.ok(tree, 'there is a Tree view');
  app.dom.click(tree);
  assert.equal(app.find('procs', '[data-pid="812"]')?.getAttribute('aria-level'), '2');
  assert.equal(app.find('procs', '[data-v25-procs="note"]').hidden, true, 'no flat list notice');
});

test('the Power item of the sidebar names the profile and never adds watts it did not read', async () => {
  const app = await bootApp();
  const part = (cls) => app.sidebarItem('energy').querySelector(cls)?.textContent.trim() ?? '';

  // the power profile of the system wins over the firmware one, as on the profile buttons
  await app.tick({ ppd_profile: 'performance', asus_profile: 'quiet' });
  assert.equal(part('.v25-it-sub').toLowerCase(), app.t('profile.performance').toLowerCase());
  assert.match(part('.v25-it-val'), /^43 W$/);

  await app.tick({ ppd_profile: null, asus_profile: 'quiet' });
  assert.equal(part('.v25-it-sub').toLowerCase(), app.t('profile.power_saver').toLowerCase());

  for (const extra of [{ cpu_watts: null }, { rapl_available: false }]) {
    await app.tick(extra);
    assert.ok(['', '—'].includes(part('.v25-it-val')), `no total with ${JSON.stringify(extra)}: "${part('.v25-it-val')}"`);
  }
});

test('leaving the app destroys the six pages, and later ticks start nothing', async () => {
  const app = await bootApp();
  await app.tick();
  for (const id of IDS) await app.open(id);
  await app.open('procs');
  for (const id of IDS) assert.ok((app.section(id)?.children.length ?? 0) > 0, `${id} is drawn before leaving`);

  app.win.dispatchEvent({ type: 'pagehide' });
  for (const id of IDS) assert.equal(app.section(id).children.length, 0, `${id} is destroyed`);

  const seen = JSON.stringify(app.calls);
  await app.tick({}, 5000);
  await app.tick({}, 30000);
  assert.equal(JSON.stringify(app.calls), seen);
  for (const id of IDS) assert.equal(app.section(id).children.length, 0, `${id} stays destroyed`);
});

/* ---------- demo data for the visual run ---------- */

function visualRun() {
  const script = path.join(__dirname, '..', '..', 'scripts', 'visual-regression.py');
  const code = 'import json,runpy,sys; m=runpy.run_path(sys.argv[1], run_name="visual"); '
    + 'sys.stdout.write(json.dumps([m["PRELOAD_STUB_JS"], list(m["IMPLEMENTED_PAGES"])]))';
  const run = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-I', '-c', code, script], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const [stub, pages] = JSON.parse(run.stdout);
  return { stub, pages };
}

// The replies the renderer of the visual run gets for the calls of the six pages.
async function stubReplies(stub) {
  const window = { addEventListener() {} };
  vm.runInNewContext(stub, { window, localStorage: { setItem() {} }, console: {} });
  const out = {};
  for (const name of PAGE_CALLS) out[name] = JSON.parse(JSON.stringify(await window.rog[name]()));
  return out;
}

test('the visual run captures the six pages', () => {
  const { pages } = visualRun();
  assert.deepEqual(IDS.filter((id) => !pages.includes(id)), []);
});

test('with the demo data every page of the six is full, with no error and no empty reading', async () => {
  const replies = await stubReplies(visualRun().stub);
  for (const id of IDS) {
    const app = await bootApp({ search: `?fixture=v25-demo&page=${id}`, replies });
    await app.wait(10000);
    assert.equal(app.shell().activePage, id);
    assert.ok(app.section(id), `#page-${id} exists`);
    assert.equal(app.section(id).hidden, false);

    const filled = (selector) => {
      const value = app.text(id, selector);
      assert.ok(value && value !== '—', `${id} ${selector} shows a value, got "${value}"`);
    };
    const quiet = (selector) => assert.equal(app.find(id, selector)?.hidden, true, `${id} shows no error`);
    if (id === 'thermal') {
      assert.equal(app.text(id, '[data-v25-thermal="notice"]'), '');
      for (const slot of ['throttle', 'throttle-count', 'guard-cpu', 'guard-gpu']) filled(`[data-v25-thermal="${slot}"]`);
      const extra = app.section(id).querySelectorAll('[data-v25-thermal-row]')
        .filter((row) => !['cpu', 'gpu', 'disk'].includes(row.getAttribute('data-v25-thermal-row')));
      assert.ok(extra.some((row) => /\d °C/.test(row.textContent)), 'the demo has other sensors with a reading');
    }
    if (id === 'bat') {
      assert.equal(app.text(id, '[data-v25-battery="notice"]'), '');
      for (const slot of ['charge', 'health', 'cycles', 'energy-now', 'energy-full', 'energy-design', 'voltage', 'limit']) filled(`[data-v25-battery="${slot}"]`);
    }
    if (id === 'energy') for (const slot of ['cpu-watts', 'gpu-watts', 'profile']) filled(`[data-v25-energy="${slot}"]`);
    if (id === 'procs') {
      quiet('[data-v25-procs="alert"]');
      assert.ok(app.section(id).querySelectorAll('[data-pid]').length > 0, 'the demo lists processes');
    }
    if (id === 'svc') {
      quiet('[data-v25-svc="alert"]');
      assert.ok(app.section(id).querySelectorAll('[data-v25-svc-row]').length > 0, 'the demo lists services');
    }
    if (id === 'info') {
      for (const button of app.section(id).querySelectorAll('[data-v25-info-retry]')) {
        assert.equal(button.parentNode.hidden, true, 'the demo reads drivers and displays');
      }
      for (const row of ['distro', 'kernel', 'driver', 'display']) filled(`[data-v25-info-row="${row}"] [data-v25-info-value]`);
    }
  }
});
