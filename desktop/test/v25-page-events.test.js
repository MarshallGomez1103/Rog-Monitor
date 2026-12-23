'use strict';
// The Events page, used the way a person uses it, on the real app.js with the real markup of index.html.
//
// Smallest interface these tests rely on:
//  - #events-block and the #event-detail-modal dialog stay as they are in index.html; the block is
//    shown inside #page-ev. #events is the list: one direct child per event, showing its time (with
//    or without seconds), newest first. A click on the row (or on a button inside it) and Enter open
//    the detail; the row or that button takes the keyboard focus.
//  - A row shows, as visible words, the message and its kind, worded as the tab that selects it
//    ("Thermal", "System"). Its severity is told without colour: by words or a symbol, and named in
//    text, aria-label or title.
//  - Tabs are .v25-seg buttons in a .v25-segs group, one at a time, pressed state in aria-pressed,
//    the choice is kept.
//  - A detail shown in a dialog closes with Escape and gives the focus back.
//  - The export button and "Show more" are .v25-btn.
//  - Lost readings: app.js calls the page with update(null); the page then shows a line containing
//    "not being updated" (translated) until readings come back.
//  - Empty: "No events yet" plus a line saying what will appear. Before the first reading the page
//    claims neither, and after 10 s without one it stops looking like loading (the page's own timer).
//  - A throttling event explains throttling in its detail; a help note on the page, if there is
//    one, is short: under 240 characters in English.
//  - index.html and i18n.js need no change: the page registers any new text with i18n.register.
//
// Tests named "guard:" already hold and must keep holding.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createEnv, RENDERER } = require('./helpers/dom-shim.js');

