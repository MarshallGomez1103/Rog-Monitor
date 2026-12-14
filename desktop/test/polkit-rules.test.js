// polkit/49-rog-monitor.rules: valid JavaScript, and it only says YES for the three allowed
// helpers, run by pkexec at their exact libexec path, for a local active member of the group.
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const FILE = path.join(__dirname, '..', '..', 'polkit', '49-rog-monitor.rules');
const SRC = fs.readFileSync(FILE, 'utf8');
const LIBEXEC = '/usr/local/libexec/rog-monitor/';
const YES = 'yes';

function loadRules() {
  const rules = [];
  const polkit = {
    Result: { YES, NO: 'no', AUTH_ADMIN: 'auth_admin', AUTH_ADMIN_KEEP: 'auth_admin_keep' },
    addRule: (fn) => rules.push(fn),
  };
  vm.runInNewContext(SRC, { polkit }, { filename: FILE });
  return rules;
}

function decide(id, program, subject = {}) {
  const action = { id, lookup: (k) => (k === 'program' ? program : undefined) };
  const s = {
    local: true, active: true, user: 'gamer', groups: ['gamer', 'rog-monitor'],
    isInGroup(g) { return this.groups.includes(g); },
    ...subject,
  };
  for (const r of loadRules()) {
    const out = r(action, s);
    if (out !== undefined) return out;
  }
  return undefined;
}

const ALLOWED = {
  'org.rogmonitor.ctl': 'rog-ctl.sh',
  'org.rogmonitor.power-control': 'apply-power-control.sh',
  'org.rogmonitor.gpu-clocks': 'apply-gpu-clocks.sh',
};

test('the rules file parses as a script and registers exactly one rule', () => {
  assert.doesNotThrow(() => new vm.Script(SRC, { filename: FILE }));
  assert.strictEqual(loadRules().length, 1);
  const code = SRC.replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(code, /=>|\blet\b|\bconst\b|`/, 'keep it ES5 for older polkit JS engines');
});

test('each of the three helpers is allowed by its own action id', () => {
  for (const [id, helper] of Object.entries(ALLOWED)) {
    assert.strictEqual(decide(id, LIBEXEC + helper), YES, id);
  }
});

test('the generic pkexec action is allowed only for the three exact helper paths', () => {
  for (const helper of Object.values(ALLOWED)) {
    assert.strictEqual(decide('org.freedesktop.policykit.exec', LIBEXEC + helper), YES, helper);
  }
  for (const program of [
    LIBEXEC + 'enable-asusd.sh', LIBEXEC + 'rog-monitor-safe-mode.sh', LIBEXEC + 'calibrate-fans.sh',
    '/usr/bin/bash', '/home/gamer/rog-monitor/scripts/rog-ctl.sh', LIBEXEC + '../rog-ctl.sh', undefined,
  ]) {
    assert.strictEqual(decide('org.freedesktop.policykit.exec', program), undefined, String(program));
  }
});

test('an allowed id with another program falls through', () => {
  assert.strictEqual(decide('org.rogmonitor.ctl', LIBEXEC + 'apply-gpu-clocks.sh'), undefined);
  assert.strictEqual(decide('org.rogmonitor.power-control', '/tmp/apply-power-control.sh'), undefined);
});

test('asusd, safe mode and foreign actions are never answered', () => {
  assert.strictEqual(decide('org.rogmonitor.asusd', LIBEXEC + 'enable-asusd.sh'), undefined);
  assert.strictEqual(decide('org.rogmonitor.safe-mode', LIBEXEC + 'rog-monitor-safe-mode.sh'), undefined);
  assert.strictEqual(decide('org.freedesktop.systemd1.manage-units', undefined), undefined);
  assert.strictEqual(decide('org.rogmonitor.fan-calibration', LIBEXEC + 'calibrate-fans.sh'), undefined);
  assert.strictEqual(decide('toString', undefined), undefined);
  assert.strictEqual(decide('hasOwnProperty', undefined), undefined);
});

test('remote, inactive or non-member subjects fall through to the policy defaults', () => {
  const id = 'org.rogmonitor.power-control';
  const prog = LIBEXEC + 'apply-power-control.sh';
  assert.strictEqual(decide(id, prog, { local: false }), undefined);
  assert.strictEqual(decide(id, prog, { active: false }), undefined);
  assert.strictEqual(decide(id, prog, { groups: ['gamer', 'wheel'] }), undefined);
  assert.strictEqual(decide(id, prog, { local: false, active: false, groups: [] }), undefined);
});

test('the resolved Fedora Atomic path (/var/usrlocal) counts as the same helper, nothing wider', () => {
  for (const [id, helper] of Object.entries(ALLOWED)) {
    assert.strictEqual(decide(id, '/var/usrlocal/libexec/rog-monitor/' + helper), YES, id);
    assert.strictEqual(decide('org.freedesktop.policykit.exec', '/var/usrlocal/libexec/rog-monitor/' + helper), YES, helper);
  }
  assert.strictEqual(decide('org.freedesktop.policykit.exec', '/var/usrlocal/bin/rog-ctl.sh'), undefined);
  assert.strictEqual(decide('org.freedesktop.policykit.exec', '/var/usrlocal/libexec/rog-monitor/../../bin/sh'), undefined);
  assert.strictEqual(decide('org.freedesktop.policykit.exec', undefined), undefined);
});
