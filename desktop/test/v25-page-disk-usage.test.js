'use strict';
// The Disk usage page: the folder map drawn inside #page-map; leaving it cancels a scan.
//
// Smallest interface these tests rely on:
//  - index.html loads every script before app.js, and app.js creates the page as it does today.
//  - The bridge is the one of today: diskUsagePickFolder, diskUsageStart, diskUsageCancel,
//    diskUsageTrash, diskUsageReveal, onDiskUsageProgress, onDiskUsageDone.
//  - Everything of the map is inside #page-map. Existing hooks stay: #du-pick, #du-cancel,
//    .du-pick (a row of the largest files), .du-trash, .du-confirm, #du-confirm-no, #du-confirm-yes.
//  - A scan that fails, or a start that rejects or answers "busy", offers a button named
//    "Try again" (English) that starts the same folder again.
//  - #disk-usage-open, clicked, ends on the page.
//  - The test document is one small DOM: `document` and container.ownerDocument are the same;
//    selectors are tag, #id, .class, [attr], [attr="v"], :not([attr]) and descendants; no ">".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { createEnv, RENDERER } = require('./helpers/dom-shim.js');

/* ---------- one parsing DOM, used as the renderer's own document ---------- */

const decode = (s) => String(s)
  .replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&');

// One compound selector: tag, #id, .class, [attr], [attr="value"] and :not([attr]).
function matchesOne(el, part) {
  const nots = [...part.matchAll(/:not\(\[([\w-]+)\]\)/g)].map((x) => x[1]);
  const own = part.replace(/:not\(\[[\w-]+\]\)/g, '');
  if (/:/.test(own.replace(/\[[^\]]*\]/g, ''))) return false;
  const tag = /^[a-zA-Z][\w-]*/.exec(own);
  if (tag && el.tagName !== tag[0].toUpperCase()) return false;
  const rest = own.slice(tag ? tag[0].length : 0);
  const attrs = [...rest.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)];
  const bare = rest.replace(/\[[^\]]*\]/g, '');
  return nots.every((a) => el.getAttribute(a) === null)
    && [...bare.matchAll(/#([\w-]+)/g)].every((x) => el.attrs.id === x[1])
    && [...bare.matchAll(/\.([\w-]+)/g)].every((x) => el.classes().includes(x[1]))
    && attrs.every((x) => el.getAttribute(x[1]) !== null && (x[2] === undefined || el.getAttribute(x[1]) === x[2]));
}

const kebab = (k) => String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

function createDom(env) {
  const doc = env.document;
  let active = null;
  // Bubbles from the target to the body, then to the listeners of the document and the window.
  const dispatch = (target, type, extra = {}) => {
    let stopped = false;
    const ev = {
      type, target, defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { stopped = true; },
      ...extra,
    };
    for (let c = target; c && !stopped; c = c.parentNode) {
      for (const fn of [...(c.listeners[type] || [])]) { ev.currentTarget = c; fn.call(c, ev); }
    }
    if (!stopped) for (const fn of [...(doc.listeners[type] || [])]) fn.call(doc, ev);
    return ev;
  };

  class El {
    constructor(tag, attrs = {}) {
      this.tagName = String(tag).toUpperCase();
      this.attrs = { ...attrs };
      this.nodes = [];
      this.parentNode = null;
      this.listeners = {};
      this.style = { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; }, getPropertyValue(k) { return this[k] || ''; } };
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
      this.dataset = new Proxy({}, {
        get: (_, k) => this.attrs[`data-${kebab(k)}`],
        set: (_, k, v) => { this.attrs[`data-${kebab(k)}`] = String(v); return true; },
      });
    }
    classes() { return (this.attrs.class || '').split(/\s+/).filter(Boolean); }
    get ownerDocument() { return doc; }
    get children() { return this.nodes.filter((n) => n instanceof El); }
    get firstChild() { return this.nodes[0] || null; }
    get parentElement() { return this.parentNode; }
    get isConnected() { for (let c = this; c; c = c.parentNode) if (c === body) return true; return false; }
    get offsetParent() { return visible(this) ? this.parentNode : null; }
    get hidden() { return 'hidden' in this.attrs; }
    set hidden(v) { if (v) this.attrs.hidden = ''; else delete this.attrs.hidden; }
    get disabled() { return 'disabled' in this.attrs; }
    set disabled(v) { if (v) this.attrs.disabled = ''; else delete this.attrs.disabled; }
    get id() { return this.attrs.id || ''; }
    set id(v) { this.attrs.id = String(v); }
    get className() { return this.attrs.class || ''; }
    set className(v) { this.attrs.class = String(v); }
    get title() { return this.attrs.title || ''; }
    set title(v) { this.attrs.title = String(v); }
    get type() { return this.attrs.type || ''; }
    set type(v) { this.attrs.type = String(v); }
    get tabIndex() { return Number(this.attrs.tabindex ?? -1); }
    set tabIndex(v) { this.attrs.tabindex = String(v); }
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
    prepend(node) { this.insertBefore(node, this.nodes[0]); }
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
        if (!/\/\s*$/.test(m[3]) && !/^(input|br|hr|img)$/i.test(m[2])) stack.push(el);
      }
    }
    matches(selector) {
      return selector.split(',').some((chain) => {
        const parts = chain.trim().split(/\s+(?![^[]*\])/);
        if (!matchesOne(this, parts.pop())) return false;
        for (let c = this.parentNode; c instanceof El && parts.length; c = c.parentNode) if (matchesOne(c, parts[parts.length - 1])) parts.pop();
        return parts.length === 0;
      });
    }
    closest(selector) { for (let c = this; c instanceof El; c = c.parentNode) if (c.matches(selector)) return c; return null; }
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
    dispatchEvent(ev) { return !dispatch(this, ev.type, ev).defaultPrevented; }
    click() { if (!this.disabled) dispatch(this, 'click'); }
    focus() { active = this; }
    blur() { if (active === this) active = null; }
    scrollIntoView() {}
    getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 }; }
  }

  const visible = (el) => {
    for (let c = el; c instanceof El; c = c.parentNode) {
      if (c.hidden || c.classList.contains('hidden') || c.style.display === 'none') return false;
      if (c === body) return true;
    }
    return false;
  };
  const textOf = (el) => (visible(el) ? el.nodes.map((n) => (n instanceof El ? textOf(n) : (n.text ?? ''))).join('') : '');

  const body = new El('body');
  const stubById = doc.getElementById.bind(doc);
  const stubQuery = doc.querySelector.bind(doc);
  doc.body = body;
  // A focused element that left the page or was hidden gives the focus back to the body.
  Object.defineProperty(doc, 'activeElement', {
    configurable: true,
    get: () => (active && (!(active instanceof El) || visible(active)) ? active : body),
    set: (v) => { active = v; },
  });
  Object.assign(doc, {
    createElement: (tag) => new El(tag),
    createElementNS: (_ns, tag) => new El(tag),
    getElementById: (id) => body.querySelector(`#${id}`) || stubById(id),
    querySelector: (s) => body.querySelector(s) || stubQuery(s),
    querySelectorAll: (s) => body.querySelectorAll(s),
  });
  const container = body.appendChild(new El('div', { id: 'shell-root' }));
  // The shell must see only what it rendered, not the lazy stubs.
  const shellDoc = Object.create(doc, {
    getElementById: { value: (id) => body.querySelector(`#${id}`) },
    querySelector: { value: (s) => body.querySelector(s) },
    documentElement: { value: new El('html', { lang: 'en' }) },
  });
  return { body, container, shellDoc, dispatch, visible, textOf };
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
const BOOT_SCRIPTS = ALL_SCRIPTS.slice(0, ALL_SCRIPTS.indexOf('app.js') + 1).filter((s) => s !== 'tauri-bridge.js')
  // these pages take over markup of index.html that this small page does not have
  .filter((s) => !/^v25-page-(events|lights|bench)\.js$/.test(s));

