'use strict';
// The power profile switch replies with what the system really keeps.
//
// Interface under test (desktop/profile-switch.js):
//   const { switchProfile } = require('./profile-switch');
//   switchProfile(profile, { run, sleep, now }) -> Promise<reply>
//     run(cmd, args, timeoutMs) -> Promise<{ ok, out, err }>   same shape as runHost in main.js
//     sleep(ms) -> Promise<void>
//     now() -> milliseconds
//   The newest call wins: any older call still running stops and replies `superseded`.
// Success: { ok: true, profile, applied: true }
// Failure: { ok: false, code, err, requested, profile: <real profile or null>, applied: false }
// The `set-profile` handler of main.js replies with these same objects.
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const cp = require('node:child_process');

const MODULE_PATH = path.resolve(__dirname, '..', 'profile-switch.js');
const MAIN_PATH = path.resolve(__dirname, '..', 'main.js');
const PPD = [
  'org.freedesktop.UPower.PowerProfiles',
  '/org/freedesktop/UPower/PowerProfiles',
  'org.freedesktop.UPower.PowerProfiles',
];
const SET_ARGS = (p) => ['--system', 'set-property', ...PPD, 'ActiveProfile', 's', p];
const GET_ARGS = ['--system', 'get-property', ...PPD, 'ActiveProfile'];

const switchProfile = (...args) => require(MODULE_PATH).switchProfile(...args);

// Virtual time: sleepers wake in order, one at a time, so overlapping calls share one clock.
function fakeClock() {
  let t = 1000000;
  const queue = [];
  const sleep = (ms) => new Promise((resolve) => queue.push({ at: t + ms, resolve }));
  async function drive(promise) {
    let settled = false;
    const done = promise.finally(() => { settled = true; });
    done.catch(() => {});
    for (let step = 0; step < 5000; step++) {
      await new Promise((r) => setImmediate(r));
      if (settled) return done;
      assert.ok(queue.length, 'stuck: waiting on something other than the injected run/sleep');
      queue.sort((a, b) => a.at - b.at);
      const next = queue.shift();
      t = next.at;
      next.resolve();
    }
    return assert.fail('never settled');
  }
  return { now: () => t, sleep, drive };
}

// A bus that behaves like the laptop: after set number n the value is the target, and it falls
// back to `back` after bounces[n] milliseconds (nothing there: that set holds).
function fakeBus(clock, {
  start = 'balanced', back = start, bounces = [], setMs = 10, readMs = 5, setError = null, readError = null,
} = {}) {
  let value = start;
  let revert = null;
  const calls = [];
  const sets = [];
  const reads = [];
  async function run(cmd, args, timeoutMs) {
    calls.push({ cmd, args: [...args], timeoutMs });
    if (args.includes('set-property')) {
      const target = args[args.length - 1];
      const n = sets.length;
      sets.push({ target, at: clock.now() });
      await clock.sleep(setMs);
      if (setError) return { ok: false, out: '', err: setError };
      value = target;
      revert = bounces[n] === undefined ? null : clock.now() + bounces[n];
      return { ok: true, out: '', err: '' };
    }
    await clock.sleep(readMs);
    if (readError) return { ok: false, out: '', err: readError };
    if (revert !== null && clock.now() >= revert) { value = back; revert = null; }
    reads.push({ value, at: clock.now() });
    return { ok: true, out: `s "${value}"`, err: '' };
  }
  return { run, calls, sets, reads };
}

async function switchOn(profile, busOptions) {
  const clock = fakeClock();
  const bus = fakeBus(clock, busOptions);
  const startedAt = clock.now();
  const reply = await clock.drive(switchProfile(profile, { run: bus.run, sleep: clock.sleep, now: clock.now }));
  return { reply, bus, startedAt, elapsed: clock.now() - startedAt };
}

function assertFailure(reply, { code, requested, profile }) {
  assert.deepEqual(Object.keys(reply).sort(), ['applied', 'code', 'err', 'ok', 'profile', 'requested']);
  assert.equal(reply.ok, false);
  assert.equal(reply.applied, false);
  assert.equal(reply.code, code);
  assert.equal(reply.requested, requested);
  assert.equal(typeof reply.err, 'string');
  assert.ok(reply.err.length > 0);
  if (profile !== undefined) assert.equal(reply.profile, profile);
}

