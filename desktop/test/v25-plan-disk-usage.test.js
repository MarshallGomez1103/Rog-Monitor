'use strict';
// Disk usage: every mounted disk at once, four figures, one map per disk and the
// largest folders of all of them; selecting and opening are two different things; what disappears
// outside the app leaves the page by itself.
//
// Smallest interface the builder must meet (everything else is today's: #du-pick, #du-cancel,
// #du-status, #du-info, .du-map, .du-blk, .du-up, .du-trash, .du-confirm, #du-confirm-yes):
//  - #du-all: the page button that scans every disk of the readings (sys.disks: mount, label,
//    block_dev, used_gb, total_gb), one after another, with diskUsageStart / onDiskUsageDone.
//    With results on screen its text is "Scan again".
//  - Each disk has its own .du-map; before it, a heading (h2/h3/h4) with block_dev and label.
//  - Each figure is a label element ("Scanned", "Files", "Time", "Free space") and its value
//    inside one common parent. There is no cache number, so no "from cache".
//  - A heading "Largest folders on all disks"; each of its rows is a .du-folder.
//  - A top-level block of a map is a <button> whose accessible name starts with the item's name.
//  - Selected: class du-selected plus aria-pressed="true" (or aria-selected="true"). One click or
//    Space selects; double click (dblclick), Enter or a button "Open" inside #du-info opens.
//    A click must not replace the clicked element (a double click is two clicks on it).
//  - rog.diskUsageCheck(paths) -> {ok, missing:[path]}; channel "disk-usage-check" with {paths}.
const test = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createEnv, RENDERER } = require('./helpers/dom-shim.js');

/* ---------- harness: the parsing DOM and the real app.js (as in v25-page-disk-usage.test.js) ---------- */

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
  };
  return app;
}

/* ---------- two disks and a fake scanner ---------- */

const G = 1073741824;
const A = '/data/alpha';
const B = '/data/beta';
const DISKS = [
  { mount: A, label: 'home', block_dev: 'nvme0n1', percent: 55, used_gb: 564, total_gb: 1021 },
  { mount: B, label: 'vault', block_dev: 'nvme1n1', percent: 69, used_gb: 680, total_gb: 983 },
];

const file = (name, gb, mine = gb) => ({ name, size: gb * G, mine: mine * G, kind: 'file' });
const folder = (name, gb, files, children, mine = gb) => ({ name, size: gb * G, mine: mine * G, kind: 'dir', files, dirs: 0, children });

function result(root, elapsed, children) {
  const sum = (k) => children.reduce((n, c) => n + c[k], 0);
  const files = children.reduce((n, c) => n + (c.kind === 'dir' ? c.files : 1), 0);
  const dirs = children.filter((c) => c.kind === 'dir').length;
  return {
    root, total_bytes: sum('size'), mine_bytes: sum('mine'), files, dirs, elapsed_s: elapsed,
    partial: false, errors: {}, skipped: {}, top_files: [], extensions: [],
    tree: { name: root, size: sum('size'), mine: sum('mine'), kind: 'dir', files, dirs, children },
  };
}

// 1298 files in 1.5 s; "shared" holds files of somebody else.
const alpha = () => result(A, 1.5, [
  folder('videos', 300, 1234, [file('clip.mkv', 300)]),
  folder('docs', 100, 56, [file('paper.pdf', 100)]),
  folder('shared', 20, 7, [file('common.tar', 20, 10)], 10),
  file('backup.iso', 40),
]);
// "fat" gives one folder 400 files, so that there is more on screen than one check may carry.
const beta = ({ fat = false } = {}) => result(B, 2.3, [
  folder('games', 500, 61204, [file('world.pak', 500)]),
  folder('vms', 50, fat ? 400 : 3,
    fat ? Array.from({ length: 400 }, (_, i) => file(`disk${i}.qcow2`, 0.125)) : [file('test.qcow2', 50)]),
]);

