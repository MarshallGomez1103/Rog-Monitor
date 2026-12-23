'use strict';
// The Servers page: the SSH fleet drawn inside #page-srv, connected only while the page is on screen.
//
// Smallest interface these tests rely on:
//  - index.html loads every script before app.js, and app.js creates the page as it does today.
//  - The bridge is the one of today: fleetStart, fleetStop, fleetCommand, onFleetUpdate, onFleetState.
//    onFleetUpdate and onFleetState may return no function.
//  - Everything of the fleet is inside #page-srv. Existing hooks stay: .fleet-card[data-alias],
//    button[data-cmd="retry"|"silence"][data-alias]. A click or Enter on the card opens it, as today.
//  - When the fleet cannot be read (start rejects or answers {ok:false}, the process stops, or no
//    reading in 10 s, even when the start answered ok) the page offers a button named "Try again" (English) that calls fleetStart again.
//    While it waits the page says Connecting, Loading or Reading.
//  - #servers-btn, clicked, ends on the page.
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

/* ---------- a fake fleet ---------- */

const FRAME = {
  servers: [
    {
      alias: 'nas-home', host: '192.0.2.10', state: 'online', mode: 'full',
      card: { cpu: 12.3, ram: 40, disk: 61, temp: 49, load: 0.5, uptime_h: 3.2, model: 'Xeon' },
      disks: [{ mount: '/srv/data', percent: 61, used_gb: 610, total_gb: 1000 }],
      procs: [{ pid: 7, name: 'nginx', cpu: 2.5, mem_mb: 100 }],
      alarms: [], limits: { cpu: 95 },
    },
    { alias: 'lab-box', host: '192.0.2.11', state: 'unreachable' },
  ],
};

function fleet({ start = () => Promise.resolve({ ok: true }), unsubscribes = true } = {}) {
  const log = { start: 0, stop: 0, commands: [] };
  const subs = { update: new Set(), state: new Set() };
  const on = (kind) => (cb) => { subs[kind].add(cb); return unsubscribes ? () => subs[kind].delete(cb) : undefined; };
  return {
    log,
    subs,
    rog: {
      fleetStart: () => { log.start += 1; return start(); },
      fleetStop: () => { log.stop += 1; return Promise.resolve({ ok: true }); },
      fleetCommand: (cmd, alias) => { log.commands.push(`${cmd} ${alias}`); return Promise.resolve({ ok: true }); },
      onFleetUpdate: on('update'),
      onFleetState: on('state'),
    },
    async send(kind, value) {
      for (const cb of [...subs[kind]]) cb(value);
      await settle();
    },
  };
}

// The page is open and shows the servers of one frame.
async function connected(options) {
  const f = fleet(options);
  const app = await bootApp(f.rog);
  await app.open('srv');
  await f.send('update', FRAME);
  assert.match(app.shown('srv'), /nas-home/, 'the servers are drawn inside the page');
  return { app, f };
}

const card = (app, alias) => app.find('srv', `.fleet-card[data-alias="${alias}"]`);

/* ---------- tests ---------- */

test('opening Servers draws the fleet inside the page, with no dialog, no Close button and no focus trap', async () => {
  const { app, f } = await connected();
  assert.equal(app.active(), 'srv');
  assert.equal(f.log.start, 1, 'entering connects once');
  assert.match(app.shown('srv'), /lab-box/);
  app.assertPlainPage('srv', /^servers$/i);
  await app.wait(11000);
  assert.equal(app.button('srv', 'Try again'), null, 'a fleet that answered is not an error');
  card(app, 'nas-home').focus();
  app.press('Escape');
  await settle();
  assert.equal(app.active(), 'srv');
  assert.match(app.shown('srv'), /nas-home/);
  assert.equal(f.log.stop, 0, 'Escape keeps the connections');
  const oldWords = {
    es: 'al cerrar esta ventana', en: 'close this window', fr: 'avec cette fenêtre', it: 'con questa finestra',
    pt: 'fechar esta janela', zh: '关闭此窗口', ja: 'このウィンドウを閉じる', ko: '이 창을 닫으면',
  };
  for (const [lang, old] of Object.entries(oldWords)) {
    app.win.i18n.set(lang);
    assert.match(app.shown('srv'), /nas-home/, `${lang}: still drawn`);
    assert.ok(!app.shown('srv').includes(old), `${lang}: the note still speaks of a window`);
  }
});

test('a server still opens its disks and processes, and Retry and Silence still send their command', async () => {
  const { app, f } = await connected();
  assert.doesNotMatch(app.shown('srv'), /nginx/);
  await app.click(card(app, 'nas-home'), 'the server card');
  assert.match(app.shown('srv'), /nginx/);
  assert.match(app.shown('srv'), /\/srv\/data/);
  app.press('Enter', card(app, 'nas-home'));
  assert.doesNotMatch(app.shown('srv'), /nginx/, 'Enter closes the detail too');
  // Retry and Silence are on the card or in its detail
  if (!app.find('srv', 'button[data-cmd="retry"][data-alias="lab-box"]')) await app.click(card(app, 'lab-box'), 'the card');
  await app.click(app.find('srv', 'button[data-cmd="retry"][data-alias="lab-box"]'), 'Retry');
  await app.click(app.find('srv', 'button[data-cmd="silence"][data-alias="lab-box"]'), 'Silence');
  assert.equal(f.log.commands.join(', '), 'retry lab-box, silence lab-box');
});

