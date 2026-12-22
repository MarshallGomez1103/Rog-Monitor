'use strict';
// The fan bar is the fan's real range and the line is the limit: % = rpm / max, line = cap / max.
//
// Interface these tests rely on:
//  - Snapshot fans are what the backend sends: { label, rpm, percent, cap }. `percent` is relative
//    to the cap and `cap` is the limit in force (a gaming cap included), so the cap saved in the
//    fan config is not the line.
//  - The measured maximum is rog.getFanConfig(profile).max_rpm[cpu|gpu|mid]. app.js reads it and
//    puts it on each fan as `max_rpm`. It is not read again until a calibration or a profile
//    change, not even after a failed read. 'power-saver' is asked for as 'quiet'. There is no
//    profile to ask for before the first snapshot, and one read covers it.
//  - Summary row (.v25-sum-fan-row): the line is .v25-fanbar-limit; "limit 6000 of 7000 rpm" and
//    "maximum estimated" are visible text, not a title.
//  - Fan page: the line is [data-v25-fan="bar-limit"]; "Measure" is [data-v25-fan="calibrate-btn"].
//    A Summary row is itself a button, so Measure is only on the fan page.
//  - "No line" means no line element, or one that is hidden, display: none or classed `hidden`.
//  - Measure opens the app's confirmation dialog (#confirm-modal, as window.rogConfirm does) and
//    calls rog.fanBenchmark only after OK. The old fan dialog's #fan-benchmark stays a second way
//    to calibrate. A fan page with no window.rogConfirm at all (its own unit tests) runs unasked.
//  - While a measurement runs, neither way starts another one.
//  - An explicit curve_limit_percent still sets the line, measured or not.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createEnv } = require('./helpers/dom-shim.js');
const Shell = require('../renderer/v25-shell.js');