function scanner(options = {}) {
  const log = { starts: [], cancel: 0, trash: [], checks: [] };
  const gone = new Set();
  const subs = {};
  let scanId = 0;
  const f = {
    log,
    gone,
    checkAnswer: null,
    rog: {
      diskUsagePickFolder: () => Promise.resolve({ ok: true, path: A }),
      diskUsageStart: (p) => { log.starts.push(p); scanId += 1; return Promise.resolve({ ok: true, id: scanId, path: p }); },
      diskUsageCancel: () => { log.cancel += 1; return Promise.resolve({ ok: true }); },
      diskUsageTrash: (p) => { log.trash.push(p); return Promise.resolve({ ok: true }); },
      diskUsageReveal: () => Promise.resolve({ ok: true }),
      diskUsageCheck: (paths) => {
        log.checks.push([...paths]);
        return f.checkAnswer ? f.checkAnswer() : Promise.resolve({ ok: true, missing: paths.filter((p) => gone.has(p)) });
      },
      onDiskUsageProgress: () => () => {},
      onDiskUsageDone: (cb) => { subs.done = cb; return () => {}; },
    },
    async done(res) {
      subs.done({ id: scanId, ok: true, result: res || (log.starts[log.starts.length - 1] === A ? alpha() : beta(options)) });
      await settle();
    },
  };
  return f;
}

async function onPage(options) {
  const f = scanner(options);
  const app = await bootApp(f.rog);
  await app.stats({ sys: { disks: DISKS } });
  await app.open('map');
  return { app, f };
}

const all = (app) => app.find('map', '#du-all');
const scanAll = (app) => app.click(all(app), 'the button that scans every disk (#du-all)');

async function scanned(options) {
  const got = await onPage(options);
  await scanAll(got.app);
  await got.f.done();
  await got.f.done();
  assert.equal(got.f.log.starts.join(), `${A},${B}`);
  return got;
}

/* ---------- what the user sees and does ---------- */

const named = (el) => (el.getAttribute('aria-label') || el.textContent).trim();
const block = (app, name) => app.page('map').querySelectorAll('.du-map button')
  .find((b) => app.dom.visible(b) && named(b).startsWith(name)) || null;
const shownInMap = (app, name) => app.page('map').querySelectorAll('.du-map .du-blk')
  .some((b) => app.dom.visible(b) && named(b).startsWith(name));
const folderRows = (app) => app.page('map').querySelectorAll('.du-folder').filter(app.dom.visible);
const folderRow = (app, name) => folderRows(app).find((r) => r.textContent.includes(`/${name}`)) || null;
const info = (app) => { const el = app.find('map', '#du-info'); return el ? app.dom.textOf(el) : ''; };
const trashButton = (app) => app.find('map', '#du-info .du-trash');
const marked = (el) => el.classList.contains('du-selected')
  && (el.getAttribute('aria-pressed') === 'true' || el.getAttribute('aria-selected') === 'true');

function figure(app, label) {
  const el = app.page('map').querySelectorAll('*').find((e) => app.dom.visible(e) && e.textContent.trim() === label
    && !e.children.some((c) => c.textContent.trim() === label));
  assert.ok(el, `the figure "${label}" is on the page`);
  return app.dom.textOf(el.parentNode);
}

// A real double click: two clicks on the same element, then dblclick.
async function doubleClick(app, el, what) {
  assert.ok(el, `${what} is on the page`);
  app.dom.dispatch(el, 'click', { detail: 1 });
  await settle();
  assert.ok(el.isConnected, `${what}: a click keeps the element, so a double click can reach it`);
  app.dom.dispatch(el, 'click', { detail: 2 });
  app.dom.dispatch(el, 'dblclick', { detail: 2 });
  await settle();
}

// A key as a browser does it: on a button, Enter and Space also click unless the page prevents it.
async function key(app, el, k, what) {
  assert.ok(el, `${what} is on the page`);
  el.focus();
  const down = app.dom.dispatch(el, 'keydown', { key: k });
  if (el.tagName === 'BUTTON' && !down.defaultPrevented) {
    if (k === 'Enter' || !app.dom.dispatch(el, 'keyup', { key: k }).defaultPrevented) el.click();
  }
  await settle();
}

