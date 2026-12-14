'use strict';
// do-update (main.js): `npm ci` in desktop/ runs only when the pull changed
// desktop/package-lock.json, and the result tells the renderer to restart the app.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { execFileSync } = require('child_process');

const REPO = path.join(__dirname, '..', '..');

const HARNESS = String.raw`
const Module = require('module');
const path = require('path');
const [repo, scenario] = [process.argv[1], JSON.parse(process.argv[2])];
const calls = [];
const cp = require('child_process');
cp.execFile = (cmd, args, opts, cb) => {
  calls.push([path.basename(cmd), ...args]);
  const key = [path.basename(cmd), ...args].join(' ');
  if (key === 'git rev-parse HEAD') return cb(null, 'abc123\n', '');
  if (key.startsWith('git diff --name-only abc123..HEAD')) return cb(null, scenario.lockChanged ? 'desktop/package-lock.json\n' : '', '');
  if (key === 'npm --version') return scenario.npm ? cb(null, '10.9.0\n', '') : cb(new Error('ENOENT'), '', 'not found');
  if (key.startsWith('npm --prefix desktop ci')) return scenario.ciOk ? cb(null, '', '') : cb(new Error('exit 1'), '', 'npm ERR!');
  return cb(null, '', '');
};
const { EventEmitter } = require('events');
cp.spawn = () => Object.assign(new EventEmitter(), {
  stdout: new EventEmitter(), stderr: new EventEmitter(),
  stdin: Object.assign(new EventEmitter(), { write: () => true, end: () => {} }),
  kill: () => true, pid: 1 });
const handlers = {};
const fn = () => {};
function deep() {
  return new Proxy(function () {}, {
    get: (_t, k) => (k === 'then' ? undefined : (k === Symbol.toPrimitive ? () => '' : deep())),
    apply: () => deep(), construct: () => deep(),
  });
}
const app = new Proxy({ isPackaged: false, whenReady: () => new Promise(() => {}),
  requestSingleInstanceLock: () => true, getPath: () => process.env.HOME, on: fn, setName: fn,
  quit: fn }, { get: (t, k) => (k in t ? t[k] : deep()) });
const electron = new Proxy({ app, ipcMain: { handle: (c, f) => { handlers[c] = f; }, on: fn } },
  { get: (t, k) => (k in t ? t[k] : deep()) });
const load = Module._load;
Module._load = function (request) {
  if (request === 'electron') return electron;
  return load.apply(this, arguments);
};
require(path.join(repo, 'desktop', 'main.js'));
handlers['do-update'](null).then((res) => {
  process.stdout.write(JSON.stringify({ res, calls }));
  process.exit(0);
}, (e) => { process.stderr.write(String(e.stack || e)); process.exit(2); });
`;

function doUpdate(scenario) {
  const out = execFileSync(process.execPath, ['-e', HARNESS, REPO, JSON.stringify(scenario)],
    { encoding: 'utf-8', env: { ...process.env, HOME: require('os').tmpdir() } });
  return JSON.parse(out);
}
const ranCi = (calls) => calls.some((c) => c[0] === 'npm' && c.includes('ci'));

test('lock file unchanged: no npm, no restart', () => {
  const { res, calls } = doUpdate({ lockChanged: false, npm: true, ciOk: true });
  assert.deepStrictEqual([res.ok, res.npm, res.restart], [true, 'skipped', false]);
  assert.strictEqual(ranCi(calls), false);
});

test('lock file changed: npm ci in desktop/ and a restart', () => {
  const { res, calls } = doUpdate({ lockChanged: true, npm: true, ciOk: true });
  assert.deepStrictEqual([res.ok, res.npm, res.restart], [true, 'updated', true]);
  assert.ok(calls.some((c) => c.join(' ') === 'npm --prefix desktop ci --no-audit --no-fund'));
  const order = calls.map((c) => c.slice(0, 2).join(' '));
  assert.ok(order.indexOf('git pull') < order.indexOf('npm --prefix'), 'npm runs after the pull');
});

test('npm missing or failing: still updated, the renderer shows the command', () => {
  assert.strictEqual(doUpdate({ lockChanged: true, npm: false, ciOk: true }).res.npm, 'missing');
  const { res } = doUpdate({ lockChanged: true, npm: true, ciOk: false });
  assert.deepStrictEqual([res.ok, res.npm, res.restart], [true, 'failed', false]);
});
