'use strict';
// One look and one behaviour for every dialog: Settings, Alerts, Language, System commands,
// Maintenance, About, the confirmation and the close question.
//
// The whole renderer runs from index.html on a small DOM: every script it lists (except the bridge)
// loads against the parsed page, events bubble, focus behaves as in a browser and only the test moves
// the clock. "Shown" means no [hidden] and no .hidden up the tree, so a control that is not offered
// has to be removed or carry one of those. Layout is not computed: the place of the buttons on screen
// and the scrolling at 980x640 are checked with captures, not here.
//
// Interface the app must meet:
//  - Dialogs keep their ids (#config-modal, #alerts-modal, #lang-modal, #commands-modal,
//    #maintenance-modal, #about-modal, #confirm-modal) and today's controls keep theirs.
//  - Every dialog has a button whose accessible name (aria-label, else its text) is t('common.close').
//    It is the first control of the dialog in document order, so keyboard and screen reader order
//    match a close button at the top. This includes the dialogs of the page (ram, vram, allprocs,
//    fan, overlay, power). Closing the confirmation or the close question answers "cancel".
//  - Escape closes the top dialog only; focus returns to what opened it (the gear, or #v25-more-btn
//    for a dialog opened from the menu).
//  - Appearance: Neon, Dark, Light and System are each offered by one button or radio whose name
//    starts with that word; the current theme has aria-pressed="true", aria-checked="true" or is
//    checked, and the other two do not.
//  - Settings that cannot be read, in Alerts: the dialog is open, #alerts-status says so without the
//    raw error, #alerts-save is disabled and a button named t('config.retry') reads again.
//  - A read that has not answered after 10 s shows that same message and button (#config-status and
//    #config-retry in Settings).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createEnv, RENDERER } = require('./helpers/dom-shim.js');

/* ---------- a small DOM ---------- */

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'wbr']);
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };
const decode = (s) => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, c) => {
  if (c[0] !== '#') return ENTITIES[c] ?? m;
  return String.fromCodePoint(/^#x/i.test(c) ? parseInt(c.slice(2), 16) : Number(c.slice(1)));
});

// Splits at the top level only: not inside () or [].
function splitTop(text, isBreak) {
  const out = [''];
  let depth = 0;
  for (const ch of text) {
    if (ch === '(' || ch === '[') depth += 1;
    if (ch === ')' || ch === ']') depth -= 1;
    if (!depth && isBreak(ch)) out.push('');
    else out[out.length - 1] += ch;
  }
  return out.map((s) => s.trim()).filter(Boolean);
}

const SIMPLE = /^(\*|[a-zA-Z][\w-]*)|^#([\w-]+)|^\.([\w-]+)|^\[\s*([\w-]+)\s*(?:([\^$*]?=)\s*["']?([^"'\]]*)["']?\s*)?\]|^:not\(([^()]*)\)|^:(checked|disabled|first-child|last-child|root)/;

function matchesCompound(el, compound) {
  let rest = compound;
  while (rest) {
    const m = SIMPLE.exec(rest);
    if (!m) throw new SyntaxError(`selector not supported: ${compound}`);
    rest = rest.slice(m[0].length);
    const [, tag, id, cls, attr, op, val, not, pseudo] = m;
    if (tag && tag !== '*' && el.localName !== tag.toLowerCase()) return false;
    if (id && el.id !== id) return false;
    if (cls && !el.classList.contains(cls)) return false;
    if (attr) {
      const have = el.getAttribute(attr);
      if (have === null) return false;
      if (op === '=' && have !== val) return false;
      if (op === '^=' && !have.startsWith(val)) return false;
      if (op === '$=' && !have.endsWith(val)) return false;
      if (op === '*=' && !have.includes(val)) return false;
    }
    if (not !== undefined && splitTop(not, (c) => c === ',').some((s) => matchesCompound(el, s))) return false;
    if (pseudo === 'checked' && !el.checked) return false;
    if (pseudo === 'disabled' && !el.disabled) return false;
    if (pseudo === 'first-child' && el.parentElement?.children[0] !== el) return false;
    if (pseudo === 'last-child' && el.parentElement?.children.at(-1) !== el) return false;
    if (pseudo === 'root' && el.localName !== 'html') return false;
  }
  return true;
}

const chains = new Map();
function chainsOf(selector) {
  if (!chains.has(selector)) {
    chains.set(selector, splitTop(selector, (c) => c === ',')
      .map((one) => splitTop(one.replace(/\s*>\s*/g, ' > '), (c) => /\s/.test(c))));
  }
  return chains.get(selector);
}
function matchesChain(el, parts, i = parts.length - 1) {
  if (!matchesCompound(el, parts[i])) return false;
  if (i === 0) return true;
  if (parts[i - 1] === '>') return Boolean(el.parentElement) && matchesChain(el.parentElement, parts, i - 2);
  for (let p = el.parentElement; p; p = p.parentElement) if (matchesChain(p, parts, i - 1)) return true;
  return false;
}
const matches = (el, selector) => chainsOf(selector).some((parts) => matchesChain(el, parts));

