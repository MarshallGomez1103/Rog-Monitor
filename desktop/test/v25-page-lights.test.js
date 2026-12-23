'use strict';
// The Lighting page, driven through the real app.js, the real #aura-block markup and the real strings.
//
// Smallest interface these tests rely on:
//  - index.html stays: the page (#page-light) moves the existing elements, which keep their ids
//    (aura-*, peripherals, openrgb-note). app.js keeps reading them.
//  - Five .v25-card with a .v25-ch heading: "Mode", "Color", "Devices", "Tune to the song that is
//    playing" and "Saved profiles" in English, translated in the other seven languages (Spanish
//    "Color" and French "Mode" are the same words).
//  - The buttons are .v25-btn where checked here; Apply is also .sug.
//  - "Try again" is a button with that text. Text and controls that are not wanted are hidden with
//    the hidden attribute, the "hidden" class or display:none.
//  - While an apply is out, another click on Apply sends nothing.
//  - rog.getAuraState() may answer, answer { ok: false }, answer nothing, reject or never answer.
//    Time limits use window.setTimeout or window.setInterval.
//  - The language is set to English after the first read has settled, as a user who changes it does:
//    what the page says (data, failure) must survive that, without going back to "Detecting".
//  - styles/v25-lights.css: every selector starts with #page-light.
//  - Every button, including Try again and the ones in the profile rows, is translated and follows a
//    language change.
//  - A telemetry snapshot that carries aura replaces a failed or slow read: no error beside live data.
// The fake DOM below has no pseudo-classes (:not, :scope) in selectors and no layout.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { createEnv, RENDERER } = require('./helpers/dom-shim.js');

