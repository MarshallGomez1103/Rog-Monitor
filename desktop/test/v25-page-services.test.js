'use strict';
// v25 Startup and services page (read only): what it shows, what it never does, how it lives and dies.
//
// Interface exercised here (desktop/renderer/v25-page-services.js):
//   module.exports and window.RogV25PageServices: { extractServicesModel, createServicesPage }
//   extractServicesModel(reply) -> { ok, system, user, autostart, partial }
//       reply is what rog.listServices() returns, not the telemetry snapshot (it has no services).
//       system / user: the services of each scope; autostart: the autostart entries. Each item
//       keeps at least the keys of the reply. partial: the reply's list, [] when there is none.
//       ok is false, with three empty lists, for anything that is not a usable reply.
//   createServicesPage({ document, window, container, t, graph, shell, snapshot, rog, storage })
//       -> { update(snapshot, opts), refreshLabels(), destroy() }
//   The page is on screen while container.hidden is false, seen at creation or in update().
//   rog.listServices() is the only call. It is made the first time the page is on screen and by
//   Refresh or Try again; never on a tick or a timer, never twice at once, never while hidden.
//       -> { ok: true, partial: [...], services: [{ id, scope, description, active, sub, enabled }],
//            autostart: [{ id, name, enabled, scope }] }  or { ok: false, code, err }
//   Elements:
//       [data-v25-svc-row="<id>"]   one service or autostart entry, with
//           data-v25-svc-kind="service|autostart" and data-v25-svc-scope="system|user".
//           Inside it: [data-v25-svc-name], [data-v25-svc-startup] (enabled / disabled / ...) and,
//           for a service, [data-v25-svc-state] and [data-v25-svc-desc]. A missing value is "—".
//           A row holds no control.
//       [data-v25-svc-label="system|user|autostart"]   the name of each group, on screen
//       [data-v25-svc-view="system|user|autostart"]    only if one group is shown at a time: the
//           buttons that choose it, aria-pressed on each. One may also be that group's label.
//       [data-v25-svc="filter"]    input; "input" events filter every group by service id,
//           description or app name, in any case. Named by aria-label, a label or a placeholder.
//       [data-v25-svc="refresh"]   the manual refresh button; aria-disabled (not disabled, so the
//           keyboard stays on it) while a read is out
//       [data-v25-svc="status"]    "Reading services" on the first read, "Nothing found" for an
//           empty group or a filter with no match; hidden, empty or absent otherwise. A group that
//           could not be read is never "Nothing found".
//       [data-v25-svc="error"]     what failed; hidden, empty or absent otherwise
//       [data-v25-svc="retry"]     "Try again", shown with the error; keyboard focus stays on a
//           visible control of the page while the read it started is out, and after it
//       [data-v25-svc="partial"]   names what could not be read; hidden, empty or absent otherwise
//   Buttons have type="button". There are no others than view, refresh and retry.
//   Classes: the existing v25-* ones, plus the modifiers "on" and "sug".
//   Language changes reach the page through refreshLabels(), so it does not subscribe to
//   i18n.onChange.
//   Left open: tabs or sections, sort order, the words for each systemd state, and what stays on
//   screen while a refresh is out or after it fails.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const ROOT_DIR = path.resolve(__dirname, '..', '..');
const RENDERER_DIR = path.join(ROOT_DIR, 'desktop', 'renderer');
const PAGE_PATH = path.join(RENDERER_DIR, 'v25-page-services.js');
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');

const Shell = require(path.join(RENDERER_DIR, 'v25-shell.js'));

