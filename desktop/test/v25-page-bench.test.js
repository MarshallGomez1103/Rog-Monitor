'use strict';
// The Benchmarks page, through what a user sees and does: the real index.html, parsed into a small
// DOM, running the real scripts. Only window.rog is faked, so no load is ever started.
//
// The smallest interface these tests rely on:
//  - The page is #page-bench of the shell. What is on it has no .modal or role="dialog" around it.
//  - The controls keep their ids: #bench-warmup, #bench-reps, #bench-status, #bench-output,
//    #bench-export, #bench-history. #bench-warmup and #bench-reps stay form fields read through
//    .value. For the actions that exist twice today, either id may survive,
//    but only one of each is visible: #bench-cpu / #bench-run-cpu-quick, #bench-gpu /
//    #bench-run-gpu-quick, #bench-clear-all-btn / #bench-clear-all-modal-btn.
//  - "Visible" means no hidden attribute, .hidden class or inline display:none on the element or
//    around it. Hiding a duplicate only in a style sheet does not count.
//  - The question before a test stays the app's confirmation (#confirm-message, #confirm-ok,
//    #confirm-cancel). The warning may be split between the page and that question.
//  - While a test runs, something on the page moves with the clock (text, aria-valuenow or value)
//    and the two test buttons are disabled.
//  - A test that fails leaves a message on the page that says to try again.
//  - An empty history says what to do to fill it (run, start, press, click, choose or use ...).
//  - A history entry still shows its saved time (`when`), and has buttons whose accessible names
//    say that they open or delete it. Its detail opens in a dialog with a Close button.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createEnv, RENDERER } = require('./helpers/dom-shim.js');

/* ---------- a small document built from the real index.html ---------- */

const ENTITIES = { lt: '<', gt: '>', quot: '"', amp: '&', nbsp: ' ' };
const decode = (s) => String(s)
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&(lt|gt|quot|amp|nbsp);/g, (_, n) => ENTITIES[n]);
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'wbr']);
const camel = (s) => s.replace(/-(\w)/g, (_, c) => c.toUpperCase());
const kebab = (s) => s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

// "a b > c:not(.d), e" as lists of [combinator, compound]
function parseSelector(selector) {
  return String(selector).split(/,(?![^([]*[)\]])/).map((chain) => {
    const out = [];
    let combinator = ' ';
    for (const token of chain.trim().match(/>|(?:\[[^\]]*\]|\([^)]*\)|[^\s>[(])+/g) || []) {
      if (token === '>') { combinator = '>'; continue; }
      out.push([combinator, token]);
      combinator = ' ';
    }
    return out;
  });
}

function matchesCompound(el, compound) {
  const re = /:not\(([^)]*)\)|:([\w-]+)|\[([\w-]+)(?:([*^$]?)=["']?([^"'\]]*)["']?)?\]|#([\w-]+)|\.([\w-]+)|([a-zA-Z][\w-]*)|\*/g;
  let m;
  while ((m = re.exec(compound))) {
    if (m[1] !== undefined && el.matches(m[1])) return false;
    if (m[2] !== undefined && !((m[2] === 'checked' && el.checked) || (m[2] === 'disabled' && el.disabled))) return false;
    if (m[3] !== undefined) {
      const value = el.getAttribute(m[3]);
      if (value === null) return false;
      const want = m[5];
      if (want !== undefined) {
        const how = { '': value === want, '*': value.includes(want), '^': value.startsWith(want), $: value.endsWith(want) };
        if (!how[m[4]]) return false;
      }
    }
    if (m[6] !== undefined && el.id !== m[6]) return false;
    if (m[7] !== undefined && !el.classes().includes(m[7])) return false;
    if (m[8] !== undefined && el.tagName !== m[8].toUpperCase()) return false;
  }
  return true;
}

function matchesChain(el, chain) {
  if (!matchesCompound(el, chain[chain.length - 1][1])) return false;
  const rest = chain.slice(0, -1);
  if (!rest.length) return true;
  const direct = chain[chain.length - 1][0] === '>';
  for (let c = el.parentNode; c && c.tagName; c = direct ? null : c.parentNode) if (matchesChain(c, rest)) return true;
  return false;
}