const LANGS = ['en', 'es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
const TITLES = ['Mode', 'Color', 'Devices', 'Tune to the song that is playing', 'Saved profiles'];
const SAME_AS_ENGLISH = { es: ['Color'], fr: ['Mode'] };
const RAW_ERROR = 'ENOENT: spawn /usr/lib/rog/aura.py exited 1';
const LEAK = /ENOENT|spawn |\/usr\/|aura\.py|exited 1/;

/* ---------- a small DOM (tags, attributes, events with bubbling) ---------- */

const VOID_TAGS = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'col']);
const dataName = (k) => `data-${String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
const decode = (s) => String(s)
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&');

function parseAttrs(raw) {
  const attrs = {};
  const re = /([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let m;
  while ((m = re.exec(raw))) attrs[m[1]] = decode(m[2] ?? m[3] ?? m[4] ?? '');
  return attrs;
}

function createFakeDom() {
  let doc;
  let html;
  let active = null;
  const listeners = [];
  const listen = (target, type, fn) => { listeners.push({ target, type, fn }); };
  const unlisten = (target, type, fn) => {
    const i = listeners.findIndex((l) => l.target === target && l.type === type && l.fn === fn);
    if (i >= 0) listeners.splice(i, 1);
  };

  function fire(target, type, init = {}) {
    let stopped = false;
    const event = {
      type,
      target,
      bubbles: true,
      defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { stopped = true; },
      ...init,
    };
    const chain = [];
    for (let n = target; n; n = n.parentNode) chain.push(n);
    chain.push(doc);
    for (const node of chain) {
      event.currentTarget = node;
      for (const l of listeners.filter((x) => x.target === node && x.type === type)) l.fn.call(node, event);
      if (stopped) break;
    }
    return event;
  }

  class Node {
    get parentElement() { return this.parentNode; }
    get nextSibling() { return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this) + 1] || null; }
    get isConnected() { return html.contains(this); }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    before(...nodes) { for (const n of nodes) this.parentNode.insertBefore(n, this); }
    after(...nodes) { for (const n of [...nodes].reverse()) this.parentNode.insertBefore(n, this.nextSibling); }
  }

  class TextNode extends Node {
    constructor(text) {
      super();
      this.nodeType = 3;
      this.parentNode = null;
      this.textContent = String(text ?? '');
    }
  }

  class Element extends Node {
    constructor(tag, attrs = {}) {
      super();
      this.nodeType = 1;
      this.tagName = String(tag).toUpperCase();
      this.attrs = { ...attrs };
      this.childNodes = [];
      this.parentNode = null;
      this.style = {
        setProperty(k, v) { this[k] = String(v); },
        getPropertyValue(k) { return this[k] || ''; },
        removeProperty(k) { delete this[k]; },
      };
      this.classList = {
        contains: (c) => this._classes().includes(c),
        add: (...cs) => { this.className = [...new Set([...this._classes(), ...cs])].join(' '); },
        remove: (...cs) => { this.className = this._classes().filter((c) => !cs.includes(c)).join(' '); },
        toggle: (c, force) => {
          const on = force === undefined ? !this._classes().includes(c) : Boolean(force);
          this.classList[on ? 'add' : 'remove'](c);
          return on;
        },
      };
      this.dataset = new Proxy({}, {
        get: (_, k) => this.attrs[dataName(k)],
        set: (_, k, v) => { this.attrs[dataName(k)] = String(v); return true; },
        deleteProperty: (_, k) => { delete this.attrs[dataName(k)]; return true; },
      });
    }

    get ownerDocument() { return doc; }
    get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
    get firstChild() { return this.childNodes[0] || null; }
    get lastChild() { return this.childNodes[this.childNodes.length - 1] || null; }
    get firstElementChild() { return this.children[0] || null; }
    get lastElementChild() { return this.children[this.children.length - 1] || null; }
    get className() { return this.attrs.class || ''; }
    set className(v) { this.attrs.class = String(v); }
    get id() { return this.attrs.id || ''; }
    set id(v) { this.attrs.id = String(v); }
    get type() { return this.attrs.type || ''; }
    set type(v) { this.attrs.type = String(v); }
    get title() { return this.attrs.title || ''; }
    set title(v) { this.attrs.title = String(v); }
    get placeholder() { return this.attrs.placeholder || ''; }
    set placeholder(v) { this.attrs.placeholder = String(v); }
    get options() { return this.querySelectorAll('option'); }
    get value() {
      if (this._value !== undefined) return this._value;
      if (this.tagName === 'SELECT') {
        const chosen = this.options.find((o) => o.hasAttribute('selected')) || this.options[0];
        return chosen ? chosen.value : '';
      }
      if (this.tagName === 'OPTION') return this.attrs.value ?? this.textContent;
      return this.attrs.value ?? '';
    }
    set value(v) { this._value = String(v ?? ''); }
    get checked() { return this._checked ?? this.hasAttribute('checked'); }
    set checked(v) { this._checked = Boolean(v); }
    get hidden() { return this.hasAttribute('hidden'); }
    set hidden(v) { if (v) this.attrs.hidden = ''; else delete this.attrs.hidden; }
    get disabled() { return this.hasAttribute('disabled'); }
    set disabled(v) { if (v) this.attrs.disabled = ''; else delete this.attrs.disabled; }
    get tabIndex() { return this.hasAttribute('tabindex') ? Number(this.attrs.tabindex) : 0; }
    set tabIndex(v) { this.attrs.tabindex = String(v); }
    get offsetWidth() { return 300; }
    get offsetHeight() { return 100; }
    get clientWidth() { return 300; }
    get clientHeight() { return 100; }
    getContext() { return new Proxy({}, { get: (t, k) => (k in t ? t[k] : (t[k] = () => ({ width: 0, addColorStop() {} }))) }); }
    getBoundingClientRect() { return { left: 0, top: 0, right: 300, bottom: 100, width: 300, height: 100 }; }
    _classes() { return this.className.split(/\s+/).filter(Boolean); }
    getAttribute(name) { return this.hasAttribute(name) ? this.attrs[name] : null; }
    hasAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name); }
    setAttribute(name, val) { this.attrs[name] = String(val); }
    removeAttribute(name) { delete this.attrs[name]; }
    toggleAttribute(name, force) {
      const on = force === undefined ? !this.hasAttribute(name) : Boolean(force);
      if (on) this.attrs[name] = ''; else delete this.attrs[name];
      return on;
    }
    addEventListener(type, fn) { listen(this, type, fn); }
    removeEventListener(type, fn) { unlisten(this, type, fn); }
    dispatchEvent(ev) { return !fire(this, ev.type, ev).defaultPrevented; }
    focus() { active = this; }
    blur() { if (active === this) active = null; }
    scrollIntoView() {}
    click() {
      if (this.disabled) return;
      if (this.tagName === 'INPUT' && this.type === 'checkbox') {
        this.checked = !this.checked;
        fire(this, 'click');
        fire(this, 'change');
      } else fire(this, 'click');
    }

    insertBefore(node, ref) {
      if (node.tagName === '#FRAGMENT') {
        for (const child of [...node.childNodes]) this.insertBefore(child, ref);
        return node;
      }
      node.remove?.();
      node.parentNode = this;
      const at = ref ? this.childNodes.indexOf(ref) : -1;
      this.childNodes.splice(at < 0 ? this.childNodes.length : at, 0, node);
      return node;
    }
    appendChild(node) { return this.insertBefore(node, null); }
    append(...nodes) { for (const n of nodes) this.appendChild(typeof n === 'object' ? n : new TextNode(n)); }
    prepend(...nodes) { for (const n of [...nodes].reverse()) this.insertBefore(typeof n === 'object' ? n : new TextNode(n), this.firstChild); }
    insertAdjacentElement(where, node) {
      if (where === 'beforebegin') this.before(node);
      else if (where === 'afterend') this.after(node);
      else if (where === 'afterbegin') this.prepend(node);
      else this.appendChild(node);
      return node;
    }
    removeChild(node) {
      this.childNodes = this.childNodes.filter((n) => n !== node);
      node.parentNode = null;
      return node;
    }
    replaceChild(next, old) { this.insertBefore(next, old); this.removeChild(old); return old; }
    replaceWith(node) { this.parentNode?.replaceChild(node, this); }
    replaceChildren(...nodes) {
      for (const n of this.childNodes) n.parentNode = null;
      this.childNodes = [];
      if (this.tagName === 'SELECT') this._value = undefined;
      this.append(...nodes);
    }
    insertAdjacentHTML(where, markup) {
      const tmp = new Element('div');
      tmp.innerHTML = markup;
      const nodes = [...tmp.childNodes];
      if (where === 'beforeend') this.append(...nodes);
      else if (where === 'beforebegin') this.before(...nodes);
      else if (where === 'afterend') this.after(...nodes);
      else this.prepend(...nodes);
    }
    contains(node) {
      for (let n = node; n; n = n.parentNode) if (n === this) return true;
      return false;
    }

    get textContent() { return this.childNodes.map((n) => n.textContent ?? '').join(''); }
    set textContent(v) {
      this.replaceChildren();
      const s = String(v ?? '');
      if (s) this.appendChild(new TextNode(s));
    }

    set innerHTML(markup) {
      this.replaceChildren();
      const stack = [this];
      const tokenRe = /<(\/)?([a-zA-Z][\w-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|([^<]+)/g;
      let m;
      while ((m = tokenRe.exec(String(markup || '').replace(/<!--[\s\S]*?-->/g, '')))) {
        const top = stack[stack.length - 1];
        if (m[4] !== undefined) {
          top.appendChild(new TextNode(decode(m[4])));
        } else if (m[1]) {
          if (stack.length > 1) stack.pop();
        } else {
          const raw = m[3].trim();
          const el = new Element(m[2], parseAttrs(raw.replace(/\/$/, '')));
          top.appendChild(el);
          if (!raw.endsWith('/') && !VOID_TAGS.has(m[2].toLowerCase())) stack.push(el);
        }
      }
    }

    _matchesSimple(part) {
      const attrRe = /\[([\w-]+)(?:=["']?([^"'\]]*)["']?)?\]/g;
      let m;
      while ((m = attrRe.exec(part))) {
        const val = this.getAttribute(m[1]);
        if (m[2] !== undefined ? val !== m[2] : val === null) return false;
      }
      let rest = part.replace(/\[[^\]]*\]/g, '');
      for (const id of rest.matchAll(/#([\w-]+)/g)) if (this.id !== id[1]) return false;
      for (const cls of rest.matchAll(/\.([\w-]+)/g)) if (!this.classList.contains(cls[1])) return false;
      rest = rest.replace(/[.#][\w-]+/g, '');
      return !rest || rest === '*' || this.tagName === rest.toUpperCase();
    }

    matches(selector) {
      return selector.split(',').some((single) => {
        const parts = single.trim().replace(/\s*>\s*/g, ' >').split(/\s+/);
        let part = parts.pop();
        if (!this._matchesSimple(part.replace(/^>/, ''))) return false;
        let node = this;
        while (parts.length) {
          const direct = part.startsWith('>');
          part = parts.pop();
          const simple = part.replace(/^>/, '');
          node = node.parentNode;
          if (!direct) while (node && !node._matchesSimple(simple)) node = node.parentNode;
          if (!node || !node._matchesSimple(simple)) return false;
        }
        return true;
      });
    }

    closest(selector) {
      for (let n = this; n; n = n.parentNode) if (n.matches(selector)) return n;
      return null;
    }

    querySelectorAll(selector) {
      const out = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (child.matches(selector)) out.push(child);
          walk(child);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  }

  html = new Element('html');
  const body = html.appendChild(new Element('body'));
  const container = body.appendChild(new Element('div', { id: 'shell-root' }));
  doc = {
    documentElement: html,
    body,
    hidden: false,
    get activeElement() { return active && html.contains(active) ? active : body; },
    createElement: (tag) => new Element(tag),
    createElementNS: (_ns, tag) => new Element(tag),
    createTextNode: (text) => new TextNode(text),
    createDocumentFragment: () => new Element('#fragment'),
    getElementById: (id) => html.querySelector(`#${id}`),
    querySelector: (s) => html.querySelector(s),
    querySelectorAll: (s) => html.querySelectorAll(s),
    addEventListener: (type, fn) => listen(doc, type, fn),
    removeEventListener: (type, fn) => unlisten(doc, type, fn),
  };
  return { doc, container, listen, unlisten, fire };
}

