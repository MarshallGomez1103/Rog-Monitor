'use strict';
// Unit, DOM interaction, and accessibility coverage for the v25 shell module.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SHELL_PATH = path.join(__dirname, '..', 'renderer', 'v25-shell.js');
const S = require(SHELL_PATH);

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
  const re = /([\w-]+)(?:="([^"]*)")?/g;
  let m;
  while ((m = re.exec(raw))) {
    attrs[m[1]] = m[2] !== undefined ? decodeEntities(m[2]) : '';
  }
  return attrs;
}

function createFakeDom(opts = {}) {
  const docListeners = {};
  let doc;

  class TextNode {
    constructor(text) {
      this.nodeType = 3;
      this.parentNode = null;
      this._text = text;
    }
    get textContent() { return this._text; }
    set textContent(v) { this._text = String(v ?? ''); }
  }

  class FakeElement {
    constructor(tag, attrs = {}) {
      this.nodeType = 1;
      this.tagName = tag.toUpperCase();
      this.attrs = { ...attrs };
      this.children = [];
      this.childNodes = [];
      this.parentNode = null;
      this._hidden = 'hidden' in this.attrs;
      this.listeners = {};
      const self = this;
      this.classList = {
        contains: (c) => self._classes().includes(c),
        add: (...cs) => {
          const list = self._classes();
          for (const c of cs) if (c && !list.includes(c)) list.push(c);
          self.attrs.class = list.join(' ');
        },
        remove: (...cs) => {
          const next = self._classes().filter((c) => !cs.includes(c));
          if (next.length) self.attrs.class = next.join(' ');
          else delete self.attrs.class;
        },
      };
    }

    _classes() {
      return (this.attrs.class || '').split(/\s+/).filter(Boolean);
    }

    get isConnected() {
      for (let cur = this; cur; cur = cur.parentNode) {
        if (cur === doc.body || cur === doc.documentElement) return true;
      }
      return false;
    }

    get hidden() { return this._hidden; }
    set hidden(v) { this._hidden = Boolean(v); }

    get id() { return this.attrs.id || ''; }

    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
    }

    setAttribute(name, val) {
      this.attrs[name] = String(val);
      if (name === 'hidden') this._hidden = true;
    }

    removeAttribute(name) {
      delete this.attrs[name];
      if (name === 'hidden') this._hidden = false;
    }

    appendChild(node) {
      node.parentNode = this;
      this.childNodes.push(node);
      if (node.nodeType === 1) this.children.push(node);
      return node;
    }

    _clearChildren() {
      for (const n of this.childNodes) n.parentNode = null;
      this.childNodes = [];
      this.children = [];
    }

    get textContent() {
      return this.childNodes.map((n) => n.textContent).join('');
    }

    set textContent(v) {
      this._clearChildren();
      const s = String(v ?? '');
      if (s) this.appendChild(new TextNode(s));
    }

    set innerHTML(html) {
      this._clearChildren();
      const stack = [this];
      const tokenRe = /<(\/)?([a-zA-Z][\w-]*)([^>]*)>|([^<]+)/g;
      let m;
      while ((m = tokenRe.exec(String(html || '')))) {
        if (m[4] !== undefined) {
          const text = decodeEntities(m[4]);
          if (text) stack[stack.length - 1].appendChild(new TextNode(text));
          continue;
        }
        const isClose = Boolean(m[1]);
        const tag = m[2].toLowerCase();
        if (isClose) {
          if (stack.length > 1 && stack[stack.length - 1].tagName === tag.toUpperCase()) {
            stack.pop();
          }
          continue;
        }
        const el = new FakeElement(tag, parseAttrs(m[3] || ''));
        stack[stack.length - 1].appendChild(el);
        if (!/\/\s*$/.test(m[3] || '')) stack.push(el);
      }
    }

    matches(selector) {
      return selector.split(',').map((s) => s.trim()).filter(Boolean).some((part) => {
        let rest = part;
        const tagM = /^([a-zA-Z][\w-]*)/.exec(rest);
        if (tagM) {
          if (this.tagName !== tagM[1].toUpperCase()) return false;
          rest = rest.slice(tagM[0].length);
        }
        for (const idM of rest.matchAll(/#([\w-]+)/g)) {
          if (this.attrs.id !== idM[1]) return false;
        }
        for (const clsM of rest.matchAll(/\.([\w-]+)/g)) {
          if (!this.classList.contains(clsM[1])) return false;
        }
        for (const attrM of rest.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)) {
          const actual = this.getAttribute(attrM[1]);
          if (actual === null) return false;
          if (attrM[2] !== undefined && actual !== attrM[2]) return false;
        }
        return true;
      });
    }

    closest(selector) {
      for (let cur = this; cur && cur.nodeType === 1; cur = cur.parentNode) {
        if (cur.matches(selector)) return cur;
      }
      return null;
    }

    contains(node) {
      for (let cur = node; cur; cur = cur.parentNode) {
        if (cur === this) return true;
      }
      return false;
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

    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }

    addEventListener(type, fn) {
      (this.listeners[type] = this.listeners[type] || []).push(fn);
    }

    removeEventListener(type, fn) {
      const list = this.listeners[type];
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    }

    focus() {
      doc.activeElement = this;
    }
  }

  doc = {
    documentElement: new FakeElement('html', { lang: opts.lang || 'en' }),
    body: new FakeElement('body'),
    activeElement: null,
    getElementById(id) {
      const stack = [this.body];
      while (stack.length) {
        const cur = stack.shift();
        if (cur.attrs && cur.attrs.id === id) return cur;
        stack.unshift(...cur.children);
      }
      return null;
    },
    addEventListener(type, fn) {
      (docListeners[type] = docListeners[type] || []).push(fn);
    },
    removeEventListener(type, fn) {
      const list = docListeners[type];
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    querySelectorAll(selector) {
      return this.body.querySelectorAll(selector);
    },
  };

  doc.documentElement.lang = opts.lang || 'en';
  doc.documentElement.appendChild(doc.body);
  doc.activeElement = doc.body;

  const container = new FakeElement('div', { id: 'shell-root' });
  doc.body.appendChild(container);

  function makeStorage(initial = {}) {
    const map = new Map(Object.entries(initial).map(([k, v]) => [String(k), String(v)]));
    return {
      getItem: (k) => (map.has(k) ? map.get(k) : null),
      setItem: (k, v) => { map.set(String(k), String(v)); },
      dump: () => Object.fromEntries(map),
    };
  }

  function dispatch(target, type, extra = {}) {
    const ev = {
      type,
      target,
      defaultPrevented: false,
      cancelBubble: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.cancelBubble = true; },
      ...extra,
    };
    for (let cur = target; cur && !ev.cancelBubble; cur = cur.parentNode) {
      const list = cur.listeners && cur.listeners[type];
      if (list) for (const fn of list.slice()) fn(ev);
    }
    if (!ev.cancelBubble) {
      for (const fn of (docListeners[type] || []).slice()) fn(ev);
    }
    return ev;
  }

  const historyCalls = [];
  const win = {
    location: {
      href: opts.href || 'http://localhost/index.html',
      search: opts.search || '',
    },
    history: {
      replaceState(_state, _title, url) {
        historyCalls.push(url);
        const qIdx = url.indexOf('?');
        win.location.search = qIdx >= 0 ? url.slice(qIdx) : '';
      },
    },
  };

  const storage = makeStorage(opts.storageInitial);
  return { doc, win, container, storage, dispatch, historyCalls };
}