const LANGS = ['en', 'es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
const KEYS = ['cpu', 'gpu', 'mid'];
const MAX = { cpu: 7000, gpu: 6800, mid: 7500 };
const RPM = { cpu: 3600, gpu: 3400, mid: 4500 };
const MEASURED_PCT = [51, 50, 60];
// cap in force, and where the line goes for CPU, GPU and Mid
const TABLE = [
  { profile: 'performance', cap: 6000, limits: [86, 88, 80] },
  { profile: 'balanced', cap: 5500, limits: [79, 81, 73] },
  { profile: 'power-saver', cap: 4500, limits: [64, 66, 60] },
];

const TEMPS = [30, 40, 50, 60, 70, 80, 90, 100];
const PWMS = [20, 40, 60, 90, 130, 170, 210, 240];
const curve = () => ({ temps: TEMPS.slice(), pwms: PWMS.slice() });
const PROFILES = ['performance', 'balanced', 'quiet'];

// The backend's percent is rpm over the cap, or over a built-in guess when there is no cap.
const backendPct = (rpm, cap) => Math.min(100, Math.round((rpm * 100) / (cap || 8000)));
const fan = (key, cap, extra = {}) => {
  const rpm = extra.rpm ?? RPM[key];
  return { label: `${key}_fan`, rpm, percent: backendPct(rpm, cap), cap, ...extra };
};
const snapshot = (profile, cap, per = {}) => ({
  ppd_profile: profile,
  cpu: {}, gpu: {}, sys: {}, battery: null, events: [], procs: [], rapl_available: false,
  fans: KEYS.map((key) => fan(key, cap, per[key])),
});

async function flush() {
  for (let i = 0; i < 6; i += 1) await new Promise((resolve) => setImmediate(resolve));
}

/* ---------- fake window.rog: fan config and calibration, never the real files ---------- */

function fakeRog({ max = MAX, mode = 'ok' } = {}) {
  const rog = {
    max: { ...max },
    reads: [],
    benches: 0,
    pending: [],
    api: {
      getSettings: () => Promise.resolve({ appearance: { theme: 'neon', mode: 'dark' } }),
      appInfo: () => Promise.resolve({ appVersion: '1.0.0', coreVersion: '1.0.0', repo: '/tmp/rog' }),
      getAura: () => Promise.resolve({ available: false, profiles: [], modes: [] }),
      getFans: () => Promise.resolve({ available: false, fans: [] }),
      getAlerts: () => Promise.resolve({}),
      getFanConfig(profile) {
        rog.reads.push(profile);
        if (mode === 'hold') return new Promise(() => {});
        if (mode === 'fail') return Promise.reject(new Error('ipc down'));
        // As the main process: a name it has no curves for is an error.
        if (!PROFILES.includes(profile)) return Promise.resolve({ ok: false, err: `no curves for ${profile}` });
        return Promise.resolve(structuredClone({
          ok: true,
          profile,
          curves: { cpu: curve(), gpu: curve(), mid: curve() },
          cap: { cpu: 6600, gpu: 6600, mid: 6600 }, // not the cap in force
          max_rpm: rog.max,
          calibration: {},
        }));
      },
      setFanConfig: () => Promise.resolve({ ok: true }),
      // Held until finish(), which stores the new maxima as the main process does.
      fanBenchmark() {
        rog.benches += 1;
        return new Promise((resolve) => rog.pending.push(resolve));
      },
    },
    async finish(newMax = MAX) {
      rog.max = { ...newMax };
      const calibration = Object.fromEntries(Object.entries(newMax).map(([k, v]) => [k, [[60, Math.round(v / 3)], [255, v]]]));
      for (const resolve of rog.pending.splice(0)) resolve({ ok: true, max: { ...newMax }, calibration });
      await flush();
    },
  };
  return rog;
}

/* ---------- a small DOM that parses the markup the renderer writes ---------- */

const decode = (s) => String(s)
  .replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&');

function createDom() {
  let doc;
  const styleOf = (text) => Object.fromEntries(String(text).split(';').filter((d) => d.includes(':'))
    .map((d) => [d.slice(0, d.indexOf(':')).trim(), d.slice(d.indexOf(':') + 1).trim()]));
  class El {
    constructor(tag, attrs = {}) {
      this.tagName = String(tag).toUpperCase();
      this.attrs = { ...attrs };
      this.nodes = []; // elements and { text } entries, in order
      this.parentNode = null;
      this.listeners = {};
      this.style = styleOf(attrs.style || '');
      this.classList = {
        contains: (c) => this.classes().includes(c),
        add: (...cs) => { this.attrs.class = [...new Set([...this.classes(), ...cs])].join(' '); },
        remove: (...cs) => { this.attrs.class = this.classes().filter((c) => !cs.includes(c)).join(' '); },
        toggle: (c, force) => {
          const on = force === undefined ? !this.classes().includes(c) : Boolean(force);
          this.classList[on ? 'add' : 'remove'](c);
          return on;
        },
      };
    }
    classes() { return (this.attrs.class || '').split(/\s+/).filter(Boolean); }
    get ownerDocument() { return doc; }
    get children() { return this.nodes.filter((n) => n instanceof El); }
    get isConnected() { for (let c = this; c; c = c.parentNode) if (c === doc.body) return true; return false; }
    get hidden() { return 'hidden' in this.attrs; }
    set hidden(v) { if (v) this.attrs.hidden = ''; else delete this.attrs.hidden; }
    get disabled() { return 'disabled' in this.attrs; }
    set disabled(v) { if (v) this.attrs.disabled = ''; else delete this.attrs.disabled; }
    get value() { return this._value ?? this.attrs.value ?? ''; }
    set value(v) { this._value = String(v); }
    get id() { return this.attrs.id || ''; }
    get className() { return this.attrs.class || ''; }
    set className(v) { this.attrs.class = String(v); }
    getAttribute(n) { return Object.prototype.hasOwnProperty.call(this.attrs, n) ? this.attrs[n] : null; }
    setAttribute(n, v) { this.attrs[n] = String(v); if (n === 'style') this.style = styleOf(v); }
    removeAttribute(n) { delete this.attrs[n]; }
    detach(node) { if (node.parentNode) node.parentNode.nodes = node.parentNode.nodes.filter((n) => n !== node); }
    appendChild(node) { this.detach(node); node.parentNode = this; this.nodes.push(node); return node; }
    insertBefore(node, ref) {
      this.detach(node);
      node.parentNode = this;
      const at = this.nodes.indexOf(ref);
      this.nodes.splice(at < 0 ? this.nodes.length : at, 0, node);
      return node;
    }
    removeChild(node) { this.detach(node); node.parentNode = null; return node; }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    replaceChildren(...nodes) {
      for (const n of this.nodes) n.parentNode = null;
      this.nodes = [];
      for (const n of nodes) this.appendChild(n);
    }
    get textContent() { return this.nodes.map((n) => (n instanceof El ? n.textContent : n.text)).join(''); }
    set textContent(v) { this.replaceChildren(); const s = String(v ?? ''); if (s) this.nodes.push({ text: s, parentNode: this }); }
    set innerHTML(html) {
      this.replaceChildren();
      const stack = [this];
      const re = /<(\/)?([a-zA-Z][\w-]*)([^>]*)>|([^<]+)/g;
      let m;
      while ((m = re.exec(String(html || '')))) {
        const top = stack[stack.length - 1];
        if (m[4] !== undefined) { top.nodes.push({ text: decode(m[4]), parentNode: top }); continue; }
        if (m[1]) { if (stack.length > 1 && top.tagName === m[2].toUpperCase()) stack.pop(); continue; }
        const attrs = {};
        const attrRe = /([\w-]+)(?:="([^"]*)")?/g;
        let a;
        while ((a = attrRe.exec(m[3]))) attrs[a[1]] = a[2] !== undefined ? decode(a[2]) : '';
        const el = top.appendChild(new El(m[2], attrs));
        if (!/\/\s*$/.test(m[3]) && el.tagName !== 'INPUT') stack.push(el);
      }
    }
    matches(selector) {
      return selector.split(',').map((s) => s.trim()).some((part) => {
        const tag = /^[a-zA-Z][\w-]*/.exec(part);
        if (tag && this.tagName !== tag[0].toUpperCase()) return false;
        const rest = part.slice(tag ? tag[0].length : 0);
        const attrs = [...rest.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)];
        const bare = rest.replace(/\[[^\]]*\]/g, '');
        return [...bare.matchAll(/#([\w-]+)/g)].every((x) => this.attrs.id === x[1])
          && [...bare.matchAll(/\.([\w-]+)/g)].every((x) => this.classList.contains(x[1]))
          && attrs.every((x) => this.getAttribute(x[1]) !== null && (x[2] === undefined || this.getAttribute(x[1]) === x[2]));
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
    emit(type) {
      const ev = { type, target: this, preventDefault() {}, stopPropagation() {} };
      for (let c = this; c; c = c.parentNode) for (const fn of (c.listeners[type] || []).slice()) fn(ev);
    }
    focus() { doc.activeElement = this; }
  }

  const body = new El('body');
  doc = {
    body,
    documentElement: new El('html', { lang: 'en' }),
    activeElement: body,
    createElement: (tag) => new El(tag),
    createElementNS: (_ns, tag) => new El(tag),
    getElementById: (id) => body.querySelector(`#${id}`),
    querySelectorAll: (s) => body.querySelectorAll(s),
    querySelector: (s) => body.querySelector(s),
    addEventListener() {},
    removeEventListener() {},
  };
  const shellRoot = body.appendChild(new El('div', { id: 'shell-root' }));
  const summary = body.appendChild(new El('section'));
  const win = { location: { href: 'http://localhost/index.html', search: '' }, history: { replaceState() {} } };
  const store = new Map();
  const storage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
  return { doc, win, shellRoot, summary, storage };
}

const shown = (el) => !el.hidden && el.style.display !== 'none' && !el.classList.contains('hidden');
const visibleText = (el) => (shown(el)
  ? el.nodes.map((n) => (n.nodes ? visibleText(n) : n.text)).join('')
  : '');
const leafTexts = (el) => (shown(el)
  ? el.nodes.flatMap((n) => (n.nodes ? leafTexts(n) : [n.text.trim()])).filter(Boolean)
  : []);
// Where the line is drawn, in %, or null when there is none.
const lineAt = (el) => (el && shown(el) ? Math.round(parseFloat(el.style.left)) : null);
const widthOf = (el) => Math.round(parseFloat(el.style.width));
const LIMIT_TEXT = /\d{4} of \d{4}/;
const ESTIMATED = /maximum estimated/i;

/* ---------- the real app.js with the real shell, Summary and fan pages ---------- */

async function bootApp({ rog = fakeRog(), fanPages = true, localStorage } = {}) {
  const env = createEnv({ rogDefault: { ok: true }, rog: rog.api, localStorage });
  const win = env.window;
  Object.assign(win, {
    scrollX: 0,
    scrollY: 0,
    fetch: () => Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) }),
    structuredClone: (x) => JSON.parse(JSON.stringify(x)),
    AbortController: class { constructor() { this.signal = {}; } abort() {} },
    URLSearchParams,
    CSS: { escape: String },
    console: { ...console, error() {}, warn() {}, log() {} },
  });
  env.document.hidden = false;
  env.document.querySelectorAll = () => [];

  const dom = createDom();
  env.load(
    'i18n.js', 'v25-i18n.js', 'ui-utils.js', 'modal-focus.js', 'cpu-info.js', 'gpu-info.js',
    'drivers-info.js', 'capability-reasons.js', 'process-action-view.js', 'battery.js',
    'sysinfo-view.js', 'disk-depth.js', 'disks.js', 'disk-usage.js', 'procs-table.js',
    'paged-list.js', 'widget-status-view.js', 'chart-editor-model.js', 'charts-catalog.js',
    'fan-curve-model.js', 'aura-zones-model.js', 'overlay-metrics.js', 'overlay-view.js',
    'overlay-prefs.js', 'v25-graph.js', 'v25-shell.js', 'v25-summary.js',
  );
  if (fanPages) env.load('v25-page-fans.js');

  // The app's own modules, drawing into the parsing DOM.
  const shellApi = win.RogV25Shell;
  win.RogV25Shell = {
    ...shellApi,
    createShell: (opts) => shellApi.createShell({
      ...opts, document: dom.doc, window: dom.win, container: dom.shellRoot, storage: dom.storage,
    }),
  };
  const summaryApi = win.RogV25Summary;
  win.RogV25Summary = {
    ...summaryApi,
    createSummary: (opts) => summaryApi.createSummary({ ...opts, document: dom.doc, container: dom.summary }),
  };
  const hosts = [];
  if (fanPages) {
    const fansApi = win.RogV25PageFans;
    win.RogV25PageFans = {
      ...fansApi,
      createFanPage: (opts) => {
        hosts[opts.index] = opts.container;
        return fansApi.createFanPage({ ...opts, document: dom.doc });
      },
    };
  }
  env.load('v25-credits.js', 'app.js');
  await flush();
  win.i18n.set('en');
  env.el('confirm-modal').classList.add('hidden'); // as in index.html

  const app = {
    env,
    rog,
    async tick(snap) {
      env.pushStats(snap);
      await flush();
    },
    // The maximum is read without blocking a tick, so it shows from the next one at the latest.
    async settle(...args) {
      await app.tick(snapshot(...args));
      await app.tick(snapshot(...args));
    },
    row(i) {
      const row = dom.summary.querySelectorAll('.v25-sum-fan-row')[i];
      assert.ok(row, `Summary has a row for fan ${i + 1}`);
      return {
        line: () => lineAt(row.querySelector('.v25-fanbar-limit')),
        fill: () => widthOf(row.querySelector('.v25-fanbar-fill')),
        pct: () => row.querySelector('.v25-sum-fan-pct').textContent,
        text: () => visibleText(row),
        leaves: () => leafTexts(row),
      };
    },
    side(i) {
      const item = dom.doc.getElementById('v25-sidebar').querySelector(`[data-v25-page="fan${i + 1}"]`);
      assert.ok(item, `the sidebar has fan ${i + 1}`);
      return item.textContent;
    },
    page(i) {
      const el = (name) => hosts[i].querySelector(`[data-v25-fan="${name}"]`);
      return {
        line: () => lineAt(el('bar-limit')),
        fill: () => widthOf(el('bar-fill')),
        pct: () => el('hero-pct').textContent,
        max: () => el('spec-max_rpm').textContent,
        limit: () => el('spec-limit').textContent,
        // The page itself is hidden while another one is on screen; only what hides inside it counts.
        text: () => hosts[i].children.map(visibleText).join(''),
        measure: () => el('calibrate-btn'),
        async press() {
          const button = el('calibrate-btn');
          if (!button.disabled) button.emit('click');
          await flush();
        },
        input: (n) => hosts[i].querySelector(`[data-v25-fan-pct="${n}"]`),
      };
    },
    asking: () => !env.el('confirm-modal').classList.contains('hidden'),
    question: () => env.el('confirm-message').textContent,
    async answer(ok) {
      env.el(ok ? 'confirm-ok' : 'confirm-cancel').click();
      await flush();
    },
  };
  return app;
}