/* ---------- what the backend says ---------- */

const effect = (id, label, extra = {}) => ({ id, label, colours: 1, speed: false, direction: false, ...extra });
const EFFECTS = [
  effect('static', 'Static'),
  effect('breathe', 'Breathe', { colours: 2, speed: true }),
  effect('rainbow-wave', 'Rainbow wave', { speed: true, direction: true }),
];
const PERIPHERAL = {
  name: 'Keychron K2', kind: 'keyboard', link: 'usb', vid_pid: '3434:0220', status: 'openrgb_active',
  openrgb_name: 'Keychron K2', supported: true, family: 'Keychron',
};

function auraState(extra = {}) {
  return {
    available: true,
    asus: { available: true, effects: EFFECTS, brightness_levels: ['off', 'low', 'med', 'high'], current_brightness: 'med', hint: null },
    openrgb: { available: true, sdk_reachable: true, hint: null },
    music: { available: true, source: 'pw-record', zones: { supported: false, ids: [], reason_code: 'no_zones' } },
    peripherals: [PERIPHERAL],
    profiles: [{ name: 'Night', state: { effect: 'static', colour: '2040ff', colour2: '000000', speed: 'med', direction: 'right', brightness: 'low' } }],
    apply_on_startup: false,
    startup_profile: null,
    current: { effect: 'static', colour: 'ff5500', colour2: '000000', speed: 'med', direction: 'right', brightness: 'med' },
    config_path: '/var/lib/demo/aura.json',
    mode_grid: EFFECTS.map((fx) => ({ id: fx.id, label: fx.label, icon: '*', kind: 'hardware', supported: true })),
    setup: { needsSetup: false },
    ...extra,
  };
}

const noAsus = (extra = {}) => auraState({
  asus: { available: false, effects: [], brightness_levels: ['off', 'low', 'med', 'high'], current_brightness: null, hint: 'install' },
  profiles: [],
  current: null,
  mode_grid: [],
  ...extra,
});

function stats(extra = {}) {
  return {
    version: '25.0.0',
    ppd_profile: 'balanced',
    cpu: { package: 61, max: 61, avg: 55, throttled_now: false, throttle_count: 0 },
    gpu: { mode: 'Hybrid', active: { vendor: 'nvidia', temp: 52, power: 12 } },
    sys: { disks: [] },
    sensors: [],
    fans: [],
    events: [],
    procs: [],
    ...extra,
  };
}

/* ---------- the real app.js ---------- */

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
  for (let i = 0; i < 6; i += 1) await new Promise((r) => setImmediate(r));
};

