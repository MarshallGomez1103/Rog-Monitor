'use strict';
// One fact, one line, on System info; numbers centred in the fan curve table.
//
// Interface exercised here, everything else is free:
//   createInfoPage and createFanPage as they are today.
//   A fact with a value stays [data-v25-info-row="<id>"] with its value in [data-v25-info-value];
//   a listed device is [data-v25-info-row="driver"]. Each group stays inside its own .v25-card.
//   "Hidden" means: not in the page, or under an element with the hidden attribute (the app styles
//   it with display:none). Hiding by class or selector only is not seen as hidden here, and text
//   in a title attribute does not count as shown. A row without a value may stay in the page as
//   long as it is hidden.
//   One native button says "Show sources" / "Hide sources"; it is the only one with aria-pressed.
//   One native button says "Show all devices (N)", N being every device of the reply.
//   Listed devices are chosen by category: gpu, wifi, ethernet, bluetooth, audio, storage, and
//   only with a driver.
//   Layout is read from the style sheets index.html links (plus styles/v25-info.css when it
//   exists) and from inline styles; media queries are skipped. Real widths need a browser.
//   Demo data: the snapshots of buildDemoFixture() (v25-summary.js) and the getDrivers reply of
//   PRELOAD_STUB_JS (scripts/visual-regression.py).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const ROOT_DIR = path.resolve(__dirname, '..', '..');
const RENDERER_DIR = path.join(ROOT_DIR, 'desktop', 'renderer');
const read = (...p) => fs.readFileSync(path.join(...p), 'utf8');