test('a profile that holds is confirmed after 1.5 s of matching reads, with one set', async () => {
  const { reply, bus, elapsed } = await switchOn('performance');
  assert.deepEqual(reply, { ok: true, profile: 'performance', applied: true });
  assert.equal(bus.sets.length, 1);
  assert.ok(bus.reads.at(-1).at - (bus.sets[0].at + 10) >= 1500, 'confirmed before the value had held 1.5 s');
  assert.ok(elapsed < 2500, `took ${elapsed} ms`);
  const gaps = bus.reads.slice(1).map((r, i) => r.at - bus.reads[i].at);
  assert.ok(gaps.length >= 5, `only ${bus.reads.length} reads`);
  for (const gap of gaps) assert.ok(gap >= 250 && gap <= 255, `reads ${gap} ms apart, expected every 250 ms`);
});

test('only busctl on the ActiveProfile property is used, with a 5 s set and 2 s read timeout', async () => {
  const { bus } = await switchOn('power-saver', { bounces: [600] });
  for (const call of bus.calls) {
    assert.equal(call.cmd, 'busctl');
    const isSet = call.args.includes('set-property');
    assert.deepEqual(call.args, isSet ? SET_ARGS('power-saver') : GET_ARGS);
    assert.equal(call.timeoutMs, isSet ? 5000 : 2000);
  }
});

test('the firmware profile file is never opened while switching', async () => {
  const touched = [];
  const spied = [
    [fs, 'readFileSync'], [fs, 'readFile'], [fs, 'openSync'], [fs, 'open'], [fs, 'createReadStream'],
    [fs.promises, 'readFile'], [fs.promises, 'open'],
  ];
  const originals = spied.map(([owner, name]) => {
    const original = owner[name];
    owner[name] = function spy(file, ...rest) {
      touched.push(String(file));
      return original.call(this, file, ...rest);
    };
    return original;
  });
  try {
    delete require.cache[MODULE_PATH];
    await switchOn('performance', { bounces: [600] });
  } finally {
    spied.forEach(([owner, name], i) => { owner[name] = originals[i]; });
  }
  assert.deepEqual(touched.filter((f) => f.includes('platform_profile')), []);
});

for (const [title, bounces] of [
  ['one bounce is set again and confirmed', [1200]],
  ['two bounces are set again and confirmed', [1200, 1200]],
  ['the fourth set can still be confirmed', [1200, 1200, 1200]],
  ['a bounce just before the 1.5 s are over is not taken as success', [1450]],
]) {
  test(title, async () => {
    const { reply, bus } = await switchOn('performance', { bounces });
    assert.deepEqual(reply, { ok: true, profile: 'performance', applied: true });
    assert.deepEqual(bus.sets.map((s) => s.target), Array(bounces.length + 1).fill('performance'));
  });
}

test('a value that leaves the target is set again at once', async () => {
  const { bus } = await switchOn('performance', { bounces: [600] });
  const left = bus.reads.find((r) => r.value !== 'performance');
  assert.ok(left);
  assert.equal(bus.sets.length, 2);
  assert.equal(bus.sets[1].at, left.at);
});

test('a profile that never holds gives profile_not_held with the real profile after 4 sets', async () => {
  const { reply, bus } = await switchOn('performance', { back: 'power-saver', bounces: [1000, 1000, 1000, 1000, 1000] });
  assertFailure(reply, { code: 'profile_not_held', requested: 'performance', profile: 'power-saver' });
  assert.equal(bus.sets.length, 4);
});

test('a refused set gives profile_set_failed with the real profile', async () => {
  const { reply, bus } = await switchOn('performance', { setError: 'Access denied' });
  assertFailure(reply, { code: 'profile_set_failed', requested: 'performance', profile: 'balanced' });
  assert.ok(bus.sets.length >= 1 && bus.sets.length <= 4);
});

test('an unreadable bus gives profile_read_failed and no profile', async () => {
  const { reply, bus, elapsed } = await switchOn('performance', { readError: 'Connection timed out' });
  assertFailure(reply, { code: 'profile_read_failed', requested: 'performance', profile: null });
  assert.ok(bus.sets.length <= 4);
  assert.ok(elapsed <= 20000, `took ${elapsed} ms`);
});

