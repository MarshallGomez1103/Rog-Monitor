'use strict';
// Keyboard navigation, focus trap, shortcut, and editor interaction coverage for renderer modules.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const MF = require('../renderer/modal-focus.js');
const CE = require('../renderer/chart-editor-model.js');
const CC = require('../renderer/charts-catalog.js');
const OV = require('../renderer/overlay-prefs.js');

function makeFocusDom() {
  const observers = [];
  const listeners = {};
  const doc = { listeners };

  class El {
    constructor(tag, attrs = {}, kids = []) {
      this.tagName = tag.toUpperCase();
      this.attrs = { ...attrs };
      this.children = [];
      this.parentNode = null;
      this.nodeType = 1;
      this.hidden = false;
      this.isConnected = true;
      this.disabled = 'disabled' in attrs;
      this.type = attrs.type;
      const self = this;
      this.classList = {
        contains: (c) => self.cls().includes(c),
        add: (c) => { if (!self.cls().includes(c)) self.setAttribute('class', [...self.cls(), c].join(' ')); },
        remove: (c) => self.setAttribute('class', self.cls().filter((x) => x !== c).join(' ')),
      };
      kids.forEach((k) => this.append(k));
    }
    cls() { return (this.attrs.class || '').split(/\s+/).filter(Boolean); }
    getAttribute(n) { return n in this.attrs ? this.attrs[n] : null; }
    setAttribute(n, v) {
      this.attrs[n] = String(v);
      for (const o of observers) if (o.target === this && o.opts.attributes) o.cb([{ type: 'attributes', attributeName: n }]);
    }
    append(k) {
      k.parentNode = this;
      this.children.push(k);
      for (const o of observers) if (o.target === this && o.opts.childList) o.cb([{ type: 'childList', addedNodes: [k] }]);
      return k;
    }
    contains(n) { for (let x = n; x; x = x.parentNode) if (x === this) return true; return false; }
    closest(cls) { for (let x = this; x && x.cls; x = x.parentNode) if (x.cls().includes(cls.replace(/^\./, ''))) return x; return null; }
    all() { return this.children.flatMap((c) => [c, ...c.all()]); }
    matches(sel) {
      return sel.split(',').map((s) => s.trim()).some((s) => {
        const m = /^([a-z]*)((?:\[[^\]]+\])*)$/.exec(s);
        if (!m) return false;
        if (m[1] && this.tagName !== m[1].toUpperCase()) return false;
        for (const a of m[2].matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)) {
          const v = this.getAttribute(a[1]);
          if (v === null || (a[2] !== undefined && v !== a[2])) return false;
        }
        return true;
      });
    }
    querySelectorAll(sel) { return this.all().filter((e) => e.matches(sel)); }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
    focus() {
      if (this.unfocusable) return;
      doc.activeElement = this;
      for (const fn of listeners.focusin || []) fn({ target: this });
    }
  }

  doc.body = new El('body');
  doc.activeElement = doc.body;
  doc.querySelectorAll = (sel) => doc.body.querySelectorAll(sel);
  doc.addEventListener = (type, fn) => { (listeners[type] = listeners[type] || []).push(fn); };
  const timers = [];
  const win = {
    document: doc,
    MutationObserver: class { constructor(cb) { this.cb = cb; } observe(target, opts) { observers.push({ target, opts, cb: this.cb }); } },
    setTimeout: (fn) => timers.push(fn),
  };
  const flush = () => { while (timers.length) timers.shift()(); };
  const key = (k, shift = false) => {
    const e = { key: k, shiftKey: shift, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; } };
    for (const fn of listeners.keydown || []) fn(e);
    return e;
  };
  const el = (...a) => new El(...a);
  return { doc, win, el, flush, key };
}

test('modal-focus: focusables includes links/select/textarea/contenteditable/tabindex=0 and skips bare <a>', () => {
  const { doc, el } = makeFocusDom();
  const link = el('a', { href: '#x' });
  const bareA = el('a', {});
  const sel = el('select', {});
  const ta = el('textarea', {});
  const ce = el('div', { contenteditable: 'true' });
  const tab0 = el('span', { tabindex: '0' });
  const modal = doc.body.append(el('div', { role: 'dialog', 'aria-modal': 'true' }, [link, bareA, sel, ta, ce, tab0]));
  assert.deepEqual(MF.focusables(modal), [link, sel, ta, ce, tab0]);
});