const LANGS = ['en', 'es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];

/* ---- a small DOM: parses innerHTML, simple and descendant selectors, clicks ---- */

const VOID_TAGS = new Set(['br', 'hr', 'img', 'input', 'meta', 'link']);
const decode = (s) => String(s)
  .replace(/&#39;/g, "'").replace(/&quot;/g, '"').replace(/&gt;/g, '>').replace(/&lt;/g, '<').replace(/&amp;/g, '&');

function parseAttrs(raw) {
  const attrs = {};
  const re = /([\w:-]+)(?:="([^"]*)")?/g;
  let m;
  while ((m = re.exec(raw))) attrs[m[1]] = m[2] !== undefined ? decode(m[2]) : '';
  return attrs;
}

function createDom(pageId) {
  let doc;
  class Text {
    constructor(text) { this.nodeType = 3; this.parentNode = null; this.textContent = String(text); }
  }
  class El {
    constructor(tag, attrs = {}) {
      this.nodeType = 1;
      this.tagName = String(tag).toUpperCase();
      this.attrs = { ...attrs };
      this.childNodes = [];
      this.parentNode = null;
      this.listeners = {};
      this.style = { setProperty(k, v) { this[k] = String(v); }, removeProperty(k) { delete this[k]; } };
      this.classList = {
        contains: (c) => this.classes().includes(c),
        add: (...cs) => { this.className = [...new Set([...this.classes(), ...cs])].join(' '); },
        remove: (...cs) => { this.className = this.classes().filter((c) => !cs.includes(c)).join(' '); },
        toggle: (c, force) => {
          const on = force === undefined ? !this.classes().includes(c) : Boolean(force);
          this.classList[on ? 'add' : 'remove'](c);
          return on;
        },
      };
      const attr = (k) => `data-${String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
      this.dataset = new Proxy({}, {
        get: (_, k) => this.attrs[attr(k)],
        set: (_, k, v) => { this.attrs[attr(k)] = String(v); return true; },
      });
    }
    classes() { return (this.attrs.class || '').split(/\s+/).filter(Boolean); }
    get ownerDocument() { return doc; }
    get isConnected() { return doc.documentElement.contains(this); }
    get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
    get className() { return this.attrs.class || ''; }
    set className(v) { this.attrs.class = String(v); }
    get id() { return this.attrs.id || ''; }
    set id(v) { this.attrs.id = String(v); }
    get title() { return this.attrs.title || ''; }
    set title(v) { this.attrs.title = String(v); }
    get value() { return this.attrs.value || ''; }
    set value(v) { this.attrs.value = String(v); }
    get type() { return this.attrs.type || ''; }
    set type(v) { this.attrs.type = String(v); }
    get hidden() { return 'hidden' in this.attrs; }
    set hidden(v) { if (v) this.attrs.hidden = ''; else delete this.attrs.hidden; }
    get disabled() { return 'disabled' in this.attrs; }
    set disabled(v) { if (v) this.attrs.disabled = ''; else delete this.attrs.disabled; }
    getAttribute(n) { return this.hasAttribute(n) ? this.attrs[n] : null; }
    hasAttribute(n) { return Object.prototype.hasOwnProperty.call(this.attrs, n); }
    setAttribute(n, v) { this.attrs[n] = String(v); }
    removeAttribute(n) { delete this.attrs[n]; }
    addEventListener(type, fn) { (this.listeners[type] = this.listeners[type] || []).push(fn); }
    removeEventListener(type, fn) { this.listeners[type] = (this.listeners[type] || []).filter((f) => f !== fn); }
    focus() { doc.activeElement = this; }
    blur() {}
    click() {
      if (this.disabled) return;
      const event = { type: 'click', target: this, preventDefault() {}, stopPropagation() {} };
      for (let n = this; n; n = n.parentNode) {
        event.currentTarget = n;
        if (typeof n.onclick === 'function') n.onclick(event);
        for (const fn of n.listeners.click || []) fn.call(n, event);
      }
    }
    appendChild(node) { return this.insertBefore(node, null); }
    append(...nodes) { for (const n of nodes) this.appendChild(typeof n === 'object' ? n : new Text(n)); }
    insertBefore(node, ref) {
      if (node.parentNode) node.parentNode.removeChild(node);
      const at = this.childNodes.indexOf(ref);
      node.parentNode = this;
      this.childNodes.splice(at < 0 ? this.childNodes.length : at, 0, node);
      return node;
    }
    removeChild(node) {
      this.childNodes = this.childNodes.filter((n) => n !== node);
      node.parentNode = null;
      return node;
    }
    remove() { if (this.parentNode) this.parentNode.removeChild(this); }
    contains(node) {
      for (let n = node; n; n = n.parentNode) if (n === this) return true;
      return false;
    }
    replaceChildren(...nodes) {
      for (const n of this.childNodes) n.parentNode = null;
      this.childNodes = [];
      this.append(...nodes);
    }
    get textContent() { return this.childNodes.map((n) => n.textContent).join(''); }
    set textContent(v) {
      this.replaceChildren();
      const s = String(v ?? '');
      if (s) this.appendChild(new Text(s));
    }
    set innerHTML(markup) { this.replaceChildren(); this.insertAdjacentHTML('beforeend', markup); }
    get innerHTML() { return this.textContent; }
    insertAdjacentHTML(_where, markup) {
      const stack = [this];
      const re = /<(\/)?([a-zA-Z][\w-]*)([^>]*)>|([^<]+)/g;
      let m;
      while ((m = re.exec(String(markup)))) {
        const top = stack[stack.length - 1];
        if (m[4] !== undefined) top.appendChild(new Text(decode(m[4])));
        else if (m[1]) { if (stack.length > 1) stack.pop(); } else {
          const raw = m[3].trim();
          const el = top.appendChild(new El(m[2], parseAttrs(raw.replace(/\/$/, ''))));
          if (!raw.endsWith('/') && !VOID_TAGS.has(m[2].toLowerCase())) stack.push(el);
        }
      }
    }
    matches(selector) { return splitList(selector).some((s) => matchSelector(this, s)); }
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

  const html = new El('html', { lang: 'en' });
  const body = html.appendChild(new El('body'));
  const app = body.appendChild(new El('div', { class: 'v25-app' }));
  const container = app.appendChild(new El('section', { id: pageId, class: 'v25-page' }));
  doc = {
    documentElement: html,
    body,
    activeElement: body,
    createElement: (tag) => new El(tag),
    createElementNS: (_ns, tag) => new El(tag),
    createTextNode: (text) => new Text(text),
    getElementById: (id) => html.querySelector(`#${id}`),
    querySelector: (s) => html.querySelector(s),
    querySelectorAll: (s) => html.querySelectorAll(s),
    addEventListener() {},
    removeEventListener() {},
  };
  return { doc, container };
}

/* ---- selectors and the cascade ---- */

// split on a separator that is not inside () or []
function splitList(text, sep = ',') {
  const out = [''];
  let depth = 0;
  for (const c of text) {
    if (c === '(' || c === '[') depth += 1;
    if (c === ')' || c === ']') depth -= 1;
    if (c === sep && !depth) out.push('');
    else out[out.length - 1] += c;
  }
  return out.map((s) => s.trim()).filter(Boolean);
}

function matchCompound(el, compound) {
  const tag = /^(\*|[a-zA-Z][\w-]*)/.exec(compound);
  if (tag && tag[0] !== '*' && el.tagName !== tag[0].toUpperCase()) return false;
  const re = /#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:=["']?([^"'\]]*)["']?)?\]|:(not|is|where)\(((?:[^()]|\([^()]*\))*)\)/y;
  re.lastIndex = tag ? tag[0].length : 0;
  while (re.lastIndex < compound.length) {
    const m = re.exec(compound);
    if (!m) return false; // other pseudo classes never apply here
    if (m[1] && el.attrs.id !== m[1]) return false;
    if (m[2] && !el.classes().includes(m[2])) return false;
    if (m[3] && (el.getAttribute(m[3]) === null || (m[4] !== undefined && el.getAttribute(m[3]) !== m[4]))) return false;
    if (m[5]) {
      const any = splitList(m[6]).some((s) => matchSelector(el, s));
      if (m[5] === 'not' ? any : !any) return false;
    }
  }
  return true;
}

function matchSelector(el, selector) {
  const parts = splitList(selector.replace(/\s*>\s*/g, ' > '), ' ');
  if (!matchCompound(el, parts.pop())) return false;
  let node = el.parentNode;
  while (parts.length) {
    const part = parts.pop();
    if (part === '>') {
      if (!node || !matchCompound(node, parts.pop())) return false;
    } else {
      while (node && !matchCompound(node, part)) node = node.parentNode;
      if (!node) return false;
    }
    node = node.parentNode;
  }
  return true;
}

function withoutAtRules(css) {
  let out = '';
  for (let i = 0; i < css.length; i += 1) {
    if (css[i] !== '@') { out += css[i]; continue; }
    let depth = 0;
    for (; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') { depth -= 1; if (!depth) break; } else if (css[i] === ';' && !depth) break;
    }
  }
  return out;
}

function parseDecls(body) {
  const out = {};
  for (const line of body.split(';')) {
    const at = line.indexOf(':');
    if (at < 0) continue;
    const value = line.slice(at + 1).trim();
    out[line.slice(0, at).trim().toLowerCase()] = {
      value: value.replace(/\s*!important$/, ''), important: /!important$/.test(value),
    };
  }
  return out;
}

const CSS_RULES = (() => {
  const files = [...read(RENDERER_DIR, 'index.html').matchAll(/<link[^>]*href="([^"]+\.css)"/g)].map((m) => m[1]);
  if (!files.includes('styles/v25-info.css') && fs.existsSync(path.join(RENDERER_DIR, 'styles', 'v25-info.css'))) {
    files.push('styles/v25-info.css');
  }
  const rules = [];
  for (const file of files) {
    const css = withoutAtRules(read(RENDERER_DIR, file).replace(/\/\*[\s\S]*?\*\//g, ''));
    for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      const decls = parseDecls(m[2]);
      for (const selector of splitList(m[1])) {
        const bare = selector.replace(/:where\([^)]*\)/g, '');
        const weight = (bare.match(/#[\w-]+/g) || []).length * 10000
          + (bare.match(/\.[\w-]+|\[[^\]]*\]/g) || []).length * 100
          + (bare.match(/(^|[\s>(])[a-zA-Z][\w-]*/g) || []).length;
        rules.push({ selector, decls, weight });
      }
    }
  }
  return rules;
})();

// the value a browser would give `prop` on this element, or '' when nothing sets it
function css(el, prop, inherited = false) {
  if (!el || el.nodeType !== 1) return '';
  let best = null;
  const offer = (decl, weight) => {
    if (!decl) return;
    const rank = (decl.important ? 1e9 : 0) + weight;
    if (!best || rank >= best.rank) best = { rank, value: decl.value };
  };
  for (const rule of CSS_RULES) if (rule.decls[prop] && matchSelector(el, rule.selector)) offer(rule.decls[prop], rule.weight);
  offer(parseDecls(el.attrs.style || '')[prop], 1e6);
  const set = el.style[prop.replace(/-(\w)/g, (_, c) => c.toUpperCase())];
  if (typeof set === 'string' && set) offer({ value: set }, 1e6);
  if (best) return best.value;
  return inherited ? css(el.parentNode, prop, true) : '';
}

const noWrap = (el) => /^(nowrap|pre)$/.test(css(el, 'white-space', true)) || css(el, 'text-wrap', true) === 'nowrap';

/* ---- what a person sees ---- */

const visible = (el) => {
  for (let n = el; n; n = n.parentNode) {
    if (n.nodeType === 1 && (n.hidden || n.classList.contains('hidden') || n.style.display === 'none')) return false;
  }
  return true;
};

// visible text nodes, in order
function chunks(el) {
  if (!visible(el)) return [];
  return el.childNodes.flatMap((n) => {
    if (n.nodeType === 1) return chunks(n);
    const s = n.textContent.trim();
    return s ? [{ text: s, el: n.parentNode }] : [];
  });
}
const seen = (el) => chunks(el).map((c) => c.text).join(' ').replace(/\s+/g, ' ');
const lettersLeft = (text, ...remove) => remove
  .reduce((rest, word) => rest.split(word).join(' '), text.toLowerCase())
  .replace(/[^\p{L}\p{N}]/gu, '');

/* ---- the pages ---- */

function loadScripts(dom, lang, files) {
  const noop = () => 0;
  const win = {
    console,
    document: dom.doc,
    localStorage: { getItem: (k) => (k === 'lang' ? lang : null), setItem() {}, removeItem() {} },
    navigator: { language: 'en' },
    setTimeout: noop, setInterval: noop, requestAnimationFrame: noop,
    clearTimeout: noop, clearInterval: noop, cancelAnimationFrame: noop,
    addEventListener() {},
    removeEventListener() {},
  };
  win.window = win;
  vm.createContext(win);
  for (const name of files) {
    const file = path.join(RENDERER_DIR, name);
    vm.runInContext(fs.readFileSync(file, 'utf8'), win, { filename: pathToFileURL(file).href });
  }
  return win;
}

const flush = async () => {
  for (let i = 0; i < 3; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

async function mountInfo(snapshot, { lang = 'en', drivers = inventory() } = {}) {
  const dom = createDom('page-info');
  const win = loadScripts(dom, lang, ['i18n.js', 'v25-i18n.js', 'ui-utils.js', 'sysinfo-view.js', 'v25-page-info.js']);
  const calls = [];
  const rog = {
    getDrivers: async () => { calls.push('getDrivers'); return drivers; },
    listDisplays: async () => {
      calls.push('listDisplays');
      return { ok: true, displays: [{ name: 'eDP-1', width: 2560, height: 1600 }] };
    },
  };
  const root = dom.container;
  const page = win.RogV25PageInfo.createInfoPage({
    document: dom.doc, window: win, container: root, t: win.t, snapshot, rog, storage: win.localStorage,
  });
  await flush();

  const rows = (id) => root.querySelectorAll(`[data-v25-info-row="${id}"]`).filter(visible);
  const row = (id, at = 0) => {
    const found = rows(id)[at];
    assert.ok(found, `a row for "${id}" is shown`);
    return found;
  };
  const value = (el) => el.querySelector('[data-v25-info-value]')?.textContent.trim() ?? '';
  // always asked through a fact that has a value, so its row is there
  const cardOf = (id) => row(id).closest('.v25-card');
  const buttons = () => root.querySelectorAll('button').filter(visible);
  const word = (key) => win.i18n.dump()[key][lang];
  const sourcesButton = () => {
    const found = buttons().filter((b) => b.hasAttribute('aria-pressed'));
    assert.equal(found.length, 1, 'one button, announced as pressed or not, shows the sources');
    return found[0];
  };
  const allButton = (count) => {
    const found = buttons().filter((b) => !b.hasAttribute('aria-pressed') && b.textContent.includes(String(count)));
    assert.equal(found.length, 1, `one button offers all ${count} devices`);
    return found[0];
  };
  return { win, root, page, calls, rows, row, value, cardOf, buttons, word, sourcesButton, allButton };
}

const click = async (button) => { button.click(); await flush(); };

/* ---- invented data in the shape of the live JSON ---- */

const fact = (id, group, value, kind, extra = {}) => ({
  id, group, value, kind, source: `/sys/test/${id}`, confidence: value === null ? 'not_exposed' : 'hardware', note: null, ...extra,
});
const fields = (over = []) => {
  const all = [
    fact('sys_vendor', 'machine', 'Test Vendor', 'text'),
    fact('product_name', 'machine', 'Test Strix 16', 'text'),
    fact('bios_date', 'machine', '2026-08-12', 'text', { note: 'bios_changes' }),
    fact('serial', 'machine', null, 'text', { note: 'needs_root' }),
    fact('first_power_on', 'age', null, 'date', { note: 'use_hints' }),
    fact('uptime', 'age', 90061, 'seconds', { confidence: 'kernel' }),
    fact('cpu_hours', 'usage', null, 'hours', { note: 'no_interface' }),
    fact('disk_hours', 'usage', 12345, 'hours', { device: 'nvme0n1', age_s: 518400, stale: true, note: 'smart_cache' }),
    fact('system_boot_hours', 'usage', 4321, 'hours', { confidence: 'kernel', note: 'journal_retained_includes_sleep' }),
    fact('battery_cycles', 'battery', 0, 'count', { note: 'may_be_unreported' }),
  ];
  return [...all.filter((f) => !over.some((o) => o.id === f.id)), ...over];
};
const snap = (over) => ({ schema: 1, version: '9.8.7', provenance: { ts_epoch: 1, fields: fields(over) } });

const KERNEL = '7.3.9-test.x86_64';
const LONG_TAIL = 'Extended Endurance Heatsink Edition NVMe Solid State Drive';
const device = (category, name, driver, version = KERNEL) => ({
  category, device: name, driver, module: driver, version: driver ? version : null,
  version_source: version === KERNEL ? 'in-kernel' : 'module', status: driver ? 'unchecked' : 'no_driver',
});
const LISTED = [
  device('gpu', 'Intel Corporation Testlake-S UHD Graphics', 'i915'),
  device('gpu', 'NVIDIA Corporation TD999M [GeForce RTX 9999 Laptop GPU]', 'nvidia', '620.85.02'),
  device('gpu', 'Advanced Micro Devices, Inc. [AMD/ATI] Testpoint [Radeon 999M]', 'amdgpu'),
  device('wifi', 'Intel Corporation Test Series CNVi Wi-Fi', 'iwlwifi'),
  device('ethernet', 'Realtek Semiconductor Co., Ltd. RTL9999 PCI Express Gigabit Ethernet Controller', 'r8169'),
  device('bluetooth', 'USB 9999:0001', 'btusb', '0.8'),
  device('audio', 'NVIDIA Corporation TD999 High Definition Audio Controller', 'snd_hda_intel'),
  device('storage', `Micron Technology Inc 9999 PRO ${LONG_TAIL} (DRAM-less)`, 'nvme', '1.0'),
];
const BEHIND = [
  device('bridge', 'Intel Corporation Test Series PCIe Root Port #9', 'pcieport'),
  device('usb', 'Intel Corporation Test Series xHCI Host Controller', 'xhci_hcd'),
  device('smbus', 'Intel Corporation Test Series SMBus', 'i801_smbus'),
  device('other', 'Intel Corporation Test Series I2C Controller', 'intel-lpss'),
  device('other', 'Intel Corporation Test Shared SRAM', null),
  device('audio', 'Intel Corporation Test Spare Audio', null),
];
const TOTAL = LISTED.length + BEHIND.length;
const inventory = () => ({
  ok: true, distro: { name: 'Test Linux 44' }, kernel: { release: KERNEL }, drivers: [...LISTED, ...BEHIND],
});

// the row of the device driven by `driver`
function driverRow(p, driver) {
  const found = p.rows('driver').filter((r) => p.value(r).split(/\s+/)[0] === driver);
  assert.equal(found.length, 1, `one shown device uses ${driver}`);
  return found[0];
}

/* ---- System info: one fact, one line ---- */

test('system info: a fact is its name and its value on one line, with no source, confidence or note', async () => {
  const p = await mountInfo(snap());
  const labels = {
    sys_vendor: p.word('prov.f.sys_vendor'),
    product_name: p.word('prov.f.product_name'),
    bios_date: p.word('prov.f.bios_date'),
    uptime: p.word('prov.f.uptime'),
    system_boot_hours: p.word('prov.f.system_boot_hours'),
    battery_cycles: p.word('prov.f.battery_cycles'),
  };
  for (const [id, label] of Object.entries(labels)) {
    const row = p.row(id);
    const value = p.value(row);
    assert.equal(lettersLeft(seen(row), label.toLowerCase(), value.toLowerCase()), '', `${id} shows only name and value: "${seen(row)}"`);
    for (const part of chunks(row)) {
      assert.ok(noWrap(part.el), `${id}: "${part.text}" may not wrap`);
      for (let n = part.el; n && n !== row.parentNode; n = n.parentNode) {
        assert.notEqual(css(n, 'flex-direction'), 'column', `${id}: name and value are not stacked`);
      }
    }
  }
  assert.doesNotMatch(seen(p.root), /\/sys\/test|Hardware-reported|Kernel\/OS estimate|Changes when the BIOS/);
});

test('system info: an old reading says how old it is without asking for the sources', async () => {
  const p = await mountInfo(snap());
  const row = p.row('disk_hours');
  assert.match(seen(row), /nvme0n1/);
  assert.match(seen(row), /read 6 d ago/);
  assert.doesNotMatch(seen(row), /\/sys\/test|Hardware-reported|SMART cache/, 'the rest stays hidden');
});

test('system info: "Show sources" shows where every value comes from, and "Hide sources" hides it', async () => {
  const p = await mountInfo(snap());
  const button = p.sourcesButton();
  assert.equal(button.textContent.trim(), 'Show sources');
  assert.equal(button.tagName, 'BUTTON');
  assert.equal(button.getAttribute('type'), 'button');
  assert.notEqual(button.getAttribute('tabindex'), '-1', 'reachable by keyboard');
  assert.equal(button.getAttribute('aria-pressed'), 'false');

  const details = () => {
    const text = seen(p.root);
    return ['/sys/test/sys_vendor', '/sys/test/uptime', '/sys/test/disk_hours', '/sys/test/battery_cycles',
      'Hardware-reported', 'Kernel/OS estimate', 'Changes when the BIOS is updated',
      p.word('prov.note.journal_retained_includes_sleep').replace(/\.$/, '')].filter((s) => text.includes(s));
  };
  assert.deepEqual(details(), []);
  await click(button);
  assert.equal(button.textContent.trim(), 'Hide sources');
  assert.equal(button.getAttribute('aria-pressed'), 'true');
  assert.equal(details().length, 8, `shown: ${details().join(' | ')}`);

  // the page is redrawn every second, and on a language change
  p.page.update(snap([fact('boot_count', 'age', 41, 'count', { confidence: 'kernel' })]));
  p.page.refreshLabels();
  await flush();
  assert.equal(p.sourcesButton(), button, 'the same button keeps the focus');
  assert.equal(button.getAttribute('aria-pressed'), 'true');
  assert.match(seen(p.root), /\/sys\/test\/boot_count/, 'a fact that arrives later shows its source too');

  await click(button);
  assert.equal(button.textContent.trim(), 'Show sources');
  assert.equal(button.getAttribute('aria-pressed'), 'false');
  assert.deepEqual(details(), []);
});

// card (named by a fact of it that has a value) -> its facts without one
const MISSING = {
  sys_vendor: ['serial', 'secure_boot'],
  uptime: ['first_power_on', 'memory_date'],
  disk_hours: ['cpu_hours', 'gpu_load_hours'],
};
const nameOf = (p, id) => p.word(id in { secure_boot: 1, memory_date: 1, gpu_load_hours: 1 } ? `info.${id}` : `prov.f.${id}`).toLowerCase();

test('system info: facts without a value are named in one closing line of their card', async () => {
  const p = await mountInfo(snap());
  for (const [card, ids] of Object.entries(MISSING)) {
    const text = seen(p.cardOf(card));
    for (const id of ids) assert.equal(p.rows(id).length, 0, `${id} takes no row of its own`);
    const parts = text.split('Not available:');
    assert.equal(parts.length, 2, `one "Not available:" line: "${text}"`);
    assert.equal(lettersLeft(parts[1], ...ids.map((id) => nameOf(p, id))), '', `the card ends with the names only: "${parts[1]}"`);
    for (const id of ids) assert.ok(parts[1].toLowerCase().includes(nameOf(p, id)), `${id} is named`);
  }
  assert.equal(p.value(p.row('battery_cycles')), '0', 'a real zero is a value');
  assert.doesNotMatch(seen(p.cardOf('battery_cycles')), /Not available/);

  // a value that arrives gets its row and leaves the line
  p.page.update(snap([fact('serial', 'machine', 'TEST-SN-1', 'text')]));
  assert.equal(p.value(p.row('serial')), 'TEST-SN-1');
  assert.doesNotMatch(seen(p.cardOf('sys_vendor')).split('Not available:')[1].toLowerCase(), /serial number/);
});

test('system info: the reason for each missing fact appears with the sources', async () => {
  const p = await mountInfo(snap());
  const reasons = {
    sys_vendor: ['prov.note.needs_root', 'info.secure_boot_why'],
    uptime: ['prov.note.use_hints', 'info.memory_date_why'],
    disk_hours: ['prov.note.no_interface', 'info.gpu_load_hours_why'],
  };
  const why = (key) => p.word(key).replace(/\.$/, '');
  for (const [card, keys] of Object.entries(reasons)) {
    for (const key of keys) assert.ok(!seen(p.cardOf(card)).includes(why(key)), `${key} is hidden at first`);
  }
  await click(p.sourcesButton());
  for (const [card, keys] of Object.entries(reasons)) {
    for (const key of keys) assert.ok(seen(p.cardOf(card)).includes(why(key)), `${key} is shown`);
  }
});

/* ---- drivers ---- */

test('drivers: short maker names, no bracketed codes, the version only when it is not the kernel\'s', async () => {
  const p = await mountInfo(snap());
  const names = p.rows('driver').map(seen).join('\n');
  assert.doesNotMatch(names, /Corporation|Co\., Ltd|\bInc\b|Advanced Micro Devices|Semiconductor|Technology/);
  assert.doesNotMatch(names, /[[\]]/);
  assert.match(seen(driverRow(p, 'i915')), /Intel/);
  assert.match(seen(driverRow(p, 'nvidia')), /NVIDIA.*(TD999M|GeForce RTX 9999)|(TD999M|GeForce RTX 9999).*NVIDIA/);
  assert.match(seen(driverRow(p, 'amdgpu')), /AMD.*(Testpoint|Radeon 999M)/);
  assert.match(seen(driverRow(p, 'r8169')), /Realtek/);
  assert.match(seen(driverRow(p, 'nvme')), /Micron/);

  for (const driver of ['i915', 'amdgpu', 'iwlwifi', 'r8169', 'snd_hda_intel']) {
    assert.ok(!seen(driverRow(p, driver)).includes('7.3.9'), `${driver}: the kernel already says its version`);
  }
  assert.match(seen(driverRow(p, 'nvidia')), /620\.85\.02/);
  assert.match(seen(driverRow(p, 'nvme')), /1\.0/);
  assert.match(seen(driverRow(p, 'btusb')), /0\.8/);
  assert.ok(seen(p.row('kernel')).includes(KERNEL), 'the kernel row keeps its release');
});

test('drivers: the everyday devices are listed, the rest waits behind "Show all devices (N)"', async () => {
  const p = await mountInfo(snap());
  const hidden = ['PCIe Root Port #9', 'xHCI Host Controller', 'Test Series SMBus', 'I2C Controller', 'Shared SRAM', 'Spare Audio'];
  assert.equal(p.rows('driver').length, LISTED.length);
  for (const name of hidden) assert.ok(!seen(p.root).includes(name), `${name} is not listed at first`);
  // a network card is listed even when its name calls it a controller
  driverRow(p, 'r8169');

  const button = p.allButton(TOTAL);
  assert.equal(button.textContent.trim(), `Show all devices (${TOTAL})`);
  assert.equal(button.getAttribute('type'), 'button');
  assert.notEqual(button.getAttribute('tabindex'), '-1');
  await click(button);
  assert.equal(p.rows('driver').length, TOTAL);
  for (const name of hidden) assert.ok(seen(p.root).includes(name), `${name} is listed`);

  p.page.update(snap());
  await flush();
  assert.equal(p.rows('driver').length, TOTAL, 'a tick does not fold the list again');
  assert.equal(p.calls.filter((c) => c === 'getDrivers').length, 1, 'nothing is read again');
});

test('drivers: a long name is cut with an ellipsis, and the button lets it be read in full', async () => {
  const p = await mountInfo(snap());
  // true while some part of the name is cut, by the style sheet or in the text itself
  const cut = () => {
    const row = driverRow(p, 'nvme');
    return chunks(row).filter((c) => !c.el.closest('[data-v25-info-value]')).some((part) => {
      if (/…|\.\.\./.test(part.text)) return true;
      for (let n = part.el; n && n !== row.parentNode; n = n.parentNode) {
        if (css(n, 'text-overflow') === 'ellipsis') return noWrap(part.el) && /hidden|clip/.test(css(n, 'overflow'));
      }
      return false;
    });
  };
  assert.match(seen(driverRow(p, 'nvme')), /Micron/);
  assert.ok(cut(), 'cut with an ellipsis');

  await click(p.allButton(TOTAL));
  await click(p.sourcesButton());
  assert.ok(seen(driverRow(p, 'nvme')).includes(LONG_TAIL), 'the whole name is there');
  assert.equal(cut(), false, 'and it is no longer cut');
});

test('system info: in the 8 languages a fact stays name and value, and the new texts are translated', async () => {
  const texts = {};
  for (const lang of LANGS) {
    const p = await mountInfo(snap(), { lang });
    const row = p.row('bios_date');
    assert.equal(lettersLeft(seen(row), p.word('prov.f.bios_date').toLowerCase(), '2026-08-12'), '', `${lang}: ${seen(row)}`);
    const sources = p.sourcesButton();
    const line = seen(p.cardOf('sys_vendor'));
    const name = nameOf(p, 'serial');
    assert.ok(line.toLowerCase().includes(name), `${lang}: the serial number is named`);
    texts[lang] = {
      show: sources.textContent.trim(),
      all: p.allButton(TOTAL).textContent.trim(),
      notAvailable: line.slice(0, line.toLowerCase().indexOf(name)).split(' ').slice(-3).join(' '),
    };
    await click(sources);
    texts[lang].hide = sources.textContent.trim();
    for (const part of chunks(p.root)) {
      assert.doesNotMatch(part.text, /^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/, `${lang}: raw text key on screen`);
    }
  }
  assert.equal(texts.en.show, 'Show sources');
  for (const lang of LANGS.slice(1)) {
    for (const [key, text] of Object.entries(texts[lang])) {
      assert.ok(text, `${key} in ${lang}`);
      assert.notEqual(text, texts.en[key], `${key} is translated to ${lang}`);
    }
    assert.doesNotMatch(texts[lang].notAvailable, /Not available/, lang);
  }
});

/* ---- demo data ---- */

test('demo data shows the case: missing facts, long maker names and devices behind the button', async () => {
  const script = path.join(ROOT_DIR, 'scripts', 'visual-regression.py');
  const code = 'import json,runpy,sys; m=runpy.run_path(sys.argv[1], run_name="visual"); '
    + 'sys.stdout.write(json.dumps(m["PRELOAD_STUB_JS"]))';
  const run = spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-I', '-c', code, script], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const window = { addEventListener() {} };
  vm.runInNewContext(JSON.parse(run.stdout), { window, localStorage: { setItem() {} }, console: {} });
  const drivers = JSON.parse(JSON.stringify(await window.rog.getDrivers()));
  const { snapshots } = require(path.join(RENDERER_DIR, 'v25-summary.js')).buildDemoFixture();

  assert.ok(drivers.drivers.some((d) => /Corporation|Inc\b|Co\., Ltd/.test(d.device) && d.device.length > 40), 'a long maker name');
  const p = await mountInfo(snapshots[snapshots.length - 1], { drivers });
  assert.match(seen(p.root), /Not available:/);
  const facts = p.root.querySelectorAll('[data-v25-info-row]').filter(visible)
    .filter((r) => !['version', 'distro', 'kernel', 'driver', 'display'].includes(r.getAttribute('data-v25-info-row')));
  assert.ok(facts.length >= 3, 'several facts of the machine have a value');
  assert.ok(p.rows('driver').length < drivers.drivers.length, 'some devices wait behind the button');
  await click(p.allButton(drivers.drivers.length));
  assert.equal(p.rows('driver').length, drivers.drivers.length);
});

/* ---- fan curve table ---- */

function fanTable() {
  const dom = createDom('page-fan1');
  const Fans = require(path.join(RENDERER_DIR, 'v25-page-fans.js'));
  const curve = { temps: [30, 40, 50, 60, 70, 80, 90, 100], pwms: [0, 26, 51, 89, 128, 179, 217, 255] };
  Fans.createFanPage({
    index: 0,
    container: dom.container,
    document: dom.doc,
    rog: {},
    storage: { getItem: () => null, setItem() {}, removeItem() {} },
    snapshot: {
      cpu: { name: 'Test CPU', temp: 61, package: 61 },
      fans: [{ label: 'cpu_fan', rpm: 3200, percent: 45, cap: 6500, max_rpm: 7000 }],
    },
    fanCfg: { profile: 'balanced', curves: { cpu: curve }, cap: { cpu: 6500 } },
  });
  const table = dom.container.querySelector('table');
  const heads = table.querySelectorAll('th');
  const cells = table.querySelectorAll('td');
  const boxes = table.querySelectorAll('input');
  assert.deepEqual([heads.length, cells.length, boxes.length], [3, 24, 16], 'the table has its eight points');
  return { container: dom.container, table, heads, cells, boxes };
}

test('fan curve table: headings, boxes, the numbers in them and the estimated RPM are centred', () => {
  const { container, heads, cells, boxes } = fanTable();
  for (const el of heads) assert.equal(css(el, 'text-align', true), 'center', `heading "${el.textContent}"`);
  for (const el of cells) assert.equal(css(el, 'text-align', true), 'center', `cell "${el.textContent}"`);
  for (const box of boxes) {
    assert.equal(css(box, 'text-align'), 'center', 'the number inside the box');
    if (css(box, 'display') === 'block') assert.match(css(box, 'margin'), /auto/, 'the box itself is centred');
  }
  // name and value facts are compared down a list: they stay on the right
  const facts = container.querySelectorAll('.v25-kv-val');
  assert.ok(facts.length > 0);
  for (const el of facts) assert.equal(css(el, 'text-align', true), 'right');
});

test('fan curve table: the three columns have the same width', () => {
  const { table, heads } = fanTable();
  const widths = [...table.querySelectorAll('col'), ...heads].map((el) => css(el, 'width')).filter(Boolean);
  if (css(table, 'table-layout') === 'fixed') {
    assert.ok(new Set(widths).size <= 1, `no column is given its own width: ${widths.join(', ')}`);
  } else {
    assert.equal(widths.length, 3, 'a fixed layout, or the same percentage on the three columns');
    assert.match(widths[0], /^33(\.\d+)?%$/);
    assert.equal(new Set(widths).size, 1);
  }
});