/* ---------- tests ---------- */

test('one button scans the disks one after another, both maps stay, and cancel or leaving stops the chain', async () => {
  const { app, f } = await onPage();
  assert.equal(f.log.starts.length, 0, 'entering scans nothing by itself');
  await scanAll(app);
  assert.equal(f.log.starts.join(), A, 'only one scan at a time');
  assert.ok(app.find('map', '#du-cancel'));
  await f.done();
  assert.equal(f.log.starts.join(), `${A},${B}`);
  assert.ok(block(app, 'videos'), 'the first disk is shown while the second is scanned');
  await f.done();
  assert.equal(app.find('map', '#du-cancel'), null);
  assert.ok(block(app, 'videos') && block(app, 'games'), 'both maps are on screen');
  assert.equal(all(app).textContent.trim(), 'Scan again');

  await scanAll(app);
  assert.equal(f.log.starts.join(), `${A},${B},${A}`);
  assert.ok(block(app, 'videos') && block(app, 'games'), 'both maps stay while scanning again');
  await app.click(app.find('map', '#du-cancel'), 'Cancel');
  assert.equal(f.log.cancel, 1);
  // a cancelled scanner still answers with what it had read
  await f.done({ ...alpha(), partial: true, stop_reason: 'cancelled' });
  assert.equal(f.log.starts.length, 3, 'cancel stops the chain');
  assert.ok(block(app, 'games'), 'the other map is still there');

  await scanAll(app);
  await app.open('sum');
  assert.equal(f.log.cancel, 2, 'leaving cancels');
  await f.done({ ...alpha(), partial: true, stop_reason: 'cancelled' });
  assert.equal(f.log.starts.length, 4, 'a page that is left starts nothing');
});

test('the page shows four figures, a map per disk, then the largest folders of all disks', async () => {
  const { app } = await scanned();
  const elements = app.page('map').querySelectorAll('*');
  const exact = (text) => elements.find((e) => app.dom.visible(e) && e.textContent.trim() === text && !e.children.length);
  const headings = elements.filter((e) => /^H[234]$/.test(e.tagName) && app.dom.visible(e));
  const maps = elements.filter((e) => e.classList.contains('du-map') && app.dom.visible(e));
  assert.equal(maps.length, 2, 'one map per disk');
  const heading = (dev, label) => headings.find((h) => h.textContent.includes(dev) && h.textContent.includes(label));
  const order = [
    ['the Scan again button', all(app)],
    ['Scanned', exact('Scanned')], ['Files', exact('Files')], ['Time', exact('Time')], ['Free space', exact('Free space')],
    ['the heading of the first disk', heading('nvme0n1', 'home')], ['the first map', maps[0]],
    ['the heading of the second disk', heading('nvme1n1', 'vault')], ['the second map', maps[1]],
    ['Largest folders on all disks', headings.find((h) => /Largest folders on all disks/i.test(h.textContent))],
    ['the first folder row', folderRows(app)[0]],
  ];
  order.forEach(([what, el]) => assert.ok(el, `${what} is on the page`));
  for (let i = 1; i < order.length; i += 1) {
    assert.ok(elements.indexOf(order[i - 1][1]) < elements.indexOf(order[i][1]), `${order[i - 1][0]} comes before ${order[i][0]}`);
  }

  assert.match(figure(app, 'Scanned'), /(^|\D)2(\D|$)/, 'two disks');
  assert.match(figure(app, 'Files'), /62\s?505/, 'the files of both scans');
  assert.match(figure(app, 'Time'), /3\.8\s?s/, 'the time of both scans');
  assert.match(figure(app, 'Free space'), /708|760/, '457 + 303 GB free');
  assert.doesNotMatch(app.shown('map'), /from cache/i, 'the scanner has no such number');

  let card = maps[0];
  while (card && !card.textContent.includes('nvme0n1')) card = card.parentNode;
  assert.ok(card && !card.textContent.includes('nvme1n1'), 'each disk has its own card');
  assert.match(app.dom.textOf(card), /525|564/, 'used');
  assert.match(app.dom.textOf(card), /951|1\s?021/, 'of total');

  const names = ['games', 'videos', 'docs', 'vms', 'shared'];
  const rows = folderRows(app).map((r) => app.dom.textOf(r));
  assert.deepEqual(rows.map((r) => names.find((n) => r.includes(`/${n}`))), names, 'largest first, from both disks');
  assert.match(rows[0], /nvme1n1/);
  assert.match(rows[0], /500 GiB/);
  assert.match(rows[0], /61\s?204/);
  assert.match(rows[1], /nvme0n1/);

  for (const lang of ['es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko']) {
    app.win.i18n.set(lang);
    await settle();
    assert.doesNotMatch(app.shown('map'), /Scan again|Scanned|Free space|Largest folders|du\./, `${lang} is translated`);
  }
});