// Summary, sidebar and fan page of one fan must agree.
function assertFan(app, i, { pct, line }, note) {
  const at = `${note}: ${KEYS[i]}`;
  const row = app.row(i);
  const page = app.page(i);
  assert.deepEqual([row.pct(), row.fill(), row.line()], [`${pct} %`, pct, line], `${at} on Summary (%, bar, line)`);
  assert.ok(app.side(i).includes(`${pct} %`), `${at} in the sidebar reads ${pct} %: ${app.side(i)}`);
  assert.deepEqual([page.pct(), page.fill(), page.line()], [`${pct} %`, pct, line], `${at} on the fan page (%, bar, line)`);
  if (line !== null) assert.ok(page.limit().includes(`${line} %`), `${at}: the page's limit figure matches its line: ${page.limit()}`);
}

/* ---------- measured maximum ---------- */

test('the bar is rpm over the measured maximum and the line is the cap in force, for every profile', async () => {
  const app = await bootApp();
  for (const { profile, cap, limits } of TABLE) {
    await app.settle(profile, cap);
    for (let i = 0; i < KEYS.length; i += 1) {
      assertFan(app, i, { pct: MEASURED_PCT[i], line: limits[i] }, profile);
      const wanted = `limit ${cap} of ${MAX[KEYS[i]]} rpm`;
      assert.ok(app.row(i).text().includes(wanted), `${profile}: Summary row says "${wanted}": ${app.row(i).text()}`);
      assert.ok(app.page(i).max().includes(String(MAX[KEYS[i]])), `${profile}: fan page shows the measured maximum`);
      assert.ok(!ESTIMATED.test(app.row(i).text() + app.page(i).text()), `${profile}: a measured maximum is not estimated`);
    }
  }
});