const HTML = fs.readFileSync(path.join(RENDERER, 'index.html'), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
const SCRIPTS = [...HTML.matchAll(/<script\s+src="([^"]+)"/g)].map((m) => m[1]).filter((s) => s !== 'tauri-bridge.js');
const BOOT = SCRIPTS.slice(0, SCRIPTS.indexOf('app.js') + 1);
const BLOCK = /<article[^>]*id="events-block"[\s\S]*?<\/article>/.exec(HTML)[0];
const MODAL = /<div id="event-detail-modal"[\s\S]*?<\/button>\s*<\/div>\s*<\/div>/.exec(HTML)[0];
const LANGS = ['es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
// Ids of the rest of index.html (and the history charts app.js writes there): the shim answers for them.
// Any other id exists only once somebody creates it, as in a browser.
const OTHER_IDS = new Set([...HTML.replace(BLOCK, '').replace(MODAL, '').matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
const RAW_KEY = /\b(v25|events?|list|toast)\.[a-z0-9_]+/;

/* ---------- a small DOM: the events markup, the shell and its pages ---------- */

const decode = (s) => String(s)
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
const encode = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const VOID = ['input', 'br', 'img', 'hr', 'meta', 'link', 'source', 'wbr'];
const kebab = (k) => `data-${String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;

// One compound selector: tag, #id, .class, [attr], [attr="value"] and :not(...).
function matchesOne(el, compound) {
  let rest = compound;
  const nots = [];
  rest = rest.replace(/:not\(([^)]*)\)/g, (_, inner) => { nots.push(inner); return ''; });
  if (nots.some((inner) => matchesOne(el, inner))) return false;
  const tag = /^[a-zA-Z][\w-]*/.exec(rest);
  if (tag && el.tagName !== tag[0].toUpperCase()) return false;
  rest = rest.slice(tag ? tag[0].length : 0);
  const attrs = [...rest.matchAll(/\[([\w-]+)(?:=["']?([^"'\]]*)["']?)?\]/g)];
  const bare = rest.replace(/\[[^\]]*\]/g, '');
  if (bare.includes(':')) return false;
  return [...bare.matchAll(/#([\w-]+)/g)].every((x) => el.attrs.id === x[1])
    && [...bare.matchAll(/\.([\w-]+)/g)].every((x) => el.classes().includes(x[1]))
    && attrs.every((x) => el.getAttribute(x[1]) !== null && (x[2] === undefined || el.getAttribute(x[1]) === x[2]));
}

function matchesChain(el, chain) {
  const parts = chain.trim().replace(/\s*>\s*/g, ' >').split(/\s+(?![^[(]*[\])])/);
  const walk = (node, i) => {
    const direct = parts[i].startsWith('>');
    if (!matchesOne(node, parts[i].replace(/^>/, ''))) return false;
    if (i === 0) return true;
    for (let c = node.parentNode; c && c.attrs; c = c.parentNode) {
      if (walk(c, i - 1)) return true;
      if (direct) break;
    }
    return false;
  };
  return walk(el, parts.length - 1);
}

function createDom() {
  const root = { activeElement: null, listeners: () => [] };

  // Runs the listeners from the target up to the document, like a bubbling event.
  function fire(target, type, extra = {}) {
    let stopped = false;
    const event = {
      type, target, defaultPrevented: false, bubbles: true, ...extra,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { stopped = true; },
    };
    for (let c = target; c && c.attrs && !stopped; c = c.parentNode) {
      event.currentTarget = c;
      for (const fn of [...(c.listeners[type] || [])]) fn.call(c, event);
      if (typeof c[`on${type}`] === 'function') c[`on${type}`](event);
    }
    if (!stopped) for (const fn of [...root.listeners(type)]) fn(event);
    return event;
  }

  const text = (value) => ({ text: String(value), parentNode: null, get textContent() { return this.text; }, set textContent(v) { this.text = String(v); } });

  class El {
    constructor(tag, attrs = {}) {
      this.tagName = String(tag).toUpperCase();
      this.attrs = { ...attrs };
      this.nodes = [];
      this.parentNode = null;
      this.listeners = {};
      this.style = { setProperty(k, v) { this[k] = v; }, getPropertyValue(k) { return this[k] || ''; }, removeProperty(k) { delete this[k]; } };
      this.value = this.attrs.value || '';
      this.checked = 'checked' in this.attrs;
      this.dataset = new Proxy(this, {
        get: (el, k) => el.attrs[kebab(k)],
        set: (el, k, v) => { el.attrs[kebab(k)] = String(v); return true; },
        deleteProperty: (el, k) => { delete el.attrs[kebab(k)]; return true; },
        has: (el, k) => kebab(k) in el.attrs,
      });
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
    get childNodes() { return this.nodes; }
    get childElementCount() { return this.children.length; }
    get firstChild() { return this.nodes[0] || null; }
    get lastChild() { return this.nodes[this.nodes.length - 1] || null; }
    get firstElementChild() { return this.children[0] || null; }
    get lastElementChild() { return this.children[this.children.length - 1] || null; }
    get nextElementSibling() { const s = this.parentNode?.children || []; return s[s.indexOf(this) + 1] || null; }
    get nextSibling() { const s = this.parentNode?.nodes || []; return s[s.indexOf(this) + 1] || null; }
    get parentElement() { return this.parentNode; }
    get isConnected() { for (let c = this; c; c = c.parentNode) if (c === body) return true; return false; }
    get hidden() { return 'hidden' in this.attrs; }
    set hidden(v) { if (v) this.attrs.hidden = ''; else delete this.attrs.hidden; }
    get disabled() { return 'disabled' in this.attrs; }
    set disabled(v) { if (v) this.attrs.disabled = ''; else delete this.attrs.disabled; }
    get tabIndex() { return Number(this.attrs.tabindex ?? (this.tagName === 'BUTTON' ? 0 : -1)); }
    set tabIndex(v) { this.attrs.tabindex = String(v); }
    get id() { return this.attrs.id || ''; }
    set id(v) { this.attrs.id = String(v); }
    get className() { return this.attrs.class || ''; }
    set className(v) { this.attrs.class = String(v); }
    getAttribute(n) { return Object.prototype.hasOwnProperty.call(this.attrs, n) ? this.attrs[n] : null; }
    setAttribute(n, v) { this.attrs[n] = String(v); }
    hasAttribute(n) { return this.getAttribute(n) !== null; }
    removeAttribute(n) { delete this.attrs[n]; }
    toggleAttribute(n, force) {
      const on = force === undefined ? !this.hasAttribute(n) : Boolean(force);
      if (on) this.attrs[n] = ''; else delete this.attrs[n];
      return on;
    }
    detach(node) { if (node.parentNode && node.parentNode.nodes) node.parentNode.nodes = node.parentNode.nodes.filter((n) => n !== node); }
    insertBefore(node, ref) {
      if (node.tagName === '#FRAGMENT') { for (const n of [...node.nodes]) this.insertBefore(n, ref); return node; }
      this.detach(node);
      node.parentNode = this;
      const at = this.nodes.indexOf(ref);
      this.nodes.splice(at < 0 ? this.nodes.length : at, 0, node);
      return node;
    }
    appendChild(node) { return this.insertBefore(node, null); }
    append(...nodes) { for (const n of nodes) this.appendChild(typeof n === 'string' ? text(n) : n); }
    prepend(...nodes) { const first = this.firstChild; for (const n of nodes) this.insertBefore(typeof n === 'string' ? text(n) : n, first); }
    before(...nodes) { for (const n of nodes) this.parentNode.insertBefore(typeof n === 'string' ? text(n) : n, this); }
    after(...nodes) { const next = this.nextSibling; for (const n of nodes) this.parentNode.insertBefore(typeof n === 'string' ? text(n) : n, next); }
    replaceWith(...nodes) { this.before(...nodes); this.remove(); }
    insertAdjacentElement(where, node) {
      if (where === 'beforebegin') this.before(node);
      else if (where === 'afterend') this.after(node);
      else if (where === 'afterbegin') this.prepend(node);
      else this.append(node);
      return node;
    }
    insertAdjacentHTML(where, html) {
      const box = new El('div');
      box.innerHTML = html;
      const nodes = [...box.nodes];
      if (where === 'beforebegin') this.before(...nodes);
      else if (where === 'afterend') this.after(...nodes);
      else if (where === 'afterbegin') this.prepend(...nodes);
      else this.append(...nodes);
    }
    removeChild(node) { this.detach(node); node.parentNode = null; return node; }
    replaceChild(node, old) { this.insertBefore(node, old); return this.removeChild(old); }
    cloneNode(deep) {
      const copy = new El(this.tagName, this.attrs);
      if (deep) copy.append(...this.nodes.map((n) => (n instanceof El ? n.cloneNode(true) : n.textContent)));
      return copy;
    }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    replaceChildren(...nodes) {
      for (const n of this.nodes) n.parentNode = null;
      this.nodes = [];
      this.append(...nodes);
    }
    get textContent() { return this.nodes.map((n) => n.textContent).join(''); }
    set textContent(v) { this.replaceChildren(); const s = String(v ?? ''); if (s) this.append(s); }
    get innerText() { return this.textContent; }
    set innerText(v) { this.textContent = v; }
    get innerHTML() {
      return this.nodes.map((n) => {
        if (!(n instanceof El)) return encode(n.textContent);
        const tag = n.tagName.toLowerCase();
        const attrs = Object.entries(n.attrs).map(([k, v]) => ` ${k}="${encode(v)}"`).join('');
        return VOID.includes(tag) ? `<${tag}${attrs}>` : `<${tag}${attrs}>${n.innerHTML}</${tag}>`;
      }).join('');
    }
    set innerHTML(html) {
      this.replaceChildren();
      const stack = [this];
      const re = /<(\/)?([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>|([^<]+|<)/g;
      let m;
      while ((m = re.exec(String(html ?? '')))) {
        const top = stack[stack.length - 1];
        if (m[4] !== undefined) { top.append(decode(m[4])); continue; }
        if (m[1]) {
          const at = stack.map((e) => e.tagName).lastIndexOf(m[2].toUpperCase());
          if (at > 0) stack.length = at;
          continue;
        }
        const attrs = {};
        const attrRe = /([^\s"'=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
        let a;
        while ((a = attrRe.exec(m[3]))) attrs[a[1]] = decode(a[2] ?? a[3] ?? a[4] ?? '');
        const el = top.appendChild(new El(m[2], attrs));
        if (!/\/\s*$/.test(m[3]) && !VOID.includes(m[2].toLowerCase())) stack.push(el);
      }
    }
    matches(selector) { return selector.split(',').some((chain) => matchesChain(this, chain)); }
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
    dispatchEvent(ev) { return !fire(this, ev.type, { key: ev.key, detail: ev.detail }).defaultPrevented; }
    click() { if (!this.disabled) fire(this, 'click'); }
    focus() { root.activeElement = this; }
    blur() {}
    scrollIntoView() {}
    getBoundingClientRect() { return { left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100, x: 0, y: 0 }; }
    getContext() { return new Proxy({}, { get: (t, k) => (k in t ? t[k] : (t[k] = () => ({ width: 0 }))), set: (t, k, v) => { t[k] = v; return true; } }); }
  }

  const body = new El('body');
  root.activeElement = body;
  const doc = {
    body,
    documentElement: new El('html', { lang: 'en' }),
    get activeElement() { return root.activeElement; },
    hidden: false,
    createElement: (tag) => new El(tag),
    createElementNS: (_ns, tag) => new El(tag),
    createTextNode: text,
    createDocumentFragment: () => new El('#fragment'),
    getElementById: (id) => body.querySelector(`#${id}`),
    querySelectorAll: (s) => body.querySelectorAll(s),
    querySelector: (s) => body.querySelector(s),
    addEventListener() {},
    removeEventListener() {},
  };
  const container = body.appendChild(new El('div', { id: 'shell-root' }));
  const seed = new El('div');
  seed.innerHTML = BLOCK + MODAL;
  for (const node of [...seed.children]) body.appendChild(node);
  return { doc, body, container, root, fire, El };
}

/* ---------- the real app ---------- */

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

const snapshot = (events) => ({
  version: '25.0.0', ppd_profile: 'balanced', cpu: { package: 61, max: 61, avg: 55 }, gpu: {}, sys: { disks: [] },
  sensors: [], fans: [], procs: [], events,
});

const shown = (el) => {
  for (let c = el; c && c.attrs; c = c.parentNode) {
    if (c.hidden || c.classList.contains('hidden') || c.classList.contains('dash-hidden') || c.style.display === 'none') return false;
  }
  return Boolean(el);
};
// The visible pieces of text under an element, in order.
const lines = (el) => {
  if (!el || !shown(el)) return [];
  return el.childNodes.flatMap((n) => (n.attrs ? lines(n) : [n.textContent.trim()])).filter(Boolean);
};
const words = (el) => lines(el).join(' ').replace(/\s+/g, ' ');

async function bootApp({ storage = new Map(), rog = {} } = {}) {
  const exported = [];
  const env = createEnv({
    rogDefault: { ok: true },
    rog: {
      getSettings: () => Promise.resolve({ appearance: { theme: 'neon', mode: 'dark' } }),
      appInfo: () => Promise.resolve({ appVersion: '1.0.0', coreVersion: '1.0.0', repo: '/tmp/rog' }),
      getAura: () => Promise.resolve({ available: false, profiles: [], modes: [] }),
      getFans: () => Promise.resolve({ available: false, fans: [] }),
      getAlerts: () => Promise.resolve({}),
      exportEvents: (content) => { exported.push(content); return Promise.resolve({ ok: true, path: 'events.txt' }); },
      ...rog,
    },
  });
  const win = env.window;
  const localStorage = {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
    clear: () => storage.clear(),
  };
  Object.assign(win, {
    localStorage,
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
  const advance = installClock(win);

  // The stub document of the shim serves the ids outside the events markup and the shell.
  const dom = createDom();
  const stubDoc = env.document;
  dom.root.listeners = (type) => stubDoc.listeners[type] || [];
  const stubById = stubDoc.getElementById.bind(stubDoc);
  const stubQuery = stubDoc.querySelector.bind(stubDoc);
  Object.defineProperty(stubDoc, 'activeElement', { configurable: true, get: () => dom.root.activeElement, set: (el) => { dom.root.activeElement = el; } });
  Object.assign(stubDoc, {
    hidden: false,
    body: dom.body,
    getElementById: (id) => dom.doc.getElementById(id) || (OTHER_IDS.has(id) || id.startsWith('chart-') ? stubById(id) : null),
    querySelector: (s) => dom.doc.querySelector(s) || (OTHER_IDS.has(/^#([\w-]+)/.exec(s)?.[1]) ? stubQuery(s) : null),
    querySelectorAll: (s) => dom.doc.querySelectorAll(s),
    createElement: dom.doc.createElement,
    createElementNS: dom.doc.createElementNS,
    createTextNode: dom.doc.createTextNode,
    createDocumentFragment: dom.doc.createDocumentFragment,
  });
  // One document: what is bound through container.ownerDocument hears the same events.
  dom.doc.addEventListener = stubDoc.addEventListener.bind(stubDoc);
  dom.doc.removeEventListener = stubDoc.removeEventListener.bind(stubDoc);

  env.load(...BOOT.slice(0, -1));
  let shell = null;
  const shellApi = win.RogV25Shell;
  const shellWin = { location: { href: 'http://localhost/index.html', search: '' }, history: { replaceState() {} } };
  win.RogV25Shell = {
    ...shellApi,
    createShell(opts) {
      shell = shellApi.createShell({ ...opts, document: dom.doc, window: shellWin, container: dom.container, storage: localStorage });
      return shell;
    },
  };
  env.load('app.js', 'event-detail.js');
  stubDoc.dispatchEvent({ type: 'DOMContentLoaded' });
  await settle();
  win.i18n.set('en');
  assert.ok(shell, 'app.js created the shell');

  const page = () => dom.doc.getElementById('page-ev');
  const list = () => dom.doc.getElementById('events');
  const buttons = () => (page()?.querySelectorAll('button') || []).filter(shown);
  const button = (label) => buttons().find((b) => label.test(words(b))) || null;
  const rows = () => (list()?.children || []).filter((li) => shown(li) && /\d\d:\d\d/.test(words(li)));
  const seg = (label) => (page()?.querySelectorAll('.v25-segs .v25-seg') || []).find((b) => label.test(words(b))) || null;
  const app = {
    win,
    dom,
    exported,
    page,
    list,
    rows,
    button,
    seg,
    text: () => words(page()),
    everything: () => words(dom.body),
    async click(el) {
      assert.ok(el, 'the control to click is there');
      dom.fire(el, 'click');
      await settle();
    },
    async press(el, key) {
      const event = dom.fire(el, 'keydown', { key });
      if (!event.defaultPrevented && el.tagName === 'BUTTON' && (key === 'Enter' || key === ' ')) dom.fire(el, 'click');
      await settle();
    },
    async filter(label) {
      const b = seg(label);
      assert.ok(b, `a .v25-seg filter ${label} inside .v25-segs`);
      await app.click(b);
    },
    async open() {
      await app.click(dom.doc.getElementById('v25-sidebar').querySelector('[data-v25-page="ev"]'));
    },
    async tick(events, ms = 1000) {
      advance(ms);
      env.pushStats(snapshot(events));
      await settle();
    },
    async wait(ms) {
      advance(ms);
      await settle();
    },
  };
  return app;
}

// The backend appends: oldest first.
const event = (second, level, message, category, source) => [
  `10:00:${String(second).padStart(2, '0')}`, level, message, category,
  ...(source ? [{ source, type: 'alert' }] : []),
];
const EVENTS = [
  event(1, 'info', 'Spinner reached a new speed', 'fan'), // old producer: no context
  event(2, 'warn', 'Chip went past 83 degrees', 'thermal', 'gpu'),
  event(3, 'crit', 'Package went past 95 degrees', 'thermal', 'cpu'),
  event(4, 'info', 'Odd <b>name</b> & more', 'info', 'system'),
];
const MANY = Array.from({ length: 25 }, (_, i) => event(i, 'info', `Entry number ${i}.`, 'power', 'power'));

async function withEvents(events = EVENTS, options) {
  const app = await bootApp(options);
  await app.tick(events);
  await app.open();
  return app;
}

const throttlingNote = (app) => (app.page()?.querySelectorAll('*') || [])
  .filter((el) => shown(el) && /throttling/i.test(words(el)) && !/Package|Chip/.test(words(el)))
  .map(words).sort((a, b) => a.length - b.length)
  .find((t) => t.length > 40);

/* ---------- tests ---------- */

const messages = (app) => app.rows().map((li) => EVENTS.find((e) => words(li).includes(e[2]))?.[2]);

test('each event shows its time, what happened, its kind, and its severity without colour', async () => {
  const app = await withEvents();
  assert.equal(app.rows().length, 4, 'the list is inside the page');
  const expected = [
    ['10:00', 'Odd <b>name</b> & more', /system/i],
    ['10:00', 'Package went past 95 degrees', /thermal/i],
    ['10:00', 'Chip went past 83 degrees', /thermal/i],
    ['10:00', 'Spinner reached a new speed', /thermal/i],
  ];
  expected.forEach(([time, message, kind], i) => {
    const row = words(app.rows()[i]);
    assert.ok(row.includes(time), `row ${i} shows ${time}`);
    assert.ok(row.includes(message), `row ${i} shows the message as written: ${row}`);
    const rest = row.replace(message, ' ');
    assert.match(rest, kind, `row ${i} names its kind: "${row}"`);
    assert.doesNotMatch(rest, RAW_KEY, `row ${i} shows no internal name`);
  });

  const twins = await withEvents(['info', 'warn', 'crit'].map((level, i) => event(i, level, 'Same words', 'thermal', 'cpu')));
  const marks = twins.rows().map((li) => words(li).replace(/\d\d:\d\d(:\d\d)?/, ''));
  assert.equal(new Set(marks).size, 3, `severity is visible without colour: ${marks.join(' | ')}`);
  ['crit', 'warn', 'info'].forEach((name, i) => {
    const li = twins.rows()[i];
    const said = [words(li), ...[li, ...li.querySelectorAll('*')].flatMap((el) => [el.getAttribute('aria-label'), el.getAttribute('title')])];
    assert.match(said.join(' '), new RegExp(name, 'i'), `row ${i} names its severity`);
  });
});

test('guard: the chosen tab is kept for the next start', async () => {
  const storage = new Map();
  const first = await withEvents(EVENTS, { storage });
  await first.filter(/^system$/i);
  assert.deepEqual(messages(first), ['Odd <b>name</b> & more']);

  const second = await withEvents(EVENTS, { storage });
  assert.deepEqual(messages(second), ['Odd <b>name</b> & more']);
});

test('guard: a click and Enter open the detail of an event, and a dialog gives the focus back', async () => {
  const app = await withEvents([event(1, 'warn', 'Spinner stood still', 'fan', 'fan')]);
  const title = app.win.t('event.explain.fan.title').toLowerCase();
  for (const way of ['click', 'Enter']) {
    const fresh = way === 'click' ? app : await withEvents([event(1, 'warn', 'Spinner stood still', 'fan', 'fan')]);
    const row = fresh.rows()[0];
    const target = row.querySelector('button') || row;
    assert.ok(target.tabIndex >= 0, 'the event can be reached with Tab');
    assert.ok(!fresh.everything().toLowerCase().includes(title), 'no detail before asking for it');
    target.focus();
    if (way === 'click') await fresh.click(target);
    else await fresh.press(target, 'Enter');
    assert.ok(fresh.everything().toLowerCase().includes(title), `${way} opens the detail`);

    const dialog = fresh.dom.body.querySelectorAll('[role="dialog"]').find((d) => shown(d) && words(d).toLowerCase().includes(title));
    if (dialog) {
      await fresh.press(fresh.dom.root.activeElement, 'Escape');
      assert.equal(shown(dialog), false, 'Escape closes the dialog');
      assert.ok(fresh.dom.root.activeElement === target, 'the focus returns to the event');
    }
  }
});

test('guard: ten events at a time, and "Show 10 more" survives the live readings', async () => {
  const app = await withEvents(MANY);
  assert.equal(app.rows().length, 10);
  assert.match(words(app.rows()[0]), /Entry number 24\./, 'newest first');
  await app.click(app.button(/show 10 more/i));
  assert.equal(app.rows().length, 20);
  await app.tick(MANY);
  assert.equal(app.rows().length, 20);
  await app.click(app.button(/show 5 more/i));
  assert.equal(app.rows().length, 25);
  assert.ok(!app.button(/show \d+ more/i), 'nothing left to show');
});

test('guard: Export writes every event, and nothing when there is none', async () => {
  const app = await withEvents(MANY);
  await app.click(app.button(/^export/i));
  assert.equal(app.exported.length, 1);
  for (let i = 0; i < 25; i += 1) assert.ok(app.exported[0].includes(`Entry number ${i}.`), `event ${i} is exported`);

  const none = await withEvents([]);
  const button = none.button(/^export/i);
  if (button && !button.disabled) await none.click(button);
  assert.equal(none.exported.length, 0);
});

test('the page has the new look: one title, no dash before headings, sentence-case buttons', async () => {
  const app = await withEvents(MANY);
  const headings = app.page().querySelectorAll('h1,h2,h3').filter(shown);
  assert.equal(headings.filter((h) => /^events\b/i.test(words(h))).length, 1, `one "Events" title: ${headings.map(words).join(' | ')}`);
  assert.equal(app.page().querySelectorAll('.dash-num').length, 0, 'no dash before a heading');
  for (const label of [/^export/i, /show 10 more/i]) {
    const button = app.button(label);
    assert.ok(button, `${label} is there`);
    assert.notEqual(words(button), words(button).toUpperCase(), `"${words(button)}" is not written in capitals`);
    assert.ok(button.classList.contains('v25-btn'), `"${words(button)}" is a .v25-btn`);
  }
});

test('guard: throttling is explained in the detail of a throttling event, not in a long note', async () => {
  const app = await withEvents([event(1, 'warn', 'Clock went down', 'throttle', 'cpu')]);
  const note = throttlingNote(app);
  assert.ok(!note || note.length < 240, `a short note, not a paragraph (${note?.length} characters)`);
  const row = app.rows()[0];
  await app.click(row.querySelector('button') || row);
  assert.match(words(app.dom.doc.getElementById('event-detail-modal')), /throttling/i);
});

test('before the first reading the page does not claim there are no events', async () => {
  const app = await bootApp();
  await app.open();
  assert.ok(app.page(), '#page-ev is there');
  assert.doesNotMatch(app.text(), /\bno events\b/i);
});

test('waiting for the first reading does not look like loading for ever', async () => {
  const app = await bootApp();
  await app.open();
  const waiting = app.text();
  await app.wait(11000);
  assert.notEqual(app.text(), waiting, 'after 10 s the page says something else than while it waited');
  assert.doesNotMatch(app.text(), /\bno events\b/i);
  assert.ok(app.button(/^try again$/i), 'and offers "Try again"');
  await app.tick(EVENTS);
  assert.ok(!app.button(/^try again$/i), 'until the readings arrive');
});

test('with no events it says "No events yet" and what will appear, until one arrives', async () => {
  const app = await withEvents([]);
  const empty = lines(app.page());
  assert.match(empty.join(' '), /no events yet/i);
  assert.equal(app.rows().length, 0);

  await app.tick(EVENTS);
  assert.doesNotMatch(app.text(), /no events yet/i);
  assert.equal(app.rows().length, 4);
  const filled = new Set(lines(app.page()));
  const onlyEmpty = empty.filter((l) => !filled.has(l)).join(' ').replace(/no events yet/i, '');
  assert.ok(onlyEmpty.replace(/[^a-z]/gi, '').length >= 15, `a line says what will appear: "${onlyEmpty}"`);
});

test('while the readings are lost the list stays and says it is not being updated', async () => {
  const app = await withEvents();
  assert.doesNotMatch(app.text(), /not (being )?updated/i);
  await app.wait(8000);
  assert.equal(app.rows().length, 4, 'the list stays');
  assert.match(app.text(), /not (being )?updated/i);

  await app.tick(EVENTS);
  assert.doesNotMatch(app.text(), /not (being )?updated/i, 'the notice leaves when readings return');
  assert.equal(app.rows().length, 4);
});

test('a page first opened after the readings stopped says so too', async () => {
  const app = await bootApp();
  await app.tick(EVENTS);
  await app.wait(8000);
  await app.open();
  assert.equal(app.rows().length, 4);
  assert.match(app.text(), /not (being )?updated/i);
});

test('the empty state and the lost-readings notice are translated, with no raw keys', async () => {
  const app = await withEvents([]);
  const english = { empty: lines(app.page()) };
  await app.wait(8000);
  english.lost = lines(app.page()).filter((l) => /not (being )?updated/i.test(l));
  assert.ok(english.empty.some((l) => /no events yet/i.test(l)), 'the English empty state is there');
  assert.ok(english.lost.length, 'the English notice is there');

  for (const lang of LANGS) {
    app.win.i18n.set(lang);
    await app.tick([]);
    const empty = app.text();
    assert.doesNotMatch(empty, /no events yet/i, lang);
    // Long lines only: short ones such as "CPU" or "Thermal throttling" are the same in some languages.
    for (const line of english.empty.filter((l) => l.length >= 30)) assert.ok(!empty.includes(line), `${lang}: "${line}" is left in English`);
    assert.doesNotMatch(empty, RAW_KEY, lang);
    await app.wait(8000);
    const lost = app.text();
    assert.notEqual(lost, empty, `${lang}: the notice is shown`);
    for (const line of english.lost) assert.ok(!lost.includes(line), `${lang}: "${line}" is left in English`);
    assert.doesNotMatch(lost, RAW_KEY, lang);
  }
});

/* ---------- closes that arrive while the page stays open ---------- */

const closeOf = (id, program, ago, over) => ({
  id, kind: 'app_crash', ts: Date.parse('2026-01-01T12:00:00Z') / 1000 - ago, program, reason: 'signal',
  reason_text: 'SIGSEGV', confidence: 'certain', samples: [], saved: true, ...over,
});
async function withCloses(first) {
  const seen = { list: first, reads: 0 };
  const app = await withEvents(EVENTS, { rog: {
    getIncidents: () => { seen.reads += 1; return seen.answer || Promise.resolve({ ok: true, incidents: seen.list, partial: [] }); },
    getIncidentLog: () => Promise.resolve({ ok: true, lines: ['kernel: segfault'] }),
  } });
  const minute = async () => { for (let i = 0; i < 61; i += 1) await app.tick(EVENTS); };
  const find = (name) => app.page().querySelectorAll(`[data-v25-ev="${name}"]`).find(shown);
  return { app, seen, minute, find };
}

test('a close that happens while the page stays open is listed within a minute, without a "reading" notice', async () => {
  const { app, seen, minute, find } = await withCloses([closeOf('old', 'mapeditor', 7000)]);
  const before = seen.reads;
  seen.list = [closeOf('new', 'Voidrunner.exe', 5), ...seen.list];
  for (let i = 0; i < 30; i += 1) await app.tick(EVENTS);
  assert.equal(seen.reads, before, 'not on every reading');
  await minute();
  assert.equal(seen.reads, before + 1, 'once a minute');
  assert.ok(app.rows().some((li) => /Voidrunner/.test(words(li))), 'in the list');
  assert.match(words(find('incident')), /Voidrunner/, 'the newest close has the card');
  assert.match(words(find('saved')), /Voidrunner/, 'in the saved closes');

  seen.answer = new Promise(() => {});
  for (let i = 0; i < 61 && seen.reads === before + 1; i += 1) await app.tick(EVENTS);
  assert.equal(seen.reads, before + 2, 'it looks again');
  assert.ok(app.page().querySelector('.evp-closes').hidden, 'and says nothing until it answers');
});

test('an open log stays open, with its focus, when a newer close arrives or its own close changes', async () => {
  const { app, seen, minute, find } = await withCloses([closeOf('old', 'mapeditor', 7000, { saved: false })]);
  await app.click(find('incident').querySelector('[data-act="log"]'));
  const log = find('log');
  assert.ok(log);
  const focus = app.dom.root.activeElement;
  assert.ok(log.contains(focus));

  seen.list = [closeOf('new', 'Voidrunner.exe', 5), closeOf('old', 'mapeditor', 7000)];
  await minute();
  assert.ok(app.rows().some((li) => /Voidrunner/.test(words(li))), 'the new close is listed');
  assert.ok(find('log') === log, 'the log being read is not replaced');
  assert.ok(app.dom.root.activeElement === focus, 'the focus stays');
  assert.match(words(find('incident')), /mapeditor/);

  await app.press(focus, 'Escape');
  assert.ok(!find('log'));
  assert.ok(app.dom.root.activeElement === find('incident').querySelector('[data-act="log"]'), 'the focus returns to "View log"');
});

test('closes without a first reading: after 10 s the list says it is not updated and offers "Try again"', async () => {
  const app = await bootApp({ rog: {
    getIncidents: () => Promise.resolve({ ok: true, incidents: [closeOf('old', 'mapeditor', 7000)], partial: [] }),
  } });
  await app.open();
  assert.equal(app.rows().length, 1);
  await app.wait(11000);
  assert.match(app.text(), /not (being )?updated/i);
  assert.ok(app.button(/^try again$/i));

  await app.tick(EVENTS);
  assert.equal(app.rows().length, 5);
  assert.doesNotMatch(app.text(), /not (being )?updated/i);
  assert.ok(!app.button(/^try again$/i));
  await app.wait(4000);
  await app.tick(EVENTS);
  assert.ok(!app.button(/^try again$/i));
});