test('a folder or a file is selected with one click or Space, in a map and in the largest folders', async () => {
  const { app } = await scanned();
  assert.equal(trashButton(app), null, 'nothing is offered before something is chosen');
  for (const [what, find, name, size] of [
    ['a folder block', () => block(app, 'videos'), 'videos', '300 GiB'],
    ['a folder block of the second disk', () => block(app, 'games'), 'games', '500 GiB'],
    ['a file block', () => block(app, 'backup.iso'), 'backup.iso', '40.0 GiB'],
    ['a row of the largest folders', () => folderRow(app, 'docs'), 'docs', '100 GiB'],
  ]) {
    for (const way of ['click', 'Space']) {
      // choose something else first, so that each way is proved on its own
      await app.click(block(app, 'shared'), 'another block');
      if (way === 'click') await app.click(find(), what);
      else await key(app, find(), ' ', what);
      assert.ok(marked(find()), `${what}, ${way}: it is marked and announced`);
      assert.ok(info(app).includes(name), `${what}, ${way}: its name`);
      assert.ok(info(app).includes(size), `${what}, ${way}: its size`);
      assert.ok(trashButton(app), `${what}, ${way}: it can be moved to the trash`);
      assert.match(named(trashButton(app)), /trash/i);
      assert.ok(block(app, 'videos') && block(app, 'games'), `${what}, ${way}: nothing was opened`);
    }
  }
});

test('a folder opens with a double click, Enter or the Open button, and the other disk stays', async () => {
  const { app } = await scanned();
  const openButton = () => app.click(app.find('map', '#du-info').querySelectorAll('button')
    .find((b) => named(b) === 'Open'), 'the Open button');
  const ways = {
    'double click on a block': () => doubleClick(app, block(app, 'videos'), 'the folder block'),
    'Enter on a block': () => key(app, block(app, 'videos'), 'Enter', 'the folder block'),
    'Open beside a selected block': async () => {
      await app.click(block(app, 'videos'), 'the folder block');
      await openButton();
    },
    'double click on a row': () => doubleClick(app, folderRow(app, 'videos'), 'the folder row'),
    'Enter on a row': () => key(app, folderRow(app, 'videos'), 'Enter', 'the folder row'),
    'Open beside a selected row': async () => {
      await app.click(folderRow(app, 'videos'), 'the folder row');
      await openButton();
    },
  };
  for (const [way, open] of Object.entries(ways)) {
    await open();
    assert.ok(shownInMap(app, 'clip.mkv'), `${way}: the folder is open`);
    assert.equal(block(app, 'docs'), null, `${way}: its map shows the folder only`);
    assert.ok(block(app, 'games'), `${way}: the other disk stays`);
    await app.click(app.find('map', '.du-up'), 'Up one level');
    assert.ok(block(app, 'docs'), `${way}: and back`);
  }
});

