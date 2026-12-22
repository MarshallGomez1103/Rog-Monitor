'use strict';
// v25 Processes page: what it shows, what it never claims, and how it lives and dies.
//
// Interface exercised here (desktop/renderer/v25-page-procs.js):
//   module.exports and window.RogV25PageProcs: { extractProcsModel, createProcsPage }
//   extractProcsModel(data) -> { rows, hasTree }
//       data: a listAllProcs reply or a snapshot (anything with `procs`).
//       rows: [{ pid, name, cpu, mem_mb, user, ppid }] (more keys are fine); a missing value is
//       null, a real 0 stays 0. hasTree: at least one row has an integer ppid.
//   createProcsPage({ document, window, container, t, graph, shell, snapshot, rog, storage })
//       -> { update(snapshot, { push }), refreshLabels(), destroy() }
//   The page is on screen while container.hidden is false, seen at creation or in update().
//   The full list comes from rog.listAllProcs() -> { procs, count }, or { ok: false, err } or a
//   rejection. It is asked for only on screen, never twice at once, and refreshed while there
//   (at least every 10 s, at most about once a second). The top list in the snapshot never
//   replaces it.
//   Ending a process is window.RogProcessActionView.request(pid, name), which confirms and
//   shows its own messages: the page adds no dialog, no toast and no rog.killProcess call.
//   The tree is built with window.RogProcsGroups.groupByTree when that module is loaded.
//   Elements:
//       [data-v25-procs="search"]        input; "input" events filter by name (any case) or PID;
//           named by aria-label, a label or a placeholder, in the chosen language
//       [data-v25-procs-view="list|tree"]    the two view buttons, aria-pressed on each
//       [data-v25-procs-sort="name|pid|cpu|mem"]  click to sort; that element or an ancestor
//           carries aria-sort="ascending|descending". Starts at CPU descending; a new column
//           starts descending (name: ascending); a second click reverses. Missing values last.
//       [data-pid="N"]                   one per listed process; aria-selected="true" when chosen;
//           in the tree, aria-level 1 for a root, 2 for its child, and so on (all expanded).
//           It is, or contains, a button or an element with a tabindex; Enter or Space selects.
//           Either every row is a tab stop, or one is and ArrowUp/ArrowDown move among them.
//           Focus stays on the same process when the rows are reordered.
//       [data-v25-procs-cell="name|pid|cpu|mem|user"]  inside each row (user: list view);
//           a missing value is exactly "—". cpu is the `cpu` field, in %.
//       [data-v25-procs="end"]           the End process button, disabled with nothing selected
//       [data-v25-procs="error"]         what failed; hidden, empty or absent otherwise
//       [data-v25-procs="retry"]         "Try again", shown with the error
//   Texts: "Reading processes" while the first list loads, "No match" for an empty search.
//   Language changes reach the page through refreshLabels().
//   Left open: whether tree figures are own or branch totals, paging long lists, sort and
//   collapse inside the tree, and what stays on screen when a later refresh fails.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');

const ROOT_DIR = path.resolve(__dirname, '..', '..');
const RENDERER_DIR = path.join(ROOT_DIR, 'desktop', 'renderer');
const PAGE_PATH = path.join(RENDERER_DIR, 'v25-page-procs.js');
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');

const Shell = require(path.join(RENDERER_DIR, 'v25-shell.js'));