test('a speed or a cap above the measured maximum stays at 100 %', async () => {
  const app = await bootApp();
  await app.settle('performance', 7600, { cpu: { rpm: 7400 } });
  assertFan(app, 0, { pct: 100, line: 100 }, 'above the maximum');
});

test('without a cap there is no line and no limit text, and the bar is still rpm over maximum', async () => {
  for (const cap of [null, undefined]) {
    const app = await bootApp();
    await app.settle('performance', cap);
    for (let i = 0; i < KEYS.length; i += 1) {
      assertFan(app, i, { pct: MEASURED_PCT[i], line: null }, `cap ${cap}`);
      assert.ok(!LIMIT_TEXT.test(app.row(i).text()), `cap ${cap}: no limit text: ${app.row(i).text()}`);
    }
  }
});

test('a measured maximum beats an old one kept in local storage', async () => {
  const old = { points: [[60, 3000], [255, 9000]], maxRpm: 9000, minRpm: 3000, calibrated: true };
  const app = await bootApp({ localStorage: { v25FanCalibration: JSON.stringify({ cpu: old }) } });
  await app.settle('performance', 6000);
  assertFan(app, 0, { pct: 51, line: 86 }, 'old stored value');
  assert.ok(app.row(0).text().includes('limit 6000 of 7000 rpm'), app.row(0).text());
  assert.ok(app.page(0).max().includes('7000'), app.page(0).max());
});

