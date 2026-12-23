'use strict';
// The Servers page: a title row with "Add server", then one card per server; a small dialog adds one.
//
// Smallest interface these tests rely on:
//  - header.v25-page-head of #page-srv holds the h1 and, after it, a button named "Add server"
//    (English). With readings and no add in course, nothing else but the cards is visible in the page.
//  - A card is .fleet-card[data-alias]; a click or Enter opens it, as today. Its state in words is
//    .fleet-state. Each bar is a .fleet-bar whose child carries the width in percent. CPU before RAM.
//    Every closed card has both rows and both bars; "—" and an empty bar mean no reading. Buttons
//    (Retry, Silence) are in the opened card. Any server opens, also an offline one.
//  - .fleet-grid is styled in styles/v25-servers.css.
//  - The dialog is [role="dialog"][aria-modal="true"] (shown and hidden with `hidden` or .hidden, or
//    added and removed; no showModal). Inputs named alias, target, port and identity, each labelled.
//    button[type="submit"] confirms (inside a <form> or with its own click handler); a button named
//    "Cancel" closes it. Read the fields with .value (no FormData, no form.elements). An error is a
//    [role="alert"] inside it. modal-focus.js does not run here: the page gives the focus back itself.
//  - rog.fleetAdd({alias, target, identity?}) answers {ok}. It calls the channel "fleet-add" with
//    that object, in preload.js, renderer/tauri-bridge.js and src-tauri/src/commands.rs.
//  - main.js runs `python -m rog_monitor --fleet-add ALIAS TARGET [--fleet-key PATH]` with
//    child_process execFile or spawn, an argument list and no shell, and answers {ok}.
//  - The running fleet reads the server list only when it starts: after adding, stop and start it.
//  - fleet-view.test.js draws into a tiny document (createElement, setAttribute, append,
//    addEventListener, textContent): keep fleet-view's enter() within it, or put the button and the
//    dialog in v25-page-servers.js.
//  - The test document is one small DOM; selectors are tag, #id, .class, [attr], [attr="v"],
//    :not([attr]) and descendants; no ">".
const test = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const Module = require('node:module');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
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
    get value() { return this.typed ?? this.attrs.value ?? ''; }
    set value(v) { this.typed = String(v); }
    requestSubmit() { dispatch(this, 'submit'); }
    reset() { for (const el of this.querySelectorAll('input, textarea, select')) el.typed = undefined; }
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
    // As in a browser, a submit button inside a form also submits it.
    click() {
      if (this.disabled) return;
      const ev = dispatch(this, 'click');
      const form = this.tagName === 'BUTTON' && (this.attrs.type || 'submit') === 'submit' && this.closest('form');
      if (form && !ev.defaultPrevented) dispatch(form, 'submit');
    }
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

/* ---------- a fake fleet ---------- */

const LANGS = ['es', 'en', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];

const NAS = {
  alias: 'nas-home', host: '192.0.2.10', state: 'online', mode: 'full',
  card: { cpu: 12.3, ram: 40, disk: 61, temp: 49, load: 0.52, uptime_h: 312.4, model: 'Xeon' },
  disks: [{ mount: '/srv/data', percent: 61, used_gb: 610, total_gb: 1000 }],
  procs: [{ pid: 7, name: 'nginx', cpu: 2.5, mem_mb: 100 }],
  alarms: [], limits: { cpu: 95, ram: 90, disk: 90, temp: 90 },
};
// online, with an alarm and no RAM reading
const WEB = {
  alias: 'web-01', host: '192.0.2.24', state: 'online', mode: 'full',
  card: { cpu: 71, ram: null, disk: 93 }, alarms: ['disk 93%'], limits: { cpu: 95, ram: 90, disk: 90 },
};
const LAB = { alias: 'lab-box', host: '192.0.2.11', state: 'unreachable' };
const NEW = { alias: 'web-02', host: 'host.example', state: 'connecting' };
const frame = (...servers) => ({ servers });