test('modal-focus: Shift+Tab from dialog root wraps to last focusable; detached opener is not focused on close', () => {
  const { doc, win, el, flush, key } = makeFocusDom();
  const opener = doc.body.append(el('button', { id: 'op' }));
  const first = el('button', { id: 'f' });
  const last = el('button', { id: 'l' });
  const modal = doc.body.append(el('div', { role: 'dialog', 'aria-modal': 'true', class: 'hidden' }, [first, last]));
  MF.install(doc, win);

  opener.focus();
  modal.classList.remove('hidden');
  flush();
  assert.equal(doc.activeElement, modal);

  // Shift+Tab when dialog root itself has focus moves to the last focusable element
  assert.equal(key('Tab', true).defaultPrevented, true);
  assert.equal(doc.activeElement, last);

  // Detached opener is skipped on close
  opener.isConnected = false;
  modal.classList.add('hidden');
  assert.equal(doc.activeElement, last);
});

test('modal-focus: already-open modal at install, direct dialog append, and browser auto-install', () => {
  const { doc, win, el, flush, key } = makeFocusDom();
  const first = el('button', { id: 'first' });
  const alreadyOpen = doc.body.append(el('div', { id: 'open-init', role: 'dialog', 'aria-modal': 'true' }, [first]));

  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'modal-focus.js'), 'utf8');
  const ctx = { window: win, document: doc, MutationObserver: win.MutationObserver };
  vm.runInNewContext(src, ctx);
  assert.ok(win.RogModalFocus, 'auto-attaches RogModalFocus to window');
  flush();
  assert.equal(doc.activeElement, alreadyOpen);
  key('Tab');
  assert.equal(doc.activeElement, first);

  // Direct dialog appended to body (not wrapped in another element)
  const innerBtn = el('button', { id: 'inner' });
  const direct = el('div', { id: 'direct', role: 'dialog', 'aria-modal': 'true' }, [innerBtn]);
  doc.body.append(direct);
  flush();
  assert.equal(doc.activeElement, direct);
});

