'use strict';
// Minimal permissive browser shim for the classic (non-module) renderer scripts.
// loadClassic() evaluates a script in a vm context under a file:// URL so node:test coverage
// attributes the lines to the real file. Elements are lazy stubs: any id resolves, so scripts
// that wire many controls load without a full DOM. Timers are fake; call env.tick() to run them.
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const RENDERER = path.join(__dirname, '..', '..', 'renderer');

class FakeEl {
  constructor(tag = 'div', doc = null) {
    this.tagName = String(tag).toUpperCase();
    this.ownerDocument = doc;
    this.children = [];
    this.parentNode = null;
    this.attributes = {};
    this.dataset = {};
    this.style = { setProperty(k, v) { this[k] = v; }, getPropertyValue(k) { return this[k] || ''; }, removeProperty(k) { delete this[k]; } };
    this.listeners = {};
    this._cls = new Set();
    this._q = {};
    this.textContent = '';
    this.innerHTML = '';
    this.value = '';
    this.checked = false;
    this.disabled = false;
    this.hidden = false;
    const cls = this._cls;
    this.classList = {
      add: (...c) => c.forEach((x) => cls.add(x)),
      remove: (...c) => c.forEach((x) => cls.delete(x)),
      contains: (c) => cls.has(c),
      toggle: (c, force) => { const on = force === undefined ? !cls.has(c) : !!force; if (on) cls.add(c); else cls.delete(c); return on; },
      get length() { return cls.size; },
      [Symbol.iterator]: () => cls.values(),
    };
  }
  get className() { return [...this._cls].join(' '); }
  set className(v) { this._cls.clear(); String(v).split(/\s+/).filter(Boolean).forEach((c) => this._cls.add(c)); }
  get firstChild() { return this.children[0] || null; }
  get lastChild() { return this.children[this.children.length - 1] || null; }
  get childNodes() { return this.children; }
  get nextSibling() { return null; }
  get previousSibling() { return null; }
  get isConnected() { return true; }
  get offsetWidth() { return this._w || 100; }
  get offsetHeight() { return this._h || 100; }
  get clientWidth() { return this._w || 100; }
  get clientHeight() { return this._h || 100; }
  get scrollHeight() { return 100; }
  setAttribute(k, v) { this.attributes[k] = String(v); if (k === 'class') this.className = v; if (k.startsWith('data-')) this.dataset[k.slice(5).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = String(v); }
  getAttribute(k) { return k in this.attributes ? this.attributes[k] : null; }
  hasAttribute(k) { return k in this.attributes; }
  removeAttribute(k) { delete this.attributes[k]; }
  appendChild(c) { if (c) { c.parentNode = this; this.children.push(c); } return c; }
  append(...cs) { cs.forEach((c) => this.appendChild(typeof c === 'object' ? c : new FakeEl('#text'))); }
  prepend(c) { if (c) { c.parentNode = this; this.children.unshift(c); } }
  insertBefore(c) { return this.appendChild(c); }
  replaceChildren() { this.children = []; }
  removeChild(c) { this.children = this.children.filter((x) => x !== c); return c; }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  cloneNode() { return new FakeEl(this.tagName, this.ownerDocument); }
  contains(c) { return c === this || this.children.includes(c); }
  closest() { return null; }
  matches() { return false; }
  focus() { if (this.ownerDocument) this.ownerDocument.activeElement = this; }
  blur() {}
  click() { this.dispatchEvent({ type: 'click', target: this }); }
  scrollIntoView() {}
  getBoundingClientRect() { return { left: 0, top: 0, right: 100, bottom: 100, width: 100, height: 100, x: 0, y: 0 }; }
  getContext() { return new Proxy({}, { get: (t, k) => (k in t ? t[k] : (t[k] = () => ({ width: 0 }))), set: (t, k, v) => { t[k] = v; return true; } }); }
  // Permissive: any selector resolves to one cached stub child; lists are empty.
  querySelector(sel) { return this._q[sel] || (this._q[sel] = new FakeEl('div', this.ownerDocument)); }
  querySelectorAll() { return []; }
  getElementsByClassName() { return []; }
  getElementsByTagName() { return []; }
  addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
  removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn); }
  dispatchEvent(ev) {
    const e = { preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, target: this, currentTarget: this, ...ev };
    (this.listeners[e.type] || []).slice().forEach((f) => f.call(this, e));
    return !e.defaultPrevented;
  }
}