const LANGS = ['en', 'es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];
const DASH = '—';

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
  const container = body.appendChild(new Element('section', { id: 'page-procs' }));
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

function createEnv({ lang = 'en', groups = true } = {}) {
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
  const calls = { confirm: 0, toast: 0, groups: 0 };
  const win = {
    console,
    document: doc,
    localStorage: { getItem: (k) => (k === 'lang' ? lang : null), setItem() {}, removeItem() {} },
    navigator: { language: 'en' },
    performance: { now: () => clock.now },
    queueMicrotask,
    setTimeout: addTimer(false),
    setInterval: addTimer(true),
    requestAnimationFrame: (fn) => addTimer(false)(fn, 16),
    clearTimeout: dropTimer,
    clearInterval: dropTimer,
    cancelAnimationFrame: dropTimer,
    getComputedStyle: () => ({ getPropertyValue: () => '' }),
    confirm: () => { calls.confirm += 1; return true; },
    toast: () => { calls.toast += 1; },
  };
  win.addEventListener = (type, fn) => dom.listen(win, type, fn);
  win.removeEventListener = (type, fn) => dom.unlisten(win, type, fn);
  win.window = win;
  vm.createContext(win);
  win.fakeNow = () => clock.now;
  vm.runInContext('Date = class extends Date { constructor(...a) { if (a.length) super(...a); else super(fakeNow()); } static now() { return fakeNow(); } };', win);
  const load = (file) => vm.runInContext(fs.readFileSync(file, 'utf8'), win, { filename: pathToFileURL(file).href });
  const names = ['i18n.js', 'v25-i18n.js', 'ui-utils.js', 'procs-table.js', 'paged-list.js', 'v25-graph.js'];
  for (const name of names) load(path.join(RENDERER_DIR, name));
  if (groups) {
    load(path.join(RENDERER_DIR, 'procs-groups.js'));
    const real = win.RogProcsGroups;
    win.RogProcsGroups = { ...real, groupByTree: (rows) => { calls.groups += 1; return real.groupByTree(rows); } };
  }
  // i18n.onChange has no unsubscribe: any subscription outlives the page
  const onChange = win.i18n.onChange;
  win.i18n.onChange = (fn) => { dom.listen(win.i18n, 'onChange', fn); onChange(fn); };

  function runDue(until) {
    for (let guard = 0; guard < 2000; guard += 1) {
      const next = [...timers.entries()].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) return;
      const [id, timer] = next;
      if (timer.every) timer.at += timer.every; else timers.delete(id);
      timer.fn();
    }
  }

  return { ...dom, win, load, clock, timers, calls, runDue };
}

function loadPageModule(env) {
  assert.ok(fs.existsSync(PAGE_PATH), 'desktop/renderer/v25-page-procs.js must exist');
  env.load(PAGE_PATH);
  assert.ok(env.win.RogV25PageProcs, 'window.RogV25PageProcs');
  return env.win.RogV25PageProcs;
}

/* ---- process rows (shape of the live JSON) ---- */

function proc(pid, name, over = {}) {
  return {
    pid, name, cpu: 1, cpu_core: 20, mem_mb: 100, last_cpu: 0,
    ppid: 1, uid: 1000, user: 'ana', state: 'S', starttime: pid * 7, rss_bytes: 100 * 1048576,
    ...over,
  };
}

const family = () => [
  proc(100, 'alpha', { cpu: 2, mem_mb: 300 }),
  proc(101, 'bravo', { cpu: 24.1, mem_mb: 820, ppid: 100 }),
  proc(102, 'charlie', { cpu: 0, mem_mb: 0, ppid: 101 }),
  proc(200, 'Delta', { cpu: 6.8, mem_mb: 900, uid: 0, user: 'root' }),
  proc(300, 'echo', { cpu: null, mem_mb: null, rss_bytes: null, user: null }),
];

const never = () => new Promise(() => {});
const snapshot = (procs = []) => ({ schema: 1, procs });

/* ---- mounted page ---- */