test('the small sidebar graphs use the measured maximum too', () => {
  const values = Shell.extractThumbValues({ fans: [{ ...fan('cpu', 6000), max_rpm: 7000 }] });
  assert.equal(Math.round(values.fan1), 51);
});

// Guard: already true and must stay true.
test('an explicit curve limit still sets the line, and the curve editor stays in motor %', async () => {
  const app = await bootApp();
  await app.settle('performance', 6000, { cpu: { curve_limit_percent: 92 } });
  assert.equal(app.row(0).line(), 92);
  assert.equal(app.page(0).line(), 92);
  assert.equal(app.page(0).input(0).getAttribute('max'), '100');
  assert.ok(app.page(0).text().includes('100%'), 'the graph axis ends at 100%');
  assert.ok(app.page(0).text().includes('Fan curve'));
});

/* ---------- unmeasured maximum ---------- */

test('a fan never measured keeps the backend percent, says so, offers Measure and draws no line', async () => {
  const app = await bootApp({ rog: fakeRog({ max: { cpu: 7000 } }) });
  await app.settle('performance', 6000);

  assertFan(app, 0, { pct: 51, line: 86 }, 'the measured sibling');
  for (const [i, pct] of [[1, 57], [2, 75]]) {
    assertFan(app, i, { pct, line: null }, 'never measured');
    assert.match(app.row(i).text(), ESTIMATED, 'Summary row');
    assert.match(app.page(i).text(), ESTIMATED, 'fan page');
    assert.ok(!LIMIT_TEXT.test(app.row(i).text()), app.row(i).text());
    const button = app.page(i).measure();
    assert.ok(button && shown(button) && !button.disabled, 'Measure can be pressed');
    assert.equal(button.textContent.trim(), 'Measure');
  }
});

