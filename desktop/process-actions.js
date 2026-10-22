'use strict';
const fs = require('node:fs');
const path = require('node:path');

const pending = new Set();
const result = (reason_code, ok = false) => ({ ok, reason_code });
const validUid = (uid) => Number.isSafeInteger(uid) && uid >= 0 && uid <= 0xffffffff;

function processPid(value) {
  if (typeof value === 'string') {
    if (!/^[1-9][0-9]*$/.test(value)) return null;
    value = Number(value);
  }
  return Number.isSafeInteger(value) && value > 1 && value <= 0x7fffffff ? value : null;
}

function identity(value, pid) {
  if (!value || value.pid !== pid || !Array.isArray(value.uids) || value.uids.length !== 4
      || !value.uids.every(validUid) || typeof value.starttime !== 'string'
      || !/^[0-9]+$/.test(value.starttime) || typeof value.exe !== 'string'
      || !value.exe.startsWith('/') || typeof value.name !== 'string') return null;
  const name = value.name.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 256);
  if (!name) return null;
  return Object.freeze({ pid, name, uids: Object.freeze([...value.uids]),
    starttime: value.starttime, exe: value.exe });
}

function readProcessIdentity(value, fsImpl = fs, procRoot = '/proc') {
  const pid = processPid(value);
  if (pid === null) return null;
  const base = path.join(procRoot, String(pid));
  const readStat = () => {
    const text = fsImpl.readFileSync(path.join(base, 'stat'), 'utf8');
    const end = text.lastIndexOf(')');
    if (!text.startsWith(`${pid} (`) || end < 0) return null;
    const fields = text.slice(end + 2).trim().split(/\s+/);
    if (!/^[A-Za-z]$/.test(fields[0]) || !/^[0-9]+$/.test(fields[19])) return null;
    return { name: text.slice(text.indexOf('(') + 1, end), starttime: fields[19] };
  };
  try {
    const first = readStat();
    if (!first) return null;
    const status = fsImpl.readFileSync(path.join(base, 'status'), 'utf8');
    const uid = /^Uid:[\t ]+(\d+)[\t ]+(\d+)[\t ]+(\d+)[\t ]+(\d+)[\t ]*$/m.exec(status);
    if (!uid) return null;
    const exe = fsImpl.readlinkSync(path.join(base, 'exe'));
    const second = readStat();
    if (!second || first.starttime !== second.starttime || first.name !== second.name) return null;
    return identity({ pid, ...first, uids: uid.slice(1).map(Number), exe }, pid);
  } catch (_) { return null; }
}

async function terminateProcess(value, options = {}) {
  const pid = processPid(value);
  if (pid === null) return result('invalid_pid');
  const { readIdentity, confirm, sendSignal, uid } = options || {};
  if (![readIdentity, confirm, sendSignal].every((fn) => typeof fn === 'function')) {
    return result('action_unavailable');
  }
  if (!validUid(uid)) return result('owner_unavailable');
  if (pending.has(pid)) return result('action_in_progress');
  pending.add(pid);
  const read = async () => {
    try { return identity(await readIdentity(pid), pid); }
    catch (_) { return null; }
  };
  try {
    const first = await read();
    if (!first) return result('process_unavailable');
    if (!first.uids.every((owner) => owner === uid)) return result('not_owner');
    let accepted;
    try { accepted = await confirm(first); }
    catch (_) { return result('confirmation_failed'); }
    if (accepted !== true) return result('cancelled');
    const current = await read();
    if (!current) return result('process_unavailable');
    if (!current.uids.every((owner) => owner === uid)) return result('not_owner');
    if (current.starttime !== first.starttime || current.exe !== first.exe || current.name !== first.name) {
      return result('process_changed');
    }
    try {
      if (await sendSignal(pid, 'SIGTERM') === false) return result('signal_failed');
      return result('signal_sent', true);
    } catch (err) {
      return result(err?.code === 'EPERM' ? 'permission_denied'
        : err?.code === 'ESRCH' ? 'process_unavailable' : 'signal_failed');
    }
  } finally { pending.delete(pid); }
}

module.exports = { terminateProcess, readProcessIdentity };