const HTML = fs.readFileSync(path.join(RENDERER, 'index.html'), 'utf8').replace(/<!--[\s\S]*?-->/g, '');
const ALL_SCRIPTS = [...HTML.matchAll(/<script\s+src="([^"]+)"/g)].map((m) => m[1]);
const BOOT_SCRIPTS = ALL_SCRIPTS.slice(0, ALL_SCRIPTS.indexOf('app.js') + 1).filter((s) => s !== 'tauri-bridge.js');
const AURA_MARKUP = /<article[^>]*id="aura-block"[\s\S]*?<\/article>/.exec(HTML)[0];

const never = () => new Promise(() => {});
const plain = (x) => JSON.parse(JSON.stringify(x));

// read: what getAuraState() returns, one function per call; replace app.reply.* at any time.
async function bootApp({ aura = auraState(), read, apply } = {}) {
  const calls = { read: 0, apply: [], music: [], save: [], remove: [], startup: [], setup: 0 };
  const reply = {
    read: read || (() => Promise.resolve({ ok: true, aura })),
    apply: apply || ((state) => Promise.resolve({ ok: true, state })),
  };
  const env = createEnv({
    rogDefault: { ok: true },
    rog: {
      getSettings: () => Promise.resolve({ appearance: { theme: 'neon', mode: 'dark' } }),
      appInfo: () => Promise.resolve({ appVersion: '1.0.0', coreVersion: '1.0.0', repo: '/tmp/rog' }),
      getAlerts: () => Promise.resolve({}),
      getAuraState: () => { calls.read += 1; return reply.read(); },
      applyAura: (state) => { calls.apply.push(plain(state)); return reply.apply(plain(state)); },
      setMusicMode: (p) => { calls.music.push(plain(p)); return Promise.resolve({ ok: true, zones: 1 }); },
      saveAuraProfile: (p) => { calls.save.push(plain(p)); return Promise.resolve({ ok: true }); },
      deleteAuraProfile: (name) => { calls.remove.push(name); return Promise.resolve({ ok: true }); },
      setAuraStartup: (p) => { calls.startup.push(plain(p)); return Promise.resolve({ ok: true, apply_on_startup: p.enabled }); },
      enableAuraService: () => { calls.setup += 1; return Promise.resolve({ ok: true }); },
    },
  });
  const win = env.window;
  Object.assign(win, {
    scrollX: 0,
    scrollY: 0,
    fetch: () => Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) }),
    structuredClone: plain,
    AbortController: class { constructor() { this.signal = {}; } abort() {} },
    URLSearchParams,
    CSS: { escape: String },
    open: () => {},
    console: { ...console, error() {}, warn() {}, log() {} },
  });
  env.document.hidden = false;
  const advance = installClock(win);

  const dom = createFakeDom();
  const legacy = dom.doc.body.appendChild(dom.doc.createElement('div'));
  legacy.innerHTML = `${AURA_MARKUP}<div id="toast" class="toast hidden"></div>`;
  const known = new Map(legacy.querySelectorAll('[id]').map((el) => [el.id, el]));
  // The lighting markup is real; every other id of index.html keeps the permissive stub of the shim.
  // An id that is nowhere is null, as in a browser: always for lighting ids, for the rest once booted.
  let booted = false;
  const declared = new Set([...HTML.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
  const stubById = env.document.getElementById.bind(env.document);
  env.document.getElementById = (id) => {
    if (/^page-/.test(id) && id !== 'page-light') return stubById(id);
    const real = dom.doc.getElementById(id) || known.get(id);
    if (real) return real;
    return !declared.has(id) && (booted || /aura|light|periph|openrgb/i.test(id)) ? null : stubById(id);
  };
  env.document.querySelectorAll = (s) => (s.includes('data-block') ? [] : dom.doc.querySelectorAll(s));
  env.document.createElement = (tag) => dom.doc.createElement(tag);
  env.document.createElementNS = (ns, tag) => dom.doc.createElement(tag);

  env.load(...BOOT_SCRIPTS.slice(0, -1));
  const shellWin = {
    location: { href: 'http://localhost/index.html', search: '' },
    history: { replaceState() {} },
    addEventListener() {},
    removeEventListener() {},
  };
  const store = new Map();
  let shell = null;
  const shellApi = win.RogV25Shell;
  win.RogV25Shell = {
    ...shellApi,
    createShell(opts) {
      shell = shellApi.createShell({
        ...opts,
        document: dom.doc,
        window: shellWin,
        container: dom.container,
        storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) },
      });
      return shell;
    },
  };
  env.load('app.js');
  booted = true;
  win.rogConfirm = () => Promise.resolve(true);
  await settle();
  win.i18n.set('en');

  const item = dom.doc.getElementById('v25-sidebar').querySelector('[data-v25-page="light"]');
  assert.ok(item, 'Lighting is in the sidebar');
  item.click();
  await settle();
  assert.equal(shell.activePage, 'light');
  const page = dom.doc.getElementById('page-light');
  assert.ok(page, '#page-light exists');

  const el = (id) => env.document.getElementById(id);
  return {
    env,
    win,
    calls,
    reply,
    page,
    el,
    async click(target) {
      target.click();
      await settle();
    },
    async choose(id, value) {
      el(id).value = value;
      dom.fire(el(id), 'change');
      dom.fire(el(id), 'input');
      await settle();
    },
    async wait(ms) {
      advance(ms);
      await settle();
    },
    async tick(extra, ms = 1000) {
      advance(ms);
      env.pushStats(stats(extra));
      await settle();
    },
    async lang(code) {
      win.i18n.set(code);
      await settle();
    },
  };
}

/* ---------- what a person sees ---------- */

const isHidden = (n) => n.hidden || n.classList.contains('hidden') || n.style.display === 'none';