// opts.reply(list) answers one listAllProcs call; opts.answer(pid) answers one end request.
async function mount({ lang = 'en', groups = true, list = family(), reply, answer, hidden = false } = {}) {
  const env = createEnv({ lang, groups });
  const api = loadPageModule(env);
  const state = { list, snap: snapshot(), reply: null };
  state.reply = reply || (() => Promise.resolve({ procs: state.list.map((p) => ({ ...p })), count: state.list.length }));
  const listCalls = [];
  const killCalls = [];
  const requests = [];
  const rog = {
    listAllProcs: () => { listCalls.push(env.clock.now); return state.reply(); },
    killProcess: (pid) => { killCalls.push(pid); return Promise.resolve({ ok: true }); },
  };
  env.win.rog = rog;
  env.win.RogProcessActionView = {
    request: (pid, name) => {
      requests.push([Number(pid), name]);
      return Promise.resolve(answer ? answer(Number(pid)) : { ok: true }).then((result) => {
        if (result.ok) state.list = state.list.filter((p) => p.pid !== Number(pid));
        return result;
      });
    },
  };
  env.container.hidden = hidden;
  const page = api.createProcsPage({
    document: env.doc,
    window: env.win,
    container: env.container,
    t: env.win.t,
    graph: env.win.RogV25Graph,
    shell: Shell,
    snapshot: state.snap,
    rog,
    storage: env.win.localStorage,
  });
  page.update(state.snap);
  await flush();

  const $ = (sel) => env.container.querySelector(sel);
  const part = (name) => $(`[data-v25-procs="${name}"]`);
  const need = (sel) => { const el = $(sel); assert.ok(el, `element ${sel}`); return el; };
  const rowEls = () => env.container.querySelectorAll('[data-pid]');
  const pids = () => rowEls().map((el) => Number(el.getAttribute('data-pid')));
  const row = (pid) => need(`[data-pid="${pid}"]`);
  const cell = (pid, col) => {
    const el = row(pid).querySelector(`[data-v25-procs-cell="${col}"]`);
    assert.ok(el, `cell ${col} of row ${pid}`);
    return el.textContent.trim();
  };
  const level = (pid) => Number(row(pid).getAttribute('aria-level') || 1);
  const selected = () => rowEls().filter((el) => el.getAttribute('aria-selected') === 'true')
    .map((el) => Number(el.getAttribute('data-pid')));
  const focusTarget = (pid) => {
    const el = row(pid);
    const target = [el, ...el.querySelectorAll('*')].find((n) => n.tagName === 'BUTTON' || n.hasAttribute('tabindex'));
    assert.ok(target, `row ${pid} can take keyboard focus`);
    return target;
  };
  const click = async (el) => { el.click(); await flush(); };
  const select = async (pid) => { const el = row(pid); await click(el.querySelector('[data-v25-procs-cell="name"]') || el); };
  const view = async (name) => click(need(`[data-v25-procs-view="${name}"]`));
  const sortBy = async (col) => click(need(`[data-v25-procs-sort="${col}"]`));
  const sortState = (col) => need(`[data-v25-procs-sort="${col}"]`).closest('[aria-sort]')?.getAttribute('aria-sort') || 'none';
  const end = () => need('[data-v25-procs="end"]');
  const search = async (text) => {
    const input = need('[data-v25-procs="search"]');
    input.value = text;
    env.fire(input, 'input');
    await flush();
  };
  const shown = (node = env.container) => {
    if (node.nodeType === 3) return node.textContent;
    if (node.hidden || node.classList.contains('hidden') || node.style.display === 'none') return '';
    return node.childNodes.map((n) => shown(n)).join(' ').replace(/\s+/g, ' ');
  };
  const errorText = () => {
    const el = part('error');
    for (let n = el; n; n = n.parentNode) if (n.hidden || n.classList.contains('hidden') || n.style.display === 'none') return '';
    return el ? el.textContent.trim() : '';
  };
  // The app sends one snapshot a second to every page, on screen or not.
  const advance = async (seconds) => {
    for (let i = 0; i < seconds * 2; i += 1) {
      env.clock.now += 500;
      env.runDue(env.clock.now);
      await flush();
      if (i % 2) { page.update(state.snap); await flush(); }
    }
  };

  return {
    ...env, page, state, listCalls, killCalls, requests, part, need, rowEls, pids, row, cell, level,
    selected, focusTarget, click, select, view, sortBy, sortState, end, search, shown, errorText, advance,
  };
}

/* ---- module and model ---- */

test('processes page module is exported for Node and for the browser', () => {
  assert.ok(fs.existsSync(PAGE_PATH), 'desktop/renderer/v25-page-procs.js must exist');
  for (const api of [require(PAGE_PATH), loadPageModule(createEnv())]) {
    assert.equal(typeof api.extractProcsModel, 'function');
    assert.equal(typeof api.createProcsPage, 'function');
  }
});