test('an open app follows the maximum appearing and the cap going and coming back', async () => {
  const app = await bootApp({ rog: fakeRog({ max: {} }) });
  await app.settle('performance', 6000);
  assert.equal(app.row(0).line(), null);
  assert.match(app.row(0).text(), ESTIMATED);

  app.rog.max = { ...MAX }; // measured elsewhere; a profile change reads it
  await app.settle('balanced', 5500);
  assertFan(app, 0, { pct: 51, line: 79 }, 'measured');
  assert.ok(app.row(0).text().includes('limit 5500 of 7000 rpm'), app.row(0).text());
  assert.ok(!ESTIMATED.test(app.row(0).text()), app.row(0).text());

  await app.settle('balanced', null);
  assertFan(app, 0, { pct: 51, line: null }, 'cap removed');
  assert.ok(!LIMIT_TEXT.test(app.row(0).text()), app.row(0).text());

  await app.settle('balanced', 5500);
  assertFan(app, 0, { pct: 51, line: 79 }, 'cap back');
});

/* ---------- when the fan config is read ---------- */

test('the maximum is read once across 100 ticks and again only on a profile change', async () => {
  const app = await bootApp({ fanPages: false });
  for (let i = 0; i < 100; i += 1) await app.tick(snapshot('performance', 6000));
  assert.equal(app.rog.reads.length, 1, 'one read for 100 ticks');
  assert.equal(app.row(0).line(), 86);

  for (let i = 0; i < 100; i += 1) await app.tick(snapshot('power-saver', 4500));
  assert.equal(app.rog.reads.length, 2, 'one more read for the new profile');
  assert.equal(app.rog.reads[1], 'quiet');
  assert.equal(app.row(0).line(), 64);
});