test('V25_GROUPS (7), V25_PAGES (26), ICONS, and iconSvg()', () => {
  assert.equal(S.V25_GROUPS.length, 7);
  assert.equal(S.V25_PAGES.length, 26);

  const groupIds = new Set(S.V25_GROUPS.map((g) => g.id));
  const pageIds = new Set();
  for (const page of S.V25_PAGES) {
    assert.ok(groupIds.has(page.group), `page ${page.id} references valid group ${page.group}`);
    assert.ok(Object.prototype.hasOwnProperty.call(S.ICONS, page.icon), `icon ${page.icon} exists in ICONS`);
    assert.ok(!pageIds.has(page.id), `duplicate page id ${page.id}`);
    pageIds.add(page.id);
  }

  const cpuSvg = S.iconSvg('cpu', 18);
  assert.match(cpuSvg, /^<svg\b[^>]*width="18"[^>]*height="18"[^>]*aria-hidden="true">/);
  assert.ok(cpuSvg.includes(`d="${S.ICONS.cpu}"`));

  const fallbackSvg = S.iconSvg('nonexistent-icon', -4);
  assert.match(fallbackSvg, /width="16" height="16"/);
  assert.match(fallbackSvg, /aria-hidden="true"/);
  assert.ok(fallbackSvg.includes(`d="${S.ICONS.info}"`));
});

