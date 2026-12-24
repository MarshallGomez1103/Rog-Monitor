'use strict';
// The keyboard keeps its place in "Programs using memory" when a refresh takes away the row or
// the button it was on. As in a browser, a control that leaves the page drops the focus.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createEnv, FakeEl } = require('./helpers/dom-shim.js');

const flush = () => new Promise((resolve) => setImmediate(resolve));
const reply = (names) => ({
  ok: true, target: 'ram', state: 'ok', own_only: false, shared: false, total_mb: 16384,
  programs: names.map((name, i) => ({ name, count: 1, mb: 1000 - i })),
});
const NAMES = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l'];

async function mount(first) {
  const state = { answer: first, now: 1000 };
  const env = createEnv({ rog: { memoryUsers: () => Promise.resolve(state.answer) } });
  env.window.performance.now = () => state.now;
  env.load('v25-memory-users.js');
  const doc = env.document;
  const card = env.window.RogV25MemoryUsers.create({
    container: new FakeEl('div', doc), target: 'ram', document: doc, window: env.window,
  });
  const within = (el, wanted) => el === wanted || el.children.some((child) => within(child, wanted));
  card.el.contains = (wanted) => within(card.el, wanted);
  const find = (name, el = card.el) => (el.classList.contains(name) ? el
    : el.children.map((child) => find(name, child)).find(Boolean));
  const list = find('v25-mu-list');
  const empty = list.replaceChildren;
  list.replaceChildren = () => {
    if (list.children.includes(doc.activeElement)) doc.activeElement = doc.body;
    empty.call(list);
  };
  await flush();
  return {
    find, list,
    focused: (el) => doc.activeElement === el,
    next: async (answer) => { state.answer = answer; state.now += 3000; env.tick(); await flush(); },
  };
}

test('a program that leaves the list hands the focus to the row now in its place', async () => {
  const ui = await mount(reply(NAMES));
  ui.list.children[9].focus(); // "j", the last row shown
  await ui.next(reply(NAMES.filter((name) => name !== 'j')));
  assert.ok(ui.focused(ui.list.children[9]));
  assert.equal(ui.list.children[9].children[0].textContent, 'k');
  await ui.next(reply(['a', 'b']));
  assert.ok(ui.focused(ui.list.children[1]), 'a shorter list: its last row');
  await ui.next(reply(['b', 'a']));
  assert.ok(ui.focused(ui.list.children[0]), 'a program still listed keeps the focus');
  await ui.next(reply([]));
  assert.ok(ui.focused(ui.find('v25-ch')), 'no rows left: the title of the card');
});

test('a button that hides while it has the focus hands it to the title of the card', async () => {
  const ui = await mount({ ok: false });
  const title = ui.find('v25-ch');
  assert.equal(title.getAttribute('tabindex'), '-1');
  const retry = ui.find('v25-mu-retry');
  retry.focus();
  retry.click();
  assert.ok(ui.focused(title), 'after "Try again"');
  await ui.next(reply(NAMES));
  ui.find('v25-mu-more').focus();
  await ui.next(reply(['a', 'b']));
  assert.ok(ui.focused(title), 'after "Show all" is no longer needed');
});

test('a refresh never takes the focus from another part of the page', async () => {
  const ui = await mount(reply(NAMES));
  await ui.next({ ok: false });
  await ui.next(reply(['a']));
  assert.ok(!ui.focused(ui.find('v25-ch')) && !ui.focused(ui.list.children[0]));
});