test('processes model keeps missing values null, zeros as zeros, and says if a tree is possible', () => {
  const { extractProcsModel } = loadPageModule(createEnv());
  const plain = (v) => JSON.parse(JSON.stringify(v));
  const model = plain(extractProcsModel({ procs: family(), count: 5 }));
  assert.equal(model.hasTree, true);
  assert.equal(model.rows.length, 5);
  const by = new Map(model.rows.map((r) => [r.pid, r]));
  assert.deepEqual([by.get(101).name, by.get(101).cpu, by.get(101).mem_mb, by.get(101).user, by.get(101).ppid], ['bravo', 24.1, 820, 'ana', 100]);
  assert.deepEqual([by.get(102).cpu, by.get(102).mem_mb], [0, 0]);
  assert.deepEqual([by.get(300).cpu, by.get(300).mem_mb, by.get(300).user], [null, null, null]);

  const orphan = { pid: 7, name: 'x', cpu: 1, mem_mb: 2 };
  const flat = plain(extractProcsModel({ procs: [orphan] }));
  assert.equal(flat.hasTree, false);
  assert.deepEqual([flat.rows[0].ppid, flat.rows[0].user], [null, null]);

  for (const empty of [null, undefined, {}, { procs: null }]) {
    const none = plain(extractProcsModel(empty));
    assert.deepEqual([none.rows, none.hasTree], [[], false], JSON.stringify(empty));
  }
});

/* ---- states ---- */

test('while the first list loads the page says so and offers nothing to end', async () => {
  const p = await mount({ reply: never });
  assert.match(p.shown(), /reading processes/i);
  assert.equal(p.rowEls().length, 0);
  assert.equal(p.end().disabled, true);
  assert.equal(p.errorText(), '');
});