const LANGS = ['en', 'es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
const DASH = '—';
const GROUPS = ['system', 'user', 'autostart'];
const JUNK = /NaN|undefined|null|Infinity|\[object|\{\w+\}/;

/* ---- fake DOM: parses innerHTML, bubbles events, tracks focus ---- */

const VOID_TAGS = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'col']);
const dataName = (k) => `data-${String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;

function decodeEntities(str) {
  return String(str)
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&gt;/g, '>')
    .replace(/&lt;/g, '<')
    .replace(/&amp;/g, '&');
}

function parseAttrs(raw) {
  const attrs = {};
  const re = /([\w:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let m;
  while ((m = re.exec(raw))) attrs[m[1]] = decodeEntities(m[2] ?? m[3] ?? m[4] ?? '');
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

  class Node {
    get nextSibling() { return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this) + 1] || null; }
    get previousSibling() { return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this) - 1] || null; }
    get parentElement() { return this.parentNode; }
    get isConnected() { return html.contains(this); }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  }

  class TextNode extends Node {
    constructor(text) {
      super();
      this.nodeType = 3;
      this.parentNode = null;
      this._text = String(text ?? '');
    }
    get textContent() { return this._text; }
    set textContent(v) { this._text = String(v ?? ''); }
  }

  class Element extends Node {
    constructor(tag, attrs = {}) {
      super();
      this.nodeType = 1;
      this.tagName = String(tag).toUpperCase();
      this.attrs = { ...attrs };
      this.childNodes = [];
      this.parentNode = null;
      this.scrollTop = 0;
      const self = this;
      this.style = {
        setProperty(k, v) { this[k] = String(v); },
        removeProperty(k) { delete this[k]; },
      };
      this.classList = {
        contains: (c) => self._classes().includes(c),
        add: (...cs) => { self.className = [...new Set([...self._classes(), ...cs])].join(' '); },
        remove: (...cs) => { self.className = self._classes().filter((c) => !cs.includes(c)).join(' '); },
        toggle: (c, force) => {
          const on = force === undefined ? !self._classes().includes(c) : Boolean(force);
          if (on) self.classList.add(c); else self.classList.remove(c);
          return on;
        },
      };
      this.dataset = new Proxy({}, {
        get: (_, k) => self.attrs[dataName(k)],
        set: (_, k, v) => { self.attrs[dataName(k)] = String(v); return true; },
        deleteProperty: (_, k) => { delete self.attrs[dataName(k)]; return true; },
      });
    }

    get ownerDocument() { return doc; }
    get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
    get firstChild() { return this.childNodes[0] || null; }
    get lastChild() { return this.childNodes[this.childNodes.length - 1] || null; }
    get firstElementChild() { return this.children[0] || null; }
    get lastElementChild() { return this.children[this.children.length - 1] || null; }
    get nextElementSibling() { return this.parentNode?.children[this.parentNode.children.indexOf(this) + 1] || null; }
    get className() { return this.attrs.class || ''; }
    set className(v) { if (v) this.attrs.class = String(v); else delete this.attrs.class; }
    get id() { return this.attrs.id || ''; }
    set id(v) { this.attrs.id = String(v); }
    get type() { return this.attrs.type || ''; }
    set type(v) { this.attrs.type = String(v); }
    get title() { return this.attrs.title || ''; }
    set title(v) { this.attrs.title = String(v); }
    get placeholder() { return this.attrs.placeholder || ''; }
    set placeholder(v) { this.attrs.placeholder = String(v); }
    get value() { return this._value ?? this.attrs.value ?? ''; }
    set value(v) { this._value = String(v ?? ''); }
    get hidden() { return this.hasAttribute('hidden'); }
    set hidden(v) { if (v) this.attrs.hidden = ''; else delete this.attrs.hidden; }
    get disabled() { return this.hasAttribute('disabled'); }
    set disabled(v) { if (v) this.attrs.disabled = ''; else delete this.attrs.disabled; }
    get tabIndex() { return this.hasAttribute('tabindex') ? Number(this.attrs.tabindex) : (/^(BUTTON|INPUT|A|SELECT)$/.test(this.tagName) ? 0 : -1); }
    set tabIndex(v) { this.attrs.tabindex = String(v); }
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
    focus() { active = this; }
    blur() { if (active === this) active = null; }
    scrollIntoView() {}
    getBoundingClientRect() { return { left: 0, top: 0, right: 800, bottom: 200, width: 800, height: 200 }; }
    click() { if (!this.disabled) fire(this, 'click'); }

    insertBefore(node, ref) {
      if (node.tagName === '#FRAGMENT') {
        for (const child of [...node.childNodes]) this.insertBefore(child, ref);
        return node;
      }
      node.remove();
      node.parentNode = this;
      const at = ref ? this.childNodes.indexOf(ref) : -1;
      this.childNodes.splice(at < 0 ? this.childNodes.length : at, 0, node);
      return node;
    }
    appendChild(node) { return this.insertBefore(node, null); }
    append(...nodes) { for (const n of nodes) this.appendChild(typeof n === 'object' ? n : new TextNode(n)); }
    prepend(...nodes) { for (const n of nodes.reverse()) this.insertBefore(typeof n === 'object' ? n : new TextNode(n), this.firstChild); }
    removeChild(node) {
      if (active && node.nodeType === 1 && node.contains(active)) active = null;
      this.childNodes = this.childNodes.filter((n) => n !== node);
      node.parentNode = null;
      return node;
    }
    replaceChild(next, old) { this.insertBefore(next, old); this.removeChild(old); return old; }
    replaceWith(node) { this.parentNode?.replaceChild(node, this); }
    replaceChildren(...nodes) {
      for (const n of this.childNodes) {
        if (active && n.nodeType === 1 && n.contains(active)) active = null;
        n.parentNode = null;
      }
      this.childNodes = [];
      this._html = '';
      this.append(...nodes);
    }
    insertAdjacentHTML(where, markup) {
      const tmp = new Element('div');
      tmp.innerHTML = markup;
      for (const n of [...tmp.childNodes]) {
        if (where === 'beforeend') this.appendChild(n);
        else if (where === 'beforebegin') this.parentNode.insertBefore(n, this);
        else if (where === 'afterend') this.parentNode.insertBefore(n, this.nextSibling);
        else this.insertBefore(n, this.firstChild);
      }
    }
    contains(node) {
      for (let n = node; n; n = n.parentNode) if (n === this) return true;
      return false;
    }

    get textContent() { return this.childNodes.map((n) => n.textContent).join(''); }
    set textContent(v) {
      this.replaceChildren();
      const s = String(v ?? '');
      if (s) this.appendChild(new TextNode(s));
    }

    get innerHTML() { return this._html || ''; }
    set innerHTML(markup) {
      this.replaceChildren();
      this._html = String(markup || '');
      const stack = [this];
      const tokenRe = /<(\/)?([a-zA-Z][\w-]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|([^<]+)/g;
      let m;
      while ((m = tokenRe.exec(this._html))) {
        const top = stack[stack.length - 1];
        if (m[4] !== undefined) {
          top.appendChild(new TextNode(decodeEntities(m[4])));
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
      let rest = part.replace(attrRe, '');
      for (const id of rest.matchAll(/#([\w-]+)/g)) if (this.id !== id[1]) return false;
      for (const cm of rest.matchAll(/\.([\w-]+)/g)) if (!this.classList.contains(cm[1])) return false;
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
  const container = body.appendChild(new Element('section', { id: 'page-svc' }));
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

  // Dispatch with bubbling up to the document.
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
      for (const l of listeners.filter((x) => x.target === node && x.type === type)) {
        if (typeof l.fn === 'function') l.fn.call(node, event); else l.fn.handleEvent(event);
      }
      if (typeof node[`on${type}`] === 'function') node[`on${type}`](event);
      if (stopped) break;
    }
    return event;
  }

  return { doc, container, listeners, listen, unlisten, fire };
}

/* ---- browser-like environment with a fake clock ---- */

const flush = async () => { for (let i = 0; i < 3; i += 1) await new Promise((r) => { setImmediate(r); }); };

function createEnv(lang = 'en') {
  const dom = createFakeDom();
  const { doc } = dom;
  const clock = { now: 1000000 };
  const timers = new Map();
  let nextTimer = 0;
  const addTimer = (every) => (fn, ms = 0, ...args) => {
    nextTimer += 1;
    const wait = Math.max(Number(ms) || 0, 1);
    timers.set(nextTimer, { at: clock.now + wait, every: every ? wait : 0, fn: () => fn(...args) });
    return nextTimer;
  };
  const dropTimer = (id) => { timers.delete(id); };
  const win = {
    console,
    document: doc,
    localStorage: { getItem: (k) => (k === 'lang' ? lang : null), setItem() {}, removeItem() {} },
    navigator: { language: 'en' },
    queueMicrotask,
    setTimeout: addTimer(false),
    setInterval: addTimer(true),
    requestAnimationFrame: (fn) => addTimer(false)(fn, 16),
    clearTimeout: dropTimer,
    clearInterval: dropTimer,
    cancelAnimationFrame: dropTimer,
  };
  win.addEventListener = (type, fn) => dom.listen(win, type, fn);
  win.removeEventListener = (type, fn) => dom.unlisten(win, type, fn);
  win.window = win;
  vm.createContext(win);
  const load = (file) => vm.runInContext(fs.readFileSync(file, 'utf8'), win, { filename: pathToFileURL(file).href });
  for (const name of ['i18n.js', 'v25-i18n.js', 'ui-utils.js', 'v25-graph.js']) load(path.join(RENDERER_DIR, name));
  // i18n.onChange has no unsubscribe: any subscription outlives the page
  const onChange = win.i18n.onChange;
  win.i18n.onChange = (fn) => { dom.listen(win.i18n, 'onChange', fn); onChange(fn); };

  // lets time pass, firing what is due
  function advance(ms) {
    const until = clock.now + ms;
    for (let guard = 0; guard < 2000; guard += 1) {
      const next = [...timers.entries()].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      const [id, timer] = next;
      clock.now = timer.at;
      if (timer.every) timer.at += timer.every; else timers.delete(id);
      timer.fn();
    }
    clock.now = until;
  }
  return { ...dom, win, load, timers, advance };
}

function loadPageModule(env) {
  assert.ok(fs.existsSync(PAGE_PATH), 'desktop/renderer/v25-page-services.js must exist');
  env.load(PAGE_PATH);
  assert.ok(env.win.RogV25PageServices, 'window.RogV25PageServices');
  return env.win.RogV25PageServices;
}

/* ---- fake replies (the shape of listServices) ---- */

const svc = (id, scope, over = {}) => ({
  id, scope, description: `About ${id}`, active: 'active', sub: 'running', enabled: 'enabled', ...over,
});
const app = (id, name, over = {}) => ({ id, name, enabled: true, scope: 'user', ...over });

const reply = (over = {}) => ({
  ok: true,
  partial: [],
  services: [
    svc('sshd.service', 'system', { description: 'OpenSSH server' }),
    svc('cups.service', 'system', { description: 'Printing', active: 'inactive', sub: 'dead', enabled: 'disabled' }),
    svc('broken.service', 'system', { description: 'Broken thing', active: 'failed', sub: 'failed' }),
    svc('dbus.service', 'system', { description: 'System message bus', enabled: 'static' }),
    svc('dbus.service', 'user', { description: 'Session message bus', enabled: 'static' }),
    svc('pipewire.service', 'user', { description: 'Multimedia daemon' }),
  ],
  autostart: [
    app('org.example.Chat.desktop', 'Chat Client'),
    app('steam.desktop', 'Steam', { enabled: false }),
    app('printer applet.desktop', 'Printer Applet', { scope: 'system' }),
  ],
  ...over,
});

const EMPTY = { ok: true, partial: [], services: [], autostart: [] };
const RAW = 'Traceback: /usr/lib/test/services.py line 3 E_BOOM';
const FAILURES = {
  'a rejected call': () => Promise.reject(new Error(RAW)),
  'a failed reply': () => Promise.resolve({ ok: false, code: 'services_unavailable', err: RAW }),
  'no reply': () => Promise.resolve(null),
  'a reply without the lists': () => Promise.resolve({ ok: true }),
};

// reads that are answered by hand
function later() {
  const pending = [];
  const call = () => new Promise((resolve, reject) => { pending.push({ resolve, reject }); });
  return { call, pending };
}

// Mounts the page; `await mount()` also lets the fake call answer.
async function mount({ answer = () => Promise.resolve(reply()), lang = 'en', hidden = false, rog, snapshot } = {}) {
  const env = createEnv(lang);
  const api = loadPageModule(env);
  const baseline = { listeners: env.listeners.length, timers: env.timers.size };
  const calls = [];
  const state = { answer };
  const fake = new Proxy({}, {
    get: (_, name) => (typeof name !== 'string' || name === 'then' ? undefined : (...args) => {
      calls.push(name);
      return name === 'listServices' ? state.answer(...args) : Promise.resolve(null);
    }),
  });
  env.win.rog = rog || fake;
  env.container.hidden = hidden;
  const page = api.createServicesPage({
    document: env.doc,
    window: env.win,
    container: env.container,
    t: env.win.t,
    graph: env.win.RogV25Graph,
    shell: Shell,
    snapshot,
    rog: rog || fake,
    storage: env.win.localStorage,
  });
  await flush();

  const all = (selector) => env.container.querySelectorAll(selector);
  const visible = (el) => {
    for (let n = el; n && n !== env.container; n = n.parentNode) {
      if (n.hidden || n.classList.contains('hidden') || n.style.display === 'none') return false;
    }
    return true;
  };
  const el = (name) => all(`[data-v25-svc="${name}"]`).find(visible) || null;
  const textOf = (name) => all(`[data-v25-svc="${name}"]`).filter(visible)
    .map((n) => n.textContent.trim()).join(' ').trim();
  const control = (name) => {
    const found = el(name);
    assert.ok(found, `data-v25-svc="${name}" on screen`);
    return found;
  };
  // switches to the group when the page shows one at a time
  const show = (group) => {
    const button = all(`[data-v25-svc-view="${group}"]`)[0];
    if (button && button.getAttribute('aria-pressed') !== 'true') button.click();
  };
  const rows = (group) => {
    show(group);
    return all('[data-v25-svc-row]').filter((r) => visible(r) && (group === 'autostart'
      ? r.getAttribute('data-v25-svc-kind') === 'autostart'
      : r.getAttribute('data-v25-svc-kind') === 'service' && r.getAttribute('data-v25-svc-scope') === group));
  };
  const ids = (group) => rows(group).map((r) => r.getAttribute('data-v25-svc-row')).sort();
  // compared by attribute: ids hold spaces, quotes and backslashes
  const row = (group, id) => {
    const found = rows(group).filter((r) => r.getAttribute('data-v25-svc-row') === id);
    assert.equal(found.length, 1, `exactly one ${group} row for "${id}"`);
    return found[0];
  };
  const cell = (rowEl, part) => {
    const found = rowEl.querySelector(`[data-v25-svc-${part}]`);
    assert.ok(found, `data-v25-svc-${part} in row "${rowEl.getAttribute('data-v25-svc-row')}"`);
    return found.textContent.trim();
  };
  const type = (value) => {
    const input = control('filter');
    input.value = value;
    env.fire(input, 'input');
  };
  const nameOf = (node) => {
    const label = node.id ? all('label').find((l) => l.getAttribute('for') === node.id) : null;
    return (node.getAttribute('aria-label') || node.closest('label')?.textContent || label?.textContent
      || node.getAttribute('placeholder') || node.textContent || '').trim();
  };
  const groupLabel = (group) => {
    show(group);
    const found = all(`[data-v25-svc-label="${group}"]`).find(visible);
    assert.ok(found, `data-v25-svc-label="${group}" on screen`);
    return found.textContent.trim();
  };
  const title = () => {
    const h1 = env.container.querySelector('h1');
    assert.ok(h1, 'the page has a heading');
    return h1.textContent.trim();
  };
  // the page's own words, without what the system reported
  const ownTexts = () => {
    const out = [];
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 3) { if (child.textContent.trim()) out.push(child.textContent.trim()); }
        else if (!child.hasAttribute('data-v25-svc-row')) walk(child);
      }
    };
    walk(env.container);
    return out;
  };
  const count = () => calls.filter((c) => c === 'listServices').length;
  const word = (key, l = lang) => env.win.i18n.dump()[key][l];
  return {
    ...env, page, state, calls, count, baseline, all, visible, el, textOf, control, show, rows, ids, row, cell, type,
    nameOf, groupLabel, title, ownTexts, word,
  };
}

/* ---- module and model ---- */

test('services module is exported for Node and for the browser', () => {
  assert.ok(fs.existsSync(PAGE_PATH), 'desktop/renderer/v25-page-services.js must exist');
  const node = require(PAGE_PATH);
  const browser = loadPageModule(createEnv());
  for (const api of [node, browser]) {
    assert.equal(typeof api.extractServicesModel, 'function');
    assert.equal(typeof api.createServicesPage, 'function');
  }
});

test('services model splits services by scope, keeps autostart and what could not be read', () => {
  assert.ok(fs.existsSync(PAGE_PATH), 'desktop/renderer/v25-page-services.js must exist');
  const { extractServicesModel } = require(PAGE_PATH);
  const idsOf = (list) => Array.from(list, (s) => s.id).sort();

  const m = extractServicesModel(reply({ partial: ['user'] }));
  assert.equal(m.ok, true);
  assert.deepEqual(idsOf(m.system), ['broken.service', 'cups.service', 'dbus.service', 'sshd.service']);
  assert.deepEqual(idsOf(m.user), ['dbus.service', 'pipewire.service']);
  assert.deepEqual(idsOf(m.autostart), ['org.example.Chat.desktop', 'printer applet.desktop', 'steam.desktop']);
  assert.deepEqual(Array.from(m.partial), ['user']);
  const cups = m.system.find((s) => s.id === 'cups.service');
  assert.equal(cups.enabled, 'disabled');
  assert.equal(cups.active, 'inactive');
  assert.equal(m.autostart.find((a) => a.id === 'steam.desktop').enabled, false);

  const empty = extractServicesModel(EMPTY);
  assert.equal(empty.ok, true, 'nothing installed is not a failure');
  assert.deepEqual(Array.from(empty.partial), []);

  for (const nothing of [null, undefined, {}, { ok: true }, { ok: false, code: 'services_unavailable', err: RAW }]) {
    const e = extractServicesModel(nothing);
    assert.equal(e.ok, false, JSON.stringify(nothing));
    for (const key of [...GROUPS, 'partial']) assert.equal(e[key].length, 0, `${key} of ${JSON.stringify(nothing)}`);
  }
});

/* ---- what the page shows ---- */

test('services are listed by scope with name, state, startup and description', async () => {
  const p = await mount();
  assert.equal(p.title(), p.word('v25.page.svc'));
  assert.deepEqual(p.ids('system'), ['broken.service', 'cups.service', 'dbus.service', 'sshd.service']);
  assert.deepEqual(p.ids('user'), ['dbus.service', 'pipewire.service']);

  const sshd = p.row('system', 'sshd.service');
  assert.match(p.cell(sshd, 'name'), /sshd/);
  assert.equal(p.cell(sshd, 'desc'), 'OpenSSH server');
  assert.notEqual(p.cell(sshd, 'state'), DASH);
  assert.notEqual(p.cell(sshd, 'startup'), DASH);

  // the same unit name in both scopes stays two services
  assert.equal(p.cell(p.row('system', 'dbus.service'), 'desc'), 'System message bus');
  assert.equal(p.cell(p.row('user', 'dbus.service'), 'desc'), 'Session message bus');

  assert.equal(new Set(GROUPS.map((g) => p.groupLabel(g))).size, 3, 'the three groups have their own names');
  assert.equal(p.textOf('error'), '');
  assert.equal(p.textOf('partial'), '');
});

test('running, stopped and failed, enabled and disabled are told apart in words', async () => {
  const seen = {};
  for (const lang of ['en', 'es']) {
    const p = await mount({ lang });
    const of = (id) => p.row('system', id);
    seen[lang] = {
      running: p.cell(of('sshd.service'), 'state'),
      stopped: p.cell(of('cups.service'), 'state'),
      failed: p.cell(of('broken.service'), 'state'),
      enabled: p.cell(of('sshd.service'), 'startup'),
      disabled: p.cell(of('cups.service'), 'startup'),
    };
    const { running, stopped, failed, enabled, disabled } = seen[lang];
    assert.equal(new Set([running, stopped, failed]).size, 3, `three different states in ${lang}`);
    assert.notEqual(enabled, disabled, `enabled and disabled differ in ${lang}`);
    for (const value of Object.values(seen[lang])) {
      assert.ok(value && value !== DASH, `"${value}" in ${lang}`);
      assert.doesNotMatch(value, JUNK);
    }
  }
  for (const name of Object.keys(seen.en)) assert.notEqual(seen.es[name], seen.en[name], `${name} is translated`);
});

test('a service that is active but has exited is not called running', async () => {
  const services = [svc('setup.service', 'system', { active: 'active', sub: 'exited' })];
  const p = await mount({ answer: () => Promise.resolve(reply({ services })) });
  const state = p.cell(p.row('system', 'setup.service'), 'state');
  assert.ok(state && state !== DASH);
  assert.doesNotMatch(state, /running/i);
});

test('autostart apps are listed with their name and whether they start', async () => {
  const p = await mount();
  assert.deepEqual(p.ids('autostart'), ['org.example.Chat.desktop', 'printer applet.desktop', 'steam.desktop']);
  const chat = p.row('autostart', 'org.example.Chat.desktop');
  const steam = p.row('autostart', 'steam.desktop');
  assert.equal(p.cell(chat, 'name'), 'Chat Client');
  assert.equal(p.cell(steam, 'name'), 'Steam');
  assert.notEqual(p.cell(chat, 'startup'), p.cell(steam, 'startup'), 'a disabled app says so');
  for (const r of [chat, steam]) {
    assert.notEqual(p.cell(r, 'startup'), DASH);
    // the reply does not say whether an app is running, so the page does not either
    const state = r.querySelector('[data-v25-svc-state]');
    if (state) assert.equal(state.textContent.trim(), DASH);
  }
  assert.equal(p.row('autostart', 'printer applet.desktop').getAttribute('data-v25-svc-scope'), 'system');
});

test('missing values show a dash, and other systemd words never show junk', async () => {
  const services = [
    svc('bare.service', 'system', { description: '', active: null, sub: null, enabled: null }),
    svc('thin.service', 'system', { description: undefined, active: undefined, sub: undefined, enabled: undefined }),
    svc('gen.service', 'system', { active: 'activating', sub: 'start', enabled: 'generated' }),
    svc('mask.service', 'system', { active: 'reloading', sub: 'reload', enabled: 'masked' }),
  ];
  const p = await mount({ answer: () => Promise.resolve(reply({ services, autostart: [app('noname.desktop', '')] })) });
  for (const id of ['bare.service', 'thin.service']) {
    const r = p.row('system', id);
    for (const part of ['state', 'startup', 'desc']) assert.equal(p.cell(r, part), DASH, `${part} of ${id}`);
  }
  for (const id of ['gen.service', 'mask.service']) {
    const r = p.row('system', id);
    for (const part of ['state', 'startup']) {
      assert.ok(p.cell(r, part), `${part} of ${id}`);
      assert.doesNotMatch(p.cell(r, part), JUNK);
    }
  }
  assert.ok(p.cell(p.row('autostart', 'noname.desktop'), 'name'), 'an app with no name is still listed');
  for (const group of GROUPS) {
    p.show(group);
    assert.doesNotMatch(p.container.textContent, JUNK);
  }
});

test('what the system reports is shown as text, never as markup', async () => {
  const evil = '<img src=x onerror=alert(1)>';
  const odd = 'app-discover\\x2dnotifier@autostart.service';
  const quoted = 'a "b" <c> & \'d\'.desktop';
  const p = await mount({
    answer: () => Promise.resolve(reply({
      services: [svc(odd, 'user', { description: evil })],
      autostart: [app(quoted, evil)],
    })),
  });
  assert.equal(p.cell(p.row('user', odd), 'desc'), evil);
  assert.ok(p.cell(p.row('user', odd), 'name').includes('discover\\x2dnotifier'));
  assert.equal(p.cell(p.row('autostart', quoted), 'name'), evil);
  for (const group of GROUPS) {
    p.show(group);
    assert.equal(p.all('img').length, 0);
  }
});

/* ---- states ---- */

test('loading: says it is reading, with no rows, no "Nothing found" and no error', async () => {
  const slow = later();
  const p = await mount({ answer: slow.call });
  assert.equal(p.count(), 1);
  assert.match(p.textOf('status'), /^Reading services/);
  assert.doesNotMatch(p.textOf('status'), /nothing found/i);
  assert.equal(p.all('[data-v25-svc-row]').length, 0);
  assert.equal(p.textOf('error'), '');
  assert.equal(p.textOf('partial'), '');
  assert.equal(p.el('retry'), null);

  slow.pending[0].resolve(reply());
  await flush();
  assert.equal(p.textOf('status'), '', 'the reading text goes away');
  assert.equal(p.ids('system').length, 4);
});

test('empty: every group says "Nothing found", with no error', async () => {
  const p = await mount({ answer: () => Promise.resolve(EMPTY) });
  for (const group of GROUPS) {
    assert.equal(p.rows(group).length, 0);
    assert.match(p.textOf('status'), /Nothing found/, group);
  }
  assert.equal(p.textOf('error'), '');
  assert.equal(p.textOf('partial'), '');
  assert.equal(p.el('retry'), null);
});

test('one empty group says "Nothing found" and the others keep their rows', async () => {
  const p = await mount({ answer: () => Promise.resolve(reply({ autostart: [] })) });
  assert.equal(p.rows('autostart').length, 0);
  assert.match(p.textOf('status'), /Nothing found/);
  assert.equal(p.ids('system').length, 4);
  assert.equal(p.ids('user').length, 2);
});

const without = (source) => {
  const full = reply({ partial: [source] });
  if (source === 'autostart') return { ...full, autostart: [] };
  return { ...full, services: full.services.filter((s) => s.scope !== source) };
};

test('partial: names what could not be read, keeps the rest and does not call it empty', async () => {
  const names = { system: /system/i, user: /user/i, autostart: /start/i };
  const notices = [];
  for (const source of GROUPS) {
    const p = await mount({ answer: () => Promise.resolve(without(source)) });
    notices.push(p.textOf('partial'));
    for (const group of GROUPS) {
      const shown = p.rows(group).length;
      if (group === source) assert.equal(shown, 0);
      else assert.ok(shown > 0, `${group} is still listed when ${source} cannot be read`);
      assert.match(p.textOf('partial'), names[source], `${source} is named, on every group`);
      assert.doesNotMatch(p.textOf('status'), /nothing found/i, `${source} is unreadable, not empty`);
    }
    assert.equal(p.textOf('error'), '', 'a partial read is not a failed one');
  }
  assert.equal(new Set(notices).size, 3, 'each notice says which source');

  const both = await mount({ answer: () => Promise.resolve(reply({ partial: ['system', 'user'], services: [] })) });
  assert.match(both.textOf('partial'), /system/i);
  assert.match(both.textOf('partial'), /user/i);
});

test('failed read: says what failed with Try again, no internal detail, and recovers', async () => {
  for (const [name, fail] of Object.entries(FAILURES)) {
    const p = await mount({ answer: fail });
    assert.match(p.textOf('error'), /service|startup/i, `${name}: says what failed`);
    assert.doesNotMatch(p.container.textContent, /Traceback|E_BOOM|services\.py|services_unavailable|\/usr\//,
      `${name}: no internal detail`);
    assert.doesNotMatch(p.textOf('status'), /nothing found|reading services/i, `${name}: a failure is not empty`);
    const button = p.control('retry');
    assert.equal(button.tagName, 'BUTTON');
    assert.match(button.textContent, /Try again/);

    p.page.update({});
    await flush();
    assert.ok(p.textOf('error'), `${name}: a tick does not hide the failure`);
    assert.equal(p.count(), 1, `${name}: a tick does not retry`);

    p.state.answer = () => Promise.resolve(reply());
    button.focus();
    button.click();
    await flush();
    assert.equal(p.count(), 2, `${name}: Try again reads again`);
    assert.equal(p.textOf('error'), '', `${name}: the failure goes away`);
    assert.equal(p.el('retry'), null);
    assert.equal(p.ids('system').length, 4);
    const focus = p.doc.activeElement;
    assert.ok(focus !== p.doc.body && p.container.contains(focus) && p.visible(focus),
      `${name}: keyboard focus is not lost`);
  }
});

test('Try again keeps the keyboard on a visible control while it reads', async () => {
  const p = await mount({ answer: FAILURES['a failed reply'] });
  const slow = later();
  p.state.answer = slow.call;
  const held = (when) => {
    const focus = p.doc.activeElement;
    assert.ok(focus !== p.doc.body && p.container.contains(focus) && p.visible(focus), `focus is lost ${when}`);
  };
  const button = p.control('retry');
  button.focus();
  button.click();
  button.click();
  await flush();
  assert.equal(p.count(), 2, 'no second read while one is out');
  held('while reading');
  slow.pending[0].resolve(reply());
  await flush();
  held('after the read');
});

test('a bridge without the call does not break the page', async () => {
  const p = await mount({ rog: {} });
  assert.ok(p.textOf('error'));
  assert.ok(p.control('retry'));
});

/* ---- filter ---- */

test('filter: by id, description or app name, in any case, in every group, without a new read', async () => {
  const p = await mount();
  const input = p.control('filter');
  assert.equal(input.tagName, 'INPUT');
  assert.ok(p.nameOf(input).length > 0, 'the filter has a name');

  p.type('SSH');
  assert.deepEqual(p.ids('system'), ['sshd.service']);
  p.type('printing');
  assert.deepEqual(p.ids('system'), ['cups.service'], 'description');
  p.type('cups.serv');
  assert.deepEqual(p.ids('system'), ['cups.service'], 'id');

  p.type('dbus');
  assert.deepEqual(p.ids('system'), ['dbus.service']);
  assert.deepEqual(p.ids('user'), ['dbus.service']);
  p.type('chat client');
  assert.deepEqual(p.ids('autostart'), ['org.example.Chat.desktop'], 'app name');

  p.type('zzz-nothing');
  for (const group of GROUPS) {
    assert.equal(p.rows(group).length, 0);
    assert.match(p.textOf('status'), /Nothing found/, group);
  }
  p.type('');
  assert.equal(p.ids('system').length, 4);
  assert.equal(p.ids('user').length, 2);
  assert.equal(p.ids('autostart').length, 3);
  assert.equal(p.textOf('status'), '');
  assert.equal(p.count(), 1);
});

/* ---- manual refresh, ticks and hidden page ---- */

test('refresh reads once per press, shows the new data and keeps the filter', async () => {
  const p = await mount();
  p.type('service');
  const input = p.control('filter');
  const button = p.control('refresh');
  assert.equal(button.tagName, 'BUTTON');
  assert.ok(p.nameOf(button).length > 0, 'refresh has a name');
  p.show('user');

  const slow = later();
  p.state.answer = slow.call;
  button.focus();
  button.click();
  await flush();
  assert.equal(p.count(), 2);
  assert.equal(button.getAttribute('aria-disabled'), 'true', 'busy while reading');
  assert.equal(button.hasAttribute('disabled'), false, 'keyboard focus can stay on it');
  button.click();
  button.click();
  p.page.update({});
  await flush();
  assert.equal(p.count(), 2, 'no second read while one is out');

  slow.pending[0].resolve(reply({ services: [svc('new.service', 'user'), svc('pipewire.service', 'user')] }));
  await flush();
  assert.deepEqual(p.ids('user'), ['new.service', 'pipewire.service']);
  assert.notEqual(p.control('refresh').getAttribute('aria-disabled'), 'true');
  assert.equal(p.control('refresh'), button);
  assert.equal(p.doc.activeElement, button, 'focus stays on Refresh');
  assert.equal(p.control('filter'), input);
  assert.equal(input.value, 'service');
  assert.deepEqual(p.ids('system'), []);
});

test('a failed refresh says so and Try again recovers', async () => {
  const p = await mount();
  p.state.answer = FAILURES['a failed reply'];
  p.control('refresh').click();
  await flush();
  assert.match(p.textOf('error'), /service|startup/i);
  assert.doesNotMatch(p.container.textContent, /Traceback|E_BOOM/);
  p.state.answer = () => Promise.resolve(reply());
  p.control('retry').click();
  await flush();
  assert.equal(p.textOf('error'), '');
  assert.equal(p.ids('system').length, 4);
});

test('ticks and time never read again', async () => {
  const p = await mount({ snapshot: {} });
  for (let i = 0; i < 30; i += 1) p.page.update({ procs: [] });
  p.page.refreshLabels();
  p.advance(600000);
  await flush();
  assert.equal(p.count(), 1);
});

test('a page that is not on screen starts no calls, and reads once when it is shown', async () => {
  const p = await mount({ hidden: true });
  for (let i = 0; i < 3; i += 1) p.page.update({});
  p.page.refreshLabels();
  p.advance(600000);
  await flush();
  assert.deepEqual(p.calls, [], 'hidden: nothing is asked for');

  p.container.hidden = false;
  p.page.update({});
  p.page.update({});
  await flush();
  assert.equal(p.count(), 1);
  assert.equal(p.ids('system').length, 4);
});

test('update keeps the rows, the filter and the chosen group in place', async () => {
  const p = await mount();
  p.type('dbus');
  const input = p.control('filter');
  input.focus();
  const before = p.rows('user');
  assert.equal(before.length, 1);
  p.page.update({ procs: [] });
  p.page.update(undefined);
  await flush();
  const after = p.all('[data-v25-svc-row]').filter(p.visible);
  for (const node of before) assert.ok(after.includes(node), 'the row is the same element, still on screen');
  assert.equal(p.control('filter'), input);
  assert.equal(input.value, 'dbus');
  assert.equal(p.doc.activeElement, input);
});

/* ---- read only ---- */

test('no control changes a service: only view, filter, refresh and retry exist', async () => {
  const states = {
    data: () => Promise.resolve(reply()),
    partial: () => Promise.resolve(without('user')),
    empty: () => Promise.resolve(EMPTY),
    error: FAILURES['a failed reply'],
  };
  for (const [name, answer] of Object.entries(states)) {
    const p = await mount({ answer });
    for (const group of GROUPS) {
      for (const r of p.rows(group)) {
        assert.equal(r.querySelectorAll('button, input, select, textarea, a, label').length, 0,
          `${name}: no control in a row`);
        for (const node of [r, ...r.querySelectorAll('[role]')]) {
          assert.doesNotMatch(node.getAttribute('role') || '', /button|switch|checkbox|menuitem|radio/,
            `${name}: no control role`);
        }
        r.click();
      }
      for (const input of p.all('input, select, textarea')) {
        assert.equal(input.getAttribute('data-v25-svc'), 'filter', `${name}: the filter is the only field`);
      }
      assert.equal(p.all('a').length, 0, `${name}: no links`);
      for (const button of p.all('button')) {
        const allowed = button.hasAttribute('data-v25-svc-view')
          || ['refresh', 'retry'].includes(button.getAttribute('data-v25-svc'));
        assert.ok(allowed, `${name}: unexpected button "${p.nameOf(button)}"`);
        assert.equal(button.getAttribute('type'), 'button', `${name}: plain button`);
        button.click();
        await flush();
      }
    }
    for (const call of p.calls) assert.equal(call, 'listServices', `${name}: unexpected call ${call}`);
  }
});

/* ---- languages and copy ---- */

test('every text the page registers exists in the 8 languages', async () => {
  const before = new Set(Object.keys(createEnv().win.i18n.dump()));
  const p = await mount({ answer: () => Promise.resolve(without('user')) });
  const dict = p.win.i18n.dump();
  const added = Object.keys(dict).filter((k) => !before.has(k));
  assert.ok(added.length > 0, 'the module registers its own texts');
  const vars = (s) => (s.match(/\{\w+\}/g) || []).sort().join(',');
  for (const key of added) {
    for (const lang of LANGS) {
      assert.ok(typeof dict[key][lang] === 'string' && dict[key][lang].trim(), `${key} in ${lang}`);
      assert.equal(vars(dict[key][lang]), vars(dict[key].en), `${key} placeholders in ${lang}`);
    }
  }
});

test('title, states, notices and controls are translated in the 8 languages', async () => {
  const seen = {};
  for (const lang of LANGS) {
    const loading = await mount({ lang, answer: later().call });
    const empty = await mount({ lang, answer: () => Promise.resolve(EMPTY) });
    const part = await mount({ lang, answer: () => Promise.resolve(without('user')) });
    const bad = await mount({ lang, answer: FAILURES['a failed reply'] });
    seen[lang] = {
      title: loading.title(),
      groups: GROUPS.map((g) => empty.groupLabel(g)).join(' | '),
      reading: loading.textOf('status'),
      nothing: empty.textOf('status'),
      partial: part.textOf('partial'),
      error: bad.textOf('error'),
      retry: bad.control('retry').textContent.trim(),
      refresh: empty.nameOf(empty.control('refresh')),
      filter: empty.nameOf(empty.control('filter')),
    };
    for (const [name, value] of Object.entries(seen[lang])) assert.ok(value, `${name} in ${lang}`);
    for (const p of [loading, empty, part, bad]) {
      for (const group of GROUPS) {
        p.show(group);
        for (const text of p.ownTexts()) {
          assert.doesNotMatch(text, JUNK, `junk in ${lang}`);
          assert.doesNotMatch(text, /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/, `raw key on screen in ${lang}`);
        }
      }
    }
  }
  for (const lang of LANGS.slice(1)) {
    for (const name of Object.keys(seen.en)) {
      assert.notEqual(seen[lang][name], seen.en[name], `${name} is not left in English for ${lang}`);
    }
  }
});

test('refreshLabels switches language in place, without reading again', async () => {
  for (const answer of [() => Promise.resolve(without('user')), FAILURES['a failed reply']]) {
    const p = await mount({ answer });
    const nodes = p.all('[data-v25-svc-row]');
    for (const lang of ['es', 'ja']) {
      p.win.i18n.set(lang);
      p.page.refreshLabels();
      await flush();
      const fresh = await mount({ lang, answer });
      assert.equal(p.container.textContent, fresh.container.textContent, lang);
      assert.equal(p.nameOf(p.control('filter')), fresh.nameOf(fresh.control('filter')), lang);
      assert.equal(p.nameOf(p.control('refresh')), fresh.nameOf(fresh.control('refresh')), lang);
    }
    const after = p.all('[data-v25-svc-row]');
    assert.equal(after.length, nodes.length);
    for (const node of nodes) assert.ok(after.includes(node), 'the row is kept');
    assert.equal(p.count(), 1);
  }
});

test('page follows the existing look: known v25 classes, no pills, no version', async () => {
  const known = read(RENDERER_DIR, 'styles', 'adw.css') + read(RENDERER_DIR, 'v25-graph.js');
  const version = read(ROOT_DIR, 'VERSION').trim();
  for (const answer of [() => Promise.resolve(without('user')), FAILURES['a failed reply']]) {
    const p = await mount({ answer });
    for (const group of GROUPS) {
      p.show(group);
      const classed = p.all('[class]');
      assert.ok(classed.length > 0);
      for (const node of classed) {
        for (const cls of node.className.split(/\s+/).filter(Boolean)) {
          assert.match(cls, /^(v25-.+|on|sug)$/, `class ${cls}`);
          assert.doesNotMatch(cls, /pill|badge|chip/i, `status pill class ${cls}`);
          assert.match(known, new RegExp(`(?<![\\w-])${cls}(?![\\w-])`), `class ${cls} already exists`);
        }
      }
      assert.ok(!p.container.textContent.includes(version), 'no version number');
    }
  }
});

/* ---- life cycle ---- */

test('destroy empties the page, leaves no timer or listener and ignores late replies', async () => {
  for (const end of ['resolve', 'reject']) {
    const slow = later();
    const p = await mount({ answer: slow.call });
    p.page.update({});
    p.page.refreshLabels();
    p.page.destroy();
    slow.pending[0][end](end === 'resolve' ? reply() : new Error('late'));
    await flush();
    p.page.update({});
    await flush();
    assert.equal(p.container.children.length, 0, 'the container stays empty');
    assert.equal(p.timers.size, p.baseline.timers, 'no timer is left');
    // listeners on nodes the page removes die with them; these targets outlive the page
    const lasting = [p.win, p.doc, p.doc.body, p.doc.documentElement, p.container];
    const left = p.listeners.slice(p.baseline.listeners)
      .filter((l) => lasting.includes(l.target) || /^on[A-Z]/.test(l.type));
    assert.equal(left.length, 0, 'no listener or subscription is left');
    assert.equal(p.count(), 1, 'no call after destroy');
  }
});