// `answers` are what fleetAdd returns, one per call; after them it says ok.
function fleet(answers = []) {
  const log = { calls: [], added: [], commands: [] };
  const subs = { update: new Set() };
  return {
    log,
    rog: {
      fleetStart: () => { log.calls.push('start'); return Promise.resolve({ ok: true }); },
      fleetStop: () => { log.calls.push('stop'); return Promise.resolve({ ok: true }); },
      fleetCommand: (cmd, alias) => { log.commands.push(`${cmd} ${alias}`); return Promise.resolve({ ok: true }); },
      fleetAdd: (data) => {
        log.added.push({ ...data });
        const next = answers.shift();
        return next ? next() : Promise.resolve({ ok: true });
      },
      onFleetUpdate: (cb) => { subs.update.add(cb); return () => subs.update.delete(cb); },
      onFleetState: () => () => {},
    },
    async send(value) {
      for (const cb of [...subs.update]) cb(value);
      await settle();
    },
  };
}

// The page is open and shows the servers of one frame.
async function connected({ answers, servers = [NAS, WEB, LAB] } = {}) {
  const f = fleet(answers);
  const app = await bootApp(f.rog);
  await app.open('srv');
  await f.send(frame(...servers));
  return { app, f };
}

const card = (app, alias) => {
  const found = app.find('srv', `.fleet-card[data-alias="${alias}"]`);
  assert.ok(found, `the card of ${alias} is shown`);
  return found;
};
const textOf = (app, el) => app.dom.textOf(el);
const stateOf = (app, alias) => {
  const state = card(app, alias).querySelector('.fleet-state');
  assert.ok(state, `${alias}: the state is written on the card`);
  return state.textContent.trim();
};
const tracks = (app, el) => el.querySelectorAll('.fleet-bar').filter(app.dom.visible);
// Widths of the bars that show something.
const widths = (app, el) => tracks(app, el).map((bar) => {
  const fill = bar.children[0];
  if (!fill) return 0;
  return parseFloat(fill.style.width || /width:\s*([\d.]+)%/.exec(fill.getAttribute('style') || '')?.[1] || '0');
}).filter((w) => w > 0);

const head = (app) => app.page('srv').querySelector('.v25-page-head');
const addButton = (app) => {
  const button = app.button('srv', 'Add server');
  assert.ok(button, 'the page offers "Add server"');
  return button;
};
const dialogs = (app) => app.dom.body.querySelectorAll('[role="dialog"][aria-modal="true"]').filter(app.dom.visible);

async function openDialog(app) {
  await app.click(addButton(app), '"Add server"');
  assert.equal(dialogs(app).length, 1, '"Add server" opens one dialog');
  return dialogs(app)[0];
}
const field = (dialog, name) => {
  const input = dialog.querySelector(`input[name="${name}"]`);
  assert.ok(input, `the dialog has the field "${name}"`);
  return input;
};
const labelOf = (dialog, input) => (input.getAttribute('aria-label')
  || (input.id && dialog.querySelector(`label[for="${input.id}"]`)?.textContent)
  || input.closest('label')?.textContent || '').trim();
function fill(app, dialog, values) {
  for (const [name, value] of Object.entries(values)) {
    const input = field(dialog, name);
    input.value = value;
    app.dom.dispatch(input, 'input');
    app.dom.dispatch(input, 'change');
  }
}
const confirm = async (app, dialog) => app.click(dialog.querySelector('button[type="submit"]'), 'the confirm button');

/* ---------- the page ---------- */

test('the title row has "Add server" and below it there are only the server cards', async () => {
  const { app } = await connected();
  const button = addButton(app);
  assert.ok(head(app).contains(button), '"Add server" is in the title row');
  const order = head(app).querySelectorAll('h1, button').filter(app.dom.visible).map((el) => el.tagName);
  assert.deepEqual(order, ['H1', 'BUTTON'], 'title first, then the button');
  let rest = app.shown('srv');
  for (const alias of ['nas-home', 'web-01', 'lab-box']) rest = rest.replace(textOf(app, card(app, alias)), '');
  assert.equal(rest.replace(/\s+/g, ''), 'ServersAddserver', 'no subtitle and no footer note');
  for (const lang of LANGS.filter((l) => l !== 'en')) {
    app.win.i18n.set(lang);
    const name = head(app).querySelectorAll('button').filter(app.dom.visible).map((b) => b.textContent.trim()).join('');
    assert.ok(name && name !== 'Add server', `${lang}: the button is translated`);
  }
});