test('the list shows name, PID, user, CPU and memory, with a dash for what is missing', async () => {
  const p = await mount();
  assert.doesNotMatch(p.shown(), /reading processes/i);
  assert.equal(p.errorText(), '');
  assert.deepEqual([...p.pids()].sort((a, b) => a - b), [100, 101, 102, 200, 300]);
  assert.equal(p.cell(101, 'name'), 'bravo');
  assert.equal(p.cell(101, 'pid'), '101');
  assert.equal(p.cell(101, 'user'), 'ana');
  assert.match(p.cell(101, 'cpu'), /^24[.,]1\s*%$/);
  assert.match(p.cell(101, 'mem'), /^(820\s*Mi?B|0[.,]80?\s*GiB)$/);
  assert.match(p.cell(102, 'cpu'), /^0([.,]0+)?\s*%$/);
  assert.match(p.cell(102, 'mem'), /^0([.,]0+)?\s*[MG]i?B$/);
  assert.equal(p.cell(300, 'cpu'), DASH);
  assert.equal(p.cell(300, 'mem'), DASH);
  assert.equal(p.cell(300, 'user'), DASH);
  assert.doesNotMatch(p.container.textContent, /NaN|undefined|null|\[object/);
});

test('search filters by name or PID and says "No match" when nothing fits', async () => {
  const p = await mount();
  await p.search('BRAV');
  assert.deepEqual(p.pids(), [101]);
  assert.doesNotMatch(p.shown(), /no match/i);
  await p.search('300');
  assert.deepEqual(p.pids(), [300]);
  await p.search('zz (');
  assert.deepEqual(p.pids(), []);
  assert.match(p.shown(), /no match/i);
  await p.search('');
  assert.equal(p.pids().length, 5);
  assert.doesNotMatch(p.shown(), /no match/i);
});

test('search reaches a process far down a long list', async () => {
  const list = Array.from({ length: 60 }, (_, i) => proc(1000 + i, `job-${i}`, { cpu: 60 - i }));
  const p = await mount({ list });
  await p.search('job-59');
  assert.deepEqual(p.pids(), [1059]);
});

test('the list sorts by CPU first, then by any column, reversing on a second click', async () => {
  const p = await mount();
  assert.deepEqual(p.pids(), [101, 200, 100, 102, 300]);
  assert.equal(p.sortState('cpu'), 'descending');
  await p.sortBy('cpu');
  assert.deepEqual(p.pids(), [102, 100, 200, 101, 300], 'missing values stay last');
  assert.equal(p.sortState('cpu'), 'ascending');
  await p.sortBy('mem');
  assert.deepEqual(p.pids(), [200, 101, 100, 102, 300]);
  assert.equal(p.sortState('mem'), 'descending');
  assert.equal(p.sortState('cpu'), 'none');
  await p.sortBy('name');
  assert.deepEqual(p.pids(), [100, 101, 102, 200, 300]);
  assert.equal(p.sortState('name'), 'ascending');
  await p.sortBy('name');
  assert.deepEqual(p.pids(), [300, 200, 102, 101, 100]);
  await p.sortBy('pid');
  assert.deepEqual(p.pids(), [300, 200, 102, 101, 100]);
  await p.sortBy('pid');
  assert.deepEqual(p.pids(), [100, 101, 102, 200, 300]);
});

test('a failed load says what happened without internals, and Try again reloads', async () => {
  const secret = 'spawn /var/lib/x/.venv/bin/python -m rog_monitor ENOENT';
  const failures = [
    () => Promise.resolve({ ok: false, err: secret }),
    () => Promise.reject(new Error(secret)),
    () => Promise.resolve(null),
  ];
  for (const failure of failures) {
    const p = await mount({ reply: failure });
    assert.ok(p.errorText().length > 8, 'what failed is written');
    assert.doesNotMatch(p.shown(), /reading processes|rog_monitor|ENOENT|\.venv|\/var\/|python|undefined|null/i);
    assert.equal(p.rowEls().length, 0);
    assert.equal(p.end().disabled, true);
    const retry = p.need('[data-v25-procs="retry"]');
    assert.match(retry.textContent, /try again/i);
    p.state.reply = () => Promise.resolve({ procs: family(), count: 5 });
    const before = p.listCalls.length;
    await p.click(retry);
    assert.ok(p.listCalls.length > before, 'Try again asks again');
    assert.equal(p.pids().length, 5);
    assert.equal(p.errorText(), '');
    assert.doesNotMatch(p.shown(), /try again/i);
  }
});

test('a later failed refresh shows no junk, and the list comes back', async () => {
  const p = await mount();
  const good = p.state.reply;
  p.state.reply = () => Promise.resolve({ ok: false, err: '/var/lib/x ENOENT' });
  await p.advance(12);
  assert.doesNotMatch(p.shown(), /ENOENT|\/var\/|reading processes|undefined|null/i);
  p.state.reply = good;
  await p.advance(12);
  assert.equal(p.pids().length, 5);
  assert.equal(p.errorText(), '');
});

/* ---- when the full list is asked for ---- */

test('the full list is asked for only while the page is on screen', async () => {
  const p = await mount({ hidden: true });
  await p.advance(15);
  p.page.refreshLabels();
  await flush();
  assert.equal(p.listCalls.length, 0, 'hidden: nothing is asked for');

  p.container.hidden = false;
  await p.advance(2);
  assert.ok(p.listCalls.length >= 1, 'opening the page loads the list');
  assert.equal(p.pids().length, 5);

  const opened = p.listCalls.length;
  await p.advance(30);
  const refreshes = p.listCalls.length - opened;
  assert.ok(refreshes >= 3 && refreshes <= 31, `refreshes in 30 s: ${refreshes}`);

  p.container.hidden = true;
  const left = p.listCalls.length;
  await p.advance(30);
  assert.equal(p.listCalls.length, left, 'leaving the page stops the loading');

  p.container.hidden = false;
  await p.advance(5);
  assert.ok(p.listCalls.length > left, 'coming back loads again');
});

test('a slow reply is not asked for again while it is pending', async () => {
  const p = await mount({ reply: never });
  await p.advance(30);
  assert.equal(p.listCalls.length, 1);
});

/* ---- live updates ---- */

test('selection, search, sort, focus and scroll survive every tick', async () => {
  const p = await mount();
  await p.sortBy('mem');
  await p.search('a');
  await p.select(101);
  assert.deepEqual(p.selected(), [101]);
  p.focusTarget(101).focus();

  const input = p.need('[data-v25-procs="search"]');
  const scrolled = [];
  for (let n = p.row(101).parentNode; n && n !== p.container.parentNode; n = n.parentNode) {
    n.scrollTop = 120;
    scrolled.push(n);
  }
  const before = p.pids();

  assert.deepEqual(before, [200, 101, 100, 102]);
  p.state.list = family().map((r) => (r.pid === 101 ? { ...r, cpu: 31.5, mem_mb: 1200, rss_bytes: 1200 * 1048576 } : r));
  p.state.snap = snapshot([proc(999, 'zz-top-only', { cpu: 90 })]);
  await p.advance(12);

  assert.match(p.cell(101, 'cpu'), /31[.,]5/, 'new values arrive');
  const after = [101, 200, 100, 102];
  assert.deepEqual(p.pids(), after, 'rows follow the sort; the top list of the snapshot replaces nothing');
  assert.deepEqual(p.selected(), [101]);
  assert.equal(p.end().disabled, false);
  assert.equal(p.sortState('mem'), 'descending');
  assert.equal(p.need('[data-v25-procs="search"]'), input, 'the search box is not rebuilt');
  assert.equal(input.value, 'a');
  assert.ok(p.row(101).contains(p.doc.activeElement), 'focus stays on the same row');
  for (const node of scrolled) {
    assert.ok(p.container.parentNode.contains(node), `the ${node.tagName} that holds the rows is kept`);
    assert.equal(node.scrollTop, 120, 'scroll is not moved');
  }

  p.state.snap = snapshot([]);
  p.state.reply = never;
  await p.advance(12);
  assert.deepEqual(p.pids(), after, 'rows stay while the next list is on its way');
  assert.doesNotMatch(p.shown(), /reading processes/i);
});

/* ---- tree ---- */

test('two views only: the tree nests children under their parent', async () => {
  const p = await mount();
  const views = p.container.querySelectorAll('[data-v25-procs-view]');
  assert.deepEqual(views.map((v) => v.getAttribute('data-v25-procs-view')).sort(), ['list', 'tree']);
  const pressed = () => views.filter((v) => v.getAttribute('aria-pressed') === 'true')
    .map((v) => v.getAttribute('data-v25-procs-view'));
  assert.deepEqual(pressed(), ['list']);
  assert.ok(p.pids().every((pid) => p.level(pid) === 1), 'the list is flat');

  await p.view('tree');
  assert.deepEqual(pressed(), ['tree']);
  assert.ok(p.calls.groups > 0, 'the tree comes from groupByTree');
  assert.deepEqual([...p.pids()].sort((a, b) => a - b), [100, 101, 102, 200, 300]);
  assert.deepEqual([100, 101, 102, 200, 300].map((pid) => p.level(pid)), [1, 2, 3, 1, 1]);
  const order = p.pids();
  const at = order.indexOf(100);
  assert.deepEqual(order.slice(at, at + 3), [100, 101, 102], 'a branch is listed together');
  assert.equal(p.cell(101, 'name'), 'bravo');
  assert.equal(p.cell(300, 'mem'), DASH);

  await p.advance(12);
  assert.deepEqual(pressed(), ['tree'], 'the view survives a tick');
  assert.equal(p.level(102), 3);

  await p.search('charlie');
  assert.ok(p.pids().includes(102), 'search works in the tree');
  assert.ok(!p.pids().includes(200));
  await p.search('');
  await p.view('list');
  assert.ok(p.pids().every((pid) => p.level(pid) === 1));
  assert.equal(p.pids().length, 5);
});

test('the tree is a flat list when parents are unknown or the grouping module is absent', async () => {
  const noParents = family().map((r) => ({ ...r, ppid: null }));
  for (const opts of [{ list: noParents }, { groups: false }]) {
    const p = await mount(opts);
    await p.view('tree');
    assert.deepEqual([...p.pids()].sort((a, b) => a - b), [100, 101, 102, 200, 300]);
    assert.ok(p.pids().every((pid) => p.level(pid) === 1), JSON.stringify(Object.keys(opts)));
    assert.equal(p.errorText(), '');
  }
});

/* ---- end process ---- */

test('End process asks RogProcessActionView once for the chosen row and nothing else', async () => {
  const p = await mount();
  assert.equal(p.end().disabled, true);
  await p.click(p.end());
  assert.deepEqual(p.requests, []);

  await p.select(101);
  assert.deepEqual(p.selected(), [101]);
  assert.equal(p.end().disabled, false);
  assert.match(p.end().textContent, /end process/i);
  assert.deepEqual(p.requests, [], 'choosing a row ends nothing');
  await p.select(200);
  assert.deepEqual(p.selected(), [200]);
  await p.select(101);
  await p.click(p.end());

  assert.deepEqual(p.requests, [[101, 'bravo']]);
  assert.ok(!p.pids().includes(101), 'an ended process leaves the list');
  assert.equal(p.pids().length, 4);
  assert.equal(p.end().disabled, true);
  assert.deepEqual([p.calls.confirm, p.calls.toast, p.killCalls.length], [0, 0, 0], 'no second dialog, message or call');
});

test('a refused or cancelled request keeps the process in the list', async () => {
  for (const reason of ['cancelled', 'not_owner']) {
    const p = await mount({ answer: () => ({ ok: false, reason_code: reason }) });
    await p.select(101);
    await p.click(p.end());
    assert.equal(p.requests.length, 1);
    assert.ok(p.pids().includes(101), reason);
    assert.equal(p.calls.toast, 0, 'the message belongs to RogProcessActionView');
  }
});

test('a second press while the confirmation is open asks only once', async () => {
  const p = await mount({ answer: never });
  await p.select(101);
  await p.click(p.end());
  await p.advance(5);
  await p.click(p.end());
  assert.equal(p.requests.length, 1);
});

test('the tree ends only the chosen process', async () => {
  const p = await mount();
  await p.view('tree');
  await p.select(101);
  assert.deepEqual(p.selected(), [101]);
  await p.click(p.end());
  assert.deepEqual(p.requests, [[101, 'bravo']]);
});

test('a chosen process that exits takes the choice with it', async () => {
  const p = await mount();
  await p.select(101);
  p.state.list = family().filter((r) => r.pid !== 101);
  await p.advance(12);
  assert.deepEqual(p.selected(), []);
  assert.equal(p.end().disabled, true);
  await p.click(p.end());
  assert.deepEqual(p.requests, []);
});

test('a row can be chosen with the keyboard', async () => {
  const p = await mount();
  const targets = p.pids().map((pid) => p.focusTarget(pid));
  const stop = targets.find((el) => el.tabIndex >= 0);
  assert.ok(stop, 'the rows can be reached with Tab');
  let target = p.focusTarget(200);
  if (target.tabIndex >= 0) {
    target.focus();
  } else {
    stop.focus();
    for (const key of ['ArrowDown', 'ArrowUp']) {
      for (let i = 0; i < targets.length && !p.row(200).contains(p.doc.activeElement); i += 1) {
        p.fire(p.doc.activeElement, 'keydown', { key });
        await flush();
      }
    }
    assert.ok(p.row(200).contains(p.doc.activeElement), 'the arrow keys reach every row');
    target = p.doc.activeElement;
  }
  if (target.tagName === 'BUTTON') {
    target.click(); // Enter and Space on a button arrive as a click
  } else {
    p.fire(target, 'keydown', { key: 'Enter' });
  }
  await flush();
  assert.deepEqual(p.selected(), [200]);
  assert.equal(p.end().disabled, false);
});

/* ---- safety, languages and copy ---- */

test('a process name is text, never markup', async () => {
  const name = '<img src=x onerror="a()">';
  const p = await mount({ list: [proc(5, name, { user: '<b>u</b>' })] });
  assert.equal(p.cell(5, 'name'), name);
  assert.equal(p.cell(5, 'user'), '<b>u</b>');
  assert.equal(p.container.querySelectorAll('img, b').length, 0);
  await p.select(5);
  await p.click(p.end());
  assert.deepEqual(p.requests, [[5, name]]);
});

test('every text the page registers exists in the 8 languages', async () => {
  const before = new Set(Object.keys(createEnv().win.i18n.dump()));
  const p = await mount();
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

test('title, views, button and state messages are translated', async () => {
  const seen = {};
  for (const lang of LANGS) {
    const p = await mount({ lang });
    const title = p.need('h1').textContent.trim();
    const tree = p.need('[data-v25-procs-view="tree"]').textContent.trim();
    const end = p.end().textContent.trim();
    assert.doesNotMatch(p.shown(), /(^|\s)[a-z][a-z0-9_]*(\.[a-z0-9_]+)+(\s|$)/, `raw key on screen in ${lang}`);
    await p.search('nothing-like-this');
    const empty = p.shown();
    const loading = (await mount({ lang, reply: never })).shown();
    const failed = (await mount({ lang, reply: () => Promise.resolve({ ok: false }) })).errorText();
    seen[lang] = { title, tree, end, empty, loading, failed };
    for (const [name, text] of Object.entries(seen[lang])) assert.ok(text, `${name} in ${lang}`);
  }
  for (const lang of LANGS.slice(1)) {
    for (const name of ['tree', 'end', 'empty', 'loading', 'failed']) {
      assert.notEqual(seen[lang][name], seen.en[name], `${name} is not left in English for ${lang}`);
    }
  }
  assert.match(seen.en.title, /^processes$/i);
  assert.match(seen.es.title, /^procesos$/i);
});

test('the search box has a name in the chosen language', async () => {
  const nameOf = (p) => {
    const input = p.need('[data-v25-procs="search"]');
    const label = input.closest('label') || (input.id && p.container.querySelector(`label[for="${input.id}"]`));
    return (input.getAttribute('aria-label') || (label && label.textContent.trim()) || input.getAttribute('placeholder') || '').trim();
  };
  const hints = (p) => {
    const input = p.need('[data-v25-procs="search"]');
    return [nameOf(p), input.getAttribute('placeholder') || '', input.getAttribute('title') || ''];
  };
  const p = await mount();
  const es = await mount({ lang: 'es' });
  for (const page of [p, es]) {
    assert.ok(nameOf(page), 'the search box has a name');
    assert.doesNotMatch(nameOf(page), /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/, 'not a raw key');
  }
  assert.notEqual(nameOf(es), nameOf(p));
  p.win.i18n.set('es');
  p.page.refreshLabels();
  await flush();
  assert.deepEqual(hints(p), hints(es), 'no hint is left in the old language');
});

test('refreshLabels switches language in place without loading again', async () => {
  const p = await mount();
  await p.select(101);
  const input = p.need('[data-v25-procs="search"]');
  const calls = p.listCalls.length;
  for (const lang of ['es', 'ja']) {
    p.win.i18n.set(lang);
    p.page.refreshLabels();
    await flush();
    const fresh = await mount({ lang });
    await fresh.select(101);
    assert.equal(p.shown(), fresh.shown(), lang);
  }
  assert.equal(p.need('[data-v25-procs="search"]'), input);
  assert.deepEqual(p.selected(), [101]);
  assert.equal(p.listCalls.length, calls);
});

test('nothing is claimed that has no data, and the existing look is used', async () => {
  const known = read(RENDERER_DIR, 'styles', 'adw.css') + read(RENDERER_DIR, 'v25-graph.js');
  const version = read(ROOT_DIR, 'VERSION').trim();
  const p = await mount();
  for (const name of ['list', 'tree']) {
    await p.view(name);
    assert.doesNotMatch(p.shown(), /\b(gpu|disk|apps?|applications?)\b/i, `no disk, GPU or apps in ${name}`);
    assert.ok(!p.container.textContent.includes(version), 'no version number');
    for (const el of p.container.querySelectorAll('[class]')) {
      for (const cls of el.className.split(/\s+/).filter(Boolean)) {
        if (['on', 'sug', 'dang', 'hidden'].includes(cls)) continue;
        assert.match(cls, /^v25-/, `class ${cls}`);
        assert.doesNotMatch(cls, /pill|badge|chip/i, `status pill class ${cls}`);
        assert.match(known, new RegExp(`(?<![\\w-])${cls}(?![\\w-])`), `class ${cls} already exists`);
      }
    }
  }
});

/* ---- end of life ---- */

test('destroy removes timers and listeners, and late replies draw nothing', async () => {
  let release;
  let finish;
  const p = await mount({ answer: () => new Promise((r) => { finish = r; }) });
  p.state.reply = () => new Promise((r) => { release = r; });
  await p.advance(12);
  assert.ok(release, 'a refresh is pending');
  await p.select(101);
  await p.click(p.end());
  assert.ok(finish, 'a confirmation is pending');

  p.page.destroy();
  const calls = p.listCalls.length;
  release({ procs: family(), count: 5 });
  finish({ ok: true });
  await flush();
  p.clock.now += 60000;
  p.runDue(p.clock.now);
  await flush();

  assert.equal(p.timers.size, 0, 'no timer is left');
  assert.equal(p.listCalls.length, calls, 'nothing more is asked for');
  assert.equal(p.container.children.length, 0, 'the container stays empty');
  // listeners on nodes the page removes die with them; these targets outlive the page
  const lasting = [p.win, p.doc, p.doc.body, p.doc.documentElement, p.container];
  const left = p.listeners.filter((l) => lasting.includes(l.target) || /^on[A-Z]/.test(l.type));
  assert.equal(left.length, 0, 'no listener or subscription is left');
});