// Inside #page-light and not hidden by itself or by anything around it.
function shown(app, el) {
  if (!el || !app.page.contains(el)) return false;
  for (let n = el; n && n !== app.page; n = n.parentNode) if (isHidden(n)) return false;
  return !isHidden(app.page);
}

function textOf(node, skip = () => false) {
  if (node.nodeType === 3) return node.textContent;
  if (node.nodeType !== 1 || isHidden(node) || node.tagName === 'SELECT' || skip(node)) return '';
  return ` ${node.childNodes.map((n) => textOf(n, skip)).join('')} `;
}
const clean = (s) => s.replace(/\s+/g, ' ').trim();
const pageText = (app) => clean(textOf(app.page));
const bodyText = (app) => clean(textOf(app.page, (n) => n.classList.contains('v25-ch') || /^H[1-4]$/.test(n.tagName)));
const toastText = (app) => clean(textOf(app.el('toast')));

const buttons = (app, within = app.page) => within.querySelectorAll('button').filter((b) => shown(app, b));
const tryAgain = (app) => buttons(app).find((b) => clean(textOf(b)) === 'Try again');
const usable = (app, id) => shown(app, app.el(id)) && !app.el(id).disabled;
const busy = (app) => app.page.querySelectorAll('[aria-busy="true"], progress, [role="progressbar"]')
  .some((n) => shown(app, n));
const modeTile = (app, mode) => app.el('aura-mode-grid').querySelector(`[data-mode="${mode}"]`);

// The card a control is in.
function cardOf(app, id) {
  const card = app.el(id).closest('.v25-card');
  assert.ok(card && app.page.contains(card), `#${id} is in a card of the Lighting page`);
  return card;
}
const heading = (card) => {
  const head = card.querySelector('.v25-ch');
  return head ? clean(textOf(head)) : null;
};

function assertDataShown(app) {
  assert.ok(shown(app, modeTile(app, 'static')), 'the modes are listed');
  assert.ok(usable(app, 'aura-apply'), 'Apply can be used');
  assert.match(pageText(app), /Night/, 'the saved profile is listed');
  assert.equal(tryAgain(app), undefined, 'no Try again once there is data');
  assert.doesNotMatch(pageText(app), /detecting/i, 'no longer detecting');
}

/* ---------- cards and look ---------- */

test('no dash before a heading, and the page title is not repeated', async () => {
  const app = await bootApp();
  assert.equal(app.page.querySelectorAll('.dash-num').filter((n) => shown(app, n)).length, 0, 'no dash before a heading');
  const titles = app.page.querySelectorAll('h1, h2, h3, h4, .v25-ch')
    .filter((h) => shown(app, h) && /^Lighting/.test(clean(textOf(h))));
  assert.equal(titles.length, 1, 'the page title is not repeated');
});

test('card headings follow the chosen language', async () => {
  const app = await bootApp();
  const read = () => app.page.querySelectorAll('.v25-ch').filter((h) => shown(app, h)).map((h) => clean(textOf(h)));
  assert.deepEqual(read(), TITLES);
  for (const lang of LANGS.slice(1)) {
    await app.lang(lang);
    const titles = read();
    assert.equal(titles.length, TITLES.length, `${lang}: every card has its heading`);
    titles.forEach((title, i) => assert.ok(
      title && (title !== TITLES[i] || SAME_AS_ENGLISH[lang]?.includes(title)),
      `${lang}: "${TITLES[i]}" is translated, got "${title}"`));
  }
  await app.lang('en');
  assert.deepEqual(read(), TITLES);
  assert.doesNotMatch(pageText(app), /detecting/i, 'a change of language does not bring "Detecting" back');
  assert.match(pageText(app), /Keychron K2/, 'the data is still there');
});

test('no button is in capitals or left in English, in any language or state, and Apply is the main action', async () => {
  const app = await bootApp({ aura: auraState({ setup: { needsSetup: true, statusHint: '' } }) });
  const check = (when) => {
    const list = buttons(app);
    assert.ok(list.length >= 4, `${when}: the buttons are on the page`);
    for (const b of list) {
      const label = clean(textOf(b));
      const shouting = /\p{L}{2}/u.test(label) && label === label.toUpperCase() && label !== label.toLowerCase();
      assert.ok(!shouting, `${when}: "${label}" is written in capitals`);
    }
  };
  const row = () => buttons(app, app.el('aura-profile-list'));
  const at = row().findIndex((b) => /^apply$/i.test(clean(textOf(b))));
  assert.ok(at >= 0, 'a profile can be applied from the list');
  const labels = () => ({
    'Apply': clean(textOf(app.el('aura-apply'))),
    'Save': clean(textOf(app.el('aura-save-profile'))),
    'Enable Aura': clean(textOf(app.el('aura-setup'))),
    'Apply in the profile list': clean(textOf(row()[at])),
  });
  const everyLanguage = async (state) => {
    await app.lang('en');
    check(`en, ${state}`);
    const english = labels();
    for (const lang of LANGS.slice(1)) {
      await app.lang(lang);
      check(`${lang}, ${state}`);
      for (const [name, label] of Object.entries(labels())) {
        assert.ok(label && label !== english[name], `${lang}, ${state}: ${name} is translated, got "${label}"`);
      }
    }
    await app.lang('en');
  };

  await everyLanguage('music off');
  await app.click(app.el('aura-music'));
  assert.equal(app.calls.music.length, 1);
  await everyLanguage('music on');

  for (const id of ['aura-apply', 'aura-save-profile', 'aura-setup']) {
    assert.ok(app.el(id).classList.contains('v25-btn'), `#${id} has the new button look`);
  }
  assert.ok(app.el('aura-apply').classList.contains('sug'), 'Apply is the main action');
});