test('a slow or failing read neither stalls the ticks nor is repeated on each one', async () => {
  for (const mode of ['hold', 'fail']) {
    const app = await bootApp({ rog: fakeRog({ mode }), fanPages: false });
    for (let i = 0; i < 100; i += 1) await app.tick(snapshot('performance', 6000, { cpu: { rpm: 3000 + i } }));
    assert.equal(app.rog.reads.length, 1, `${mode}: one read`);
    assert.ok(app.row(0).text().includes('3099'), `${mode}: the row keeps up with the ticks`);
    assert.equal(app.row(0).line(), null, `${mode}: no line without a maximum`);
  }
});

// Guard: already true and must stay true.
test('a fan page open or not, ticks do not read the fan config', async () => {
  const app = await bootApp();
  await app.settle('performance', 6000);
  const reads = app.rog.reads.length;
  for (let i = 0; i < 100; i += 1) await app.tick(snapshot('performance', 6000));
  assert.equal(app.rog.reads.length, reads);
});

/* ---------- Measure ---------- */

test('Measure asks first, saying how long and how loud, and runs only after OK', async () => {
  const app = await bootApp({ rog: fakeRog({ max: {} }) });
  await app.settle('performance', 6000);

  await app.page(0).press();
  assert.equal(app.rog.benches, 0, 'nothing runs before the answer');
  assert.ok(app.asking(), 'the confirmation dialog is open');
  assert.match(app.question(), /1\D{0,5}3\s*min/i);
  assert.match(app.question(), /loud/i);

  await app.answer(false);
  assert.equal(app.rog.benches, 0, 'Cancel runs nothing');

  await app.page(0).press();
  assert.ok(app.asking(), 'it asks again after a Cancel');
  await app.answer(true);
  assert.equal(app.rog.benches, 1);
});

test('a measurement is never started twice, from the same page or another', async () => {
  const app = await bootApp({ rog: fakeRog({ max: {} }) });
  await app.settle('performance', 6000);

  await app.page(0).press();
  await app.page(0).press();
  await app.answer(true);
  assert.equal(app.rog.benches, 1, 'two presses, one measurement');

  await app.tick(snapshot('performance', 6000));
  for (const i of [0, 1]) {
    await app.page(i).press();
    if (app.asking()) await app.answer(true);
    assert.equal(app.rog.benches, 1, `refused from fan page ${i + 1} while one runs`);
  }
});

test('the old fan dialog and the fan pages never measure at the same time', async () => {
  const oldDialog = async (app) => {
    app.env.el('fans-block').click();
    await flush();
    app.env.el('fan-benchmark').click();
    await flush();
    if (app.asking()) await app.answer(true);
  };
  const fanPage = async (app) => {
    await app.page(0).press();
    if (app.asking()) await app.answer(true);
  };
  for (const [name, first, second] of [['old dialog first', oldDialog, fanPage], ['fan page first', fanPage, oldDialog]]) {
    const app = await bootApp({ rog: fakeRog({ max: {} }) });
    await app.settle('performance', 6000);
    await first(app);
    assert.equal(app.rog.benches, 1, `${name}: it starts`);
    await app.tick(snapshot('performance', 6000));
    await second(app);
    assert.equal(app.rog.benches, 1, `${name}: the other way is refused while it runs`);
  }
});