test('a closed card shows the name, the state, CPU and RAM with their bars, and nothing else', async () => {
  const { app } = await connected();
  const nas = card(app, 'nas-home');
  const text = textOf(app, nas);
  assert.match(stateOf(app, 'nas-home'), /^online$/i);
  const at = [/nas-home/, /online/i, /CPU\s*12(\.3)?\s*%/, /RAM\s*40(\.0)?\s*%/].map((re) => text.search(re));
  assert.ok(at.every((pos) => pos >= 0), `name, state, CPU and RAM are written: ${text}`);
  assert.deepEqual([...at].sort((a, b) => a - b), at, `in that order: ${text}`);
  const bars = widths(app, nas);
  assert.equal(bars.length, 2, 'one bar for CPU and one for RAM');
  assert.ok(Math.abs(bars[0] - 12.3) < 0.5 && Math.abs(bars[1] - 40) < 0.5, `bar widths ${bars}`);
  assert.doesNotMatch(text, /192\.0\.2\.10|Xeon|Disk|Temp|Load|312|49(\.0)?\s*°C/, 'the rest is in the detail');
  for (const alias of ['nas-home', 'web-01', 'lab-box']) {
    const buttons = card(app, alias).querySelectorAll('button').filter(app.dom.visible);
    assert.equal(buttons.length, 0, `${alias}: a closed card has no buttons`);
  }
});

test('the state is in words: an alarm says so, a missing reading is a dash, an offline server has no made-up zero', async () => {
  const { app } = await connected();
  assert.match(stateOf(app, 'web-01'), /alert|alarm/i, 'an alarmed server does not just say "online"');
  assert.match(textOf(app, card(app, 'web-01')), /RAM\s*—/);
  assert.equal(tracks(app, card(app, 'web-01')).length, 2, 'the card keeps both bars');
  assert.equal(widths(app, card(app, 'web-01')).length, 1, 'the bar without a reading is empty');
  assert.match(stateOf(app, 'lab-box'), /unreachable|offline/i);
  assert.match(textOf(app, card(app, 'lab-box')), /CPU\s*—[\s\S]*RAM\s*—/, 'an offline card keeps both rows');
  assert.doesNotMatch(textOf(app, card(app, 'lab-box')), /\d\s*%/);
  assert.equal(tracks(app, card(app, 'lab-box')).length, 2);
  assert.equal(widths(app, card(app, 'lab-box')).length, 0, 'both empty');
});