test('every rule of the page sheet is scoped to the page', () => {
  const css = fs.readFileSync(path.join(RENDERER, 'styles', 'v25-lights.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [];
  const walk = (src, media) => {
    let depth = 0;
    let start = 0;
    let open = 0;
    for (let i = 0; i < src.length; i += 1) {
      if (src[i] === '{') {
        if (depth === 0) open = i;
        depth += 1;
      } else if (src[i] === '}') {
        depth -= 1;
        if (depth) continue;
        const head = src.slice(start, open).trim();
        const body = src.slice(open + 1, i);
        if (/^@(media|container|supports)/.test(head)) walk(body, `${media} ${head}`);
        else if (!head.startsWith('@')) rules.push({ head, body, media });
        start = i + 1;
      }
    }
  };
  walk(css, '');
  assert.ok(rules.length, 'the sheet has rules');
  for (const { head } of rules) {
    for (const selector of head.split(/,(?![^()]*\))/)) {
      assert.match(selector.trim(), /^#page-light(?![\w-])/, `"${selector.trim()}" is not scoped to the page`);
    }
  }
});

/* ---------- what still works, and what is said ---------- */

test('with data, no file path is shown and a pending change is not announced in Spanish', async () => {
  const app = await bootApp();
  assertDataShown(app);
  assert.doesNotMatch(pageText(app), /\/var\/lib|aura\.json/);
  await app.click(modeTile(app, 'breathe'));
  assert.doesNotMatch(pageText(app), /Falta aplicar|cambiado/);
  await app.choose('aura-colour', '#00ff88');
  assert.doesNotMatch(pageText(app), /Falta aplicar|cambiado/);
});

test('a machine without Aura says so, names the card that still works and lists the devices', async () => {
  const machines = {
    'only OpenRGB': noAsus(),
    'no lighting tool at all': noAsus({ available: false, openrgb: { available: false, sdk_reachable: false, hint: 'install' } }),
  };
  for (const [name, aura] of Object.entries(machines)) {
    const app = await bootApp({ aura });
    assert.doesNotMatch(pageText(app), /detecting/i, `${name}: no longer detecting`);
    assert.match(bodyText(app), /Aura/, `${name}: says Aura is missing`);
    assert.match(bodyText(app), /external devices/i, `${name}: names what still works`);
    assert.ok(shown(app, app.el('peripherals')), `${name}: the device list is there`);
    assert.match(pageText(app), /Keychron K2/, `${name}: the device is listed`);
    assert.ok(!usable(app, 'aura-apply'), `${name}: Apply cannot be used`);
    assert.ok(!usable(app, 'aura-music'), `${name}: music mode cannot be used`);
    assert.equal(tryAgain(app), undefined, `${name}: nothing failed, so nothing to retry`);
  }
});

test('Devices lists what is connected, and says so when there is nothing', async () => {
  const app = await bootApp();
  assert.match(clean(textOf(cardOf(app, 'peripherals'))), /Keychron K2/);

  const none = await bootApp({ aura: auraState({ peripherals: [], openrgb: { available: true, sdk_reachable: true, hint: null } }) });
  const card = cardOf(none, 'peripherals');
  assert.equal(heading(card), 'Devices');
  const body = clean(textOf(card, (n) => n.classList.contains('v25-ch') || n.id === 'openrgb-note'));
  assert.ok(shown(none, card) && body.length > 0, 'an empty card says there are no devices');
});

/* ---------- reading ---------- */

const FAILURES = {
  'answers with an error': () => Promise.resolve({ ok: false, err: RAW_ERROR }),
  'answers nothing': () => Promise.resolve(null),
  rejects: () => Promise.reject(new Error(RAW_ERROR)),
};

for (const [name, read] of Object.entries(FAILURES)) {
  test(`a read that ${name} says so with Try again, which reads again`, async () => {
    const app = await bootApp({ read });
    const check = (when) => {
      assert.ok(tryAgain(app), `${when}: Try again is offered`);
      assert.doesNotMatch(`${pageText(app)} ${toastText(app)}`, LEAK, `${when}: no internal names or paths`);
      assert.doesNotMatch(pageText(app), /detecting/i, `${when}: it no longer looks like loading`);
      assert.ok(!usable(app, 'aura-apply'), `${when}: nothing can be applied`);
      assert.ok(!usable(app, 'aura-music'), `${when}: music mode cannot be started`);
    };
    check('after the read');
    await app.tick({ aura: null });
    check('after the next snapshot');

    const offered = buttons(app).length;
    for (const lang of LANGS.slice(1)) {
      await app.lang(lang);
      assert.equal(buttons(app).length, offered, `${lang}: the retry is still offered`);
      assert.doesNotMatch(pageText(app), /Try again/, `${lang}: Try again is translated`);
    }
    await app.lang('en');
    check('back in English');

    const before = app.calls.read;
    app.reply.read = () => Promise.resolve({ ok: true, aura: auraState() });
    await app.click(tryAgain(app));
    assert.equal(app.calls.read, before + 1, 'one new read');
    assertDataShown(app);
  });
}

test('a read that never answers stops saying "Detecting" after 10 s and offers Try again', async () => {
  const app = await bootApp({ read: never });
  await app.wait(5000);
  assert.match(pageText(app), /detecting/i, 'still waiting at 5 s');
  assert.equal(tryAgain(app), undefined);
  assert.ok(!usable(app, 'aura-apply'), 'nothing can be applied before the read');
  await app.wait(5500);
  assert.doesNotMatch(pageText(app), /detecting/i);
  assert.ok(tryAgain(app), 'Try again is offered');

  app.reply.read = () => Promise.resolve({ ok: true, aura: auraState() });
  await app.click(tryAgain(app));
  assertDataShown(app);

  // The telemetry snapshots carry the lighting too: good data there replaces the error.
  const late = await bootApp({ read: never });
  await late.wait(10500);
  assert.ok(tryAgain(late), 'Try again is offered');
  await late.tick({ aura: auraState() });
  assertDataShown(late);

  // And the 10 s limit never replaces data already on screen with an error.
  const early = await bootApp({ read: never });
  await early.tick({ aura: auraState() });
  await early.wait(10500);
  assertDataShown(early);
});

/* ---------- applying ---------- */

test('Apply sends what was chosen, shows progress and then the result', async () => {
  let finish;
  const app = await bootApp({ apply: (state) => new Promise((resolve) => { finish = () => resolve({ ok: true, state }); }) });
  await app.click(modeTile(app, 'rainbow-wave'));
  assert.ok(shown(app, app.el('aura-speed')) && shown(app, app.el('aura-direction')), 'speed and direction of this mode');
  await app.choose('aura-colour', '#00ff88');
  await app.choose('aura-speed', 'high');
  await app.choose('aura-direction', 'left');
  await app.choose('aura-brightness', 'low');

  const before = pageText(app);
  await app.click(app.el('aura-apply'));
  assert.equal(app.calls.apply.length, 1);
  const sent = app.calls.apply[0];
  assert.deepEqual(
    [sent.effect, sent.colour, sent.speed, sent.direction, sent.brightness],
    ['rainbow-wave', '00ff88', 'high', 'left', 'low'],
  );
  const during = pageText(app);
  assert.ok(during !== before || busy(app), 'the page shows that it is applying');
  assert.doesNotMatch(during, /\bAura applied|applied and ready/i, 'not reported as done yet');
  await app.click(app.el('aura-apply'));
  assert.equal(app.calls.apply.length, 1, 'no second apply while one is out');

  finish();
  await settle();
  assert.match(`${pageText(app)} ${toastText(app)}`, /\bapplied\b/i);
  assert.notEqual(pageText(app), during);
  assert.ok(!busy(app), 'progress ended');
  assert.ok(usable(app, 'aura-apply'));
});

const APPLY_FAILURES = {
  'answers with an error': () => Promise.resolve({ ok: false, err: RAW_ERROR }),
  rejects: () => Promise.reject(new Error(RAW_ERROR)),
};

for (const [name, apply] of Object.entries(APPLY_FAILURES)) {
  test(`an apply that ${name} says it failed and can be tried again`, async () => {
    const app = await bootApp({ apply });
    await app.click(modeTile(app, 'breathe'));
    const complaints = () => pageText(app).match(/fail|could ?n[o']t|couldn’t|not applied|did ?n[o']t|was ?n[o']t/gi)?.length ?? 0;
    const before = complaints();
    await app.click(app.el('aura-apply'));
    assert.ok(complaints() > before, 'the page says it failed');
    assert.doesNotMatch(`${pageText(app)} ${toastText(app)}`, LEAK, 'no internal names or paths');
    assert.ok(!busy(app), 'progress ended');
    await app.click(app.el('aura-apply'));
    assert.equal(app.calls.apply.length, 2, 'Apply works again');
  });
}

/* ---------- nothing is lost ---------- */

// Guard: these already hold and must keep holding.
test('guard: profiles, start-up, music mode and Enable Aura still work from the page', async () => {
  const app = await bootApp({ aura: auraState({ setup: { needsSetup: true, statusHint: '' } }) });
  await app.click(app.el('aura-setup'));
  assert.equal(app.calls.setup, 1);

  const ready = await bootApp();
  await ready.click(ready.el('aura-music'));
  await ready.click(ready.el('aura-music'));
  assert.deepEqual(ready.calls.music.map((c) => c.enabled), [true, false]);

  await ready.choose('aura-profile-name', 'Desk');
  await ready.click(ready.el('aura-save-profile'));
  assert.equal(ready.calls.save[0].name, 'Desk');

  const row = () => buttons(ready, ready.el('aura-profile-list'));
  const applyRow = row().find((b) => /^apply$/i.test(clean(textOf(b))));
  assert.ok(applyRow, 'a profile can be applied from the list');
  await ready.click(applyRow);
  assert.equal(ready.calls.apply[0].colour, '2040ff');

  await ready.click(ready.el('aura-startup'));
  assert.deepEqual(ready.calls.startup, [{ name: 'Night', enabled: true }]);

  const remove = row().find((b) => /delete/i.test(b.getAttribute('aria-label') || clean(textOf(b))));
  assert.ok(remove, 'a profile can be deleted from the list');
  await ready.click(remove);
  assert.deepEqual(ready.calls.remove, ['Night']);
});

test('a band chosen by hand is still chosen after Apply', async () => {
  // the backend answers with the effect only, without the music options
  const app = await bootApp({ apply: (s) => Promise.resolve({ ok: true, state: { effect: s.effect, colour: s.colour, brightness: s.brightness } }) });
  await app.choose('light-band', '7');
  await app.choose('aura-colour', '#00ff00');
  await app.click(app.el('aura-apply'));
  assert.equal(app.calls.apply.length, 1);
  assert.equal(app.el('light-band').value, '7');
  assert.equal(JSON.parse(app.win.localStorage.getItem('auraDraft')).music_band, 'custom');
});

/* ---------- the music mode ---------- */

const MUSIC_TILE = { id: 'music', label: 'Music', icon: '*', kind: 'software', supported: true };
const withMusic = () => bootApp({ aura: auraState({ mode_grid: [...auraState().mode_grid, MUSIC_TILE] }) });
const pressedMode = (app) => app.el('aura-mode-grid').querySelectorAll('[aria-pressed="true"]').map((b) => b.dataset.mode);
const musicSent = (app) => app.calls.music.map((c) => c.enabled);

// The engine answers only when the test says so.
function holdMusic(app) {
  const waiting = [];
  app.win.rog.setMusicMode = (p) => {
    app.calls.music.push(plain(p));
    return p.enabled ? new Promise((resolve) => { waiting.push(() => resolve({ ok: true, zones: 1 })); }) : Promise.resolve({ ok: true });
  };
  return async () => { waiting.shift()(); await settle(); };
}

test('passing through Off with the brightness slider keeps Music chosen, and Apply with Off ends it', async () => {
  const app = await withMusic();
  await app.click(modeTile(app, 'music'));
  await app.choose('light-brightness', '0');
  assert.deepEqual(pressedMode(app), ['off']);
  await app.choose('light-brightness', '2');
  assert.deepEqual(pressedMode(app), ['music']);
  await app.click(app.el('aura-apply'));
  assert.deepEqual(musicSent(app), [true, true], 'the music starts again with the new brightness');
  assert.equal(app.calls.apply.length, 0);

  await app.choose('light-brightness', '0');
  await app.click(app.el('aura-apply'));
  assert.deepEqual(musicSent(app), [true, true, false]);
  assert.equal(app.calls.apply[0].brightness, 'off');
  assert.deepEqual(pressedMode(app), ['off']);
});

test('another mode chosen while the music starts wins, also when it is applied at once', async () => {
  const app = await withMusic();
  const answer = holdMusic(app);
  await app.click(modeTile(app, 'music'));
  await app.click(modeTile(app, 'breathe'));
  await app.click(app.el('aura-apply'));
  assert.equal(app.calls.apply.length, 0, 'the end of the music would undo it');
  await answer();
  assert.deepEqual(musicSent(app), [true, false]);
  assert.equal(app.calls.apply[0].effect, 'breathe');
  assert.deepEqual(pressedMode(app), ['breathe']);
});

test('a profile loaded while the music starts wins', async () => {
  const app = await withMusic();
  const answer = holdMusic(app);
  await app.click(modeTile(app, 'music'));
  await app.click(app.el('aura-profile-list').querySelector('[data-act="load"]'));
  await answer();
  assert.deepEqual(musicSent(app), [true, false]);
  assert.deepEqual(pressedMode(app), ['static']);
  assert.equal(app.el('aura-colour').value, '#2040ff');
});

test('clicks on Music and Apply while the music starts send one start, and Music chosen last wins', async () => {
  const app = await withMusic();
  const answer = holdMusic(app);
  await app.click(modeTile(app, 'music'));
  await app.click(modeTile(app, 'music'));
  await app.click(app.el('aura-apply'));
  await app.click(modeTile(app, 'static'));
  await app.click(modeTile(app, 'music'));
  assert.deepEqual(musicSent(app), [true]);
  await answer();
  assert.deepEqual(musicSent(app), [true]);
  assert.equal(app.calls.apply.length, 0);
  assert.deepEqual(pressedMode(app), ['music']);
});

test('a band or a colour moved while the music starts is not lost', async () => {
  const app = await withMusic();
  const answer = holdMusic(app);
  await app.click(modeTile(app, 'music'));
  await app.choose('light-band', '7');
  await answer();
  await answer();
  assert.deepEqual(musicSent(app), [true, true]);
  assert.deepEqual([app.calls.music[1].options.low_hz, app.calls.music[1].options.high_hz], [380, 1013]);
  assert.deepEqual(pressedMode(app), ['music']);
  assert.equal(app.el('aura-apply').getAttribute('aria-disabled'), 'true', 'nothing left to apply');

  await app.click(modeTile(app, 'static'));
  await app.click(modeTile(app, 'music'));
  await app.choose('aura-colour', '#00ff00');
  await answer();
  const sent = app.env.rogCalls.filter(([method]) => method === 'setMusicOptions').pop();
  assert.equal(sent?.[1][0].colour, '00ff00', 'the colour goes to the music that started');
  assert.equal(app.el('aura-apply').getAttribute('aria-disabled'), 'true', 'nothing left to apply');
});

test('the card with the live bars says how to see them', async () => {
  const app = await withMusic();
  assert.match(clean(textOf(cardOf(app, 'light-band'))), /Choose Music and play a song/);
});

/* ---------- demo data for the visual run ---------- */

test('the visual run has a keyboard, a profile and a device to show', async () => {
  const script = path.join(__dirname, '..', '..', 'scripts', 'visual-regression.py');
  const code = 'import json,runpy,sys; m=runpy.run_path(sys.argv[1], run_name="visual"); '
    + 'sys.stdout.write(json.dumps(m["PRELOAD_STUB_JS"]))';
  const run = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-I', '-c', code, script], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const window = { addEventListener() {} };
  vm.runInNewContext(JSON.parse(run.stdout), { window, localStorage: { setItem() {} }, console: {} });
  const res = plain(await window.rog.getAuraState());

  assert.equal(res.aura?.available, true, 'the demo machine has lighting');
  assert.ok(res.aura.profiles?.length, 'with a saved profile');
  assert.ok(res.aura.peripherals?.length, 'and an external device');
  const app = await bootApp({ aura: res.aura });
  assert.ok(usable(app, 'aura-apply'), 'Apply can be used with the demo reply');
  assert.ok(app.el('aura-mode-grid').querySelectorAll('[data-mode]').length, 'the modes are listed');
});