test('trash on either disk asks once with name, path, size and number of files; a mixed folder says why not', async () => {
  const { app, f } = await scanned();
  await app.click(block(app, 'shared'), 'the folder with files of others');
  assert.equal(trashButton(app), null, 'it cannot be moved');
  assert.match(info(app), /system|another user/i, 'and it says why');

  let total = 62505;
  for (const [name, root, size, files] of [['videos', A, '300 GiB', /1\s?234/], ['games', B, '500 GiB', /61\s?204/]]) {
    const before = f.log.trash.length;
    await app.click(block(app, name), name);
    await app.click(trashButton(app), 'Move to trash');
    assert.equal(f.log.trash.length, before, 'it asks first');
    const question = app.dom.textOf(app.find('map', '.du-confirm'));
    assert.ok(question.includes(name), 'the question names the item');
    assert.ok(question.includes(`${root}/${name}`), 'and its full path');
    assert.ok(question.includes(size), 'and its size');
    assert.match(question, files, 'and its number of files');
    await app.click(app.find('map', '#du-confirm-yes'), 'the confirmation');
    assert.equal(f.log.trash.length, before + 1);
    assert.equal(f.log.trash[before], `${root}/${name}`);
    assert.equal(app.find('map', '.du-confirm'), null, 'it asks once');
    assert.equal(block(app, name), null, 'it leaves the map');
    assert.equal(folderRow(app, name), null, 'and the largest folders');
    total -= name === 'videos' ? 1234 : 61204;
    assert.match(figure(app, 'Files').replace(/\s/g, ''), new RegExp(String(total)), 'and the totals');
  }
});

test('what disappears outside the app leaves by itself, checked every 5 s and on focus, never while scanning or away', async () => {
  const { app, f } = await scanned({ fat: true });
  await doubleClick(app, block(app, 'videos'), 'the folder block');
  await app.click(block(app, 'clip.mkv'), 'the file inside it');

  await app.wait(5000);
  assert.ok(f.log.checks.length >= 1, 'it looks every 5 seconds');
  for (const paths of f.log.checks) {
    assert.ok(paths.length <= 300, `at most 300 paths, got ${paths.length}`);
    assert.ok(paths.every((p) => p.startsWith(`${A}/`) || p.startsWith(`${B}/`)), 'only paths inside the scanned disks');
  }
  assert.ok(f.log.checks.some((paths) => paths.includes(`${B}/games`)), 'what is on screen is checked');

  for (const answer of [() => Promise.resolve({ ok: false }), () => Promise.reject(new Error('EACCES'))]) {
    f.checkAnswer = answer;
    await app.wait(5000);
    assert.ok(block(app, 'games'), 'an unanswered check removes nothing');
  }
  f.checkAnswer = null;

  f.gone.add(`${B}/games`);
  const before = f.log.checks.length;
  app.win.dispatchEvent({ type: 'focus' });
  await settle();
  assert.ok(f.log.checks.length > before, 'it looks when the window gets the focus');
  assert.equal(block(app, 'games'), null, 'it leaves the map');
  assert.equal(folderRow(app, 'games'), null, 'and the largest folders');
  // 1298 + 61604 files before, 61204 of them in "games"
  assert.match(figure(app, 'Files'), /1\s?698/, 'and the totals');
  assert.ok(block(app, 'clip.mkv') && !block(app, 'docs'), 'the open folder stays open');
  assert.ok(marked(block(app, 'clip.mkv')) && info(app).includes('clip.mkv'), 'and the selection stays');

  const quiet = async (why) => {
    const seen = f.log.checks.length;
    app.win.dispatchEvent({ type: 'focus' });
    await app.wait(12000);
    assert.equal(f.log.checks.length, seen, why);
  };
  await scanAll(app);
  await quiet('not while a scan runs');
  await f.done();
  await f.done();
  await app.open('sum');
  await quiet('not while the page is away');
});