function createEnv(opts = {}) {
  const timers = [];
  let tid = 0;
  const els = {};
  const store = new Map(Object.entries(opts.localStorage || {}));
  const win = {};
  const doc = new FakeEl('document');
  doc.ownerDocument = doc;
  Object.assign(doc, {
    readyState: 'complete', activeElement: null,
    body: new FakeEl('body', doc), documentElement: new FakeEl('html', doc), head: new FakeEl('head', doc),
    getElementById(id) { return els[id] || (els[id] = Object.assign(new FakeEl('div', doc), { id })); },
    createElement(tag) { return new FakeEl(tag, doc); },
    createElementNS(ns, tag) { return new FakeEl(tag, doc); },
    createTextNode(t) { const n = new FakeEl('#text', doc); n.textContent = String(t); return n; },
    createDocumentFragment() { return new FakeEl('#fragment', doc); },
  });
  doc.addEventListener('visibilitychange', () => {});
  const rogCalls = [];
  const statsCbs = [];
  // window.rog: every method is a recorded async no-op unless overridden through opts.rog.
  const rog = new Proxy({ onStats(cb) { statsCbs.push(cb); return () => {}; }, ...(opts.rog || {}) }, {
    get(t, k) {
      if (k in t) return t[k];
      if (typeof k !== 'string') return undefined;
      return (...a) => { rogCalls.push([k, a]); return Promise.resolve(opts.rogDefault === undefined ? null : opts.rogDefault); };
    },
    has: () => true,
  });
  const i18nHandlers = [];
  const i18n = {
    get: () => opts.lang || 'en', set(l) { opts.lang = l; i18nHandlers.forEach((f) => f(l)); },
    t: (k) => k, register() {}, apply() {}, onChange(f) { i18nHandlers.push(f); },
    ...(opts.i18n || {}),
  };
  Object.assign(win, {
    window: win, document: doc, rog, i18n, console,
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k), clear: () => store.clear() },
    navigator: { language: 'en', languages: ['en'], userAgent: 'node', clipboard: { writeText: () => Promise.resolve() } },
    location: { href: 'file:///index.html', search: '', hash: '', reload() {} },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
    getComputedStyle: () => ({ getPropertyValue: () => '', setProperty() {} }),
    requestAnimationFrame: (f) => { timers.push({ id: ++tid, fn: f, every: 0 }); return tid; },
    cancelAnimationFrame: (id) => { const i = timers.findIndex((x) => x.id === id); if (i >= 0) timers.splice(i, 1); },
    setTimeout: (f, ms, ...a) => { timers.push({ id: ++tid, fn: () => f(...a), every: 0, ms }); return tid; },
    setInterval: (f, ms, ...a) => { timers.push({ id: ++tid, fn: () => f(...a), every: ms || 1, ms }); return tid; },
    clearTimeout: (id) => { const i = timers.findIndex((x) => x.id === id); if (i >= 0) timers.splice(i, 1); },
    clearInterval: (id) => { const i = timers.findIndex((x) => x.id === id); if (i >= 0) timers.splice(i, 1); },
    performance: { now: () => Date.now() },
    Event: class { constructor(type, init) { this.type = type; Object.assign(this, init); } },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = (init || {}).detail; } },
    ResizeObserver: class { observe() {} disconnect() {} unobserve() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    IntersectionObserver: class { observe() {} disconnect() {} },
    HTMLElement: FakeEl, Element: FakeEl, Node: FakeEl,
    alert() {}, confirm: () => true, prompt: () => null,
    devicePixelRatio: 1, innerWidth: 1366, innerHeight: 768,
    addEventListener: (t, f) => doc.addEventListener(t, f), removeEventListener() {},
    dispatchEvent: (e) => doc.dispatchEvent(e),
    Intl, Math, JSON, Date, Promise, Array, Object, Number, String, Map, Set, URL,
  });
  vm.createContext(win);
  const env = {
    window: win, document: doc, rog, rogCalls, localStorage: win.localStorage,
    el: (id) => doc.getElementById(id),
    // Push a stats object to every window.rog.onStats subscriber.
    pushStats: (s) => statsCbs.forEach((cb) => cb(s)),
    // Run every pending timer once (intervals stay registered). Returns how many ran.
    tick() { const due = timers.slice(); due.forEach((t) => { if (!t.every) { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); } t.fn(); }); return due.length; },
    pendingTimers: () => timers.length,
    // Evaluate renderer scripts (relative to desktop/renderer) in the shared context, in order.
    load(...files) { files.forEach((f) => loadClassic(env, f)); return env; },
    run(code) { return vm.runInContext(code, win); },
  };
  return env;
}

function loadClassic(env, file) {
  const full = path.isAbsolute(file) ? file : path.join(RENDERER, file);
  return vm.runInContext(fs.readFileSync(full, 'utf8'), env.window, { filename: pathToFileURL(full).href });
}

module.exports = { FakeEl, createEnv, loadClassic, RENDERER };