test('no new set starts after 12 s, so the reply arrives within 20 s', async () => {
  const { reply, bus, startedAt, elapsed } = await switchOn('performance', {
    setMs: 4500, bounces: [1200, 1200, 1200, 1200, 1200],
  });
  assertFailure(reply, { code: 'profile_not_held', requested: 'performance', profile: 'balanced' });
  assert.equal(bus.sets.length, 3);
  for (const set of bus.sets) assert.ok(set.at - startedAt <= 12000, `set started at ${set.at - startedAt} ms`);
  assert.ok(elapsed <= 20000, `took ${elapsed} ms`);
});

test('a hung bus, every command running into its timeout, still replies within 20 s', async () => {
  const { reply, elapsed } = await switchOn('performance', {
    setMs: 5000, readMs: 2000, setError: 'timeout', readError: 'timeout',
  });
  assert.equal(reply.ok, false);
  assert.ok(['profile_set_failed', 'profile_read_failed'].includes(reply.code), reply.code);
  assert.equal(reply.profile, null);
  assert.ok(elapsed <= 20000, `took ${elapsed} ms`);
});

for (const [title, setMs, secondClickAfter] of [
  ['a newer switch supersedes one that is waiting for the value to hold', 10, 600],
  ['a newer switch supersedes one whose set is still running', 2000, 100],
]) {
  test(title, async () => {
    const clock = fakeClock();
    const bus = fakeBus(clock, { setMs });
    const deps = { run: bus.run, sleep: clock.sleep, now: clock.now };
    const older = switchProfile('performance', deps);
    const newer = clock.sleep(secondClickAfter).then(() => switchProfile('power-saver', deps));
    const [first, second] = await clock.drive(Promise.all([older, newer]));
    assertFailure(first, { code: 'superseded', requested: 'performance' });
    assert.ok([null, 'balanced', 'performance', 'power-saver'].includes(first.profile));
    assert.deepEqual(second, { ok: true, profile: 'power-saver', applied: true });
    assert.deepEqual(bus.sets.map((s) => s.target), ['performance', 'power-saver']);
  });
}

// The handler of main.js, with a fake electron and fake commands: nothing reaches the system.
function loadMain(execResponder) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rog-profile-test-'));
  const previous = { HOME: process.env.HOME, XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME, PATH: process.env.PATH };
  process.env.HOME = home;
  process.env.XDG_CONFIG_HOME = path.join(home, '.config');
  const handlers = {};
  const appListeners = {};
  const electron = {
    app: {
      isPackaged: false,
      setName: () => {},
      setDesktopName: () => {},
      getLocale: () => 'en-US',
      getPath: () => home,
      requestSingleInstanceLock: () => true,
      whenReady: () => new Promise(() => {}),
      on: (ev, fn) => { (appListeners[ev] = appListeners[ev] || []).push(fn); },
      quit: () => {},
      exit: () => {},
    },
    ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; }, on: () => {} },
  };
  const real = { execFile: cp.execFile, spawn: cp.spawn, spawnSync: cp.spawnSync, load: Module._load };
  cp.execFile = (cmd, args, opts, cb) => {
    const res = execResponder(path.basename(cmd), [...args]);
    process.nextTick(() => cb(res.err || null, res.stdout || '', res.stderr || ''));
  };
  cp.spawn = () => { throw new Error('no process is started in this test'); };
  cp.spawnSync = () => ({ status: 0, stdout: '', stderr: '' });
  Module._load = function load(request) {
    if (request === 'electron') return electron;
    return real.load.apply(this, arguments);
  };
  try {
    delete require.cache[MAIN_PATH];
    require(MAIN_PATH);
  } finally {
    Module._load = real.load;
  }
  return {
    handlers,
    cleanup() {
      for (const fn of appListeners['before-quit'] || []) fn();
      Object.assign(cp, { execFile: real.execFile, spawn: real.spawn, spawnSync: real.spawnSync });
      delete require.cache[MAIN_PATH];
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      fs.rmSync(home, { recursive: true, force: true });
    },
  };
}

test('the set-profile handler reports a switch the system does not keep', async () => {
  const sets = [];
  const main = loadMain((cmd, args) => {
    if (cmd === 'busctl' && args.includes('set-property')) sets.push(args.at(-1));
    if (cmd === 'busctl' && args.includes('get-property')) return { stdout: 's "balanced"\n' };
    return { stdout: '' };
  });
  try {
    const reply = await main.handlers['set-profile']({}, 'performance');
    assertFailure(reply, { code: 'profile_not_held', requested: 'performance', profile: 'balanced' });
    assert.deepEqual(sets, Array(4).fill('performance'));
  } finally {
    main.cleanup();
  }
});
