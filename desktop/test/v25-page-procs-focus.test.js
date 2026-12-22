'use strict';
// v25 Processes page: the keyboard never loses its place when the focused control goes away.
// The fake DOM and mount() come from v25-page-procs.test.js, read as text so its tests do not run twice.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const [harness, tests] = fs.readFileSync(path.join(__dirname, 'v25-page-procs.test.js'), 'utf8').split('/* ---- module and model ---- */');
assert.ok(tests, 'the harness ends where the tests start');
const { mount, family, never } = new Function('require', '__dirname', `${harness}\nreturn { mount, family, never };`)(require, __dirname);

const isLost = (el) => el.disabled || Boolean(el.closest('[hidden]'));

// A browser refuses focus on a hidden or disabled control, and takes it away on the next frame.
async function mountLikeABrowser(opts) {
  const p = await mount(opts);
  const proto = Object.getPrototypeOf(p.container);
  const focus = proto.focus;
  proto.focus = function focusIfPossible() { if (!isLost(this)) focus.call(this); };
  const focused = () => {
    if (isLost(p.doc.activeElement)) p.doc.activeElement.blur();
    return p.doc.activeElement;
  };
  const refresh = async (list) => {
    p.state.list = list;
    await p.advance(4);
  };
  return { ...p, focused, refresh, searchBox: p.need('[data-v25-procs="search"]') };
}

// Presses End process with the keyboard and leaves the confirmation open; the result answers it.
async function openEnd(p, pid) {
  await p.select(pid);
  p.end().focus();
  await p.click(p.end());
  assert.equal(p.focused(), p.doc.body, 'the button is disabled while the confirmation is open');
}

function mountWithAnswer(opts) {
  let answer;
  const asked = new Promise((resolve) => { answer = resolve; });
  return mountLikeABrowser({ ...opts, answer: () => asked }).then((p) => ({
    ...p,
    answer: async (result) => { answer(result); await p.advance(0.5); },
  }));
}

test('ending the only match of a search moves focus to the search box', async () => {
  const p = await mountWithAnswer();
  await p.search('bravo');
  assert.deepEqual(p.pids(), [101]);
  await openEnd(p, 101);
  await p.answer({ ok: true });
  assert.deepEqual(p.pids(), []);
  assert.equal(p.focused(), p.searchBox);
});

test('Try again hands its focus to the search box when a refresh hides it', async () => {
  const p = await mountLikeABrowser();
  const good = p.state.reply;
  p.state.reply = () => Promise.resolve({ ok: false });
  await p.advance(4);
  const retry = p.need('[data-v25-procs="retry"]');
  retry.focus();
  assert.equal(p.focused(), retry);
  p.state.reply = good;
  await p.advance(4);
  assert.equal(p.errorText(), '');
  assert.equal(p.focused(), p.searchBox);
});

test('End process hands its focus to the search box when the chosen process exits', async () => {
  const p = await mountLikeABrowser();
  await p.select(101);
  p.end().focus();
  await p.refresh(family().filter((r) => r.pid !== 101));
  assert.equal(p.end().disabled, true);
  assert.equal(p.focused(), p.searchBox);
});

test('focus moves to the search box when the only listed row exits', async () => {
  const p = await mountLikeABrowser();
  await p.search('bravo');
  p.focusTarget(101).focus();
  await p.refresh(family().filter((r) => r.pid !== 101));
  assert.deepEqual(p.pids(), []);
  assert.equal(p.focused(), p.searchBox);
});

test('a focused column heading hands its focus to the search box when the table empties', async () => {
  const p = await mountLikeABrowser();
  await p.search('bravo');
  p.need('[data-v25-procs-sort="cpu"]').focus();
  await p.refresh(family().filter((r) => r.pid !== 101));
  assert.equal(p.focused(), p.searchBox);
});

test('after ending a process its neighbour takes the focus and the Tab stop', async () => {
  for (const [pid, neighbour] of [[101, 200], [100, 102], [300, 102]]) {
    const p = await mountWithAnswer();
    assert.deepEqual(p.pids(), [101, 200, 100, 102, 300]);
    await openEnd(p, pid);
    await p.answer({ ok: true });
    assert.equal(p.focused(), p.row(neighbour), `after ${pid}`);
    assert.deepEqual(p.rowEls().filter((el) => el.tabIndex === 0), [p.row(neighbour)], 'one Tab stop');
  }
});

test('the neighbour is kept when a refresh drops the process before the answer comes', async () => {
  const p = await mountWithAnswer();
  await openEnd(p, 100);
  await p.refresh(family().filter((r) => r.pid !== 100));
  assert.equal(p.focused(), p.doc.body, 'nothing takes the focus behind an open confirmation');
  await p.answer({ ok: true });
  assert.equal(p.focused(), p.row(102));
});

test('a cancelled request gives the focus back to End process, or to the search box if the process is gone', async () => {
  for (const exits of [false, true]) {
    const p = await mountWithAnswer();
    await openEnd(p, 100);
    if (exits) await p.refresh(family().filter((r) => r.pid !== 100));
    await p.answer({ ok: false, reason_code: 'cancelled' });
    assert.equal(p.focused(), exits ? p.searchBox : p.end());
  }
});

test('a refresh takes no focus from outside the page', async () => {
  const p = await mountLikeABrowser({ answer: never });
  const outside = p.doc.body.appendChild(p.doc.createElement('button'));
  await p.select(101);
  outside.focus();
  await p.refresh([]);
  assert.deepEqual(p.pids(), []);
  assert.equal(p.focused(), outside);
});
