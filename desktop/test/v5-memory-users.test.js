'use strict';
// "Programs using memory" and "Programs using video memory", as a person sees them.
// The replies are tests/fixtures/v5-memory-users.json: the real output of the reader.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createEnv, FakeEl } = require('./helpers/dom-shim.js');

const REPLIES = JSON.parse(fs.readFileSync(
  path.join(__dirname, '..', '..', 'tests', 'fixtures', 'v5-memory-users.json'), 'utf8'));
const LANGS = ['en', 'es', 'fr', 'it', 'pt', 'zh', 'ja', 'ko'];

const flush = () => new Promise((resolve) => setImmediate(resolve));
const hasClass = (el, name) => el.classList.contains(name);
function findAll(el, name, out = []) {
  if (hasClass(el, name)) out.push(el);
  for (const child of el.children) findAll(child, name, out);
  return out;
}
// the words on screen: hidden branches say nothing
const seen = (el) => (el.hidden ? '' : [el.textContent, ...el.children.map(seen)].filter(Boolean).join(' '));

async function mount({ target = 'ram', answer, hidden = false, rog } = {}) {
  const calls = [];
  const state = { answer: answer || (() => Promise.resolve(REPLIES[target])), now: 1000 };
  const env = createEnv({
    rog: rog || { memoryUsers: (what) => { calls.push(what); return state.answer(what); } },
  });
  env.window.performance.now = () => state.now;
  env.load('v25-memory-users.js');
  const api = env.window.RogV25MemoryUsers;
  const section = new FakeEl('section', env.document);
  section.hidden = hidden;
  const host = new FakeEl('div', env.document);
  section.appendChild(host);
  const card = api.create({ container: host, target, document: env.document, window: env.window });
  await flush();
  const wait = async (ms) => { state.now += ms; env.tick(); await flush(); };
  return {
    env, api, card, section, calls, state, wait,
    text: () => seen(card.el),
    rows: () => findAll(card.el, 'v25-mu-row'),
    button: (name) => findAll(card.el, name)[0],
  };
}

test('the programs using memory: ten rows, biggest first, with count, size, share and a bar', async () => {
  const ui = await mount();
  assert.deepEqual(ui.calls, ['ram']);
  assert.match(ui.text(), /Programs using memory/);
  assert.equal(ui.rows().length, 10);
  assert.match(seen(ui.rows()[0]), /^blender\s+1\s+2\.0 GiB\s+13 %$/);
  assert.match(seen(ui.rows()[1]), /^firefox\s+3\s+1\.4 GiB\s+9 %$/);
  assert.match(seen(ui.rows()[9]), /^dolphin\s+1\s+70 MiB\s+<1 %$/);
  assert.equal(findAll(ui.rows()[0], 'v25-bar-fill')[0].style.width, '12.5%');
});

test('Show all lists every program, and the same button folds the list again', async () => {
  const ui = await mount();
  const more = ui.button('v25-mu-more');
  assert.equal(more.textContent, 'Show all (13)');
  more.click();
  assert.equal(ui.rows().length, 13);
  assert.match(seen(ui.rows()[12]), /^xdg-portal/);
  assert.equal(more.textContent, 'Show fewer');
  more.click();
  assert.equal(ui.rows().length, 10);
});

test('choosing a row opens Processes filtered by that name', async () => {
  const ui = await mount();
  const doc = ui.env.document;
  const done = [];
  const link = doc.querySelector('[data-v25-page="procs"]');
  const search = doc.querySelector('[data-v25-procs="search"]');
  link.addEventListener('click', () => done.push('page'));
  search.addEventListener('input', () => done.push(`search ${search.value}`));
  ui.rows()[1].click();
  assert.deepEqual(done, ['page', 'search firefox']);
  assert.ok(doc.activeElement === search, 'the keyboard lands on the filter');
});

test('the list is read only while its page is open, and at most every 3 seconds', async () => {
  const ui = await mount({ hidden: true });
  await ui.wait(10000);
  assert.equal(ui.calls.length, 0);
  ui.section.hidden = false;
  await ui.wait(1000);
  assert.equal(ui.calls.length, 1);
  await ui.wait(1000);
  await ui.wait(1000);
  assert.equal(ui.calls.length, 1);
  await ui.wait(1000);
  assert.equal(ui.calls.length, 2);
  ui.env.document.hidden = true; // the window is in the tray
  await ui.wait(10000);
  assert.equal(ui.calls.length, 2);
  ui.card.destroy();
  assert.equal(ui.env.pendingTimers(), 0);
});

test('a sleeping card says so and lists nothing', async () => {
  const ui = await mount({
    target: 'dedicated',
    answer: () => Promise.resolve({ ok: true, target: 'dedicated', state: 'asleep', programs: [] }),
  });
  assert.match(ui.text(), /Programs using video memory/);
  assert.match(ui.text(), /The card is asleep: nothing is using it/);
  assert.equal(ui.rows().length, 0);
  assert.doesNotMatch(ui.text(), /Show all|Try again/);
});

test('video memory says when only your own programs can be seen', async () => {
  const ui = await mount({ target: 'integrated' });
  assert.match(seen(ui.rows()[0]), /^firefox\s+1\s+256 MiB\s+2 %$/);
  assert.match(ui.text(), /Only your programs are listed\./);
  assert.match(ui.text(), /no memory of its own/);
  ui.state.answer = () => Promise.resolve({ ...REPLIES.integrated, programs: [] });
  await ui.wait(3000);
  assert.equal(ui.rows().length, 0);
  assert.match(ui.text(), /None of your programs is using video memory\./);
});

test('a failed read says so with Try again, and keeps the last list', async () => {
  const ui = await mount({ answer: () => Promise.reject(new Error('E_BOOM /usr/x')) });
  assert.match(ui.text(), /The list of programs could not be read\./);
  assert.doesNotMatch(ui.text(), /E_BOOM|usr/);
  ui.state.answer = () => Promise.resolve(REPLIES.ram);
  ui.button('v25-mu-retry').click();
  await flush();
  assert.equal(ui.rows().length, 10);
  assert.doesNotMatch(ui.text(), /Try again/);
  ui.state.answer = () => Promise.resolve({ ok: false });
  await ui.wait(3000);
  assert.equal(ui.rows().length, 10);
  assert.match(ui.text(), /This list is not being updated\./);
});

test('a read that never answers stops looking like loading after 10 seconds', async () => {
  const ui = await mount({ answer: () => new Promise(() => {}) });
  assert.match(ui.text(), /Reading programs…/);
  await ui.wait(9000);
  assert.match(ui.text(), /Reading programs…/);
  await ui.wait(1000);
  assert.match(ui.text(), /could not be read/);
  assert.match(ui.text(), /Try again/);
});

test('no card without the call or without that graphics card, and 8 languages for every text', async () => {
  const without = await mount({ rog: { memoryUsers: undefined } });
  assert.equal(without.card.el.hidden, true);
  assert.equal(without.env.pendingTimers(), 0);
  const none = await mount({
    target: 'dedicated',
    answer: () => Promise.resolve({ ok: true, target: 'dedicated', state: 'none', programs: [] }),
  });
  assert.equal(none.card.el.hidden, true);
  for (const [key, entry] of Object.entries(none.api.TEXT)) {
    assert.deepEqual(LANGS.filter((lang) => !entry[lang]), [], key);
  }
});