function createDocument(html) {
  let doc;
  const context2d = () => new Proxy({}, {
    get: (t, k) => (k in t ? t[k] : (t[k] = () => ({ width: 0, addColorStop() {} }))),
    set: (t, k, v) => { t[k] = v; return true; },
  });

  class Text {
    constructor(text) { this.textContent = String(text); this.parentNode = null; this.nodeType = 3; }
  }

  class El {
    constructor(tag, attrs = {}) {
      this.tagName = String(tag).toUpperCase();
      this.nodeType = 1;
      this.attrs = { ...attrs };
      this.nodes = [];
      this.parentNode = null;
      this.listeners = {};
      this.style = {
        setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; }, getPropertyValue(k) { return this[k] || ''; },
      };
      for (const rule of String(attrs.style || '').split(';')) {
        const [k, v] = rule.split(':').map((x) => x && x.trim());
        if (k && v) this.style[camel(k)] = v;
      }
      this.dataset = new Proxy({}, {
        get: (_, k) => this.attrs[`data-${kebab(String(k))}`],
        set: (_, k, v) => { this.attrs[`data-${kebab(String(k))}`] = String(v); return true; },
        deleteProperty: (_, k) => { delete this.attrs[`data-${kebab(String(k))}`]; return true; },
        has: (_, k) => `data-${kebab(String(k))}` in this.attrs,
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
    getAttribute(n) { return Object.prototype.hasOwnProperty.call(this.attrs, n) ? this.attrs[n] : null; }
    setAttribute(n, v) { this.attrs[n] = String(v); }
    hasAttribute(n) { return this.getAttribute(n) !== null; }
    removeAttribute(n) { delete this.attrs[n]; }
    toggleAttribute(n, force) {
      const on = force === undefined ? !this.hasAttribute(n) : Boolean(force);
      if (on) this.attrs[n] = ''; else delete this.attrs[n];
      return on;
    }
    get ownerDocument() { return doc; }
    get children() { return this.nodes.filter((n) => n instanceof El); }
    get childNodes() { return this.nodes; }
    get childElementCount() { return this.children.length; }
    get firstChild() { return this.nodes[0] || null; }
    get lastChild() { return this.nodes[this.nodes.length - 1] || null; }
    get firstElementChild() { return this.children[0] || null; }
    get lastElementChild() { return this.children[this.children.length - 1] || null; }
    sibling(step, elements) {
      const list = this.parentNode ? this.parentNode[elements ? 'children' : 'nodes'] : [];
      return list[list.indexOf(this) + step] || null;
    }
    get nextSibling() { return this.sibling(1); }
    get previousSibling() { return this.sibling(-1); }
    get nextElementSibling() { return this.sibling(1, true); }
    get previousElementSibling() { return this.sibling(-1, true); }
    get parentElement() { return this.parentNode; }
    get isConnected() { for (let c = this; c; c = c.parentNode) if (c === doc) return true; return false; }
    detach(node) { if (node.parentNode) node.parentNode.nodes = node.parentNode.nodes.filter((n) => n !== node); }
    insertBefore(node, ref) {
      if (node.tagName === '#FRAGMENT') { for (const n of [...node.nodes]) this.insertBefore(n, ref); return node; }
      this.detach(node);
      node.parentNode = this;
      const at = this.nodes.indexOf(ref);
      this.nodes.splice(at < 0 ? this.nodes.length : at, 0, node);
      return node;
    }
    appendChild(node) { return this.insertBefore(node, null); }
    static node(n) { return n instanceof El || n instanceof Text ? n : new Text(n); }
    append(...nodes) { for (const n of nodes) this.appendChild(El.node(n)); }
    prepend(...nodes) { const ref = this.firstChild; for (const n of nodes) this.insertBefore(El.node(n), ref); }
    before(...nodes) { for (const n of nodes) this.parentNode.insertBefore(El.node(n), this); }
    after(...nodes) { const ref = this.nextSibling; for (const n of nodes) this.parentNode.insertBefore(El.node(n), ref); }
    replaceWith(...nodes) { this.before(...nodes); this.remove(); }
    removeChild(node) { this.detach(node); node.parentNode = null; return node; }
    replaceChild(node, old) { this.insertBefore(node, old); return this.removeChild(old); }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    replaceChildren(...nodes) {
      for (const n of this.nodes) n.parentNode = null;
      this.nodes = [];
      this.append(...nodes);
    }
    insertAdjacentElement(where, el) {
      if (where === 'beforebegin') this.before(el);
      else if (where === 'afterend') this.after(el);
      else if (where === 'afterbegin') this.prepend(el);
      else this.append(el);
      return el;
    }
    insertAdjacentHTML(where, html) {
      const box = new El('#fragment');
      box.innerHTML = html;
      this.insertAdjacentElement(where, box);
    }
    cloneNode(deep) {
      const copy = new El(this.tagName, this.attrs);
      if (deep) for (const n of this.nodes) copy.appendChild(n instanceof El ? n.cloneNode(true) : new Text(n.textContent));
      return copy;
    }
    get textContent() { return this.nodes.map((n) => n.textContent).join(''); }
    set textContent(v) { this.replaceChildren(); const s = String(v ?? ''); if (s) this.appendChild(new Text(s)); }
    get innerText() { return this.textContent; }
    set innerText(v) { this.textContent = v; }
    get innerHTML() {
      return this.nodes.map((n) => (n instanceof El ? `<${n.tagName.toLowerCase()}>${n.innerHTML}</>` : n.textContent)).join('');
    }
    set innerHTML(source) {
      this.replaceChildren();
      const stack = [this];
      const re = /<!--[\s\S]*?-->|<!DOCTYPE[^>]*>|<(\/)?([a-zA-Z][\w-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|([^<]+|<)/gi;
      let m;
      while ((m = re.exec(String(source ?? '')))) {
        const top = stack[stack.length - 1];
        if (m[4] !== undefined) { top.appendChild(new Text(decode(m[4]))); continue; }
        if (!m[2]) continue;
        const tag = m[2].toLowerCase();
        if (m[1]) {
          const at = stack.map((e) => e.tagName).lastIndexOf(tag.toUpperCase());
          if (at > 0) stack.length = at;
          continue;
        }
        const attrs = {};
        for (const a of m[3].matchAll(/([^\s=/"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+)))?/g)) {
          attrs[a[1]] = decode(a[2] ?? a[3] ?? a[4] ?? '');
        }
        const el = top.appendChild(new El(tag, attrs));
        if (!VOID.has(tag) && !/\/\s*$/.test(m[3])) stack.push(el);
      }
    }
    matches(selector) { return parseSelector(selector).some((chain) => chain.length && matchesChain(this, chain)); }
    closest(selector) { for (let c = this; c && c.tagName; c = c.parentNode) if (c.matches(selector)) return c; return null; }
    contains(node) { for (let c = node; c; c = c.parentNode) if (c === this) return true; return false; }
    querySelectorAll(selector) {
      const chains = parseSelector(selector).filter((c) => c.length);
      const out = [];
      const walk = (el) => el.children.forEach((c) => { if (chains.some((ch) => matchesChain(c, ch))) out.push(c); walk(c); });
      walk(this);
      return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    getElementsByClassName(name) { return this.querySelectorAll(`.${name}`); }
    getElementsByTagName(name) { return this.querySelectorAll(name); }
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
    removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn); }
    dispatchEvent(event) {
      let stopped = false;
      const e = {
        type: event.type, key: event.key, detail: event.detail, repeat: event.repeat, clientX: 0, clientY: 0, button: 0,
        bubbles: event.bubbles !== false, target: this, defaultPrevented: false,
        preventDefault() { e.defaultPrevented = true; },
        stopPropagation() { stopped = true; },
        stopImmediatePropagation() { stopped = true; },
      };
      for (let c = this; c && !stopped; c = e.bubbles ? c.parentNode : null) {
        e.currentTarget = c;
        for (const fn of (c.listeners[e.type] || []).slice()) fn.call(c, e);
        if (typeof c[`on${e.type}`] === 'function') c[`on${e.type}`](e);
      }
      return !e.defaultPrevented;
    }
    click() { if (!this.disabled) this.dispatchEvent({ type: 'click', detail: 1 }); }
    focus() { doc.activeElement = this; }
    blur() { doc.activeElement = doc.body; }
    select() {}
    scrollIntoView() {}
    getContext() { return context2d(); }
    getBoundingClientRect() { return { left: 0, top: 0, right: 600, bottom: 200, width: 600, height: 200, x: 0, y: 0 }; }
    getClientRects() { return [this.getBoundingClientRect()]; }
    get offsetWidth() { return 600; }
    get offsetHeight() { return 200; }
    get clientWidth() { return 600; }
    get clientHeight() { return 200; }
    get scrollHeight() { return 200; }
    get value() {
      if (this.dirty !== undefined) return this.dirty;
      if (this.tagName === 'SELECT') {
        const options = this.querySelectorAll('option');
        const option = options.find((o) => o.hasAttribute('selected')) || options[0];
        return option ? option.value : '';
      }
      if (this.tagName === 'OPTION') return this.attrs.value ?? this.textContent.trim();
      return this.attrs.value ?? '';
    }
    set value(v) { this.dirty = String(v); }
    get checked() { return this.isChecked ?? this.hasAttribute('checked'); }
    set checked(v) { this.isChecked = Boolean(v); }
  }
  const reflect = (name, attr = name) => Object.defineProperty(El.prototype, name, {
    configurable: true,
    get() { return this.attrs[attr] ?? ''; },
    set(v) { this.attrs[attr] = String(v); },
  });
  ['id', 'title', 'type', 'name', 'href', 'src', 'min', 'max', 'step', 'placeholder', 'role'].forEach((n) => reflect(n));
  reflect('className', 'class');
  reflect('htmlFor', 'for');
  for (const flag of ['hidden', 'disabled']) {
    Object.defineProperty(El.prototype, flag, {
      configurable: true,
      get() { return flag in this.attrs; },
      set(v) { if (v) this.attrs[flag] = ''; else delete this.attrs[flag]; },
    });
  }

  doc = new El('#document');
  Object.defineProperty(doc, 'ownerDocument', { value: null });
  doc.innerHTML = html;
  Object.assign(doc, {
    documentElement: doc.querySelector('html'),
    head: doc.querySelector('head'),
    body: doc.querySelector('body'),
    activeElement: doc.querySelector('body'),
    readyState: 'loading',
    visibilityState: 'visible',
    createElement: (tag) => new El(tag),
    createElementNS: (_ns, tag) => new El(tag),
    createTextNode: (text) => new Text(text),
    createDocumentFragment: () => new El('#fragment'),
    getElementById: (id) => doc.querySelector(`#${id}`),
  });
  return doc;
}

/* ---------- the app ---------- */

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
  win.requestAnimationFrame = (fn) => win.setTimeout(() => fn(now), 16);
  win.cancelAnimationFrame = (t) => { timers.delete(t); };
  win.clearTimeout = win.cancelAnimationFrame;
  win.clearInterval = win.cancelAnimationFrame;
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
  for (let i = 0; i < 6; i += 1) await new Promise((r) => setImmediate(r));
};

const HTML = fs.readFileSync(path.join(RENDERER, 'index.html'), 'utf8');
// tauri-bridge.js builds window.rog for one shell; the test brings its own.
const SCRIPTS = [...HTML.matchAll(/<script\s+src="([^"]+)"/g)].map((m) => m[1]).filter((s) => s !== 'tauri-bridge.js');

const stats = () => ({
  version: '25.0.0',
  ppd_profile: 'balanced',
  cpu: { package: 61, max: 61, avg: 55, throttled_now: false, throttle_count: 0 },
  cpu_watts: 31,
  rapl_available: true,
  gpu: { mode: 'Hybrid', active: { vendor: 'nvidia', temp: 52, power: 12 } },
  sys: { disks: [] },
  sensors: [],
  fans: [],
  events: [],
  procs: [],
});

const result = (kind = 'cpu', extra = {}) => ({
  ok: true,
  kind,
  seconds: 45,
  started_at: '2026-01-01T12:00:00+00:00',
  summary: {
    cpu_temp_max: 92.4, cpu_package_max: 95.1, cpu_watts_max: 58.2, gpu_temp_max: 71.3, gpu_watts_max: 80,
    gpu_util_max: 99, throttle_events: 0, throttle_ms: 0, fan_rpm_max: { cpu_fan: 4200 },
  },
  samples: [
    { t: 0, rep: 1, warmup: false, cpu_temp: 70, cpu_package: 72, cpu_watts: 35, gpu_temp: 50, gpu_watts: 20, fans: { cpu_fan: 3000 } },
    { t: 45, rep: 1, warmup: false, cpu_temp: 92.4, cpu_package: 95.1, cpu_watts: 58.2, gpu_temp: 71.3, gpu_watts: 80, fans: { cpu_fan: 4200 } },
  ],
  ...extra,
});

const record = (kind, id, when = '1/1/2026, 12:00:00') => ({ ...result(kind), id, when });

async function bootApp({ history, replies = {} } = {}) {
  const calls = [];
  const fake = (name, reply) => (...args) => {
    calls.push([name, args]);
    return typeof reply === 'function' ? reply(...args) : Promise.resolve(reply);
  };
  const env = createEnv({
    rogDefault: { ok: true },
    localStorage: history ? { benchmarkHistoryV2: JSON.stringify(history) } : {},
    rog: {
      cpuBenchmark: fake('cpuBenchmark', replies.cpu || (() => Promise.resolve(result('cpu')))),
      gpuBenchmark: fake('gpuBenchmark', replies.gpu || (() => Promise.resolve(result('gpu')))),
      exportBenchmark: fake('exportBenchmark', { ok: true, path: 'bench.json' }),
      gameSessionStart: fake('gameSessionStart', { ok: true, session_id: 's9', baseline: true }),
      gameSessionSample: fake('gameSessionSample', { ok: true, sample: {}, count: 1 }),
      gameSessionList: fake('gameSessionList', { ok: true, sessions: [] }),
      getSettings: () => Promise.resolve({ appearance: { theme: 'neon', mode: 'dark' } }),
      appInfo: () => Promise.resolve({ appVersion: '1.0.0', coreVersion: '1.0.0', repo: 'repo' }),
      getAura: () => Promise.resolve({ available: false, profiles: [], modes: [] }),
      getFans: () => Promise.resolve({ available: false, fans: [] }),
      getAlerts: () => Promise.resolve({}),
    },
  });
  const win = env.window;
  const doc = createDocument(HTML);
  const winEvents = doc.createElement('window');
  doc.parentNode = winEvents; // events bubble from the document to the window
  Object.assign(win, {
    document: doc,
    addEventListener: (type, fn) => winEvents.addEventListener(type, fn),
    removeEventListener: (type, fn) => winEvents.removeEventListener(type, fn),
    dispatchEvent: (e) => winEvents.dispatchEvent(e),
    history: { replaceState() {} },
    scrollX: 0,
    scrollY: 0,
    scrollTo: () => {},
    fetch: () => Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) }),
    structuredClone: (x) => JSON.parse(JSON.stringify(x)),
    AbortController: class { constructor() { this.signal = {}; } abort() {} },
    URLSearchParams,
    CSS: { escape: String },
    open: () => {},
    console: { ...console, error() {}, warn() {}, log() {} },
  });
  const advance = installClock(win);
  win.HTMLElement = doc.constructor;
  win.Element = doc.constructor;
  win.Node = doc.constructor;
  doc.defaultView = win;

  env.load(...SCRIPTS);
  doc.readyState = 'complete';
  doc.dispatchEvent({ type: 'DOMContentLoaded' });
  await settle();
  win.i18n.set('en');
  await settle();

  const byId = (id) => doc.getElementById(id);
  const visible = (el) => {
    if (!el || !el.isConnected) return false;
    for (let c = el; c && c.tagName; c = c.parentNode) {
      if (c.hidden || c.classes().includes('hidden') || c.style.display === 'none') return false;
    }
    return true;
  };
  const textOf = (el) => (el.nodeType === 3 ? el.textContent
    : visible(el) ? el.nodes.map(textOf).join(' ').replace(/\s+/g, ' ') : '');
  const page = () => byId('page-bench');
  const onPage = (el) => Boolean(el && page() && page().contains(el));
  const buttons = (root) => (root ? root.querySelectorAll('button').filter(visible) : []);
  // The visible control on the page among the ids an action may keep.
  const control = (...ids) => ids.map(byId).find((el) => onPage(el) && visible(el)) || null;
  const press = async (el, what) => {
    assert.ok(el, `${what} is visible on the Benchmarks page`);
    el.click();
    await settle();
  };

  const app = {
    win,
    doc,
    calls,
    byId,
    visible,
    textOf,
    page,
    onPage,
    buttons,
    control,
    press,
    made: (name) => calls.filter(([n]) => n === name).map(([, args]) => args),
    cpu: () => control('bench-cpu', 'bench-run-cpu-quick'),
    gpu: () => control('bench-gpu', 'bench-run-gpu-quick'),
    clearAll: () => control('bench-clear-all-btn', 'bench-clear-all-modal-btn'),
    text: () => (page() ? textOf(page()) : ''),
    asking: () => visible(byId('confirm-modal')),
    question: () => textOf(byId('confirm-message')),
    async answer(yes) {
      assert.ok(app.asking(), 'a confirmation is asked');
      await press0(byId(yes ? 'confirm-ok' : 'confirm-cancel'));
    },
    async start(kind = 'cpu') {
      await press(app[kind](), `the ${kind.toUpperCase()} test`);
      await app.answer(true);
    },
    async open(id) {
      const item = doc.querySelector(`#v25-shell-root [data-v25-page="${id}"]`);
      assert.ok(item, `"${id}" is in the sidebar`);
      await press0(item);
    },
    // Seconds go by while the readings keep coming, so nothing looks stale.
    async pass(seconds) {
      for (let i = 0; i < seconds; i += 1) {
        advance(1000);
        env.pushStats(stats());
        await settle();
      }
    },
  };
  async function press0(el) { el.click(); await settle(); }

  env.pushStats(stats());
  await settle();
  await app.open('bench');
  assert.ok(visible(page()), '#page-bench is shown');
  return app;
}

function deferred() {
  let resolve;
  const promise = new Promise((r) => { resolve = r; });
  return { promise, resolve };
}

/* ---------- tests ---------- */

test('the test controls and the history are on the page, not in a dialog', async () => {
  const app = await bootApp();
  for (const [what, el] of [['CPU test', app.cpu()], ['GPU test', app.gpu()]]) {
    assert.ok(el, `the ${what} is visible on the page`);
    assert.equal(el.closest('.modal, [role="dialog"]'), null, `the ${what} is not in a dialog`);
  }
  for (const id of ['bench-warmup', 'bench-reps', 'bench-history']) {
    assert.ok(app.onPage(app.byId(id)) && app.visible(app.byId(id)), `#${id} is visible on the page`);
    assert.equal(app.byId(id).closest('.modal, [role="dialog"]'), null, `#${id} is not in a dialog`);
  }
  for (const id of ['bench-status', 'bench-output', 'bench-export']) {
    assert.ok(app.onPage(app.byId(id)), `#${id} is on the page`);
  }
  await app.start('cpu');
  assert.equal(app.visible(app.byId('benchmark-modal')), false, 'no dialog opens to run a test');
  for (const id of ['bench-status', 'bench-output', 'bench-export']) {
    assert.ok(app.visible(app.byId(id)), `#${id} is visible after a test`);
  }
});

test('there is one button for each action', async () => {
  const app = await bootApp({ history: [record('cpu', 'a'), record('gpu', 'b')] });
  // a history entry may itself be a button that names its kind
  const names = app.buttons(app.page()).filter((b) => !b.closest('#bench-history')).map((b) => app.textOf(b).trim());
  assert.equal(names.filter((n) => /\bCPU\b/.test(n)).length, 1, `one CPU test button in: ${names.join(' | ')}`);
  assert.equal(names.filter((n) => /\bGPU\b/.test(n)).length, 1, `one GPU test button in: ${names.join(' | ')}`);
  assert.ok(names.filter((n) => /export/i.test(n)).length <= 1, 'at most one export button');
  const clear = ['bench-clear-all-btn', 'bench-clear-all-modal-btn'].filter((id) => app.visible(app.byId(id)));
  assert.equal(clear.length, 1, 'one button clears the history');
  for (const id of ['benchmark-btn', 'benchmark-close']) {
    assert.equal(app.visible(app.byId(id)), false, `#${id} has nothing left to open or close`);
  }
});

test('before a test the user reads: charger, 45 s, hot and loud; Cancel runs nothing', async () => {
  const app = await bootApp();
  for (const kind of ['cpu', 'gpu']) {
    await app.press(app[kind](), `the ${kind} test`);
    assert.ok(app.asking(), 'the test asks first');
    const read = `${app.text()} ${app.question()}`;
    assert.match(read, /plug|charger|mains|power adapter/i, `${kind}: connect the charger`);
    assert.match(read, /45\s*(s\b|sec)/i, `${kind}: how long it takes`);
    assert.match(read, /\bhot\b|\bheat|temperature/i, `${kind}: it gets hot`);
    assert.match(read, /loud|noisy|noise/i, `${kind}: it gets loud`);
    assert.equal(app.made(`${kind}Benchmark`).length, 0, 'nothing runs before the answer');
    await app.answer(false);
    assert.equal(app.made(`${kind}Benchmark`).length, 0, 'Cancel runs nothing');
    assert.equal(app[kind]().disabled, false, 'the test can still be started');
  }
});

// Guard: the call a test makes must not change.
test('a test keeps its duration and limits for warm-up and repetitions', async () => {
  const app = await bootApp();
  await app.start('cpu');
  await app.start('gpu');
  app.byId('bench-warmup').value = '200';
  app.byId('bench-reps').value = '3';
  await app.start('cpu');
  app.byId('bench-warmup').value = '-4';
  await app.start('gpu');
  assert.equal(JSON.stringify(app.made('cpuBenchmark')), JSON.stringify([[45, { warmup: 5, reps: 1 }], [45, { warmup: 60, reps: 3 }]]));
  assert.equal(JSON.stringify(app.made('gpuBenchmark')), JSON.stringify([[45, { warmup: 5, reps: 1 }], [45, { warmup: 0, reps: 3 }]]));
});

test('a running test shows progress and what is measured', async () => {
  const reply = deferred();
  const app = await bootApp({ replies: { cpu: () => reply.promise } });
  await app.start('cpu');
  const shown = () => `${app.text()} ${app.page().querySelectorAll('[aria-valuenow], progress').filter(app.visible)
    .map((el) => `${el.getAttribute('aria-valuenow')}/${el.value}`).join(' ')}`;
  await app.pass(5);
  const early = shown();
  await app.pass(15);
  assert.notEqual(shown(), early, 'something on the page moves while the test runs');
  assert.match(app.text(), /temperature|thermal|°C/i, 'says it measures temperature');
  assert.match(app.text(), /watt|\bpower\b|\bW\b/i, 'says it measures power');
});

test('only one test runs at a time, also after leaving the page and coming back', async () => {
  const reply = deferred();
  const app = await bootApp({ replies: { cpu: () => reply.promise } });
  await app.start('cpu');
  const assertBusy = async (when) => {
    for (const [what, el] of [['CPU', app.cpu()], ['GPU', app.gpu()]]) {
      assert.ok(el, `${what} button still shown ${when}`);
      assert.ok(el.disabled || el.getAttribute('aria-disabled') === 'true', `${what} button is disabled ${when}`);
      el.click();
      await settle();
      assert.equal(app.asking(), false, `${what} asks nothing ${when}`);
    }
  };
  await assertBusy('while a test runs');
  await app.open('sum');
  await app.pass(3);
  await app.open('bench');
  await assertBusy('after coming back');
  assert.equal(app.made('cpuBenchmark').length + app.made('gpuBenchmark').length, 1, 'one test was started');
  reply.resolve(result('cpu'));
  await settle();
  assert.equal(app.cpu().disabled, false, 'CPU can run again');
  assert.equal(app.gpu().disabled, false, 'GPU can run again');
});

const FAILURES = {
  'the call rejects': () => Promise.reject(new Error('ENOENT: /usr/lib/rog-monitor/benchmarks.py')),
  'the reply is not ok': () => Promise.resolve({ ok: false, err: 'rog_monitor.benchmarks exit 1: /tmp/x/run.py' }),
  'the reply is empty': () => Promise.resolve(undefined),
};
for (const [failure, cpu] of Object.entries(FAILURES)) {
  test(`when ${failure}, the page says what to do and a new test can start`, async () => {
    const app = await bootApp({ replies: { cpu } });
    await app.start('cpu');
    await app.pass(1);
    const read = `${app.text()} ${app.textOf(app.byId('toast'))}`;
    assert.doesNotMatch(read, /ENOENT|\/usr\/|\/tmp\/|rog_monitor|exit 1|undefined|\[object/, 'no internal names or paths');
    assert.match(app.text(), /try again/i, 'the page says what to do');
    assert.equal(app.cpu().disabled, false, 'the test can be started again');
    await app.start('cpu');
    assert.equal(app.made('cpuBenchmark').length, 2);
  });
}

test('a finished test joins the history on the page and can be exported', async () => {
  const app = await bootApp();
  await app.start('cpu');
  const history = app.textOf(app.byId('bench-history'));
  assert.ok(app.onPage(app.byId('bench-history')), 'the history is on the page');
  assert.match(history, /CPU/i);
  assert.match(history, /92[.,]4/, 'with its highest temperature');
  assert.match(app.textOf(app.byId('bench-output')), /92[.,]4/, 'the result is shown');
  await app.press(app.control('bench-export'), 'Export');
  assert.equal(app.made('exportBenchmark').length, 1);
  assert.equal(app.made('exportBenchmark')[0][0].kind, 'cpu');
});

test('an empty history says how to get the first result', async () => {
  const lines = (app) => new Set(app.page().querySelectorAll('p, li, span, div, h2, h3, h4')
    .filter(app.visible)
    .filter((el) => el.nodes.some((n) => n.nodeType === 3 && n.textContent.trim()))
    .map((el) => app.textOf(el).trim()));
  const filled = lines(await bootApp({ history: [record('cpu', 'a')] }));
  const onlyWhenEmpty = [...lines(await bootApp())].filter((line) => !filled.has(line));
  assert.ok(
    onlyWhenEmpty.some((line) => /\b(run|start|press|click|choose|use)\b/i.test(line)),
    `an empty history says what to do; it only says: ${onlyWhenEmpty.join(' | ')}`,
  );
});

// Guard: what the history does today must keep working.
test('a saved result can still be opened, deleted, restored and cleared', async () => {
  // the newest first, as the app stores them
  const app = await bootApp({ history: [record('cpu', 'a', 'first-run'), record('gpu', 'b', 'second-run')] });
  const list = () => app.byId('bench-history');
  assert.ok(app.onPage(list()) && app.visible(list()), 'the history is on the page');
  const named = (pattern) => app.buttons(list())
    .find((b) => pattern.test(`${b.getAttribute('aria-label') || ''} ${app.textOf(b)}`));
  const has = (when) => app.textOf(list()).includes(when);
  const openDialogs = () => app.doc.querySelectorAll('.modal, [role="dialog"]').filter(app.visible);

  await app.press(named(/expand|detail|open|view/i), 'the button that opens a result');
  assert.equal(openDialogs().length, 1, 'its detail opens');
  await app.press(app.buttons(openDialogs()[0])
    .find((b) => /close/i.test(`${b.getAttribute('aria-label') || ''} ${app.textOf(b)}`)), 'Close');
  assert.equal(openDialogs().length, 0, 'the detail closes');

  await app.press(named(/delete|remove/i), 'the button that deletes the newest result');
  assert.equal(has('first-run'), false, 'deleted');
  assert.equal(has('second-run'), true, 'the other stays');
  await app.press(app.buttons(app.byId('toast'))[0], 'Undo');
  assert.equal(has('first-run'), true, 'restored');

  await app.press(app.clearAll(), 'Clear all');
  await app.answer(true);
  assert.equal(app.win.localStorage.getItem('benchmarkHistoryV2'), '[]');
  assert.equal(has('first-run') || has('second-run'), false, 'the list is empty');
});

test('the page has the new look: sentence case, no numbered or repeated headings', async () => {
  const app = await bootApp({ history: [record('cpu', 'a')] });
  for (const lang of ['en', 'es']) {
    app.win.i18n.set(lang);
    await settle();
    const labels = app.page().querySelectorAll('button, h1, h2, h3, h4, label').filter(app.visible)
      .map((el) => app.textOf(el).trim());
    assert.deepEqual(labels.filter((l) => /\p{Lu}{4,}/u.test(l)), [], `${lang}: no labels in capitals`);
    const title = app.textOf(app.page().querySelector('.v25-page-title')).trim().toLowerCase();
    const headings = app.page().querySelectorAll('h1, h2, h3').filter(app.visible)
      .filter((h) => app.textOf(h).trim().toLowerCase() === title);
    assert.equal(headings.length, 1, `${lang}: the page title is written once`);
    assert.equal(app.page().querySelectorAll('.dash-num').filter(app.visible).length, 0, 'no numbers before headings');
  }
});

// Guard: a game session is already reachable from this page and must stay so.
test('a game session can be started and ended from the page', async () => {
  const app = await bootApp();
  const find = (pattern) => app.buttons(app.doc.body).find((b) => pattern.test(app.textOf(b)));
  const start = /start.*session/i;
  if (!(find(start) && app.onPage(find(start)))) {
    await app.press(app.control('bench-game-session-btn'), 'the game session button');
  }
  await app.press(find(start), 'Start session');
  assert.equal(app.made('gameSessionStart').length, 1);
  assert.ok(find(/(end|stop).*session/i), 'the session can be ended');
});