test('chart-editor-ui: keyboard navigation (Enter/click open, Alt+Arrows, Escape close, Escape modal/drag priority)', () => {
  const docListeners = {};
  let activeEl = null;
  const modalsOpen = { value: false };
  const live = { attrs: {}, textContent: '', setAttribute(k, v) { this.attrs[k] = v; } };
  const bodyClasses = new Set();

  function makeNode(tag, attrs = {}) {
    const ls = {};
    const cls = new Set((attrs.class || '').split(/\s+/).filter(Boolean));
    const node = {
      tagName: tag.toUpperCase(),
      dataset: { ...(attrs.dataset || {}) },
      attrs: { ...attrs },
      children: [],
      parentNode: null,
      classList: {
        contains: (c) => cls.has(c),
        add: (...cs) => cs.forEach((c) => cls.add(c)),
        remove: (...cs) => cs.forEach((c) => cls.delete(c)),
        toggle: (c, on) => (on === undefined ? (cls.has(c) ? cls.delete(c) : cls.add(c)) : (on ? cls.add(c) : cls.delete(c))),
      },
      getAttribute: (k) => (k in node.attrs ? node.attrs[k] : null),
      setAttribute: (k, v) => { node.attrs[k] = String(v); },
      addEventListener: (t, fn) => { (ls[t] = ls[t] || []).push(fn); },
      dispatch: (t, e) => { for (const fn of ls[t] || []) fn(e); },
      focus: () => { activeEl = node; },
      contains: (other) => { for (let x = other; x; x = x.parentNode) if (x === node) return true; return false; },
      closest: (sel) => {
        for (let x = node; x; x = x.parentNode) {
          if (sel === '[data-act]' && x.dataset && x.dataset.act) return x;
          if (sel === '[data-key]' && x.dataset && x.dataset.key) return x;
          if (sel === '.hist-edit-row[data-key]' && x.classList && x.classList.contains('hist-edit-row') && x.dataset.key) return x;
          if (sel === 'button, input' && (x.tagName === 'BUTTON' || x.tagName === 'INPUT')) return x;
          if (sel === '.hist-edit-grip' && x.classList && x.classList.contains('hist-edit-grip')) return x;
        }
        return null;
      },
      querySelector: (sel) => node.querySelectorAll(sel)[0] || null,
      querySelectorAll: (sel) => {
        if (sel === '.dragging,.drop-above,.drop-below') return node.children.filter((r) => ['dragging', 'drop-above', 'drop-below'].some((c) => r.classList.contains(c)));
        if (sel === '.drop-above,.drop-below') return node.children.filter((r) => ['drop-above', 'drop-below'].some((c) => r.classList.contains(c)));
        if (sel === '.hist-edit-row[data-key]') return node.children;
        if (sel === 'input,button') return node.children.flatMap((r) => r.controls || []);
        const mKey = /^\[data-key="([^"]+)"\] \[data-act="([^"]+)"\]$/.exec(sel);
        if (mKey) {
          const row = node.children.find((r) => r.dataset.key === mKey[1]);
          return row ? row.controls.filter((c) => c.dataset.act === mKey[2]) : [];
        }
        const mRow = /^\.hist-edit-row\[data-key="([^"]+)"\]$/.exec(sel);
        if (mRow) return node.children.filter((r) => r.dataset.key === mRow[1]);
        if (sel === '[data-act="toggle"]') return node.children.flatMap((r) => r.controls.filter((c) => c.dataset.act === 'toggle'));
        return [];
      },
      getBoundingClientRect: () => ({ left: 0, right: 300, top: 0, bottom: 300 }),
      setPointerCapture: () => {},
      releasePointerCapture: () => {},
    };
    return node;
  }

  const editBtn = makeNode('button', { id: 'hist-edit', 'aria-expanded': 'false' });
  const box = makeNode('div', { id: 'hist-editor', class: 'hidden' });
  let histList = ['cpu_temp', 'gpu_temp', 'cpu_usage'];

  function rebuildRowsFromHtml() {
    const keys = Object.keys(CC.CHART_CATALOG);
    const rows = CE.editorRows(histList, keys);
    box.children = rows.map((r, idx) => {
      const row = makeNode('div', { class: `hist-edit-row${r.on ? '' : ' off'}`, dataset: { key: r.key } });
      row.parentNode = box;
      row.getBoundingClientRect = () => ({ top: idx * 30, bottom: idx * 30 + 28 });
      const grip = makeNode('span', { class: 'hist-edit-grip' });
      grip.parentNode = row;
      const toggle = makeNode('input', { type: 'checkbox', dataset: { act: 'toggle' } });
      toggle.parentNode = row;
      const up = makeNode('button', { dataset: { act: 'up' }, 'aria-disabled': String(!r.canUp) });
      up.parentNode = row;
      const down = makeNode('button', { dataset: { act: 'down' }, 'aria-disabled': String(!r.canDown) });
      down.parentNode = row;
      row.controls = [toggle, up, down];
      row.grip = grip;
      return row;
    });
  }
  Object.defineProperty(box, 'innerHTML', {
    get: () => '',
    set: () => { rebuildRowsFromHtml(); },
  });
  box.insertAdjacentElement = () => {};

  const doc = {
    get activeElement() { return activeEl; },
    body: { classList: { add: (c) => bodyClasses.add(c), remove: (c) => bodyClasses.delete(c) } },
    createElement: () => live,
    addEventListener: (t, fn) => { (docListeners[t] = docListeners[t] || []).push(fn); },
    querySelector: (sel) => (sel === '.modal:not(.hidden)' && modalsOpen.value ? {} : null),
  };

  const win = {
    RogChartEditor: CE,
    i18n: { onChange: () => {} },
  };
  const ctx = {
    window: win,
    document: doc,
    CHART_CATALOG: CC.CHART_CATALOG,
    HIST_PRESETS: CC.HIST_PRESETS,
    t: (k, vars) => (vars ? `${k}:${JSON.stringify(vars)}` : k),
    $: (id) => (id === 'hist-editor' ? box : id === 'hist-edit' ? editBtn : null),
    escapeHtml: (s) => String(s),
    get histList() { return histList; },
    setHistCharts: (next) => { histList = next; win.RogChartEditorUI.sync(); },
    setTimeout,
  };
  const src = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'chart-editor-ui.js'), 'utf8');
  vm.runInNewContext(src, ctx);

  // Open editor via editBtn click -> removes hidden, sets aria-expanded, focuses first control
  editBtn.dispatch('click', {});
  assert.equal(box.classList.contains('hidden'), false);
  assert.equal(editBtn.getAttribute('aria-expanded'), 'true');
  assert.equal(activeEl.dataset.act, 'toggle');

  // Alt+ArrowDown moves first item down and announces new position
  const firstRow = box.children[0];
  let prevented = false;
  box.dispatch('keydown', { key: 'ArrowDown', altKey: true, target: firstRow.controls[0], preventDefault: () => { prevented = true; } });
  assert.equal(prevented, true);
  assert.deepEqual(histList, ['gpu_temp', 'cpu_temp', 'cpu_usage']);
  assert.match(live.textContent, /chart\.moved_to/);

  // Non-Alt ArrowDown does not move
  let plainPrevented = false;
  box.dispatch('keydown', { key: 'ArrowDown', altKey: false, target: box.children[0].controls[0], preventDefault: () => { plainPrevented = true; } });
  assert.equal(plainPrevented, false);
  assert.deepEqual(histList, ['gpu_temp', 'cpu_temp', 'cpu_usage']);

  // Escape during pointer drag cancels drag WITHOUT closing editor
  box.dispatch('pointerdown', { button: 0, isPrimary: true, pointerType: 'mouse', clientX: 50, clientY: 10, target: box.children[0].grip });
  box.dispatch('pointermove', { isPrimary: true, pointerId: 1, clientX: 50, clientY: 40 });
  let escStop = false;
  for (const fn of docListeners.keydown) {
    fn({ key: 'Escape', defaultPrevented: false, target: box.children[0].controls[0], preventDefault() {}, stopPropagation() { escStop = true; } });
  }
  assert.equal(escStop, true);
  assert.equal(box.classList.contains('hidden'), false);

  // Escape while a modal is open does NOT close the editor
  modalsOpen.value = true;
  for (const fn of docListeners.keydown) {
    fn({ key: 'Escape', defaultPrevented: false, target: box.children[0].controls[0], preventDefault() {}, stopPropagation() {} });
  }
  assert.equal(box.classList.contains('hidden'), false);

  // Escape with no modal open closes editor and returns focus to editBtn
  modalsOpen.value = false;
  for (const fn of docListeners.keydown) {
    fn({ key: 'Escape', defaultPrevented: false, target: box.children[0].controls[0], preventDefault() {}, stopPropagation() {} });
  }
  assert.equal(box.classList.contains('hidden'), true);
  assert.equal(editBtn.getAttribute('aria-expanded'), 'false');
  assert.equal(activeEl, editBtn);
});