function createDom() {
  const observers = new Set();
  let focused = null;

  class Ev {
    constructor(type, init = {}) {
      Object.assign(this, { bubbles: true, ...init, type, defaultPrevented: false, stopped: false });
    }
    preventDefault() { this.defaultPrevented = true; }
    stopPropagation() { this.stopped = true; }
    stopImmediatePropagation() { this.stopped = true; this.immediate = true; }
  }

  class Target {
    constructor() { this.parentNode = null; this.listeners = []; }
    addEventListener(type, fn, opt) {
      const capture = opt === true || Boolean(opt && opt.capture);
      if (!this.listeners.some((l) => l.type === type && l.fn === fn && l.capture === capture)) {
        this.listeners.push({ type, fn, capture, once: Boolean(opt && opt.once) });
      }
    }
    removeEventListener(type, fn, opt) {
      const capture = opt === true || Boolean(opt && opt.capture);
      this.listeners = this.listeners.filter((l) => !(l.type === type && l.fn === fn && l.capture === capture));
    }
    dispatchEvent(event) {
      const ev = event;
      if (!ev.preventDefault) Object.setPrototypeOf(ev, Ev.prototype);
      ev.target = this;
      ev.stopped = false;
      const chain = [this];
      for (let n = this.parentNode; n; n = n.parentNode) chain.push(n);
      if (chain.at(-1) === documentNode && this !== windowNode) chain.push(windowNode);
      const run = (node, capture) => {
        if (ev.stopped && ev.currentTarget !== node) return;
        ev.currentTarget = node;
        for (const l of node.listeners.filter((x) => x.type === ev.type && x.capture === capture)) {
          if (ev.immediate) return;
          if (!node.listeners.includes(l)) continue; // removed while the event was on its way
          if (l.once) node.removeEventListener(l.type, l.fn, l.capture);
          if (typeof l.fn === 'function') l.fn.call(node, ev);
          else l.fn.handleEvent(ev);
        }
        if (!capture && typeof node[`on${ev.type}`] === 'function') node[`on${ev.type}`](ev);
      };
      for (const node of chain.slice().reverse()) run(node, true);
      for (const node of ev.bubbles ? chain : [this]) run(node, false);
      return !ev.defaultPrevented;
    }
    contains(node) { for (let c = node; c; c = c.parentNode) if (c === this) return true; return false; }
  }

  function notify(target, record) {
    for (const obs of observers) {
      const seen = obs.watched.some(({ node, opts }) => (node === target || (opts.subtree && node.contains(target)))
        && (record.type === 'childList' ? opts.childList
          : (opts.attributes || opts.attributeFilter) && (!opts.attributeFilter || opts.attributeFilter.includes(record.attributeName))));
      if (!seen) continue;
      if (!obs.records.length) queueMicrotask(() => { const out = obs.records.splice(0); if (out.length) obs.cb(out, obs); });
      obs.records.push({ addedNodes: [], removedNodes: [], target, ...record });
    }
  }
  class Observer {
    constructor(cb) { this.cb = cb; this.watched = []; this.records = []; }
    observe(node, opts = {}) { this.watched.push({ node, opts }); observers.add(this); }
    disconnect() { this.watched = []; this.records = []; observers.delete(this); }
    takeRecords() { return this.records.splice(0); }
  }

  class Text extends Target {
    constructor(data) { super(); this.nodeType = 3; this.data = String(data); }
    get textContent() { return this.data; }
    set textContent(v) { this.data = String(v); }
    get nodeValue() { return this.data; }
    set nodeValue(v) { this.data = String(v); }
    remove() { this.parentNode?.removeChild(this); }
    cloneNode() { return new Text(this.data); }
  }

  const rendered = (el) => {
    for (let n = el; n; n = n.parentNode) {
      if (n === documentNode) return true;
      if (n.hasAttribute?.('hidden') || n.classList?.contains('hidden')) return false;
    }
    return false;
  };
  const focusable = (el) => !el.disabled
    && (/^(button|input|select|textarea)$/.test(el.localName) || el.hasAttribute('tabindex')
      || (el.localName === 'a' && el.hasAttribute('href')) || el.hasAttribute('contenteditable'));
  // As a browser: an element that stops being shown loses the focus a moment later.
  const fixFocus = () => {
    if (focused && !rendered(focused)) setImmediate(() => { if (focused && !rendered(focused)) focused = null; });
  };

  class El extends Target {
    constructor(tag) {
      super();
      this.nodeType = 1;
      this.localName = String(tag).toLowerCase();
      this.tagName = this.localName.toUpperCase();
      this.attrs = new Map();
      this.childNodes = [];
      this.style = { setProperty(k, v) { this[k] = v; }, getPropertyValue(k) { return this[k] || ''; }, removeProperty(k) { delete this[k]; } };
      this.scrollTop = 0;
      this.scrollLeft = 0;
    }
    get nodeName() { return this.tagName; }
    get ownerDocument() { return documentNode; }
    getAttribute(n) { return this.attrs.has(n) ? this.attrs.get(n) : null; }
    hasAttribute(n) { return this.attrs.has(n); }
    setAttribute(n, v) {
      this.attrs.set(n, String(v));
      notify(this, { type: 'attributes', attributeName: n });
      if (n === 'hidden' || n === 'class') fixFocus();
    }
    removeAttribute(n) { if (this.attrs.delete(n)) notify(this, { type: 'attributes', attributeName: n }); }
    toggleAttribute(n, force) {
      const on = force === undefined ? !this.attrs.has(n) : Boolean(force);
      if (on) this.setAttribute(n, ''); else this.removeAttribute(n);
      return on;
    }
    get classList() {
      const el = this;
      const list = () => (el.getAttribute('class') || '').split(/\s+/).filter(Boolean);
      const write = (next) => { if (next.join(' ') !== list().join(' ')) el.setAttribute('class', next.join(' ')); };
      return {
        contains: (c) => list().includes(c),
        add: (...cs) => write([...new Set([...list(), ...cs])]),
        remove: (...cs) => write(list().filter((c) => !cs.includes(c))),
        toggle(c, force) {
          const on = force === undefined ? !list().includes(c) : Boolean(force);
          this[on ? 'add' : 'remove'](c);
          return on;
        },
        replace(a, b) { write(list().map((c) => (c === a ? b : c))); },
        get length() { return list().length; },
        [Symbol.iterator]: () => list().values(),
      };
    }
    get dataset() {
      const name = (k) => `data-${String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
      return new Proxy({}, {
        get: (_, k) => this.getAttribute(name(k)) ?? undefined,
        set: (_, k, v) => { this.setAttribute(name(k), v); return true; },
        has: (_, k) => this.hasAttribute(name(k)),
        deleteProperty: (_, k) => { this.removeAttribute(name(k)); return true; },
      });
    }

    get children() { return this.childNodes.filter((n) => n instanceof El); }
    get firstChild() { return this.childNodes[0] || null; }
    get lastChild() { return this.childNodes.at(-1) || null; }
    get firstElementChild() { return this.children[0] || null; }
    get lastElementChild() { return this.children.at(-1) || null; }
    get parentElement() { return this.parentNode instanceof El ? this.parentNode : null; }
    sibling(step, onlyElements) {
      const list = this.parentNode ? this.parentNode[onlyElements ? 'children' : 'childNodes'] : [];
      return list[list.indexOf(this) + step] || null;
    }
    get nextSibling() { return this.sibling(1, false); }
    get previousSibling() { return this.sibling(-1, false); }
    get nextElementSibling() { return this.sibling(1, true); }
    get previousElementSibling() { return this.sibling(-1, true); }
    get isConnected() { return documentNode.contains(this); }
    insertBefore(node, ref) {
      if (node.localName === '#fragment') { for (const n of [...node.childNodes]) this.insertBefore(n, ref); return node; }
      node.parentNode?.removeChild(node);
      const at = ref ? this.childNodes.indexOf(ref) : -1;
      this.childNodes.splice(at < 0 ? this.childNodes.length : at, 0, node);
      node.parentNode = this;
      notify(this, { type: 'childList', addedNodes: [node] });
      return node;
    }
    appendChild(node) { return this.insertBefore(node, null); }
    removeChild(node) {
      this.childNodes = this.childNodes.filter((n) => n !== node);
      node.parentNode = null;
      notify(this, { type: 'childList', removedNodes: [node] });
      fixFocus();
      return node;
    }
    replaceChild(next, old) { this.insertBefore(next, old); this.removeChild(old); return old; }
    nodes(list) { return list.map((n) => (typeof n === 'object' ? n : new Text(n))); }
    append(...list) { for (const n of this.nodes(list)) this.appendChild(n); }
    prepend(...list) { const first = this.firstChild; for (const n of this.nodes(list)) this.insertBefore(n, first); }
    before(...list) { for (const n of this.nodes(list)) this.parentNode.insertBefore(n, this); }
    after(...list) { const next = this.nextSibling; for (const n of this.nodes(list)) this.parentNode.insertBefore(n, next); }
    remove() { this.parentNode?.removeChild(this); }
    replaceChildren(...list) { for (const n of [...this.childNodes]) this.removeChild(n); this.append(...list); }
    replaceWith(...list) { this.before(...list); this.remove(); }
    insertAdjacentElement(where, node) {
      if (where === 'beforebegin') this.before(node);
      else if (where === 'afterbegin') this.prepend(node);
      else if (where === 'beforeend') this.appendChild(node);
      else this.after(node);
      return node;
    }
    insertAdjacentHTML(where, html) {
      const holder = new El('div');
      holder.innerHTML = html;
      const list = [...holder.childNodes];
      if (where === 'afterbegin' || where === 'afterend') list.reverse();
      for (const n of list) this.insertAdjacentElement(where, n);
    }
    insertAdjacentText(where, text) { this.insertAdjacentElement(where, new Text(text)); }
    cloneNode(deep) {
      const copy = new El(this.localName);
      for (const [k, v] of this.attrs) copy.attrs.set(k, v);
      if (deep) for (const n of this.childNodes) copy.appendChild(n.cloneNode(true));
      return copy;
    }

    get textContent() { return this.childNodes.map((n) => n.textContent).join(''); }
    set textContent(v) { this.replaceChildren(); const s = String(v ?? ''); if (s) this.appendChild(new Text(s)); }
    get innerText() { return this.textContent; }
    set innerText(v) { this.textContent = v; }
    get innerHTML() {
      return this.childNodes.map((n) => (n instanceof El
        ? `<${n.localName}${[...n.attrs].map(([k, v]) => ` ${k}="${v}"`).join('')}>${n.innerHTML}</${n.localName}>`
        : n.data)).join('');
    }
    set innerHTML(html) {
      this.replaceChildren();
      const stack = [this];
      const re = /<!--[\s\S]*?-->|<![^>]*>|<(script|style)\b[^>]*>[\s\S]*?<\/\1>|<\/([a-zA-Z][\w:-]*)\s*>|<([a-zA-Z][\w:-]*)((?:\s+[^\s"'<>/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>|([^<]+|<)/gi;
      let m;
      while ((m = re.exec(String(html ?? '')))) {
        const [, , closing, opening, attrs, selfClosed, text] = m;
        if (text !== undefined) stack.at(-1).appendChild(new Text(decode(text)));
        else if (closing) {
          const at = stack.map((n) => n.localName).lastIndexOf(closing.toLowerCase());
          if (at > 0) stack.length = at;
        } else if (opening) {
          const el = new El(opening);
          for (const a of attrs.matchAll(/([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
            el.attrs.set(a[1], decode(a[2] ?? a[3] ?? a[4] ?? ''));
          }
          stack.at(-1).appendChild(el);
          if (!selfClosed && !VOID.has(el.localName)) stack.push(el);
        }
      }
    }

    matches(selector) { return matches(this, selector); }
    closest(selector) { for (let n = this; n instanceof El; n = n.parentNode) if (matches(n, selector)) return n; return null; }
    querySelectorAll(selector) {
      const out = [];
      const walk = (el) => { for (const c of el.children) { if (matches(c, selector)) out.push(c); walk(c); } };
      walk(this);
      return out;
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
    getElementsByClassName(c) { return this.querySelectorAll(`.${c}`); }
    getElementsByTagName(t) { return this.querySelectorAll(t); }

    get options() { return this.querySelectorAll('option'); }
    get value() {
      if (this.localName === 'select') {
        const all = this.options;
        const chosen = all.find((o) => o.value === this.chosen) || all.find((o) => o.hasAttribute('selected')) || all[0];
        return chosen ? chosen.value : '';
      }
      if (this.chosen !== undefined) return this.chosen;
      if (this.localName === 'textarea') return this.textContent;
      return this.getAttribute('value') ?? (this.localName === 'option' ? this.textContent.trim() : '');
    }
    set value(v) { this.chosen = String(v ?? ''); }
    get selected() { return this.parentElement?.value === this.value; }
    set selected(v) { if (v && this.parentElement) this.parentElement.value = this.value; }
    get checked() { return this.ticked ?? this.hasAttribute('checked'); }
    set checked(v) {
      this.ticked = Boolean(v);
      if (v && this.getAttribute('type') === 'radio') {
        for (const other of documentNode.querySelectorAll('input[type="radio"]')) {
          if (other !== this && other.getAttribute('name') === this.getAttribute('name')) other.ticked = false;
        }
      }
    }
    click() {
      if (this.disabled) return;
      const type = this.localName === 'input' ? this.getAttribute('type') : null;
      const was = this.checked;
      if (type === 'checkbox') this.checked = !was;
      if (type === 'radio') this.checked = true;
      const ok = this.dispatchEvent(new Ev('click'));
      if (type !== 'checkbox' && type !== 'radio') return;
      if (!ok) this.checked = was;
      else if (this.checked !== was) { this.dispatchEvent(new Ev('input')); this.dispatchEvent(new Ev('change')); }
    }
    focus() {
      if (focused === this || !rendered(this) || !focusable(this)) return;
      focused = this;
      this.dispatchEvent(new Ev('focus', { bubbles: false }));
      this.dispatchEvent(new Ev('focusin'));
    }
    blur() { if (focused === this) focused = null; }
    scrollIntoView() {}
    scrollTo() {}
    setPointerCapture() {}
    releasePointerCapture() {}
    getBoundingClientRect() { return { left: 0, top: 0, right: 100, bottom: 20, width: 100, height: 20, x: 0, y: 0 }; }
    getClientRects() { return rendered(this) ? [this.getBoundingClientRect()] : []; }
    get offsetParent() { return rendered(this) ? this.parentNode : null; }
    get offsetWidth() { return 100; }
    get offsetHeight() { return 20; }
    get clientWidth() { return 100; }
    get clientHeight() { return 20; }
    get scrollHeight() { return 20; }
    getContext() {
      return new Proxy({}, {
        get: (t, k) => (k in t ? t[k] : (t[k] = () => ({ width: 0, addColorStop() {} }))),
        set: (t, k, v) => { t[k] = v; return true; },
      });
    }
  }

  const reflect = (names, get, set) => {
    for (const [prop, attr] of names) {
      Object.defineProperty(El.prototype, prop, { configurable: true, get() { return get.call(this, attr); }, set(v) { set.call(this, attr, v); } });
    }
  };
  reflect([['id', 'id'], ['className', 'class'], ['title', 'title'], ['type', 'type'], ['name', 'name'], ['htmlFor', 'for'],
    ['href', 'href'], ['src', 'src'], ['alt', 'alt'], ['placeholder', 'placeholder'], ['min', 'min'], ['max', 'max'], ['step', 'step']],
  function read(a) { return this.getAttribute(a) ?? ''; }, function write(a, v) { this.setAttribute(a, v); });
  reflect([['hidden', 'hidden'], ['disabled', 'disabled'], ['readOnly', 'readonly'], ['open', 'open']],
    function read(a) { return this.hasAttribute(a); }, function write(a, v) { this.toggleAttribute(a, Boolean(v)); });
  reflect([['role', 'role'], ['ariaLabel', 'aria-label'], ['ariaPressed', 'aria-pressed'], ['ariaChecked', 'aria-checked'],
    ['ariaExpanded', 'aria-expanded'], ['ariaHidden', 'aria-hidden'], ['ariaSelected', 'aria-selected']],
  function read(a) { return this.getAttribute(a); }, function write(a, v) { if (v === null) this.removeAttribute(a); else this.setAttribute(a, v); });
  Object.defineProperty(El.prototype, 'tabIndex', {
    get() { return Number(this.getAttribute('tabindex') ?? (focusable(this) ? 0 : -1)); },
    set(v) { this.setAttribute('tabindex', v); },
  });

  const windowNode = new Target();
  const documentNode = new El('#document');
  const html = documentNode.appendChild(new El('html'));
  html.setAttribute('lang', 'en');
  const head = html.appendChild(new El('head'));
  const body = html.appendChild(new El('body'));
  Object.defineProperties(documentNode, {
    ownerDocument: { value: null },
    documentElement: { value: html },
    head: { value: head },
    body: { value: body },
    activeElement: { get: () => focused || body },
  });
  Object.assign(documentNode, {
    readyState: 'complete',
    hidden: false,
    visibilityState: 'visible',
    createElement: (tag) => new El(tag),
    createElementNS: (_ns, tag) => new El(tag),
    createTextNode: (t) => new Text(t),
    createDocumentFragment: () => new El('#fragment'),
    getElementById: (id) => documentNode.querySelectorAll('[id]').find((el) => el.id === id) || null,
  });
  return { document: documentNode, window: windowNode, El, Target, Event: Ev, MutationObserver: Observer, rendered };
}

/* ---------- the real app ---------- */

const HTML = fs.readFileSync(path.join(RENDERER, 'index.html'), 'utf8');
const BODY = HTML.slice(HTML.indexOf('>', HTML.indexOf('<body')) + 1, HTML.lastIndexOf('</body>'));
const SCRIPTS = [...HTML.matchAll(/<script\s+src="([^"]+)"/g)].map((m) => m[1]).filter((s) => s !== 'tauri-bridge.js');
const RAW_ERROR = 'python3 -m rog_monitor.settings exited with status 1';
const SETTINGS = {
  ok: true, ui_prefs_migrated: true, appearance: { theme: 'neon', mode: 'dark', zoom_level: 0 },
  notifications: true, close_action: 'quit',
  alerts: { cpu_temp_warn: 92, gpu_temp_warn: 83, cpu_power_warn: 120, fan_stopped_cpu_temp: 70, cooldown_seconds: 60, throttle_min_ms: 100 },
  temp_colors: { cpu: [60, 75, 88], gpu: [55, 70, 80] },
};
const SIMPLE_DIALOGS = {
  settings: 'config-modal', alerts: 'alerts-modal', lang: 'lang-modal',
  commands: 'commands-modal', maintenance: 'maintenance-modal', about: 'about-modal',
};

function installClock(win) {
  let now = Date.parse('2026-01-01T12:00:00Z');
  let id = 0;
  const timers = new Map();
  win.Date = class extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  };
  const add = (fn, ms, every, args) => { timers.set(++id, { at: now + ms, every, fn: () => fn(...args) }); return id; };
  win.setTimeout = (fn, ms = 0, ...args) => add(fn, ms, 0, args);
  win.setInterval = (fn, ms = 1, ...args) => add(fn, ms, Math.max(1, ms), args);
  win.requestAnimationFrame = (fn) => add(fn, 16, 0, [now]);
  win.clearTimeout = (t) => { timers.delete(t); };
  win.clearInterval = win.clearTimeout;
  win.cancelAnimationFrame = win.clearTimeout;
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

async function boot({ lang = 'en' } = {}) {
  const env = createEnv({ localStorage: { wizardDone: '1' } }); // not a first run
  const win = env.window;
  const dom = createDom();
  const advance = installClock(win);
  const calls = [];
  // Every bridge method is recorded and answers a moment later, as over IPC. A test swaps a reply.
  const replies = {
    getSettings: () => SETTINGS,
    getAutostart: () => ({ ok: true, enabled: false, mode: 'off' }),
    appInfo: () => ({ appVersion: '9.8.7', coreVersion: '6.5.4', repo: '/opt/rog' }),
    getAura: () => ({ available: false, profiles: [], modes: [] }),
    getFans: () => ({ available: false, fans: [] }),
    getAlerts: () => ({}),
    checkUpdate: () => ({ ok: true, behind: 0 }),
  };
  let closeRequest = null;
  win.rog = new Proxy({}, {
    has: () => true,
    get(_, name) {
      if (typeof name !== 'string') return undefined;
      if (name === 'onCloseRequest') return (fn) => { closeRequest = fn; return () => {}; };
      if (/^on[A-Z]/.test(name)) return () => () => {};
      return (...args) => {
        calls.push([name, args[0]]);
        const reply = replies[name] || (() => ({ ok: true }));
        return new Promise((resolve, reject) => setImmediate(() => new Promise((r) => r(reply(...args))).then(resolve, reject)));
      };
    },
  });
  Object.assign(win, {
    document: dom.document,
    HTMLElement: dom.El,
    Element: dom.El,
    Node: dom.Target,
    Event: dom.Event,
    CustomEvent: dom.Event,
    KeyboardEvent: dom.Event,
    MouseEvent: dom.Event,
    MutationObserver: dom.MutationObserver,
    addEventListener: (...a) => dom.window.addEventListener(...a),
    removeEventListener: (...a) => dom.window.removeEventListener(...a),
    dispatchEvent: (e) => dom.window.dispatchEvent(e),
    scrollX: 0,
    scrollY: 0,
    scrollTo() {},
    fetch: () => Promise.resolve({ ok: false, status: 404, json: () => Promise.resolve({}) }),
    structuredClone: (x) => JSON.parse(JSON.stringify(x)),
    AbortController: class { constructor() { this.signal = { aborted: false }; } abort() { this.signal.aborted = true; } },
    URLSearchParams,
    CSS: { escape: (s) => String(s) },
    open: () => {},
    console: { ...console, error() {}, warn() {}, log() {}, info() {}, debug() {} },
  });
  dom.document.body.innerHTML = BODY;
  env.load(...SCRIPTS);
  dom.document.dispatchEvent(new dom.Event('DOMContentLoaded'));

  const doc = dom.document;
  const wait = async (ms = 20) => { await settle(); advance(ms); await settle(); };
  await wait(100);
  win.i18n.set(lang);
  await wait(500); // the saved language is written after a short pause
  calls.length = 0;

  const $ = (id) => doc.getElementById(id);
  const shown = (el) => Boolean(el) && dom.rendered(el);
  const nameOf = (el) => {
    const label = el.localName === 'input' ? doc.querySelector(`label[for="${el.id}"]`) || el.closest('label') : null;
    return (el.getAttribute('aria-label') || (label || el).textContent || el.getAttribute('title') || '').replace(/\s+/g, ' ').trim();
  };
  const controls = (root) => root.querySelectorAll('button, input, select, textarea, a').filter(shown);
  const t = (key) => win.t(key);
  const userClick = async (el) => {
    assert.ok(shown(el), `not on screen: ${el ? el.id || nameOf(el) : el}`);
    assert.equal(el.disabled, false, `disabled: ${el.id || nameOf(el)}`);
    el.focus();
    el.click();
    await wait();
  };
  const app = {
    $, win, doc, calls, replies, wait, shown, nameOf, controls, t, userClick,
    theme: () => doc.documentElement.dataset.theme,
    async hide(dialog) { dialog.classList.add('hidden'); await wait(); },
    argsOf: (name) => calls.filter((c) => c[0] === name).map((c) => c[1]),
    open: (id) => shown($(id)),
    // What a keyboard does: the key goes to the focused element; Enter also presses a button.
    async press(key) {
      const target = doc.activeElement;
      const ok = target.dispatchEvent(new dom.Event('keydown', { key, shiftKey: false, repeat: false }));
      if (ok && key === 'Enter' && target.localName === 'button') target.click();
      await wait();
    },
    async fromMenu(action) {
      await userClick($('v25-more-btn'));
      await userClick($('v25-more-menu').querySelector(`[data-v25-action="${action}"]`));
      assert.ok(shown($(SIMPLE_DIALOGS[action])), `the menu opens ${action}`);
      return $(SIMPLE_DIALOGS[action]);
    },
    // The close button, when it is the first control of the dialog; else null.
    closer(dialog) {
      const first = controls(dialog)[0];
      return first && first.localName === 'button' && nameOf(first) === t('common.close') ? first : null;
    },
    async askUninstall() {
      await userClick($('maint-uninstall'));
      assert.ok(shown($('confirm-modal')), 'uninstalling asks first');
    },
    async askToClose() {
      assert.ok(closeRequest, 'the app listens for the close question');
      const done = closeRequest();
      await wait();
      assert.ok(shown($('confirm-modal')), 'the close question is shown');
      return { done };
    },
  };
  return app;
}

const describe = (el) => (el ? `${el.localName}#${el.id || ''}` : 'nothing');

/* ---------- closing with the keyboard ---------- */

test('Settings opened with the gear closes with Escape and the focus is back on the gear', async () => {
  const app = await boot();
  await app.userClick(app.$('v25-settings-btn'));
  assert.ok(app.open('config-modal'), 'the gear opens Settings');
  await app.press('Escape');
  assert.equal(app.open('config-modal'), false, 'Escape closes Settings');
  assert.equal(describe(app.doc.activeElement), 'button#v25-settings-btn');
});

test('every dialog opened from the menu closes with Escape and gives the focus back to the menu button', async () => {
  const wrong = [];
  for (const [action, id] of Object.entries(SIMPLE_DIALOGS)) {
    const app = await boot();
    await app.fromMenu(action);
    await app.press('Escape');
    if (app.open(id)) wrong.push(`${action}: stays open`);
    else if (app.doc.activeElement !== app.$('v25-more-btn')) wrong.push(`${action}: focus on ${describe(app.doc.activeElement)}`);
  }
  assert.deepEqual(wrong, []);
});

test('Escape on a confirmation closes only the confirmation, and a second one closes the dialog below', async () => {
  const app = await boot();
  await app.fromMenu('maintenance');
  await app.askUninstall();
  await app.press('Escape');
  assert.equal(app.open('confirm-modal'), false, 'the confirmation closes');
  assert.ok(app.open('maintenance-modal'), 'Maintenance stays open');
  assert.deepEqual(app.argsOf('uninstallApp'), []);
  await app.press('Escape');
  assert.equal(app.open('maintenance-modal'), false, 'Maintenance closes');
});

/* ---------- the close button ---------- */

test('each dialog of the menu starts with a close button, named in the chosen language, that closes it', async () => {
  const wrong = [];
  for (const lang of ['en', 'fr']) {
    for (const [action, id] of Object.entries(SIMPLE_DIALOGS)) {
      const app = await boot({ lang });
      const dialog = await app.fromMenu(action);
      const close = app.closer(dialog);
      if (!close) {
        wrong.push(`${lang} ${action}: starts with "${app.nameOf(app.controls(dialog)[0])}"`);
        continue;
      }
      if (action === 'alerts') assert.equal(app.controls(dialog).at(-1).id, 'alerts-save', 'the main action comes last');
      await app.userClick(close);
      if (app.open(id)) wrong.push(`${lang} ${action}: the close button does not close`);
      else if (app.doc.activeElement !== app.$('v25-more-btn')) wrong.push(`${lang} ${action}: the focus does not return`);
      if (action !== 'commands') continue;
      // The list is drawn again in another language: the button must survive it, once.
      app.win.i18n.set('es');
      await app.wait(500);
      const again = await app.fromMenu('commands');
      const named = app.controls(again).filter((el) => app.nameOf(el) === app.t('common.close'));
      if (named.length !== 1 || !app.closer(again)) wrong.push(`${lang} commands, redrawn: ${named.length} close buttons`);
      else {
        await app.userClick(named[0]);
        if (app.open(id)) wrong.push(`${lang} commands, redrawn: does not close`);
      }
    }
  }
  assert.deepEqual(wrong, []);
});

test('the confirmation has a close button that means cancel, with the mouse and with Enter', async () => {
  const app = await boot();
  await app.fromMenu('maintenance');
  await app.askUninstall();
  const confirm = app.$('confirm-modal');
  const close = app.closer(confirm);
  assert.ok(close, `the confirmation starts with a close button, not "${app.nameOf(app.controls(confirm)[0])}"`);
  assert.equal(app.controls(confirm).at(-1).id, 'confirm-ok', 'the main action comes last');
  await app.userClick(close);
  assert.equal(app.open('confirm-modal'), false);
  assert.ok(app.open('maintenance-modal'), 'Maintenance stays open');

  await app.askUninstall(); // a second question still works
  app.closer(confirm).focus();
  await app.press('Enter');
  assert.equal(app.open('confirm-modal'), false, 'Enter on Close closes');
  assert.deepEqual(app.argsOf('uninstallApp'), [], 'Enter on Close never accepts');
});

test('the close button of the close question answers cancel and the next question still works', async () => {
  const app = await boot();
  const first = await app.askToClose();
  const close = app.closer(app.$('confirm-modal'));
  assert.ok(close, 'the close question starts with a close button');
  await app.userClick(close);
  await first.done;
  await app.wait();
  const second = await app.askToClose();
  await app.userClick(app.$('confirm-ok'));
  await second.done;
  await app.wait();
  assert.deepEqual(app.argsOf('closeChoice').map((a) => a.choice), ['cancel', 'quit']);
});

test('the other dialogs of the page get the same close button at the start', async () => {
  const wrong = [];
  const app = await boot();
  for (const id of ['ram-modal', 'vram-modal', 'allprocs-modal', 'fan-modal', 'overlay-modal', 'power-modal']) {
    const dialog = app.$(id);
    assert.ok(dialog, `#${id} exists`);
    dialog.classList.remove('hidden');
    await app.wait();
    const close = app.closer(dialog);
    if (!close) {
      wrong.push(`${id}: starts with "${app.controls(dialog)[0] ? app.nameOf(app.controls(dialog)[0]) : 'nothing'}"`);
    } else {
      await app.userClick(close);
      if (app.open(id)) wrong.push(`${id}: the close button does not close`);
    }
    await app.hide(dialog);
  }
  assert.deepEqual(wrong, []);
});

/* ---------- one look ---------- */

// Every dialog of the menu and the confirmation, open, one at a time.
async function eachDialog(lang, visit) {
  const app = await boot({ lang });
  for (const [action, id] of Object.entries(SIMPLE_DIALOGS)) {
    const dialog = await app.fromMenu(action);
    visit(app, dialog, id);
    if (action === 'maintenance') {
      await app.askUninstall();
      visit(app, app.$('confirm-modal'), 'confirm-modal');
      await app.userClick(app.$('confirm-cancel'));
    }
    await app.hide(dialog);
  }
}

const textsOf = (app, dialog) => dialog.querySelectorAll('h1, h2, h3, h4, button, label, legend, summary').filter(app.shown);

test('titles and buttons are in sentence case, with nothing before a title', async () => {
  const wrong = new Set();
  for (const lang of ['en', 'es', 'fr', 'it', 'pt']) {
    await eachDialog(lang, (app, dialog, id) => {
      for (const el of textsOf(app, dialog)) {
        const text = el.textContent.replace(/\s+/g, ' ').trim();
        const cased = (text.match(/[\p{Lu}\p{Ll}]/gu) || []).join(''); // ZH, "A+" and CJK do not count
        if (cased.length >= 4 && cased === cased.toUpperCase()) wrong.add(`${lang} ${id}: "${text}"`);
        if (/^h\d$/.test(el.localName) && /^[\s\d\-–—/]/.test(text)) wrong.add(`${lang} ${id}: heading "${text}"`);
      }
    });
  }
  assert.deepEqual([...wrong], []);
});

// The rules of the style sheets index.html links, in order, without @keyframes.
const SHEETS = [...HTML.matchAll(/<link\s+rel="stylesheet"\s+href="([^"]+)"/g)].map((m) => m[1]);
const rulesOf = (file) => [...fs.readFileSync(path.join(RENDERER, file), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .replace(/@keyframes[^{]*\{(?:[^{}]*\{[^{}]*\})*\s*\}/g, '')
  .replace(/@import[^;]*;/g, '')
  .matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map((m) => ({ selectors: splitTop(m[1].trim(), (c) => c === ','), body: m[2] }));

const specificity = (selector) => {
  const bare = selector.replace(/:not\(([^()]*)\)/g, ' $1');
  const count = (re) => (bare.match(re) || []).length;
  return count(/#[\w-]+/g) * 10000 + count(/\.[\w-]+|\[[^\]]*\]|(?<!:):[\w-]+/g) * 100 + count(/(^|[\s>+~])[a-z][\w-]*/gi);
};

// The value the cascade gives an element itself (null: no rule sets it).
function cascaded(rules, el, property) {
  let best = null;
  const declaration = new RegExp(`(?:^|;)\\s*${property}\\s*:\\s*([^;]+)`, 'g');
  rules.forEach((rule, order) => {
    const found = [...rule.body.matchAll(declaration)].at(-1);
    if (!found) return;
    for (const selector of rule.selectors) {
      try { if (!matches(el, selector)) continue; } catch (_) { continue; } // :hover and friends: not at rest
      const weight = (/!important/.test(found[1]) ? 1e9 : 0) + specificity(selector);
      if (!best || weight > best.weight || (weight === best.weight && order >= best.order)) {
        best = { weight, order, value: found[1].replace(/!important/, '').trim() };
      }
    }
  });
  return best ? best.value : null;
}
const inherited = (rules, el, property) => {
  for (let n = el; n && n.localName !== '#document'; n = n.parentNode) {
    const value = cascaded(rules, n, property);
    if (value && value !== 'inherit') return value;
  }
  return null;
};

test('every dialog has the new look, from a sheet that only styles dialogs', async () => {
  const loose = rulesOf('styles/v25-dialogs.css').flatMap((r) => r.selectors)
    .filter((s) => !/^(\.modal(-[\w-]+)?|#[\w-]+-modal)(?![\w-])/.test(s));
  assert.deepEqual(loose, [], 'every selector starts with .modal or a dialog id');

  const rules = SHEETS.flatMap(rulesOf);
  const wrong = new Set();
  await eachDialog('en', (app, dialog, id) => {
    const boxes = [...dialog.querySelectorAll('.modal-card'), ...app.controls(dialog).filter((el) => el.localName === 'button')];
    for (const el of boxes) {
      const cut = cascaded(rules, el, 'clip-path');
      if (cut && cut !== 'none') wrong.add(`${id}: cut corners on ${el.id || el.className}`);
    }
    for (const el of textsOf(app, dialog)) {
      if (inherited(rules, el, 'text-transform') === 'uppercase') wrong.add(`${id}: capitals on ${el.id || el.localName}`);
      const spacing = inherited(rules, el, 'letter-spacing');
      if (spacing && !/^(normal|initial|unset|-?0[a-z%]*)$/.test(spacing)) wrong.add(`${id}: spaced letters on ${el.id || el.localName}`);
    }
  });
  assert.deepEqual([...wrong], []);
});

/* ---------- Appearance ---------- */

test('Appearance offers each theme once and shows which one is active', async () => {
  const app = await boot();
  await app.userClick(app.$('v25-settings-btn'));
  const offers = (word) => app.controls(app.$('config-modal'))
    .filter((el) => (el.localName === 'button' || el.getAttribute('type') === 'radio')
      && app.nameOf(el).replace(/^[^\p{L}]+/u, '').startsWith(word));
  const on = (el) => el.getAttribute('aria-pressed') === 'true' || el.getAttribute('aria-checked') === 'true'
    || (el.localName === 'input' && el.checked);
  const active = () => ['Neon', 'Dark', 'Light'].filter((name) => offers(name).some(on));

  const counts = Object.fromEntries(['Neon', 'Dark', 'Light', 'System'].map((name) => [name, offers(name).length]));
  assert.deepEqual(counts, { Neon: 1, Dark: 1, Light: 1, System: 1 });
  assert.deepEqual(active(), ['Neon']);
  for (const name of ['Light', 'Dark', 'Neon']) {
    await app.userClick(offers(name)[0]);
    assert.equal(app.theme(), name.toLowerCase(), `${name} is applied`);
    assert.equal(app.argsOf('saveSettings').at(-1)?.appearance?.theme, name.toLowerCase(), `${name} is saved`);
    assert.deepEqual(active(), [name]);
  }
  await app.userClick(offers('System')[0]);
  assert.equal(app.argsOf('saveSettings').at(-1)?.appearance?.mode, 'system', 'following the system is saved');
  assert.ok(on(offers('System')[0]), 'System is shown as chosen');
});

/* ---------- states ---------- */

const retryIn = (app, id) => app.controls(app.$(id)).find((el) => el.localName === 'button' && app.nameOf(el) === app.t('config.retry'));

function assertReadFailed(app) {
  assert.ok(app.open('alerts-modal'), 'the Alerts dialog is open');
  const status = app.$('alerts-status');
  assert.ok(app.shown(status) && status.textContent.trim(), 'the dialog says the settings could not be read');
  const onScreen = app.doc.body.querySelectorAll('*').filter(app.shown).map((el) => el.textContent).join(' ');
  assert.doesNotMatch(onScreen, /rog_monitor|python3|exited with status|\{err\}/, 'no internal text on screen');
  assert.equal(app.$('alerts-save').disabled, true, 'nothing unread can be saved');
  assert.ok(retryIn(app, 'alerts-modal'), 'Try again is offered');
}

async function assertRetryLoads(app) {
  app.replies.getSettings = () => SETTINGS;
  await app.userClick(retryIn(app, 'alerts-modal'));
  assert.equal(app.$('set-cpu-temp-warn').value, '92', 'the saved value is shown');
  assert.equal(app.$('alerts-save').disabled, false);
  assert.equal(retryIn(app, 'alerts-modal'), undefined, 'Try again goes away');
}

test('Alerts says when the settings cannot be read, saves nothing and can try again', async () => {
  for (const reply of [() => ({ ok: false, err: RAW_ERROR }), () => Promise.reject(new Error(RAW_ERROR))]) {
    const app = await boot();
    app.replies.getSettings = reply;
    await app.userClick(app.$('v25-more-btn'));
    await app.userClick(app.$('v25-more-menu').querySelector('[data-v25-action="alerts"]'));
    assertReadFailed(app);
    assert.deepEqual(app.argsOf('saveSettings'), []);
    await assertRetryLoads(app);
  }
});

test('a read that never answers stops looking like loading after 10 s, in Settings and in Alerts', async () => {
  const never = () => new Promise(() => {});

  const settings = await boot();
  settings.replies.getSettings = never;
  await settings.userClick(settings.$('v25-settings-btn'));
  await settings.wait(10500);
  assert.ok(settings.shown(settings.$('config-retry')), 'Settings offers Try again');
  assert.ok(settings.shown(settings.$('config-status')) && settings.$('config-status').textContent.trim(), 'Settings says why');
  settings.replies.getSettings = () => SETTINGS;
  await settings.userClick(settings.$('config-retry'));
  assert.equal(settings.$('set-close-action').disabled, false, 'the values load on the second try');

  const alerts = await boot();
  alerts.replies.getSettings = never;
  await alerts.userClick(alerts.$('v25-more-btn'));
  await alerts.userClick(alerts.$('v25-more-menu').querySelector('[data-v25-action="alerts"]'));
  assert.ok(alerts.open('alerts-modal'), 'Alerts opens without waiting for the answer');
  assert.equal(alerts.$('alerts-save').disabled, true, 'nothing unread can be saved');
  await alerts.wait(10500);
  assertReadFailed(alerts);
  await assertRetryLoads(alerts);
});

/* ---------- guard: this holds today and must keep holding ---------- */

test('guard: every option of the dialogs is still there and still works', async () => {
  const app = await boot();
  const choose = async (id, value) => {
    const select = app.$(id);
    assert.ok(app.shown(select) && !select.disabled, `${id} can be chosen`);
    select.value = value;
    assert.equal(select.value, value, `${id} offers ${value}`);
    select.dispatchEvent(new app.win.Event('change'));
    await app.wait();
  };
  const last = (name) => app.argsOf(name).at(-1);

  await app.userClick(app.$('v25-settings-btn'));
  const values = (id) => app.$(id).options.map((o) => o.value);
  assert.deepEqual(values('set-autostart'), ['off', 'background', 'window']);
  assert.deepEqual(values('set-close-action'), ['quit', 'minimize', 'tray', 'ask']);
  const sizes = app.controls(app.$('config-modal')).map(app.nameOf).filter((n) => /^(A[−+]+|Normal)$/.test(n));
  assert.deepEqual(sizes, ['A−', 'Normal', 'A+', 'A++'], 'the four text sizes');
  await choose('set-autostart', 'window');
  assert.equal(last('setAutostart'), 'window');
  await choose('set-close-action', 'tray');
  assert.equal(last('saveSettings').close_action, 'tray');
  await app.userClick(app.$('set-notifications'));
  assert.equal(last('saveSettings').notifications, false);
  await app.userClick(app.$('set-fan-eco'));
  assert.equal(app.win.localStorage.getItem('fanAnimEco'), '1');
  const bigger = app.controls(app.$('config-modal')).find((el) => app.nameOf(el) === 'A+');
  await app.userClick(bigger);
  await app.wait(500);
  assert.equal(last('saveSettings').appearance.zoom_level, 0.5, 'the text size is saved');
  await app.userClick(app.$('config-close'));

  await app.fromMenu('alerts');
  app.$('set-cpu-temp-warn').value = '77';
  app.$('set-gpu-c2').value = '81';
  await app.userClick(app.$('alerts-save'));
  assert.equal(last('saveSettings').alerts.cpu_temp_warn, 77);
  assert.equal(last('saveSettings').temp_colors.gpu[2], 81);
  await app.userClick(app.$('alerts-close'));

  const lang = await app.fromMenu('lang');
  await app.userClick(app.controls(lang).find((el) => el.dataset.lang === 'it'));
  await app.wait(600);
  assert.equal(last('saveSettings').lang, 'it');
  await app.userClick(app.$('lang-close'));

  const commands = await app.fromMenu('commands');
  assert.equal(commands.querySelectorAll('code').length, app.win.RogCommands.length, 'every command is listed');
  await app.userClick(app.$('commands-close'));

  await app.fromMenu('about');
  assert.match(app.$('about-modal').textContent, /9\.8\.7/);
  await app.userClick(app.$('about-close'));

  await app.fromMenu('maintenance');
  await app.userClick(app.$('maint-update'));
  assert.ok(app.calls.some(([name]) => name === 'checkUpdate'));
  await app.userClick(app.$('maint-reinstall'));
  assert.ok(app.calls.some(([name]) => name === 'reinstallApp'));
  await app.userClick(app.$('maint-purge'));
  await app.askUninstall();
  await app.userClick(app.$('confirm-ok'));
  assert.equal(last('uninstallApp')?.purge, true);
});
