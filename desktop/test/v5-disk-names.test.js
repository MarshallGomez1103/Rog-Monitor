'use strict';

// A disk is called by its model, or else its label; the kernel name stays in the details.
const test = require('node:test');
const assert = require('node:assert/strict');

const PageDisk = require('../renderer/v25-page-disk.js');
const Summary = require('../renderer/v25-summary.js');

// One stub per selector: enough to read back the text and markup a page writes.
function stubElement(attrs = {}) {
  const found = new Map();
  const el = {
    textContent: '',
    innerHTML: '',
    hidden: false,
    style: { setProperty() {} },
    classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
    get children() { return this.innerHTML ? [1] : []; },
    get firstElementChild() { return null; },
    setAttribute() {},
    removeAttribute() {},
    getAttribute: (name) => attrs[name] ?? null,
    appendChild(node) { return node; },
    addEventListener() {},
    removeEventListener() {},
    replaceChildren() {},
    querySelector(selector) {
      if (!found.has(selector)) {
        const [, name, value] = /\[([\w-]+)="([^"]*)"\]/.exec(selector) || [];
        found.set(selector, stubElement(name ? { [name]: value } : {}));
      }
      return found.get(selector);
    },
    querySelectorAll(selector) {
      const [, name] = /^\[([\w-]+)\]$/.exec(selector) || [];
      if (!name) return [];
      return [...el.innerHTML.matchAll(new RegExp(`${name}="([^"]*)"`, 'g'))]
        .map((m) => el.querySelector(`[${name}="${m[1]}"]`));
    },
  };
  return el;
}

const doc = () => ({
  documentElement: { lang: 'en' },
  createElement: stubElement,
  createElementNS: stubElement,
  querySelector: () => null,
  querySelectorAll: () => [],
  addEventListener() {},
  removeEventListener() {},
});

const DISK = {
  block_dev: 'nvme1n1', mount: '/var/mnt/Games-And-Videos', label: 'Games-And-Videos',
  model: 'Samsung SSD 990', used_gb: 500, total_gb: 1000, percent: 50,
};
const snap = (over) => ({ sys: { disks: [{ ...DISK, ...over }] } });

function diskPage(over) {
  const container = stubElement();
  PageDisk.createDiskPage({ container, document: doc(), window: {}, snapshot: snap(over), index: 0 });
  return (ref) => container.querySelector(`[data-v25-disk="${ref}"]`).textContent;
}

function summary() {
  const container = stubElement();
  const page = Summary.createSummary({ container, document: doc(), window: {} });
  return {
    show: (over) => page.update(snap(over)),
    rowName: () => {
      const html = container.querySelector('[data-v25-sum="disks-list"]').innerHTML;
      return (/class="v25-sum-disk-name">([^<]*)</.exec(html) || [])[1];
    },
  };
}

test('the disk page subtitle starts with the model and leaves the kernel name to the details', () => {
  const read = diskPage({});
  assert.equal(read('subtitle'), 'Samsung SSD 990 · /var/mnt/Games-And-Videos');
  assert.equal(read('spec-device'), 'nvme1n1');
});

test('a disk with no model is called by its label on its page', () => {
  assert.equal(diskPage({ model: '' })('subtitle'), 'Games-And-Videos · /var/mnt/Games-And-Videos');
});

test('a label equal to the mount is not written twice', () => {
  assert.equal(diskPage({ model: '', label: '/', mount: '/' })('subtitle'), '/');
});

test('the Summary disk row starts with the model', () => {
  const view = summary();
  view.show({});
  assert.equal(view.rowName(), 'Samsung SSD 990 · /var/mnt/Games-And-Videos');
});

test('the Summary disk row starts with the label when there is no model', () => {
  const view = summary();
  view.show({ model: '' });
  assert.equal(view.rowName(), 'Games-And-Videos · /var/mnt/Games-And-Videos');
});

test('the Summary disk row takes the model when a later reading brings it', () => {
  const view = summary();
  view.show({ model: '' });
  view.show({});
  assert.equal(view.rowName(), 'Samsung SSD 990 · /var/mnt/Games-And-Videos');
});