test('visiblePages() preserves defaults on null/empty and filters GPU, disks, fans, and battery', () => {
  assert.equal(S.visiblePages(null).length, 26);
  assert.equal(S.visiblePages(undefined).length, 26);
  assert.equal(S.visiblePages({}).length, 26);
  assert.equal(S.visiblePages({ data: {} }).length, 26);

  const has = (snap, id) => S.visiblePages(snap).some((p) => p.id === id);

  assert.equal(has({ gpus: [{ name: 'iGPU' }] }, 'g1'), false);
  assert.equal(has({ gpus: [{ name: 'iGPU' }, { name: 'dGPU' }] }, 'g1'), true);
  assert.equal(has({ data: { gpu: { count: 1 } } }, 'g1'), false);
  assert.equal(has({ data: { gpu: { devices: [{}, {}] } } }, 'g1'), true);

  assert.equal(has({ disk_io: [] }, 'd0'), false);
  assert.equal(has({ disk_io: [] }, 'd1'), false);
  assert.equal(has({ disk_io: [{ dev: 'nvme0n1' }] }, 'd0'), true);
  assert.equal(has({ disk_io: [{ dev: 'nvme0n1' }] }, 'd1'), false);
  assert.equal(has({ sys: { disks: [{ dev: 'nvme0n1' }, { dev: 'nvme1n1' }] } }, 'd1'), true);

  assert.equal(has({ fans: [] }, 'fan1'), false);
  assert.equal(has({ fans: [] }, 'fan2'), false);
  assert.equal(has({ fans: [] }, 'fan3'), false);
  assert.equal(has({ fans: [{ rpm: 1800 }] }, 'fan1'), true);
  assert.equal(has({ fans: [{ rpm: 1800 }] }, 'fan2'), false);
  assert.equal(has({ fans: [{ rpm: 1800 }, { rpm: 2000 }] }, 'fan2'), true);
  assert.equal(has({ fans: [{ rpm: 1800 }, { rpm: 2000 }] }, 'fan3'), false);
  assert.equal(has({ fans: [{ rpm: 1 }, { rpm: 2 }, { rpm: 3 }] }, 'fan3'), true);

  assert.equal(has({ battery: null }, 'bat'), false);
  assert.equal(has({ battery: { present: false } }, 'bat'), false);
  assert.equal(has({ battery: { present: true, capacity: 80 } }, 'bat'), true);
});

test('sidebar lists the integrated and the dedicated GPU, each with its own numbers', () => {
  const igpu = { vendor: 'intel', kind: 'integrated', name: 'Intel UHD', util: 8, temp: null, power: 0.8 };
  const nvidia = { vendor: 'nvidia', name: 'RTX 4060', util: 3, temp: 58, power: 4 };
  const base = { cpu: { package: 50 }, cpu_watts: 20 };
  const read = (gpu) => {
    const snap = { ...base, gpu: { supported: [], ...gpu } };
    const items = S.buildSidebarModel(snap, 'sum').flatMap((g) => g.items);
    const row = (id) => { const i = items.find((x) => x.id === id); return i && [i.subtitle, i.value]; };
    const thumbs = S.extractThumbValues(snap);
    return { g0: row('g0'), g1: row('g1'), thermal: row('thermal')[1], energy: row('energy')[1], t0: thumbs.g0, t1: thumbs.g1 };
  };

  const both = read({ igpu, active: nvidia });
  assert.deepEqual(both, {
    g0: ['Intel UHD', '8 %'], g1: ['RTX 4060', '3 % · 58 °C'], thermal: '58 °C', energy: '24 W', t0: 8, t1: 3,
  });

  // A list of cards that starts with the integrated one must not hide the active card's power.
  assert.equal(read({ gpus: [{ ...igpu, power: 4 }, nvidia], igpu, active: { ...nvidia, power: 60 } }).energy, '80 W');

  // Asleep: the page stays listed and never borrows the integrated numbers.
  const asleep = read({ igpu, active: null, info: { reason_code: 'dgpu_asleep' } });
  assert.deepEqual(asleep.g0, ['Intel UHD', '8 %']);
  assert.deepEqual(asleep.g1, ['Dedicated', '']);
  assert.equal(asleep.t1, null);

  // No NVIDIA in the machine: one GPU, one page.
  assert.equal(read({ igpu, active: null, info: { reason_code: 'no_nvidia' } }).g1, undefined);

  // Only the NVIDIA: its numbers sit on the page that can show them.
  const only = read({ active: nvidia });
  assert.equal(only.g0, undefined);
  assert.deepEqual(only.g1, ['RTX 4060', '3 % · 58 °C']);
  assert.equal(only.thermal, both.thermal);
  assert.equal(only.energy, both.energy);
});

test('buildSidebarModel() builds ordered groups, translates labels, marks active page, and formats metrics', () => {
  const snap = {
    cpu: { model: 'Ryzen 9', usage: 42.4, package: 68.2 },
    sys: { ram_used_gb: 12.34, ram_total_gb: 32, ram_percent: 38.6, rx_mbps: 4.5, disk_io: [{ dev: 'nvme0n1', busy_pct: 12, temp: 41 }] },
    gpus: [{ name: 'Radeon', util: 15, temp: 52, power: 11 }],
    fans: [{ rpm: 2100, percent: 35 }],
    battery: { present: true, capacity: 87, on_ac: true },
    cpu_watts: 18,
    asus_profile: 'Balanced',
  };

  const t = (key, fallback) => (key === 'v25.group.overview' ? 'Home Group' : fallback);
  const groups = S.buildSidebarModel(snap, 'cpu', t);

  assert.equal(groups.length, 7);
  assert.equal(groups[0].label, 'Home Group');

  const items = groups.flatMap((g) => g.items);
  assert.equal(items.filter((i) => i.active).length, 1);
  assert.equal(items.find((i) => i.id === 'cpu').active, true);
  assert.equal(items.find((i) => i.id === 'cpu').value, '42 % · 68 °C');
  assert.equal(items.find((i) => i.id === 'mem').subtitle, '12.3 / 32 GiB');
  assert.equal(items.find((i) => i.id === 'mem').value, '39 %');
  assert.equal(items.find((i) => i.id === 'd0').title, 'Disk 0');
  assert.equal(items.find((i) => i.id === 'energy').value, '29 W');
  assert.equal(items.find((i) => i.id === 'g1'), undefined);
});