test('without any server the page gives the first step', async () => {
  const f = fleet();
  const app = await bootApp(f.rog);
  await app.open('srv');
  await f.send('update', { servers: [] });
  assert.ok(app.button('srv', 'Add server') || /monitor --fleet-add NAME user@host/.test(app.shown('srv')),
    'a button to add one, or the exact command');
});

test('a fleet that cannot start, stops by itself or never answers in 10 s offers Try again, without internal codes', async () => {
  const failures = {
    'the start rejects': { start: () => Promise.reject(new Error('spawn ENOENT /usr/bin/python3')) },
    'the start answers not ok': { start: () => Promise.resolve({ ok: false, reason: 'spawn_failed' }) },
    'the process stops': { stops: true },
  };
  for (const [what, { start, stops }] of Object.entries(failures)) {
    const f = fleet({ start });
    const app = await bootApp(f.rog);
    await app.open('srv');
    if (stops) {
      await f.send('update', FRAME);
      await f.send('state', { running: false, reason: 'exited', code: 1 });
    }
    assert.ok(app.button('srv', 'Try again'), `${what}: "Try again" is offered`);
    assert.doesNotMatch(app.shown('srv'), /ENOENT|spawn|\/usr\/|exited/i, `${what}: no internal detail`);
    await app.click(app.button('srv', 'Try again'), '"Try again"');
    assert.equal(f.log.start, 2, `${what}: it starts again`);
  }
  const silences = {
    'the start never settles': () => new Promise(() => {}),
    'it starts but no reading arrives': () => Promise.resolve({ ok: true }),
  };
  for (const [what, first] of Object.entries(silences)) {
    let calls = 0;
    const f = fleet({ start: () => { calls += 1; return calls === 1 ? first() : Promise.resolve({ ok: true }); } });
    const app = await bootApp(f.rog);
    await app.open('srv');
    assert.match(app.shown('srv'), /Connecting|Loading|Reading/i, `${what}: the page says it is loading`);
    assert.equal(app.button('srv', 'Try again'), null, what);
    await app.wait(10500);
    assert.ok(app.button('srv', 'Try again'), `${what}: "Try again" is offered`);
    assert.doesNotMatch(app.shown('srv'), /(Connecting|Loading|Reading)[^.]*…/i, `${what}: it no longer looks like loading`);
    await app.click(app.button('srv', 'Try again'), '"Try again"');
    assert.equal(f.log.start, 2, what);
    await f.send('update', FRAME);
    assert.match(app.shown('srv'), /nas-home/);
    assert.equal(app.button('srv', 'Try again'), null, 'the error leaves when the data arrives');
  }
});

test('leaving the page or closing the app closes the connections, and coming back starts them again', async () => {
  for (const unsubscribes of [true, false]) {
    const note = unsubscribes ? 'bridge with unsubscribe' : 'bridge without unsubscribe';
    const { app, f } = await connected({ unsubscribes });
    let stops = f.log.stop;
    await app.open('sum');
    assert.ok(f.log.stop > stops, `${note}: leaving closes`);
    if (unsubscribes) assert.equal(f.subs.update.size + f.subs.state.size, 0, 'nothing stays subscribed');
    await app.open('srv');
    assert.equal(f.log.start, 2, `${note}: coming back connects again`);
    await f.send('update', { servers: [{ alias: 'new-box', state: 'connecting' }] });
    assert.match(app.shown('srv'), /new-box/, note);
    stops = f.log.stop;
    app.win.dispatchEvent({ type: 'pagehide' });
    await settle();
    assert.ok(f.log.stop > stops, `${note}: closing the app closes`);
  }
});

test('the Servers button goes to the page', async () => {
  const f = fleet();
  const app = await bootApp(f.rog);
  assert.equal(f.log.start, 0, 'nothing connects before the visit');
  await app.click(app.env.el('servers-btn'), 'the Servers button');
  assert.equal(app.active(), 'srv');
  assert.equal(f.log.start, 1);
  await f.send('update', FRAME);
  assert.match(app.shown('srv'), /nas-home/);
});

test('the visual run has demo servers', async () => {
  const demo = demoBridge(['fleetStart', 'fleetStop', 'onFleetUpdate', 'onFleetState']);
  const app = await bootApp(demo.rog);
  demo.clock.win = app.win;
  await app.open('srv');
  await app.wait(5000);
  assert.ok(app.find('srv', '.fleet-card[data-alias]'), 'a demo server is shown');
  assert.equal(app.button('srv', 'Try again'), null);
});
