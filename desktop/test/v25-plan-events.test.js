'use strict';
// The Events page with closes (programs that died, forced power-offs, kept minutes), used the way a
// person uses it, on the real app.js with the real markup of index.html.
//
// Smallest interface these tests rely on:
//  - #events stays the one list: one direct child per entry (today's events and closes), showing a
//    time. A click on the row (or on a button inside it) and Enter choose a close.
//  - Tabs: one .v25-segs group of .v25-seg buttons, one at a time, state in aria-pressed.
//  - data-v25-ev="incident": the card of the chosen close (heading, sentence, View log, Export (.zip)).
//    data-v25-ev="graph" (four, inside it), each drawn as markup (svg, or role="img") with
//    data-v25-ev="mark" inside it at the moment of the close.
//    data-v25-ev="saved": the "Saved closes" card, a real table with <th> headers.
//    data-v25-ev="preview": what the .zip will hold, with a button to write it and one to cancel.
//    data-v25-ev="log": the log lines of the chosen close. Escape closes "preview" and "log" and the
//    focus returns to the button that opened them.
//  - The chosen row (or its button) says so with aria-current, aria-selected or aria-pressed.
//  - Calls used: window.rog.getIncidents, getIncidentLog, collectIncident, previewIncidentExport,
//    exportIncident. Any of them may not exist.
//  - Forced power-off: the close of kind 'shutdown', the event with ctx.key 'forced_shutdown' and
//    snapshot.last_shutdown (same moment, ids may differ) are one and the same entry.
//  - Every script the page needs is in index.html before app.js (event-detail.js stays after it).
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
const TOAST = /<div id="toast"[^>]*><\/div>/.exec(HTML)[0];
const LANGS = ['es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
// Ids of the rest of index.html (and the history charts app.js writes there): the shim answers for them.
// Any other id exists only once somebody creates it, as in a browser.
const OTHER_IDS = new Set([...HTML.replace(BLOCK, '').replace(MODAL, '').replace(TOAST, '').matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
const RAW_KEY = /\b(v25|events?|list|toast|evpage|lastoff|incidents?)\.[a-z0-9_]+/;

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
  seed.innerHTML = BLOCK + MODAL + TOAST; // the toast is real: messages can be read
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
  const calls = [];
  const recorded = Object.fromEntries(Object.entries(rog).map(([name, fn]) => [name, fn && ((...args) => {
    calls.push([name, args]);
    return fn(...args);
  })]));
  const env = createEnv({
    rogDefault: { ok: true },
    rog: {
      getSettings: () => Promise.resolve({ appearance: { theme: 'neon', mode: 'dark' } }),
      appInfo: () => Promise.resolve({ appVersion: '1.0.0', coreVersion: '1.0.0', repo: '/tmp/rog' }),
      getAura: () => Promise.resolve({ available: false, profiles: [], modes: [] }),
      getFans: () => Promise.resolve({ available: false, fans: [] }),
      getAlerts: () => Promise.resolve({}),
      ...recorded, // a name set to undefined is a call the shell does not have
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
  const rows = () => (list()?.children || []).filter((li) => shown(li) && /\d{1,2}:\d\d/.test(words(li)));
  const seg = (label) => (page()?.querySelectorAll('.v25-segs .v25-seg') || []).find((b) => label.test(words(b))) || null;
  const app = {
    win,
    dom,
    calls,
    extra: undefined,
    find: (name) => dom.body.querySelectorAll(`[data-v25-ev="${name}"]`).find(shown),
    inside: (name, label) => app.find(name)?.querySelectorAll('button').find((b) => shown(b) && label.test(words(b))) || null,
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
      env.pushStats({ ...snapshot(events), ...app.extra });
      await settle();
    },
    async wait(ms) {
      advance(ms);
      await settle();
    },
  };
  return app;
}

const NOW = Date.parse('2026-01-01T12:00:00Z') / 1000; // the clock of the harness
// The backend appends: oldest first, each with the second it happened.
const event = (second, level, message, category, source, ago = 9000 - second) => [
  `10:00:${String(second).padStart(2, '0')}`, level, message, category, { source, type: 'alert', ts_epoch: NOW - ago },
];
const EVENTS = [
  event(1, 'crit', 'Package went past 95 degrees', 'thermal', 'cpu', 8000),
  event(2, 'warn', 'Spinner stood still', 'fan', 'fan', 5000),
  event(3, 'info', 'Pack fell under 20 percent', 'battery', 'power', 1800),
];

const samples = (over = () => ({})) => Array.from({ length: 30 }, (_, i) => ({
  t: -300 + i * 10, cpu_temp: 81, gpu_temp: 67, gpu_power: 96, ram_gib: 22.5, vram_gib: 6.1, ...over(i),
}));
const CRASH = {
  id: 'crash-7f3a', kind: 'app_crash', ts: NOW - 600, program: 'Voidrunner.exe', reason: 'signal',
  reason_text: 'SIGSEGV', confidence: 'certain', samples: samples((i) => ({ cpu_temp: 55 + i })), saved: true,
};
const OFF = {
  id: 'boot-19c2', kind: 'shutdown', ts: NOW - 3000, program: null, reason: 'memory', reason_text: '',
  confidence: 'probable', samples: samples(() => ({ gpu_temp: null, gpu_power: null, vram_gib: null })), saved: true,
};
const OLD = {
  id: 'crash-01aa', kind: 'app_crash', ts: NOW - 7000, program: 'mapeditor', reason: 'zz_other_reason',
  reason_text: 'SIGABRT', confidence: 'certain', samples: [], saved: false,
};
const LAST_SHUTDOWN = {
  state: 'forced', id: 'incident-0001', at: OFF.ts, cause: 'memory', probably: true, program: 'testrunner',
  ram_from: 40, ram_to: 74,
  samples: Array.from({ length: 24 }, (_, i) => ({
    ts: OFF.ts - 5 * (23 - i), ram: i < 12 ? 40 : 74, swap: 5, cpu_temp: 72, gpu_temp: 55, battery: 80, on_ac: true, top: ['testrunner'],
  })),
};
const FORCED_EVENT = ['09:10:00', 'warn', 'The computer was turned off by force · Probably: the memory was filling up', 'info',
  { source: 'system', type: 'alert', key: 'forced_shutdown', ts_epoch: NOW - 2900 }];

const NONE = { getIncidents: undefined, getIncidentLog: undefined, collectIncident: undefined, previewIncidentExport: undefined, exportIncident: undefined };
const TABS = ['All', 'Shutdowns', 'Game closes', 'Thermal', 'System'];
const tab = (name) => new RegExp(`^${name}$`, 'i');
const CODE_NAMES = /getIncident|collectIncident|IncidentExport|exportIncident|is not a function|\bundefined\b|\bnull\b|\bNaN\b|_x9|\[object/;

const reply = (value) => () => Promise.resolve(value);
const closes = (list, partial = []) => ({ getIncidents: reply({ ok: true, incidents: list, partial }) });
const letters = (s) => s.replace(/[^a-z]/gi, '').length;
// What `after` shows that `before` did not.
const added = (before, after) => after.filter((l) => !before.includes(l)).join(' ');

async function withCloses({ list = [CRASH, OFF, OLD], events = EVENTS, rog = {}, extra, storage } = {}) {
  const app = await bootApp({ storage, rog: { ...closes(list), ...rog } });
  app.extra = extra;
  await app.tick(events);
  await app.open();
  return app;
}

const card = (app) => {
  const found = app.find('incident');
  assert.ok(found, 'the chosen close has its card');
  return found;
};
const inCard = (app, label) => {
  const found = app.inside('incident', label);
  assert.ok(found, `a button ${label} on the chosen close`);
  return found;
};
const incidentText = (app) => words(app.find('incident'));
const heading = (app) => words(app.find('incident')?.querySelector('h2,h3'));
const chosen = (row) => [row, ...row.querySelectorAll('*')].some((el) => ['aria-current', 'aria-selected', 'aria-pressed']
  .some((name) => el.getAttribute(name) !== null && el.getAttribute(name) !== 'false'));
const row = (app, what) => {
  const found = app.rows().find((li) => what.test(words(li)));
  assert.ok(found, `a row ${what} in the list`);
  return found;
};
const control = (app, what) => row(app, what).querySelector('button') || row(app, what);

/* ---------- tests ---------- */

test('the blocks in order: collect button, five tabs, list, the chosen close with its graphs, saved closes', async () => {
  const app = await withCloses();
  const collect = app.button(/^collect last 5 min/i);
  assert.ok(collect, '"Collect last 5 min"');
  assert.ok(collect.closest('.v25-page-head'), 'next to the page title');

  const groups = app.page().querySelectorAll('.v25-segs').filter(shown);
  assert.equal(groups.length, 1, 'one row of tabs, no source or severity groups');
  assert.deepEqual(groups[0].querySelectorAll('.v25-seg').map(words), TABS);

  const incident = app.find('incident');
  const saved = app.find('saved');
  assert.ok(incident, 'the chosen close has its card');
  assert.ok(saved, 'the saved closes have their card');
  const all = app.page().querySelectorAll('*');
  const at = [collect, groups[0], app.list(), incident, saved].map((el) => all.indexOf(el));
  assert.deepEqual(at, [...at].sort((a, b) => a - b), 'in that order');
  assert.ok(!incident.contains(app.list()) && !incident.contains(saved) && !saved.contains(incident), 'three separate blocks');

  assert.match(heading(app), /Voidrunner\.exe/, 'the newest close is the chosen one, named in its heading');
  assert.match(incidentText(app), /5 minutes before/i);
  assert.match(incidentText(app), /red line/i);
  assert.ok(app.inside('incident', /^view log/i), '"View log"');
  assert.ok(app.inside('incident', /^export.*\.zip/i), '"Export (.zip)"');

  const graphs = incident.querySelectorAll('[data-v25-ev="graph"]').filter(shown);
  assert.equal(graphs.length, 4);
  [/CPU temperature/i, /GPU temperature/i, /GPU power/i, /RAM.*VRAM/i].forEach((title, i) => {
    assert.match(words(graphs[i]), title, `graph ${i}`);
    assert.ok(graphs[i].querySelector('svg, [role="img"]'), `graph ${i} is drawn`);
    assert.ok(graphs[i].querySelector('[data-v25-ev="mark"]'), `graph ${i} marks the moment`);
  });

  assert.match(words(saved.querySelector('h2,h3')), /^saved closes$/i);
  const headers = saved.querySelectorAll('th').map(words).join(' | ');
  assert.match(headers, /program.*when.*reason.*package/i);
  const line = (what) => words(saved.querySelectorAll('tr').find((tr) => what.test(words(tr))));
  assert.match(line(/Voidrunner/), /SIGSEGV/);
  assert.match(line(/Voidrunner/), /\bsaved\b/i);
  assert.doesNotMatch(line(/mapeditor/).replace(/not saved/i, ''), /\bsaved\b/i, 'a close without a package does not say saved');
  assert.doesNotMatch(words(saved), CODE_NAMES);
});

test('closes and today\'s events share one list, and each tab keeps its own kind', async () => {
  const app = await withCloses();
  assert.equal(app.rows().length, 6);
  const newestFirst = [/Voidrunner/, /Pack fell/, /forced|unexpected|powered off|turned off/i, /Spinner/, /mapeditor/, /Package/];
  newestFirst.forEach((what, i) => assert.match(words(app.rows()[i]), what, `row ${i}, newest first`));
  const kinds = [
    [/Voidrunner\.exe.*SIGSEGV|SIGSEGV.*Voidrunner\.exe/, /game closes/i],
    [/mapeditor/, /game closes/i],
    [/forced|unexpected|powered off|turned off/i, /shutdowns/i],
    [/Package went past/, /thermal/i],
    [/Spinner stood still/, /thermal/i],
    [/Pack fell under/, /system/i],
  ];
  for (const [what, kind] of kinds) assert.match(words(row(app, what)), kind, `the row ${what} says its kind`);
  assert.doesNotMatch(app.text(), /zz_other_reason|app_crash/, 'no reason or kind code on screen');

  for (const [name, count] of [['Shutdowns', 1], ['Game closes', 2], ['Thermal', 2], ['System', 1], ['All', 6]]) {
    await app.filter(tab(name));
    assert.equal(app.rows().length, count, name);
    assert.deepEqual(TABS.map((n) => app.seg(tab(n)).getAttribute('aria-pressed')), TABS.map((n) => String(n === name)), 'one tab at a time');
  }

  const only = await withCloses({ list: [CRASH], events: [] });
  await only.filter(tab('Thermal'));
  assert.equal(only.rows().length, 0);
  assert.doesNotMatch(only.text(), /no events yet/i, 'there are entries: an empty tab must not deny them');
});

test('click or Enter on another close shows it, and live readings keep the choice and the focus', async () => {
  const app = await withCloses();
  assert.ok(chosen(row(app, /Voidrunner/)), 'the chosen row is announced');
  const other = control(app, /mapeditor/);
  assert.ok(other.tabIndex >= 0, 'a close can be reached with Tab');
  other.focus();
  await app.click(other);
  assert.match(heading(app), /mapeditor/);
  assert.ok(chosen(row(app, /mapeditor/)) && !chosen(row(app, /Voidrunner/)));
  assert.equal(shown(app.dom.doc.getElementById('event-detail-modal')), false, 'a close is shown on the page, not in the help dialog');

  const reads = app.calls.filter(([name]) => name === 'getIncidents').length;
  for (let i = 0; i < 5; i += 1) await app.tick([...EVENTS, event(10 + i, 'info', `Later entry ${i}`, 'power', 'power', 100 - i)]);
  assert.match(heading(app), /mapeditor/);
  assert.ok(row(app, /mapeditor/).contains(app.dom.root.activeElement), 'the focus stays on the row in use');
  assert.ok(app.calls.filter(([name]) => name === 'getIncidents').length - reads <= 1, 'the closes are not read again on every reading');

  const first = control(app, /Voidrunner/);
  first.focus();
  await app.press(first, 'Enter');
  assert.match(heading(app), /Voidrunner/);
});

test('a missing reading says why, and each graph draws the readings of the chosen close', async () => {
  const graphs = (app) => card(app).querySelectorAll('[data-v25-ev="graph"]');
  // one close with level readings, then one for each reading that rises alone, with the graph that shows it
  const rising = [['cpu_temp', 0], ['gpu_temp', 1], ['gpu_power', 2], ['ram_gib', 3], ['vram_gib', 3]];
  const full = await withCloses({ list: [
    { ...CRASH, samples: samples() },
    ...rising.map(([key], n) => ({ ...CRASH, id: `rise-${n}`, ts: CRASH.ts - 100 * (n + 1), program: `rise-${key}`,
      samples: samples((i) => ({ [key]: 5 + i })) })),
  ] });
  const drawn = (n) => graphs(full)[n].innerHTML.replace(/ id="[^"]*"|url\(#[^)]*\)/g, '');
  const flat = [0, 1, 2, 3].map(drawn);
  const flatLines = [lines(graphs(full)[1]), lines(card(full))];
  for (const [key, n] of rising) {
    await full.click(control(full, new RegExp(`rise-${key}`)));
    assert.ok(drawn(n) !== flat[n], `graph ${n} draws ${key}`);
  }

  const none = await withCloses({ list: [{ ...CRASH, samples: [] }] });
  assert.ok(letters(added(flatLines[1], lines(none.find('incident')))) >= 10, 'no readings kept: it says so');
  assert.doesNotMatch(incidentText(none), CODE_NAMES);

  const asleep = await withCloses({ list: [{ ...CRASH, samples: samples(() => ({ gpu_temp: null, gpu_power: null })) }] });
  const gpu = graphs(asleep)[1];
  assert.ok(added(flatLines[0], lines(gpu)).length > 0, 'the graphics graph says it has no reading');
  assert.doesNotMatch(words(gpu), /(^| )0 ?(°C|W)( |$)/);
  assert.doesNotMatch(incidentText(asleep), CODE_NAMES);
});

test('a forced power-off is one of the closes, with its cause and what to do, not a second card', async () => {
  const app = await withCloses({ list: [CRASH, OFF], events: [FORCED_EVENT, EVENTS[2]], extra: { last_shutdown: LAST_SHUTDOWN } });
  assert.equal(app.rows().length, 3, 'the crash, the power-off once, the battery event');
  assert.doesNotMatch(app.text(), /close heavy programs/i, 'no card of its own while another close is chosen');
  await app.filter(tab('Shutdowns'));
  assert.equal(app.rows().length, 1);

  const off = app.rows()[0];
  await app.click(off.querySelector('button') || off);
  const text = incidentText(app);
  for (const fact of [/memory/i, /40\s?%/, /74\s?%/, /testrunner/]) assert.match(text, fact);
  assert.match(text, /close heavy programs/i, 'what to do');
  assert.equal(app.text().match(/close heavy programs/gi).length, 1);

  const alone = await withCloses({ rog: NONE, events: [FORCED_EVENT, EVENTS[2]], extra: { last_shutdown: LAST_SHUTDOWN } });
  await alone.filter(tab('Shutdowns'));
  assert.equal(alone.rows().length, 1, 'still a shutdown when the closes cannot be listed');
  await alone.click(alone.rows()[0].querySelector('button') || alone.rows()[0]);
  for (const fact of [/memory/i, /testrunner/, /close heavy programs/i]) assert.match(alone.text(), fact);

  const unknown = await withCloses({ list: [], events: [], extra: { last_shutdown: { state: 'unknown' } } });
  assert.match(unknown.text(), /could not be read/i, 'it says it cannot tell how the last session ended');
  assert.doesNotMatch(unknown.text(), /turned off by force/i);
});

test('"View log" shows the lines of the chosen close as text, and a failure says so without a code', async () => {
  const asked = [];
  let answer = { ok: true, lines: ['voidrunner: <b>fault</b> at 0x0', 'kernel: segfault'] };
  const app = await withCloses({ rog: { getIncidentLog: (id) => { asked.push(id); return Promise.resolve(answer); } } });
  assert.ok(!app.find('log'), 'no log before asking');
  await app.click(control(app, /mapeditor/));
  const button = inCard(app, /^view log/i);
  button.focus();
  await app.click(button);
  assert.deepEqual(asked, ['crash-01aa'], 'the log of the chosen close');
  const log = app.find('log');
  assert.ok(log, 'the log is shown');
  assert.match(words(log), /<b>fault<\/b>/);
  assert.match(words(log), /kernel: segfault/);
  await app.press(app.dom.root.activeElement, 'Escape');
  assert.ok(!app.find('log'), 'Escape closes it');
  assert.ok(app.dom.root.activeElement === app.inside('incident', /^view log/i), 'the focus returns to "View log"');

  answer = { ok: false, code: 'denied_x9' };
  const before = lines(app.dom.body);
  await app.click(app.inside('incident', /^view log/i));
  assert.ok(letters(added(before, lines(app.dom.body))) >= 10, 'says it could not be read');
  assert.doesNotMatch(app.everything(), CODE_NAMES);
});

test('"Export (.zip)" shows what the file holds first, and writes only after that is confirmed', async () => {
  const preview = [];
  const written = [];
  let result = { ok: true, path_name: 'closes-voidrunner.zip' };
  let gone = true;
  const app = await withCloses({
    rog: {
      previewIncidentExport: (id) => {
        preview.push(id);
        if (gone) return Promise.resolve({ ok: false, code: 'gone_x9' });
        return Promise.resolve({ ok: true, files: [
          { name: 'metrics.csv', bytes: 2048, what: 'Readings each second' },
          { name: 'summary.txt', bytes: 512, what: 'What happened, in words' },
        ] });
      },
      exportIncident: (id) => { written.push(id); return Promise.resolve(result); },
    },
  });
  const exportButton = () => inCard(app, /^export.*\.zip/i);
  const start = async () => {
    exportButton().focus();
    await app.click(exportButton());
    const box = app.find('preview');
    assert.ok(box, 'what the file holds is shown');
    return box;
  };
  const press = (box, label) => app.click(box.querySelectorAll('button').find((b) => shown(b) && label.test(words(b))));

  const untouched = lines(app.dom.body);
  await app.click(exportButton());
  assert.ok(letters(added(untouched, lines(app.dom.body))) >= 10, 'says the file cannot be prepared');
  assert.doesNotMatch(app.everything(), CODE_NAMES);
  assert.equal(written.length, 0);
  gone = false;
  preview.length = 0;
  await app.wait(7000);
  await app.tick(EVENTS);

  const box = await start();
  assert.deepEqual(preview, ['crash-7f3a']);
  for (const part of [/metrics\.csv/, /Readings each second/, /summary\.txt/]) assert.match(words(box), part);
  assert.equal(written.length, 0, 'nothing is written yet');
  assert.ok(box.contains(app.dom.root.activeElement), 'the focus moves to it');
  await press(box, /cancel|close/i);
  assert.ok(!app.find('preview'), 'cancelling closes it');

  await start();
  await app.press(app.dom.root.activeElement, 'Escape');
  assert.ok(!app.find('preview'), 'Escape cancels');
  assert.ok(app.dom.root.activeElement === exportButton(), 'the focus returns to "Export (.zip)"');
  assert.equal(written.length, 0);

  await press(await start(), /export|save/i);
  assert.deepEqual(written, ['crash-7f3a']);
  assert.match(app.everything(), /closes-voidrunner\.zip/);

  await app.wait(7000);
  await app.tick(EVENTS);
  result = { ok: false, code: 'cancelled' };
  let open = await start();
  let before = lines(app.dom.body);
  await press(open, /export|save/i);
  assert.doesNotMatch(added(before, lines(app.dom.body)), /cancelled|could not|failed|error/i, 'closing the save dialog is not an error');

  result = { ok: false, code: 'full_x9' };
  open = app.find('preview') || await start();
  before = lines(app.dom.body);
  await press(open, /export|save/i);
  assert.ok(letters(added(before, lines(app.dom.body))) >= 10, 'says the file was not written');
  assert.doesNotMatch(app.everything(), CODE_NAMES);
});

test('"Collect last 5 min" keeps the minutes once and they appear; a failure says so', async () => {
  const kept = { id: 'kept-1', kind: 'manual', ts: NOW, program: null, reason: 'manual', reason_text: '', confidence: 'certain', samples: samples(), saved: true };
  let list = [CRASH];
  let done = null;
  let calls = 0;
  const app = await withCloses({
    events: [],
    rog: {
      getIncidents: () => Promise.resolve({ ok: true, incidents: list, partial: [] }),
      collectIncident: () => { calls += 1; return new Promise((resolve) => { done = resolve; }); },
    },
  });
  const collect = () => app.button(/collect/i);
  await app.click(collect());
  await app.click(collect());
  assert.equal(calls, 1, 'a second press while it works starts nothing');
  list = [kept, CRASH];
  done({ ok: true });
  await app.wait(0);
  assert.equal(app.rows().length, 2, 'the kept minutes are in the list');
  assert.equal(app.find('saved').querySelectorAll('tr').filter((tr) => tr.querySelector('td')).length, 2);
  assert.doesNotMatch(app.text(), CODE_NAMES);
  await app.click(control(app, /^(?!.*Voidrunner)/));
  assert.doesNotMatch(incidentText(app), /\bclosed\b|crash|Voidrunner/i, 'kept minutes are not called a close');

  const before = lines(app.dom.body);
  await app.click(collect());
  done({ ok: false, code: 'empty_x9' });
  await app.wait(0);
  assert.equal(calls, 2);
  assert.equal(app.rows().length, 2);
  assert.ok(letters(added(before, lines(app.dom.body))) >= 10, 'says nothing was kept');
  assert.doesNotMatch(app.everything(), CODE_NAMES);
});

test('closes that cannot be read: events stay, a clear message, "Try again", no internal names', async () => {
  const good = () => Promise.resolve({ ok: true, incidents: [CRASH], partial: [] });
  const bad = {
    rejects: () => Promise.reject(new Error('boom_x9')),
    'says no': () => Promise.resolve({ ok: false, code: 'denied_x9' }),
    'never answers': () => new Promise(() => {}),
  };
  for (const [name, first] of Object.entries(bad)) {
    let answer = first;
    const app = await withCloses({ rog: { getIncidents: () => answer() } });
    for (let i = 0; i < 12; i += 1) await app.tick(EVENTS);
    assert.equal(app.rows().length, 3, `${name}: today's events are still listed`);
    assert.doesNotMatch(app.everything(), CODE_NAMES, name);
    const retry = app.button(/try again/i);
    assert.ok(retry, `${name}: "Try again" is offered`);
    answer = good;
    await app.click(retry);
    assert.equal(app.rows().length, 4, `${name}: the close appears after trying again`);
    assert.ok(!app.button(/try again/i), name);
  }

  const empty = await withCloses({ list: [] });
  const absent = await withCloses({ rog: NONE });
  assert.equal(absent.rows().length, 3);
  assert.ok(letters(added(lines(empty.page()), lines(absent.page()))) >= 15, 'says closes are not available');
  if (absent.button(/collect/i)) await absent.click(absent.button(/collect/i));
  assert.doesNotMatch(absent.everything(), CODE_NAMES);

  const whole = await withCloses({ list: [CRASH] });
  const part = await withCloses({ rog: closes([CRASH], ['coredumpctl']) });
  assert.equal(part.rows().length, 4);
  assert.ok(letters(added(lines(whole.page()), lines(part.page()))) >= 15, 'says part could not be read');
  assert.doesNotMatch(part.everything(), /coredumpctl/);
});

test('the new texts are in the 8 languages and a program name is never markup', async () => {
  const english = /collect last|view log|saved closes|shutdowns|game closes|CPU temperature|GPU power|red line|5 minutes before/gi;
  const app = await withCloses({ list: [{ ...CRASH, program: '<img src=x>' }] });
  assert.equal(new Set((app.text().match(english) || []).map((s) => s.toLowerCase())).size, 9, 'the English texts are all there');
  for (const el of [app.list(), app.find('incident'), app.find('saved')]) assert.match(words(el), /<img src=x>/);
  assert.ok(app.page().querySelector('img') === null);
  for (const lang of LANGS) {
    app.win.i18n.set(lang);
    await app.tick(EVENTS);
    assert.deepEqual(app.text().match(english), null, lang);
    assert.doesNotMatch(app.text(), RAW_KEY, lang);
    assert.equal(app.find('incident').querySelectorAll('[data-v25-ev="graph"]').length, 4, lang);
  }
});