test('nextThemeInCycle() cycles neon -> dark -> light -> neon and falls back on unknown', () => {
  assert.equal(S.nextThemeInCycle('neon'), 'dark');
  assert.equal(S.nextThemeInCycle('dark'), 'light');
  assert.equal(S.nextThemeInCycle('light'), 'neon');
  assert.equal(S.nextThemeInCycle('unknown-theme'), 'neon');
  assert.equal(S.nextThemeInCycle(null), 'neon');
});

test('createShell() sidebar toggle persists localStorage, updates ARIA/hidden, and manages focus', () => {
  const { doc, win, container, storage, dispatch } = createFakeDom();
  const shell = S.createShell({ document: doc, window: win, container, storage });

  const sidebar = doc.getElementById('v25-sidebar');
  const openBtn = doc.getElementById('v25-sidebar-open-btn');

  assert.equal(shell.sidebarOpen, true);
  assert.equal(sidebar.hidden, false);
  assert.equal(sidebar.getAttribute('aria-hidden'), 'false');
  assert.equal(openBtn.getAttribute('aria-expanded'), 'true');
  assert.equal(openBtn.hidden, false);

  dispatch(openBtn, 'click');
  assert.equal(shell.sidebarOpen, false);
  assert.equal(storage.getItem('v25SidebarOpen'), 'false');
  assert.equal(sidebar.hidden, true);
  assert.equal(sidebar.getAttribute('aria-hidden'), 'true');
  assert.equal(openBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(openBtn.hidden, false);
  assert.ok(doc.activeElement === openBtn);

  dispatch(openBtn, 'click');
  assert.equal(shell.sidebarOpen, true);
  assert.equal(storage.getItem('v25SidebarOpen'), 'true');
  assert.equal(sidebar.hidden, false);
  assert.equal(sidebar.getAttribute('aria-hidden'), 'false');
  assert.equal(openBtn.getAttribute('aria-expanded'), 'true');
  assert.equal(openBtn.hidden, false);
  assert.ok(doc.activeElement === openBtn);

  // Respects persisted closed state on startup
  const closedEnv = createFakeDom({ storageInitial: { v25SidebarOpen: 'false' } });
  const closedShell = S.createShell({
    document: closedEnv.doc,
    window: closedEnv.win,
    container: closedEnv.container,
    storage: closedEnv.storage,
  });
  assert.equal(closedShell.sidebarOpen, false);
  assert.equal(closedEnv.doc.getElementById('v25-sidebar').hidden, true);
  assert.equal(closedEnv.doc.getElementById('v25-sidebar-open-btn').getAttribute('aria-expanded'), 'false');

  shell.destroy();
  closedShell.destroy();
});

test('createShell() navigate() updates ARIA current, roving tabindex, live region, view containers, and fallback', () => {
  const { doc, win, container, storage } = createFakeDom();
  // no page uses the old workspace by default any more
  const shell = S.createShell({ document: doc, window: win, container, storage, v25Pages: ['sum', 'cpu', 'cred'] });

  const sumPage = doc.getElementById('page-sum');
  const cpuPage = doc.getElementById('page-cpu');
  const credPage = doc.getElementById('page-cred');
  const legacyHost = doc.getElementById('legacy-workspace');
  const routeLive = doc.getElementById('v25-route-live');

  assert.equal(routeLive.getAttribute('aria-live'), 'polite');
  assert.equal(sumPage.hidden, false);
  assert.equal(cpuPage.hidden, true);
  assert.equal(credPage.hidden, true);
  assert.equal(legacyHost.hidden, true);

  assert.equal(shell.navigate('cpu'), 'cpu');
  assert.equal(shell.activePage, 'cpu');
  assert.equal(routeLive.textContent, 'CPU');
  assert.equal(sumPage.hidden, true);
  assert.equal(cpuPage.hidden, false);
  assert.equal(credPage.hidden, true);
  assert.equal(legacyHost.hidden, true);
  assert.equal(legacyHost.getAttribute('data-v25-page'), null);
  assert.equal(win.location.search, '?page=cpu');

  const allItems = doc.querySelectorAll('.v25-it');
  const cpuItem = allItems.find((el) => el.getAttribute('data-v25-page') === 'cpu');
  const sumItem = allItems.find((el) => el.getAttribute('data-v25-page') === 'sum');
  assert.equal(cpuItem.getAttribute('aria-current'), 'page');
  assert.equal(cpuItem.classList.contains('on'), true);
  assert.equal(cpuItem.getAttribute('tabindex'), '0');
  assert.equal(sumItem.getAttribute('aria-current'), null);
  assert.equal(sumItem.classList.contains('on'), false);
  assert.equal(sumItem.getAttribute('tabindex'), '-1');

  assert.equal(shell.navigate('light'), 'light');
  assert.equal(shell.activePage, 'light');
  assert.equal(sumPage.hidden, true);
  assert.equal(cpuPage.hidden, true);
  assert.equal(credPage.hidden, true);
  assert.equal(legacyHost.hidden, false);
  assert.equal(legacyHost.getAttribute('data-v25-page'), 'light');
  assert.equal(win.location.search, '?page=light');

  assert.equal(shell.navigate('cred'), 'cred');
  assert.equal(credPage.hidden, false);
  assert.equal(sumPage.hidden, true);
  assert.equal(cpuPage.hidden, true);
  assert.equal(legacyHost.hidden, true);
  assert.equal(legacyHost.getAttribute('data-v25-page'), null);
  assert.equal(routeLive.textContent, 'Credits');

  // Invalid page ID falls back to 'sum'
  assert.equal(shell.navigate('does-not-exist'), 'sum');
  assert.equal(shell.activePage, 'sum');
  assert.equal(sumPage.hidden, false);
  assert.equal(cpuPage.hidden, true);
  assert.equal(credPage.hidden, true);
  assert.equal(legacyHost.hidden, true);
  assert.equal(routeLive.textContent, 'Summary');

  shell.destroy();
});

test('createShell() sidebar keyboard roving tabindex and Enter/Space activation', () => {
  const { doc, win, container, storage, dispatch } = createFakeDom();
  const shell = S.createShell({ document: doc, window: win, container, storage });
  const items = doc.querySelectorAll('.v25-it');
  assert.ok(items.length >= 4);

  items[0].focus();
  const evDown = dispatch(items[0], 'keydown', { key: 'ArrowDown' });
  assert.equal(evDown.defaultPrevented, true);
  assert.equal(doc.activeElement, items[1]);
  assert.equal(items[1].getAttribute('tabindex'), '0');
  assert.equal(items[0].getAttribute('tabindex'), '-1');
  assert.equal(shell.activePage, 'sum');

  dispatch(items[1], 'keydown', { key: 'End' });
  assert.equal(doc.activeElement, items[items.length - 1]);
  assert.equal(items[items.length - 1].getAttribute('tabindex'), '0');

  dispatch(items[items.length - 1], 'keydown', { key: 'ArrowDown' });
  assert.equal(doc.activeElement, items[0]);

  dispatch(items[0], 'keydown', { key: 'ArrowUp' });
  assert.equal(doc.activeElement, items[items.length - 1]);

  dispatch(items[items.length - 1], 'keydown', { key: 'Home' });
  assert.equal(doc.activeElement, items[0]);

  dispatch(items[0], 'keydown', { key: 'ArrowDown' });
  const evEnter = dispatch(items[1], 'keydown', { key: 'Enter' });
  assert.equal(evEnter.defaultPrevented, true);
  assert.equal(shell.activePage, items[1].getAttribute('data-v25-page'));

  dispatch(items[1], 'keydown', { key: 'ArrowDown' });
  const evSpace = dispatch(items[2], 'keydown', { key: ' ' });
  assert.equal(evSpace.defaultPrevented, true);
  assert.equal(shell.activePage, items[2].getAttribute('data-v25-page'));

  shell.destroy();
});

test('createShell() overflow menu handles toggle, Arrow/Home/End navigation, Escape focus restore, and outside click', () => {
  const { doc, win, container, storage, dispatch } = createFakeDom();
  const actions = [];
  const shell = S.createShell({
    document: doc,
    window: win,
    container,
    storage,
    onMenuAction: (id) => actions.push(id),
  });

  const moreBtn = doc.getElementById('v25-more-btn');
  const moreMenu = doc.getElementById('v25-more-menu');
  const menuItems = moreMenu.querySelectorAll('[role="menuitem"]');
  assert.ok(menuItems.length >= 3);
  assert.equal(moreMenu.hidden, true);
  assert.equal(moreBtn.getAttribute('aria-expanded'), 'false');

  // Open via button click
  dispatch(moreBtn, 'click');
  assert.equal(shell.moreOpen, true);
  assert.equal(moreMenu.hidden, false);
  assert.equal(moreBtn.getAttribute('aria-expanded'), 'true');

  // Keyboard navigation inside menu
  menuItems[0].focus();
  dispatch(menuItems[0], 'keydown', { key: 'ArrowDown' });
  assert.equal(doc.activeElement, menuItems[1]);
  dispatch(menuItems[1], 'keydown', { key: 'End' });
  assert.equal(doc.activeElement, menuItems[menuItems.length - 1]);
  dispatch(menuItems[menuItems.length - 1], 'keydown', { key: 'ArrowUp' });
  assert.equal(doc.activeElement, menuItems[menuItems.length - 2]);
  dispatch(menuItems[menuItems.length - 2], 'keydown', { key: 'Home' });
  assert.equal(doc.activeElement, menuItems[0]);

  // Escape closes menu and restores focus to #v25-more-btn
  const escEv = dispatch(menuItems[0], 'keydown', { key: 'Escape' });
  assert.equal(escEv.defaultPrevented, true);
  assert.equal(shell.moreOpen, false);
  assert.equal(moreMenu.hidden, true);
  assert.equal(moreBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(doc.activeElement, moreBtn);

  // Outside click closes menu without returning focus to #v25-more-btn
  dispatch(moreBtn, 'click');
  assert.equal(shell.moreOpen, true);
  const mainEl = doc.getElementById('v25-main');
  mainEl.focus();
  dispatch(mainEl, 'click');
  assert.equal(shell.moreOpen, false);
  assert.equal(moreMenu.hidden, true);
  assert.equal(doc.activeElement, mainEl);

  // Clicking a page-backed menu item closes menu, navigates, and notifies callback
  dispatch(moreBtn, 'click');
  const credItem = menuItems.find((el) => el.getAttribute('data-v25-action') === 'cred');
  dispatch(credItem, 'click');
  assert.equal(shell.moreOpen, false);
  assert.equal(shell.activePage, 'cred');
  assert.deepEqual(actions, ['cred']);

  shell.destroy();
});

test('createShell() preserves .v25-thumb-slot nodes on 1 Hz updates and rebuilds when devices change', () => {
  const { doc, win, container, storage } = createFakeDom();
  let rebuildCount = 0;
  const baseSnap = {
    gpus: [{ name: 'iGPU', util: 10, temp: 45 }],
    disk_io: [{ dev: 'nvme0n1', busy_pct: 5, temp: 36 }],
    fans: [{ rpm: 1800, percent: 30 }],
    battery: { present: true, capacity: 90, on_ac: true },
    cpu: { model: 'Ryzen 9', usage: 20, package: 55 },
  };

  const shell = S.createShell({
    document: doc,
    window: win,
    container,
    storage,
    snapshot: baseSnap,
    onSidebarRebuild: () => { rebuildCount += 1; },
  });

  const cpuSlotBefore = shell.getThumbSlot('cpu');
  const g0SlotBefore = shell.getThumbSlot('g0');
  assert.ok(cpuSlotBefore);
  assert.ok(g0SlotBefore);
  assert.ok(shell.getThumbSlot('sum'));
  assert.equal(shell.getThumbSlot('g1'), null);

  // 1 Hz tick with unchanged visible devices preserves slot nodes in place
  const rebuiltSame = shell.updateSnapshot({
    ...baseSnap,
    cpu: { model: 'Ryzen 9', usage: 77, package: 74 },
  });
  assert.equal(rebuiltSame, false);
  assert.equal(rebuildCount, 0);
  assert.equal(shell.getThumbSlot('cpu'), cpuSlotBefore);
  assert.equal(shell.getThumbSlot('g0'), g0SlotBefore);
  const cpuLink = doc.querySelectorAll('.v25-it').find((el) => el.getAttribute('data-v25-page') === 'cpu');
  assert.equal(cpuLink.querySelector('.v25-it-val').textContent, '77 % · 74 °C');

  // Device topology change (second GPU appears) rebuilds sidebar and triggers onSidebarRebuild
  const rebuiltChanged = shell.updateSnapshot({
    ...baseSnap,
    gpus: [{ name: 'iGPU', util: 10, temp: 45 }, { name: 'dGPU', util: 50, temp: 62 }],
  });
  assert.equal(rebuiltChanged, true);
  assert.equal(rebuildCount, 1);
  assert.equal(cpuSlotBefore.isConnected, false);
  const cpuSlotAfter = shell.getThumbSlot('cpu');
  assert.ok(cpuSlotAfter);
  assert.notEqual(cpuSlotAfter, cpuSlotBefore);
  assert.ok(shell.getThumbSlot('g1'));

  // Disappearing active page falls back to 'sum'
  shell.navigate('g1');
  assert.equal(shell.activePage, 'g1');
  shell.updateSnapshot(baseSnap);
  assert.equal(shell.activePage, 'sum');
  assert.equal(rebuildCount, 2);

  shell.destroy();
});

test('static and rendered <button> elements in v25-shell.js always have an accessible name', () => {
  const src = fs.readFileSync(SHELL_PATH, 'utf8');
  const re = /<button\b([^>]*)>([^]*?)<\/button>/g;
  const badStatic = [];
  let m;
  while ((m = re.exec(src))) {
    const attrs = m[1];
    const innerText = m[2].replace(/<[^>]+>/g, '').trim();
    const hasAttrName = /\b(aria-label|aria-labelledby|title)=/.test(attrs);
    if (!innerText && !hasAttrName) badStatic.push(`<button${attrs}>`);
  }
  assert.deepEqual(badStatic, []);

  const markup = S.renderShellMarkup({}, S.buildSidebarModel(null, 'sum'));
  const badRendered = [];
  const renderedRe = /<button\b([^>]*)>([^]*?)<\/button>/g;
  while ((m = renderedRe.exec(markup))) {
    const attrs = m[1];
    const innerText = m[2].replace(/<[^>]+>/g, '').trim();
    const hasAttrName = /\b(aria-label|aria-labelledby|title)=/.test(attrs);
    if (!innerText && !hasAttrName) badRendered.push(`<button${attrs}>`);
  }
  assert.deepEqual(badRendered, []);
});

test('extractThumbValues() extracts real NDJSON snapshot fields and handles empty disk_io fallback', () => {
  const snap = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', 'tests', 'fixtures', 'snapshot-v1.json'), 'utf8'));
  const vals = S.extractThumbValues(snap);
  assert.equal(vals.cpu, 3.4);
  assert.equal(vals.mem, 40);
  assert.equal(vals.g0, null); // the only GPU in this snapshot is a dedicated NVIDIA
  assert.equal(vals.g1, 2);
  assert.equal(vals.d0, 0);
  assert.equal(vals.fan1, 63);
  assert.equal(vals.fan2, 39);
  assert.equal(vals.fan3, 63);
  assert.equal(vals.bat, 80);
  assert.ok(typeof vals.wifi === 'number' && vals.wifi > 0);
  assert.ok(typeof vals.thermal === 'number' && vals.thermal >= 51);

  const winSnap = { sys: { disk_io: [], disks: [{ mount: 'C:\\', percent: 42 }] }, gpu: { active: { util: 11, temp: 49 } } };
  const pages = S.visiblePages(winSnap).map((p) => p.id);
  assert.ok(pages.includes('d0'));
  assert.equal(S.extractThumbValues(winSnap).d0, 42);
});

test('createShell() supports silent setProfile and refreshLabels()', () => {
  const { doc, win, container } = createFakeDom();
  let profileCalls = 0;
  let langMode = 'en';
  const t = (key, fb) => (key === 'v25.page.cred' ? (langMode === 'es' ? 'Créditos' : 'Credits') : fb);
  const shell = S.createShell({
    document: doc,
    window: win,
    container,
    t,
    menuItems: [{ id: 'cred', labelKey: 'v25.page.cred', fallback: 'Credits' }],
    onProfileChange() { profileCalls += 1; },
  });
  shell.setProfile('performance', true);
  assert.equal(profileCalls, 0);
  assert.equal(doc.getElementById('v25-more-menu').children[0].textContent, 'Credits');
  langMode = 'es';
  shell.refreshLabels();
  assert.equal(doc.getElementById('v25-more-menu').children[0].textContent, 'Créditos');
  shell.destroy();
});

test('visiblePages(), extractThumbValues(), and buildSidebarModel() dynamically add d2+ and vpn-* pages', () => {
  assert.equal(S.V25_PAGES.length, 26);
  const snap = {
    sys: {
      disks: [
        { block_dev: 'nvme0n1', busy_pct: 5, temp: 38 },
        { block_dev: 'nvme1n1', busy_pct: 12, temp: 42 },
        { block_dev: 'sda', model: 'Crucial MX500', busy_pct: 48, temp: 35 },
      ],
      net_ifaces: [
        { iface: 'wlan0', kind: 'wifi', vpn_kind: null, link_up: true, rx_kbs: 250, tx_kbs: 50 },
        { iface: 'enp4s0', kind: 'ethernet', vpn_kind: null, link_up: false, rx_kbs: 0, tx_kbs: 0 },
        { iface: 'tailscale0', kind: 'vpn', vpn_kind: 'tailscale', link_up: true, rx_kbs: 12.5, tx_kbs: 12.5 },
        { iface: 'wg0', kind: 'vpn', vpn_kind: 'wireguard', link_up: true, rx_kbs: 125, tx_kbs: 25 },
        { iface: 'tun0', kind: 'vpn', vpn_kind: 'openvpn', link_up: true, rx_kbs: 62.5, tx_kbs: 25 },
      ],
    },
  };
  const ids = S.visiblePages(snap).map((p) => p.id);
  assert.ok(ids.includes('d2'));
  assert.ok(ids.includes('vpn-tun0'));
  const thumbs = S.extractThumbValues(snap);
  assert.equal(thumbs.d2, 48);
  assert.ok(typeof thumbs['vpn-tun0'] === 'number' && thumbs['vpn-tun0'] > 0);
  const groups = S.buildSidebarModel(snap, 'vpn-tun0');
  const netItems = groups.find((g) => g.id === 'network').items;
  const tunItem = netItems.find((i) => i.id === 'vpn-tun0');
  assert.ok(tunItem);
  assert.equal(tunItem.title, 'tun0');
  assert.equal(tunItem.subtitle, 'OpenVPN');
  assert.equal(tunItem.value, '↓ 500 kb/s');
});


test('two disks of the same model are told apart in the sidebar by their label', () => {
  const disk = (label) => ({ dev: label, model: 'WD_BLACK SN850X 2000GB', label, percent: 40 });
  const groups = S.buildSidebarModel({ sys: { disks: [disk('home'), disk('Games')] } }, 'd0');
  const titles = groups.find((g) => g.id === 'performance').items.filter((i) => /^d\d$/.test(i.id)).map((i) => i.title);
  assert.deepEqual(titles, ['WD_BLACK SN850X 2000GB · home', 'WD_BLACK SN850X 2000GB · Games']);
});

test('extractDisks prioritizes disks order over disk_io (merging IO metrics by dev) and formats extra VPN subtitles', () => {
  const mixedSnap = {
    sys: {
      disks: [
        { dev: 'nvme1n1', mount: '/mnt/games', total_gb: 2000, percent: 60, temp: 44 },
        { dev: 'nvme0n1', mount: '/', total_gb: 500, percent: 40, temp: 39 },
      ],
      disk_io: [
        { dev: 'nvme0n1', busy_pct: 11, temp: 39 },
        { dev: 'nvme1n1', busy_pct: 73, temp: 44 },
        { dev: 'sda', busy_pct: 5, temp: 33 },
      ],
      net_ifaces: [
        { iface: 'wg0', kind: 'vpn', vpn_kind: 'wireguard', link_up: true, rx_kbs: 0, tx_kbs: 0 },
        { iface: 'wg1', kind: 'vpn', vpn_kind: 'wireguard', link_up: true, rx_kbs: 125, tx_kbs: 0 },
        { iface: 'nord0', kind: 'vpn', vpn_kind: null, link_up: true, rx_kbs: 0, tx_kbs: 0 },
      ],
    },
  };

  const ids = S.visiblePages(mixedSnap).map((p) => p.id);
  assert.ok(ids.includes('d0'));
  assert.ok(ids.includes('d1'));
  assert.ok(!ids.includes('d2'), 'unmounted disk_io sda must not produce mismatched d2');

  const thumbs = S.extractThumbValues(mixedSnap);
  assert.equal(thumbs.d0, 73);
  assert.equal(thumbs.d1, 11);

  const esDoc = { documentElement: { lang: 'es' } };
  const groups = S.buildSidebarModel(mixedSnap, 'd0', null, esDoc);
  const perf = groups.find((g) => g.id === 'performance').items;
  assert.equal(perf.find((i) => i.id === 'd0').subtitle, '/mnt/games');
  assert.equal(perf.find((i) => i.id === 'd1').subtitle, '/');

  const net = groups.find((g) => g.id === 'network').items;
  assert.equal(net.find((i) => i.id === 'vpn-wg1').subtitle, 'WireGuard');
  assert.equal(net.find((i) => i.id === 'vpn-nord0').subtitle, 'Túnel VPN');
});

test('visiblePages, thumbnails, and sidebar model adapt dynamically to 1-fan and 4+-fan machines', () => {
  const oneIds = S.visiblePages({ fans: [{ label: 'CPU', rpm: 3000, percent: 50 }] }).map((p) => p.id);
  assert.ok(oneIds.includes('fan1'));
  assert.ok(!oneIds.includes('fan2'));
  assert.ok(!oneIds.includes('fan3'));

  const fourSnap = {
    fans: [
      { label: 'CPU', rpm: 3800, percent: 70 },
      { label: 'GPU', rpm: 3200, percent: 60 },
      { label: 'Mid', rpm: 2900, percent: 55 },
      { label: 'Rear', rpm: 9999, percent: 100 },
    ],
  };
  const fourIds = S.visiblePages(fourSnap).map((p) => p.id);
  assert.ok(fourIds.includes('fan1') && fourIds.includes('fan2') && fourIds.includes('fan3') && fourIds.includes('fan4'));
  assert.equal(S.extractThumbValues(fourSnap).fan4, 100);

  const cooling = S.buildSidebarModel(fourSnap, 'fan4', null, { documentElement: { lang: 'en' } })
    .find((g) => g.id === 'cooling').items;
  const fan4 = cooling.find((i) => i.id === 'fan4');
  assert.equal(fan4.title, 'Fan 4');
  assert.equal(fan4.subtitle, '9999 rpm');
  assert.equal(fan4.value, '100 %');
});

test('refreshLabels() translates the sidebar headings too', () => {
  const { doc, win, container } = createFakeDom();
  let lang = 'en';
  const words = { 'v25.group.system': { en: 'System', es: 'Sistema' } };
  const shell = S.createShell({ document: doc, window: win, container, t: (key, fb) => (words[key] ? words[key][lang] : fb) });
  lang = 'es';
  shell.refreshLabels();
  assert.ok(doc.getElementById('v25-sidebar').textContent.includes('Sistema'));
  shell.destroy();
});