test('a question about something that disappears closes and says so; another disappearance leaves it', async () => {
  const { app, f } = await scanned();
  await app.click(block(app, 'videos'), 'videos');
  await app.click(trashButton(app), 'Move to trash');
  f.gone.add(`${B}/vms`);
  await app.wait(5000);
  assert.equal(folderRow(app, 'vms'), null);
  const kept = app.find('map', '.du-confirm');
  assert.ok(kept && app.dom.textOf(kept).includes(`${A}/videos`), 'the question keeps its item');
  await app.click(app.find('map', '#du-confirm-no'), 'Cancel');

  await app.click(block(app, 'games'), 'games');
  await app.click(trashButton(app), 'Move to trash');
  assert.ok(app.find('map', '.du-confirm'));
  f.gone.add(`${B}/games`);
  await app.wait(5000);
  assert.equal(app.find('map', '.du-confirm'), null, 'the question closes');
  const status = app.find('map', '#du-status');
  assert.ok(status && app.dom.textOf(status).trim(), 'and the page says what happened');
  assert.equal(f.log.trash.length, 0, 'nothing is moved');
});

/* ---------- the main process and the two shells ---------- */

// The real main.js with a fake Electron and fake child processes, in a temporary HOME.
function loadMain(home) {
  const handlers = {};
  const quit = [];
  const spawned = [];
  const execs = [];
  const electron = {
    app: {
      isPackaged: false, setName() {}, setDesktopName() {}, getLocale: () => 'en-US', getPath: () => home,
      requestSingleInstanceLock: () => true, whenReady: () => new Promise(() => {}), quit() {}, exit() {}, relaunch() {},
      on(event, fn) { if (event === 'before-quit') quit.push(fn); },
    },
    BrowserWindow: class {},
    ipcMain: { handle(channel, fn) { handlers[channel] = fn; }, on() {} },
    dialog: {}, shell: {}, screen: { on() {} }, Tray: class {}, Menu: {}, nativeImage: {},
  };
  const real = { load: Module._load, spawn: cp.spawn, spawnSync: cp.spawnSync, execFile: cp.execFile, home: process.env.HOME };
  process.env.HOME = home;
  cp.spawn = () => {
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: () => true });
    spawned.push(child);
    return child;
  };
  cp.spawnSync = () => ({ status: 1, stdout: '', stderr: '' });
  cp.execFile = (cmd, args, opts, cb) => { execs.push(args); process.nextTick(() => cb(null, '{"ok":true}', '')); };
  Module._load = function (request, ...rest) { return request === 'electron' ? electron : real.load.call(this, request, ...rest); };
  try {
    require('../main.js');
  } finally {
    Module._load = real.load;
  }
  return {
    execs,
    call: (channel, payload) => handlers[channel]({}, payload),
    has: (channel) => typeof handlers[channel] === 'function',
    async scan(root) {
      await handlers['disk-usage-start']({}, { path: root });
      const child = spawned[spawned.length - 1];
      child.stdout.emit('data', Buffer.from(`${JSON.stringify({ type: 'result', ok: true, root, tree: { name: root, children: [] } })}\n`));
      child.emit('close', 0);
    },
    close() {
      quit.forEach((fn) => fn({ preventDefault() {} }));
      Object.assign(cp, { spawn: real.spawn, spawnSync: real.spawnSync, execFile: real.execFile });
      process.env.HOME = real.home;
    },
  };
}

const posix = { skip: process.platform === 'win32', timeout: 20000 };