test('overlay-prefs keyboard shortcuts & arrow-key offset nudging', () => {
  assert.equal(OV.isToggleShortcut({ ctrlKey: true, shiftKey: true, key: 'O' }), true);
  assert.equal(OV.isToggleShortcut({ ctrlKey: true, shiftKey: true, code: 'KeyO', key: 'x' }), true);
  assert.equal(OV.isToggleShortcut({ metaKey: true, shiftKey: true, key: 'o' }), false);
  assert.equal(OV.isToggleShortcut({ ctrlKey: true, shiftKey: true, altKey: true, key: 'O' }), false);
  assert.equal(OV.isToggleShortcut({ ctrlKey: true, shiftKey: false, key: 'O' }), false);
  assert.equal(OV.isToggleShortcut({ ctrlKey: false, shiftKey: true, key: 'O' }), false);

  const range = { x: [-50, 50], y: [-40, 40] };
  assert.deepEqual(OV.nudgeOffset({ x: 0, y: 0 }, 'ArrowRight', false, range), { x: 10, y: 0 });
  assert.deepEqual(OV.nudgeOffset({ x: 0, y: 0 }, 'ArrowLeft', true, range), { x: -50, y: 0 });
  assert.deepEqual(OV.nudgeOffset({ x: 0, y: 0 }, 'ArrowUp', true, range), { x: 0, y: -40 });
  assert.deepEqual(OV.nudgeOffset({ x: 0, y: 15 }, 'ArrowDown', true, range), { x: 0, y: 40 });
  assert.equal(OV.nudgeOffset({ x: 0, y: 0 }, 'Enter', false, range), null);
});