async function bootApp(rog) {
  const env = createEnv({
    rogDefault: { ok: true },
    rog: {
      getSettings: () => Promise.resolve({ appearance: { theme: 'neon', mode: 'dark' } }),
      appInfo: () => Promise.resolve({ appVersion: '1.0.0', coreVersion: '1.0.0', repo: '/tmp/rog' }),
      getAura: () => Promise.resolve({ available: false, profiles: [], modes: [] }),
      getFans: () => Promise.resolve({ available: false, fans: [] }),
      getAlerts: () => Promise.resolve({}),
      ...rog,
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
  const advance = installClock(win);
  const dom = createDom(env);

  env.load(...BOOT_SCRIPTS.slice(0, -1));
  let shell = null;
  const shellApi = win.RogV25Shell;
  const store = new Map();
  win.RogV25Shell = {
    ...shellApi,
    createShell(opts) {
      shell = shellApi.createShell({
        ...opts,
        document: dom.shellDoc,
        window: { location: { href: 'http://localhost/index.html', search: '' }, history: { replaceState() {} } },
        container: dom.container,
        storage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) },
      });
      return shell;
    },
  };
  env.load('app.js');
  await settle();
  win.i18n.set('en');
  assert.ok(shell, 'app.js created the shell');

  const page = (id) => dom.body.querySelector(`#page-${id}`);
  const app = {
    env,
    win,
    dom,
    page,
    active: () => shell.activePage,
    focused: () => env.document.activeElement,
    shown: (id) => (page(id) ? dom.textOf(page(id)) : ''),
    find: (id, selector) => page(id)?.querySelectorAll(selector).find(dom.visible) || null,
    // A visible, enabled button of the page by its accessible name.
    button: (id, name) => page(id)?.querySelectorAll('button').find((b) => dom.visible(b) && !b.disabled
      && !b.hasAttribute('data-cmd') && (b.getAttribute('aria-label') || b.textContent.trim()) === name) || null,
    press: (key, target = env.document.activeElement) => dom.dispatch(target, 'keydown', { key }),
    async click(el, what = 'the control') {
      assert.ok(el, `${what} is on the page`);
      el.click();
      await settle();
    },
    async open(id) {
      const item = dom.body.querySelector(`#v25-sidebar [data-v25-page="${id}"]`);
      await app.click(item, `the sidebar item "${id}"`);
    },
    async wait(ms) {
      advance(ms);
      await settle();
    },
    async stats(extra = {}) {
      advance(1000);
      env.pushStats({ version: '25.0.0', cpu: { package: 61 }, gpu: {}, sys: { disks: [] }, sensors: [], fans: [], events: [], procs: [], ...extra });
      await settle();
    },
    // No modal layer on screen, no Close button, one title, and Tab is left to the browser.
    assertPlainPage(id, title) {
      const layers = dom.body.querySelectorAll('.modal, [aria-modal="true"], [role="dialog"]').filter(dom.visible);
      assert.equal(layers.length, 0, 'there is no modal layer');
      assert.equal(app.button(id, 'Close'), null, 'there is no Close button');
      const headings = page(id).querySelectorAll('h1, h2, h3, h4').filter((h) => dom.visible(h) && title.test(h.textContent.trim()));
      assert.equal(headings.length, 1, 'the page title is not repeated');
      const controls = page(id).querySelectorAll('button, [tabindex="0"]').filter(dom.visible);
      assert.ok(controls.length, 'the page has controls');
      for (const [control, shiftKey] of [[controls[controls.length - 1], false], [controls[0], true]]) {
        control.focus();
        assert.equal(dom.dispatch(control, 'keydown', { key: 'Tab', shiftKey }).defaultPrevented, false, 'Tab is not trapped');
      }
    },
  };
  return app;
}

// The bridge of the visual run, answering with the renderer's own clock.
function demoBridge(names) {
  const script = path.join(__dirname, '..', '..', 'scripts', 'visual-regression.py');
  const code = 'import runpy,sys; sys.stdout.write(runpy.run_path(sys.argv[1], run_name="visual")["PRELOAD_STUB_JS"])';
  const run = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-X', 'utf8', '-I', '-c', code, script], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const clock = {};
  const window = { addEventListener() {} };
  vm.runInNewContext(run.stdout, {
    window,
    localStorage: { setItem() {} },
    console: {},
    queueMicrotask,
    setTimeout: (...a) => clock.win.setTimeout(...a),
    setInterval: (...a) => clock.win.setInterval(...a),
  });
  return { clock, rog: Object.fromEntries(names.map((n) => [n, (...a) => window.rog[n](...a)])) };
}

/* ---------- a fake scanner ---------- */

const ROOT = '/home/demo';
const RESULT = {
  root: ROOT, total_bytes: 900, mine_bytes: 600, files: 3, dirs: 1, elapsed_s: 1.5, partial: false, errors: {}, skipped: {},
  tree: {
    name: ROOT, size: 900, mine: 600, kind: 'dir', files: 3, dirs: 1, children: [
      { name: 'videos', size: 300, mine: 300, kind: 'dir', files: 1, dirs: 0, children: [{ name: 'clip.mkv', size: 300, mine: 300, kind: 'file' }] },
      { name: 'system.img', size: 300, mine: 0, kind: 'file' },
      { name: 'backup.iso', size: 300, mine: 300, kind: 'file' },
    ],
  },
  top_files: [
    { path: `${ROOT}/backup.iso`, size: 300, mine: true },
    { path: `${ROOT}/system.img`, size: 300, mine: false },
  ],
  extensions: [{ ext: 'iso', bytes: 300, count: 1 }, { ext: 'img', bytes: 300, count: 1 }, { ext: 'mkv', bytes: 300, count: 1 }],
};

function scanner({ start, trash = () => Promise.resolve({ ok: true }) } = {}) {
  const log = { pick: 0, starts: [], cancel: 0, trash: [] };
  const subs = {};
  let scanId = 0;
  return {
    log,
    rog: {
      diskUsagePickFolder: () => { log.pick += 1; return Promise.resolve({ ok: true, path: ROOT }); },
      diskUsageStart: (p) => {
        log.starts.push(p);
        scanId += 1;
        return start ? start(log.starts.length, p) : Promise.resolve({ ok: true, id: scanId, path: p });
      },
      diskUsageCancel: () => { log.cancel += 1; return Promise.resolve({ ok: true }); },
      diskUsageTrash: (p) => { log.trash.push(p); return trash(log.trash.length); },
      diskUsageReveal: () => Promise.resolve({ ok: true }),
      onDiskUsageProgress: (cb) => { subs.progress = cb; return () => {}; },
      onDiskUsageDone: (cb) => { subs.done = cb; return () => {}; },
    },
    async progress(value) { subs.progress({ id: scanId, ...value }); await settle(); },
    async done(value = { ok: true, result: structuredClone(RESULT) }) { subs.done({ id: scanId, ...value }); await settle(); },
  };
}

async function onPage(options) {
  const f = scanner(options);
  const app = await bootApp(f.rog);
  await app.open('map');
  assert.ok(app.find('map', '#du-pick'), 'the folder choice is inside the page');
  return { app, f };
}

const choose = (app) => app.click(app.find('map', '#du-pick'), 'the folder choice');
const row = (app, name) => app.page('map')?.querySelectorAll('.du-pick').find((r) => app.dom.visible(r) && r.textContent.includes(name)) || null;

async function scanned(options) {
  const got = await onPage(options);
  await choose(got.app);
  await got.f.done();
  assert.ok(row(got.app, 'backup.iso'), 'the result is inside the page');
  return got;
}

async function askTrash(app) {
  await app.click(row(app, 'backup.iso'), 'the file row');
  await app.click(app.find('map', '.du-trash'), 'the trash button');
  assert.ok(app.find('map', '.du-confirm'), 'it asks first');
}

/* ---------- tests ---------- */

test('opening Disk usage draws it inside the page, with no dialog, no Close button and no focus trap', async () => {
  const { app, f } = await onPage();
  assert.equal(app.active(), 'map');
  assert.equal(f.log.pick + f.log.starts.length, 0, 'entering scans nothing by itself');
  app.assertPlainPage('map', /disk( space)? usage/i);
});

test('a mounted disk or a chosen folder is scanned, with progress and the result inside the page', async () => {
  const f = scanner();
  const app = await bootApp(f.rog);
  await app.stats({ sys: { disks: [{ mount: '/run/media/demo/vault', label: 'vault', used_gb: 500, total_gb: 1000 }] } });
  await app.open('map');
  const disk = app.page('map').querySelectorAll('button').find((b) => app.dom.visible(b) && b.textContent.includes('vault'));
  await app.click(disk, 'the shortcut of the mounted disk');
  assert.equal(f.log.starts.join(), '/run/media/demo/vault');
  await f.progress({ entries: 1234, bytes: 2048, elapsed_s: 1 });
  assert.match(app.shown('map'), /1\s?234/, 'progress is shown');
  await app.wait(30000);
  assert.ok(app.find('map', '#du-cancel'), 'a long scan is not given up');
  assert.equal(f.log.cancel, 0);
  await f.done();
  assert.ok(row(app, 'backup.iso'), 'the largest files are listed');
  await choose(app);
  assert.equal(f.log.starts.join(), `/run/media/demo/vault,${ROOT}`);
});

test('leaving the page or closing the app cancels a running scan, and only a running one', async () => {
  const { app, f } = await onPage();
  await app.open('sum');
  assert.equal(f.log.cancel, 0, 'nothing to cancel');

  await app.open('map');
  await choose(app);
  assert.ok(app.find('map', '#du-cancel'), 'the scan is shown inside the page');
  await app.open('sum');
  assert.ok(f.log.cancel > 0, 'leaving cancels');
  await f.done({ ok: false, cancelled: true, reason: 'cancelled' });
  await app.open('map');
  assert.equal(app.find('map', '#du-cancel'), null);

  await choose(app);
  const cancels = f.log.cancel;
  app.win.dispatchEvent({ type: 'pagehide' });
  await settle();
  assert.ok(f.log.cancel > cancels, 'closing the app cancels');
  {
    let started;
    const { app, f } = await onPage({ start: () => new Promise((resolve) => { started = resolve; }) });
    await choose(app);
    await app.open('sum');
    started({ ok: true, id: 1, path: ROOT });
    await settle();
    // a cancel sent on leaving reaches the scanner after the start; one sent after the answer is fine too
    assert.ok(f.log.cancel > 0, 'the scan does not keep running unseen');
  }
});

test('Escape neither leaves the page nor cancels a scan, and still closes the trash question', async () => {
  const { app, f } = await onPage();
  await choose(app);
  assert.ok(app.find('map', '#du-cancel'), 'the scan is shown inside the page');
  app.press('Escape', app.find('map', '#du-cancel'));
  await settle();
  assert.equal(app.active(), 'map');
  assert.equal(f.log.cancel, 0);
  await f.done();

  await askTrash(app);
  app.press('Escape');
  await settle();
  assert.equal(app.find('map', '.du-confirm'), null, 'the question closes');
  assert.equal(app.active(), 'map');
  assert.ok(row(app, 'backup.iso'));
  assert.equal(app.focused(), app.find('map', '.du-trash'), 'focus returns to what asked');
  app.press('Escape');
  await settle();
  assert.equal(app.active(), 'map');
  assert.equal(f.log.trash.length, 0);
});

test('trash: only your own items, one confirmation that leaving throws away, and a refused move keeps the item', async () => {
  const { app, f } = await scanned();
  await app.click(row(app, 'system.img'), 'the system file');
  assert.equal(app.find('map', '.du-trash'), null, 'a system file cannot be moved');

  await askTrash(app);
  await app.open('sum');
  await app.open('map');
  assert.equal(app.find('map', '.du-confirm'), null, 'the question does not wait for the next visit');
  assert.equal(f.log.trash.length, 0);

  await askTrash(app);
  await app.click(app.find('map', '#du-confirm-yes'), 'the confirmation');
  assert.equal(f.log.trash.join(), `${ROOT}/backup.iso`);
  assert.equal(app.find('map', '.du-confirm'), null, 'it asks once');
  assert.equal(row(app, 'backup.iso'), null, 'the moved file leaves the list');
  {
    const { app, f } = await scanned({
      trash: (n) => (n === 1 ? Promise.resolve({ ok: false, reason: 'not_mine' }) : Promise.reject(new Error('EPERM rename'))),
    });
    for (const attempt of [1, 2]) {
      await askTrash(app);
      await app.click(app.find('map', '#du-confirm-yes'), 'the confirmation');
      assert.equal(f.log.trash.length, attempt);
      assert.ok(row(app, 'backup.iso'), 'still listed');
      assert.match(app.shown('map'), /not moved|could not/i, 'it says what happened');
      assert.doesNotMatch(app.shown('map'), /EPERM|not_mine/);
    }
  }
});

test('a scan that fails or cannot start says so and offers Try again for the same folder', async () => {
  const failures = {
    'the scan fails': { done: { ok: false, reason: 'crashed' } },
    'the start rejects': { first: () => Promise.reject(new Error('spawn ENOENT')) },
    'the scanner is busy': { first: () => Promise.resolve({ ok: false, reason: 'busy' }) },
  };
  for (const [what, { first, done }] of Object.entries(failures)) {
    const start = first && ((n, p) => (n === 1 ? first() : Promise.resolve({ ok: true, id: n, path: p })));
    const { app, f } = await onPage({ start });
    await choose(app);
    if (done) await f.done(done);
    assert.ok(app.button('map', 'Try again'), `${what}: "Try again" is offered`);
    assert.doesNotMatch(app.shown('map'), /ENOENT|spawn|crashed/i, `${what}: no internal detail`);
    await app.click(app.button('map', 'Try again'), '"Try again"');
    assert.equal(f.log.starts.join(), `${ROOT},${ROOT}`, what);
    assert.equal(f.log.pick, 1, `${what}: the folder is not asked again`);
    await f.done();
    assert.ok(row(app, 'backup.iso'), `${what}: the result arrives`);
    assert.equal(app.button('map', 'Try again'), null);
  }
});

test('the disk usage button of the Disks panel goes to the page', async () => {
  const f = scanner();
  const app = await bootApp(f.rog);
  await app.click(app.env.el('disk-usage-open'), 'the disk usage button');
  assert.equal(app.active(), 'map');
  assert.ok(app.find('map', '#du-pick'), 'the folder choice is inside the page');
});

test('the visual run can show a demo scan result', async () => {
  const demo = demoBridge(['diskUsagePickFolder', 'diskUsageStart', 'diskUsageCancel', 'onDiskUsageProgress', 'onDiskUsageDone']);
  const app = await bootApp(demo.rog);
  demo.clock.win = app.win;
  await app.open('map');
  await app.click(app.find('map', '#du-pick'), 'the folder choice');
  await app.wait(5000);
  assert.ok(app.find('map', '.du-pick'), 'the demo scan lists its largest files');
});
