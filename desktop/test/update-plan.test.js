'use strict';
// Update button: follows GitHub's main branch, moves a copy off an old branch only when
// nothing is lost. Real git repositories in a temp folder (no network).
const { test, after } = require('node:test');
const assert = require('node:assert');
const { execFileSync, execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const plan = require('../update-plan');

const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@t', GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: ENV, encoding: 'utf8' }).trim();
const runner = (cwd) => (cmd, args, timeout) => new Promise((resolve) => {
  execFile(cmd, args, { cwd, env: ENV, timeout }, (err, out, errOut) =>
    resolve({ ok: !err, out: (out || '').trim(), err: (errOut || String(err || '')).trim() }));
});
function commit(dir, file, text) {
  fs.writeFileSync(path.join(dir, file), text);
  git(dir, 'add', file);
  git(dir, 'commit', '-q', '-m', `edit ${file}`);
}

// origin (bare, default branch master) + a clone left on the old branch feat/v22.
const made = [];
after(() => { for (const dir of made) fs.rmSync(dir, { recursive: true, force: true }); });

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rog-upd-'));
  made.push(root);
  const work = path.join(root, 'work');
  const origin = path.join(root, 'origin.git');
  fs.mkdirSync(work);
  git(work, 'init', '-q', '-b', 'master');
  commit(work, 'a.txt', '1');
  git(work, 'branch', 'feat/v22');
  git(root, 'clone', '-q', '--bare', work, origin);
  const clone = path.join(root, 'clone');
  git(root, 'clone', '-q', origin, clone);
  git(clone, 'checkout', '-q', 'feat/v22');
  // new work lands on master only
  git(work, 'remote', 'add', 'origin', origin);
  commit(work, 'b.txt', '2');
  commit(work, 'c.txt', '3');
  git(work, 'push', '-q', 'origin', 'master');
  return { root, clone, work, run: runner(clone) };
}

test('a copy on an old branch sees the updates on the main branch', async () => {
  const { clone, run } = setup();
  const res = await plan.check(run);
  assert.equal(res.ok, true);
  assert.equal(res.branch, 'master');
  assert.equal(res.current, 'feat/v22');
  assert.equal(res.behind, 2);
  assert.match(res.log, /edit c\.txt/);
  // the old upstream comparison would have said 0
  assert.equal(git(clone, 'rev-list', '--count', 'HEAD..@{upstream}'), '0');
});

test('apply moves the copy to the main branch and fast-forwards', async () => {
  const { clone, run } = setup();
  const res = await plan.apply(run);
  assert.equal(res.ok, true, res.err);
  assert.equal(res.switched, 'feat/v22');
  assert.equal(git(clone, 'rev-parse', '--abbrev-ref', 'HEAD'), 'master');
  assert.equal(git(clone, 'rev-parse', 'HEAD'), git(clone, 'rev-parse', 'origin/master'));
  assert.equal((await plan.check(run)).behind, 0);
});

test('a copy already on the main branch just fast-forwards', async () => {
  const { clone, run } = setup();
  git(clone, 'checkout', '-q', 'master');
  const res = await plan.apply(run);
  assert.equal(res.ok, true, res.err);
  assert.equal(res.switched, null);
  assert.equal(git(clone, 'rev-parse', 'HEAD'), git(clone, 'rev-parse', 'origin/master'));
});

test('local changes stop the move and stay', async () => {
  const { clone, run } = setup();
  fs.writeFileSync(path.join(clone, 'a.txt'), 'mine');
  const res = await plan.apply(run);
  assert.equal(res.ok, false);
  assert.equal(res.code, 'local_changes');
  assert.equal(git(clone, 'rev-parse', '--abbrev-ref', 'HEAD'), 'feat/v22');
  assert.equal(fs.readFileSync(path.join(clone, 'a.txt'), 'utf8'), 'mine');
});

test('local commits that are not on the main branch stop the move', async () => {
  const { clone, run } = setup();
  commit(clone, 'mine.txt', 'x');
  const res = await plan.apply(run);
  assert.equal(res.ok, false);
  assert.equal(res.code, 'diverged');
  assert.equal(git(clone, 'rev-parse', '--abbrev-ref', 'HEAD'), 'feat/v22');
});

test('a local main branch with its own commits is left alone', async () => {
  const { clone, run } = setup();
  git(clone, 'checkout', '-q', 'master');
  commit(clone, 'local.txt', 'x');
  git(clone, 'checkout', '-q', 'feat/v22');
  const res = await plan.apply(run);
  assert.equal(res.ok, false);
  assert.equal(res.code, 'diverged');
  assert.equal(git(clone, 'rev-parse', '--abbrev-ref', 'HEAD'), 'feat/v22');
});

test('without origin/HEAD it asks git, then falls back to master', async () => {
  const { clone, run } = setup();
  git(clone, 'remote', 'set-head', 'origin', '-d');
  assert.equal(await plan.mainBranch(run), 'master');
  const fake = async (cmd, args) => ({ ok: args[0] !== 'symbolic-ref', out: '', err: '' });
  assert.equal(await plan.mainBranch(fake), plan.FALLBACK_BRANCH);
  const odd = async () => ({ ok: true, out: 'origin/../etc', err: '' });
  assert.equal(await plan.mainBranch(odd), plan.FALLBACK_BRANCH);
});