test('main process: the check only looks inside the scanned disks, and either disk can use the trash', posix, async () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'du-check-')));
  const [one, two, locked] = [path.join(tmp, 'one'), path.join(tmp, 'two'), path.join(tmp, 'one', 'locked')];
  for (const dir of [one, two, locked]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(one, 'keep.bin'), 'x');
  fs.writeFileSync(path.join(two, 'there.bin'), 'x');
  fs.writeFileSync(path.join(locked, 'inner.bin'), 'x');
  fs.symlinkSync(path.join(tmp, 'nowhere'), path.join(one, 'dangling'));
  const main = loadMain(tmp);
  try {
    assert.ok(main.has('disk-usage-check'), 'there is a disk-usage-check handler');
    const check = (paths) => main.call('disk-usage-check', { paths });
    const nothing = (res, why) => assert.ok(!res.ok || res.missing.length === 0, why);
    nothing(await check([path.join(one, 'gone.bin')]), 'nothing was scanned yet');
    await main.scan(one);
    await main.scan(two);

    fs.chmodSync(locked, 0o000);
    const res = await check([
      path.join(one, 'keep.bin'), path.join(one, 'gone.bin'), path.join(one, 'dangling'),
      path.join(locked, 'inner.bin'), path.join(two, 'there.bin'), path.join(two, 'gone-folder'),
    ]);
    assert.equal(res.ok, true);
    // a link that points nowhere is still there (lstat), and "no access" is not "missing"
    assert.deepEqual([...res.missing].sort(), [path.join(one, 'gone.bin'), path.join(two, 'gone-folder')]);

    nothing(await check([path.join(tmp, 'outside.bin'), `${one}/../outside.bin`, `${one}-other/x`]), 'nothing outside is looked at');
    const many = await check(Array.from({ length: 400 }, (_, i) => path.join(one, `gone${i}`)));
    assert.ok(!many.ok || many.missing.length <= 300, 'at most 300 paths');
    for (const junk of [undefined, {}, { paths: 'x' }, { paths: [null, 5, '', 'a\0b'] }]) {
      nothing(await main.call('disk-usage-check', junk), `bad input: ${JSON.stringify(junk)}`);
    }

    assert.equal((await main.call('disk-usage-trash', { path: path.join(one, 'keep.bin') })).ok, true);
    const args = main.execs[main.execs.length - 1];
    assert.equal(args[args.indexOf('--root') + 1], one, 'the trash gets the disk that holds the item');
  } finally {
    if (fs.existsSync(locked)) fs.chmodSync(locked, 0o700);
    main.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('both shells offer diskUsageCheck(paths) on the same channel', async () => {
  const invoked = [];
  let electronApi = null;
  const electron = {
    contextBridge: { exposeInMainWorld: (_name, api) => { electronApi = api; } },
    ipcRenderer: {
      invoke: (...a) => { invoked.push(a); return Promise.resolve({ ok: true }); }, send() {}, on() {}, removeListener() {},
    },
    webFrame: { getZoomLevel: () => 0, setZoomLevel() {} },
  };
  const load = Module._load;
  Module._load = function (request, ...rest) { return request === 'electron' ? electron : load.call(this, request, ...rest); };
  try {
    require('../preload.js');
  } finally {
    Module._load = load;
  }
  assert.equal(typeof electronApi.diskUsageCheck, 'function', 'preload.js');
  await electronApi.diskUsageCheck(['/data/a']);
  assert.deepEqual(invoked[invoked.length - 1], ['disk-usage-check', { paths: ['/data/a'] }]);

  const calls = [];
  const window = {
    __TAURI__: {
      core: { invoke: (_c, p) => { calls.push(JSON.stringify(p)); return Promise.resolve({ ok: true }); } },
      webviewWindow: { getCurrentWebviewWindow: () => ({ listen: () => Promise.resolve(() => {}) }) },
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(RENDERER, 'tauri-bridge.js'), 'utf8'),
    { window, localStorage: { getItem: () => null, setItem() {} } });
  assert.equal(typeof window.rog.diskUsageCheck, 'function', 'tauri-bridge.js');
  await window.rog.diskUsageCheck(['/data/a']);
  assert.equal(calls[calls.length - 1], JSON.stringify({ channel: 'disk-usage-check', args: [{ paths: ['/data/a'] }] }));
  const rust = fs.readFileSync(path.join(__dirname, '..', 'src-tauri', 'src', 'commands.rs'), 'utf8');
  assert.match(rust, /"disk-usage-check"\s*=>/, 'the Tauri shell answers the call');
});