/* ---------- after a calibration ---------- */

test('after Measure the new maximum shows everywhere and an unsaved edit stays', async () => {
  const app = await bootApp({ rog: fakeRog({ max: {} }) });
  await app.settle('performance', 6000);
  const input = app.page(0).input(1);
  input.value = '44';
  input.emit('change');

  await app.page(0).press();
  await app.answer(true);
  await app.rog.finish();
  await app.settle('performance', 6000);

  for (let i = 0; i < KEYS.length; i += 1) {
    assertFan(app, i, { pct: MEASURED_PCT[i], line: TABLE[0].limits[i] }, 'after Measure');
    assert.ok(app.page(i).max().includes(String(MAX[KEYS[i]])), `${KEYS[i]}: ${app.page(i).max()}`);
    assert.ok(!ESTIMATED.test(app.row(i).text() + app.page(i).text()), `${KEYS[i]} is no longer estimated`);
  }
  assert.ok(app.row(0).text().includes('limit 6000 of 7000 rpm'), app.row(0).text());
  assert.equal(app.page(0).input(1).value, '44', 'the edit is still there');
});

test('after calibrating from the old fan dialog the new maximum replaces the earlier one', async () => {
  const app = await bootApp({ rog: fakeRog({ max: { cpu: 6500, gpu: 6500, mid: 6500 } }) });
  await app.settle('performance', 6000);
  app.env.el('fans-block').click();
  await flush();
  app.env.el('fan-benchmark').click();
  await flush();
  await app.answer(true);
  assert.equal(app.rog.benches, 1);
  await app.rog.finish();
  await app.settle('performance', 6000);

  for (let i = 0; i < KEYS.length; i += 1) {
    assertFan(app, i, { pct: MEASURED_PCT[i], line: TABLE[0].limits[i] }, 'after the old dialog');
    assert.ok(app.page(i).max().includes(String(MAX[KEYS[i]])), `${KEYS[i]}: ${app.page(i).max()}`);
  }
});

/* ---------- languages ---------- */

test('the limit text, the estimate, Measure and its question are in all eight languages', async () => {
  const app = await bootApp({ rog: fakeRog({ max: { cpu: 7000 } }) });
  await app.settle('performance', 6000);
  const texts = {};
  for (const lang of LANGS) {
    app.env.window.i18n.set(lang);
    await app.settle('performance', 6000);
    const limit = app.row(0).leaves().filter((s) => s.includes('6000') && s.includes('7000'));
    const estimate = app.row(1).leaves().filter((s) => !/\d/.test(s) && s !== 'GPU' && s !== '—');
    const measure = app.page(1).measure().textContent.trim();
    await app.page(1).press();
    const question = app.question();
    await app.answer(false);
    texts[lang] = { limit: limit.join(' '), estimate: estimate.join(' '), measure, question };
    for (const [name, text] of Object.entries(texts[lang])) {
      assert.ok(text, `${lang}: ${name} is shown`);
      assert.ok(!/\{\w+\}|^[a-z]+(\.\w+)+$/.test(text), `${lang}: ${name} is filled in: ${text}`);
      if (lang !== 'en') assert.notEqual(text, texts.en[name], `${lang}: ${name} is translated`);
    }
    assert.match(question, /1[\s\S]*3/, `${lang}: says how long`);
  }
});

/* ---------- styles ---------- */

test('a disabled button looks disabled', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'styles', 'adw.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '');
  const forDisabledButtons = (selector) => /^(button)?(\.v25-btn)?(:disabled|\[disabled\])$/
    .test(selector.trim().split(/[\s>]+/).pop());
  const found = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].some(([, selectors, body]) => (
    selectors.split(',').some(forDisabledButtons) && /(^|;)\s*(opacity|color|background(-color)?|filter)\s*:/.test(body)
  ));
  assert.ok(found, 'adw.css changes the look of a disabled .v25-btn');
});
