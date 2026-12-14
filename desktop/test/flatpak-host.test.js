'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fh = require('../flatpak-host');
const priv = require('../priv');

const INFO_ON = `[Application]
name=io.github.marshallgomez1103.RogMonitor

[Session Bus Policy]
org.freedesktop.Notifications=talk
org.freedesktop.Flatpak=talk
`;
const fakeRead = (text) => ({ readFileSync: () => { if (text === null) throw new Error('ENOENT'); return text; } });

test('the bridge is on only inside a Flatpak that may talk to org.freedesktop.Flatpak', () => {
  assert.equal(fh.bridgeEnabled({ FLATPAK_ID: 'x' }, '/i', fakeRead(INFO_ON)), true);
  assert.equal(fh.bridgeEnabled({}, '/i', fakeRead(INFO_ON)), false);
  assert.equal(fh.bridgeEnabled({ FLATPAK_ID: 'x' }, '/i', fakeRead(INFO_ON.replace('Flatpak=talk', 'Flatpak=see'))), false);
  assert.equal(fh.bridgeEnabled({ FLATPAK_ID: 'x' }, '/i', fakeRead(INFO_ON.replace('org.freedesktop.Flatpak=talk\n', ''))), false);
  assert.equal(fh.bridgeEnabled({ FLATPAK_ID: 'x' }, '/i', fakeRead(null)), false);
  // the same key in another section does not count
  assert.equal(fh.bridgeEnabled({ FLATPAK_ID: 'x' }, '/i', fakeRead('[Context]\norg.freedesktop.Flatpak=talk\n')), false);
});

test('hostArgv prefixes flatpak-spawn --host only with the bridge', () => {
  const argv = priv.pkexecArgv('/usr/local/libexec/rog-monitor/rog-ctl.sh', ['battery-limit', 80]);
  assert.deepEqual(fh.hostArgv(argv, true), {
    cmd: '/usr/bin/flatpak-spawn',
    args: ['--host', '/usr/bin/pkexec', '/usr/local/libexec/rog-monitor/rog-ctl.sh', 'battery-limit', '80'],
  });
  assert.deepEqual(fh.hostArgv(argv, false), argv);
});

function fakeSpawn(answers) {
  const calls = [];
  const fn = (cmd, args) => {
    calls.push([cmd, ...args]);
    const a = answers[args.slice(1).join(' ')];
    return a ? { status: a[0], stdout: a[1] } : { status: 1, stdout: '' };
  };
  fn.calls = calls;
  return fn;
}

test('resolveHelper checks the HOST copy through hostFs', () => {
  const L = priv.LIBEXEC;
  const answers = (dirMode) => ({
    [`/usr/bin/test -e ${L}/rog-ctl.sh`]: [0, ''],
    [`/usr/bin/cat -- ${L}/VERSION`]: [0, '24.0.0\n'],
    [`/usr/bin/stat -L -c %u %f -- ${L}`]: [0, `0 ${dirMode}\n`],
    [`/usr/bin/stat -L -c %u %f -- ${L}/rog-ctl.sh`]: [0, '0 81ed\n'],
  });
  const spawn = fakeSpawn(answers('41ed'));
  const ok = priv.resolveHelper('rog-ctl.sh', '24.0.0', { fsImpl: fh.hostFs(spawn) });
  assert.equal(ok.ok, true);
  assert.ok(spawn.calls.every((c) => c[0] === '/usr/bin/flatpak-spawn' && c[1] === '--host'));
  const bad = priv.resolveHelper('rog-ctl.sh', '24.0.0', { fsImpl: fh.hostFs(fakeSpawn(answers('41ff'))) });
  assert.equal(bad.ok, false);
  const old = priv.resolveHelper('rog-ctl.sh', '25.0.0', { fsImpl: fh.hostFs(fakeSpawn(answers('41ed'))) });
  assert.equal(old.needsInstall, true);
});

test('hostFs turns a missing flatpak-spawn into "not there"', () => {
  const broken = () => ({ error: new Error('ENOENT'), status: null, stdout: '' });
  const hfs = fh.hostFs(broken);
  assert.equal(hfs.existsSync('/x'), false);
  assert.throws(() => hfs.readFileSync('/x'));
  assert.throws(() => hfs.statSync('/x'));
});