test('the cards go three per row', () => {
  const css = fs.readFileSync(path.join(RENDERER, 'styles', 'v25-servers.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selector]) => /#page-srv\b[^,]*\.fleet-grid\b/.test(selector));
  assert.ok(rules.some(([, , body]) => /grid-template-columns:\s*repeat\(\s*3\s*,/.test(body)),
    '#page-srv .fleet-grid has three columns');
});

test('opening a card gives everything else the server sent, and Silence', async () => {
  const { app, f } = await connected();
  assert.doesNotMatch(textOf(app, card(app, 'nas-home')), /Xeon/, 'closed, the card does not carry the detail');
  await app.click(card(app, 'nas-home'), 'the server card');
  const detail = textOf(app, card(app, 'nas-home'));
  for (const fact of [/192\.0\.2\.10/, /Xeon/, /\/srv\/data/, /nginx/, /Disk/, /49(\.0)?\s*°C/, /0\.52/, /312/]) {
    assert.match(detail, fact);
  }
  await app.click(card(app, 'web-01'), 'the alarmed card');
  assert.match(textOf(app, card(app, 'web-01')), /disk 93%/, 'the alarm says what is wrong');
  await app.click(app.find('srv', 'button[data-cmd="silence"][data-alias="web-01"]'), 'Silence');
  await app.click(card(app, 'lab-box'), 'the offline card');
  assert.match(textOf(app, card(app, 'lab-box')), /192\.0\.2\.11/, 'an offline server opens too');
  await app.click(app.find('srv', 'button[data-cmd="retry"][data-alias="lab-box"]'), 'Retry');
  assert.ok(app.find('srv', 'button[data-cmd="silence"][data-alias="lab-box"]'), 'Silence is there too');
  assert.equal(f.log.commands.join(', '), 'silence web-01, retry lab-box');
});

/* ---------- adding a server ---------- */

test('"Add server" opens a dialog with four labelled fields; Escape and Cancel close it and send nothing', async () => {
  const { app, f } = await connected();
  for (const how of ['Escape', 'Cancel']) {
    const button = addButton(app);
    button.focus();
    const dialog = await openDialog(app);
    for (const name of ['alias', 'target', 'port', 'identity']) {
      assert.ok(labelOf(dialog, field(dialog, name)), `${name} has a label`);
    }
    assert.ok(dialog.contains(app.focused()), 'the focus goes into the dialog');
    // a reading arrives while the person types
    fill(app, dialog, { alias: 'half typed' });
    field(dialog, 'alias').focus();
    await f.send(frame({ ...NAS, card: { ...NAS.card, cpu: 30 } }, WEB, LAB));
    assert.equal(field(dialogs(app)[0], 'alias').value, 'half typed', 'what was typed stays');
    assert.ok(dialog.contains(app.focused()), 'and so does the focus');
    if (how === 'Escape') app.press('Escape');
    else dialog.querySelectorAll('button').find((b) => b.textContent.trim() === 'Cancel').click();
    await settle();
    assert.equal(dialogs(app).length, 0, `${how} closes the dialog`);
    assert.ok(app.focused() === addButton(app), `${how}: the focus is back on "Add server"`);
  }
  assert.equal(f.log.added.length, 0, 'nothing is added');
  assert.deepEqual(f.log.calls, ['start'], 'the connections are left alone');
  const english = textOf(app, await openDialog(app));
  app.press('Escape');
  await settle();
  for (const lang of ['es', 'zh']) {
    app.win.i18n.set(lang);
    await app.click(head(app).querySelector('button'), `"Add server" in ${lang}`);
    assert.equal(dialogs(app).length, 1, lang);
    assert.notEqual(textOf(app, dialogs(app)[0]), english, `${lang}: the dialog is translated`);
    app.press('Escape');
    await settle();
  }
});

test('adding sends name, user@computer with port and key; the page says the next step and shows the new server', async () => {
  const cases = [
    { typed: {}, target: /^deploy@host\.example(:22)?$/, identity: null },
    { typed: { port: '2222', identity: '/home/demo/.ssh/id_demo' }, target: /^deploy@host\.example:2222$/, identity: '/home/demo/.ssh/id_demo' },
  ];
  for (const { typed, target, identity } of cases) {
    const { app, f } = await connected({ servers: [NAS] });
    assert.doesNotMatch(textOf(app, app.dom.body), /fingerprint/i);
    const dialog = await openDialog(app);
    fill(app, dialog, { alias: 'web-02', target: 'deploy@host.example', ...typed });
    await confirm(app, dialog);
    assert.equal(f.log.added.length, 1);
    const sent = f.log.added[0];
    assert.equal(sent.alias, 'web-02');
    assert.match(sent.target, target);
    assert.equal(sent.identity || null, identity);
    assert.deepEqual(Object.keys(sent).filter((k) => !['alias', 'target', 'identity'].includes(k)), []);
    assert.equal(dialogs(app).length, 0, 'the dialog closes');
    assert.deepEqual(f.log.calls.slice(-2), ['stop', 'start'], 'the fleet starts again to read the new list');
    await f.send(frame(NAS, NEW));
    card(app, 'web-02');
    assert.match(textOf(app, app.dom.body), /fingerprint/i, 'the next step: check its fingerprint');
    assert.deepEqual(f.log.commands, [], 'nothing is accepted for the person');
  }
});

test('a server that cannot be added keeps the dialog and what was typed, without internal detail', async () => {
  let release = null;
  const { app, f } = await connected({
    servers: [NAS],
    answers: [
      () => Promise.resolve({ ok: false, err: 'rog-monitor: invalid host (/home/demo/.config)' }),
      () => Promise.reject(new Error('Command failed: /usr/bin/python3 -m rog_monitor --fleet-add')),
      () => new Promise((resolve) => { release = resolve; }),
    ],
  });
  const dialog = await openDialog(app);
  fill(app, dialog, { alias: 'web-02', target: 'deploy@host.example' });
  for (const [tries, what] of ['refused', 'broken'].entries()) {
    await confirm(app, dialog);
    assert.equal(f.log.added.length, tries + 1);
    assert.equal(dialogs(app).length, 1, `${what}: the dialog stays`);
    assert.equal(field(dialog, 'alias').value, 'web-02');
    assert.equal(field(dialog, 'target').value, 'deploy@host.example');
    const alert = dialog.querySelector('[role="alert"]');
    assert.ok(alert && app.dom.visible(alert) && textOf(app, alert).trim(), `${what}: it says what happened`);
    assert.doesNotMatch(textOf(app, app.dom.body), /rog-monitor:|\/home\/|\/usr\/|Command failed|fleet-add/);
    assert.deepEqual(f.log.calls, ['start'], `${what}: the connections are left alone`);
  }
  await confirm(app, dialog);
  await confirm(app, dialog);
  assert.equal(f.log.added.length, 3, 'a second press while adding sends nothing');
  release({ ok: true });
  await settle();
  assert.equal(dialogs(app).length, 0, 'the retry worked');
});

/* ---------- from the page to the fleet command ---------- */

const DESKTOP = path.resolve(__dirname, '..');
const MAIN_PATH = path.join(DESKTOP, 'main.js');
const PRELOAD_PATH = path.join(DESKTOP, 'preload.js');
const read = (...parts) => fs.readFileSync(path.join(DESKTOP, ...parts), 'utf8');
const DATA = { alias: 'web 02; true', target: 'deploy@host.example:2222', identity: '/home/demo/.ssh/id demo' };

function withElectron(electron, load) {
  const prevLoad = Module._load;
  Module._load = function (request) {
    if (request === 'electron') return electron;
    return prevLoad.apply(this, arguments);
  };
  try {
    return load();
  } finally {
    Module._load = prevLoad;
  }
}

test('fleetAdd() takes the data to the channel "fleet-add" in both shells', async () => {
  const invokes = [];
  let api = null;
  withElectron({
    contextBridge: { exposeInMainWorld: (_name, value) => { api = value; } },
    ipcRenderer: { invoke: (...call) => { invokes.push(call); return Promise.resolve({ ok: true }); }, send() {}, on() {}, removeListener() {} },
    webFrame: { getZoomLevel: () => 0, setZoomLevel() {} },
  }, () => {
    delete require.cache[PRELOAD_PATH];
    require(PRELOAD_PATH);
    delete require.cache[PRELOAD_PATH];
  });
  assert.equal(typeof api.fleetAdd, 'function', 'window.rog.fleetAdd is missing');
  await api.fleetAdd(DATA);
  assert.deepEqual(invokes, [['fleet-add', DATA]]);

  const calls = [];
  const window = {
    __TAURI__: {
      core: { invoke: (cmd, payload) => { calls.push(JSON.stringify([cmd, payload])); return Promise.resolve({ ok: true }); } },
      webviewWindow: { getCurrentWebviewWindow: () => ({ listen: () => Promise.resolve(() => {}) }) },
    },
  };
  const localStorage = { getItem: () => null, setItem() {} };
  vm.runInNewContext(read('renderer', 'tauri-bridge.js'), { window, localStorage, Object, Math, Promise, parseFloat, String });
  assert.equal(typeof window.rog.fleetAdd, 'function', 'the Tauri bridge has no fleetAdd');
  await window.rog.fleetAdd(DATA);
  assert.match(calls.join(), /"fleet-add"/);
  assert.match(read('src-tauri', 'src', 'commands.rs'), /"fleet-add"\s*=>/, 'the Tauri shell answers it');
});

// main.js with a fake Electron, fake processes and a temporary HOME; the app never gets ready.
function loadMain(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rog-fleet-add-'));
  const env = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME };
  process.env.HOME = home;
  process.env.XDG_CONFIG_HOME = path.join(home, '.config');
  const names = ['exec', 'execSync', 'execFile', 'execFileSync', 'spawn', 'spawnSync'];
  const prev = Object.fromEntries(names.map((n) => [n, cp[n]]));
  const handlers = {};
  const calls = [];
  const state = { code: 0 };
  const child = () => Object.assign(new (require('node:events'))(), {
    stdout: Object.assign(new (require('node:events'))(), { setEncoding() {} }),
    stderr: Object.assign(new (require('node:events'))(), { setEncoding() {} }),
    stdin: Object.assign(new (require('node:events'))(), { write: () => true, end() {} }),
    kill: () => true,
  });
  const noShell = () => { throw new Error('a shell or blocking call was used'); };
  Object.assign(cp, { exec: noShell, execSync: noShell, execFileSync: noShell });
  cp.spawnSync = () => ({ status: 1, stdout: '', stderr: '' });
  cp.execFile = (cmd, args, opts, cb) => {
    const done = typeof opts === 'function' ? opts : cb;
    calls.push({ cmd: path.basename(cmd), args: [...args], opts: typeof opts === 'function' ? {} : opts || {} });
    const err = state.code ? Object.assign(new Error(`Command failed: ${cmd}`), { code: state.code }) : null;
    process.nextTick(() => done && done(err, '', state.code ? 'rog-monitor: invalid host\n' : ''));
    return child();
  };
  cp.spawn = (cmd, args, opts = {}) => {
    calls.push({ cmd: path.basename(cmd), args: [...args], opts });
    const proc = child();
    const code = state.code;
    setImmediate(() => { proc.emit('exit', code); proc.emit('close', code); });
    return proc;
  };
  t.after(() => {
    Object.assign(cp, prev);
    delete require.cache[MAIN_PATH];
    for (const [key, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(home, { recursive: true, force: true });
  });
  withElectron({
    app: {
      isPackaged: false, setName() {}, setDesktopName() {}, getLocale: () => 'en-US', getPath: () => home,
      requestSingleInstanceLock: () => true, whenReady: () => new Promise(() => {}), on() {}, quit() {}, exit() {}, relaunch() {},
    },
    BrowserWindow: class {},
    ipcMain: { handle: (channel, fn) => { handlers[channel] = fn; }, on() {} },
    dialog: {},
    shell: {},
    screen: { on() {} },
    Tray: class {},
    Menu: { buildFromTemplate: (tpl) => tpl },
    nativeImage: {},
  }, () => {
    delete require.cache[MAIN_PATH];
    require(MAIN_PATH);
  });
  return { handlers, calls, state };
}

test('the app adds through the fleet command with an argument list, never a shell', async (t) => {
  const { handlers, calls, state } = loadMain(t);
  assert.equal(typeof handlers['fleet-add'], 'function', 'no handler on the fleet-add channel');
  const after = (args, flag, n) => args.slice(args.indexOf(flag) + 1, args.indexOf(flag) + 1 + n);
  for (const data of [DATA, { alias: 'web-02', target: 'deploy@host.example' }]) {
    calls.length = 0;
    const got = await handlers['fleet-add']({}, data);
    assert.equal(got.ok, true);
    assert.equal(calls.length, 1, 'one command');
    const [{ cmd, args, opts }] = calls;
    assert.match(cmd, /^python/);
    assert.ok(!opts.shell, 'no shell');
    assert.deepEqual(args.slice(0, 2), ['-m', 'rog_monitor']);
    assert.deepEqual(after(args, '--fleet-add', 2), [data.alias, data.target]);
    if (data.identity) assert.deepEqual(after(args, '--fleet-key', 1), [data.identity]);
    else assert.ok(!args.includes('--fleet-key'));
    assert.equal(args.length, data.identity ? 7 : 5, `nothing more is passed: ${args.join(' ')}`);
  }
  state.code = 2;
  assert.equal((await handlers['fleet-add']({}, DATA)).ok, false, 'a refused server is not reported as added');
  calls.length = 0;
  for (const bad of [undefined, null, 'web-02', {}, { alias: 'web-02' }, { target: 'deploy@host.example' },
    { alias: ['web-02'], target: 'deploy@host.example' }]) {
    assert.equal((await handlers['fleet-add']({}, bad)).ok, false, JSON.stringify(bad));
  }
  assert.equal(calls.length, 0, 'a malformed request runs nothing');
});
