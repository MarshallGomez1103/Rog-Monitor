'use strict';

const MAX_GROUP_SIZE = 64;
const pending = new Set();
const failure = (reason_code) => ({ ok: false, reason_code });
const validUid = (value) => Number.isSafeInteger(value) && value >= 0 && value <= 0xffffffff;
const validStart = (value) => typeof value === 'string' && /^[0-9]+$/.test(value);
function pidNumber(value) {
  if (typeof value === 'string' && /^[1-9][0-9]*$/.test(value)) value = Number(value);
  return Number.isSafeInteger(value) && value > 0 && value <= 0x7fffffff ? value : null;
}

async function captureGroup(rootPid, readTree) {
  let snapshot;
  try { snapshot = await readTree(); }
  catch (_) { return failure('group_unavailable'); }
  if (snapshot?.complete !== true || !Array.isArray(snapshot.rows)) return failure('group_unavailable');
  const nodes = new Map(), children = new Map();
  for (const row of snapshot.rows) {
    const pid = pidNumber(row?.pid);
    if (pid === null || nodes.has(pid) || !Number.isSafeInteger(row.ppid) || row.ppid < 0
        || row.ppid > 0x7fffffff || !validStart(row.starttime)) return failure('group_unavailable');
    nodes.set(pid, { pid, ppid: row.ppid, starttime: row.starttime });
    if (!children.has(row.ppid)) children.set(row.ppid, []);
    children.get(row.ppid).push(pid);
  }
  if (!nodes.has(rootPid)) return failure('group_unavailable');
  const selected = new Map(), stack = [rootPid];
  while (stack.length) {
    const pid = stack.pop();
    if (pid <= 1 || selected.has(pid)) return failure('group_unavailable');
    selected.set(pid, nodes.get(pid));
    if (selected.size > MAX_GROUP_SIZE) return failure('group_too_large');
    for (const child of children.get(pid) || []) stack.push(child);
  }
  return { rows: [...selected.values()].sort((a, b) => a.pid - b.pid) };
}

function verifiedIdentity(value, pid) {
  if (!value || value.pid !== pid || !validStart(value.starttime)
      || !Array.isArray(value.uids) || value.uids.length !== 4 || !value.uids.every(validUid)
      || typeof value.exe !== 'string' || !value.exe.startsWith('/') || typeof value.name !== 'string') return null;
  const name = value.name.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 256);
  if (!name) return null;
  return Object.freeze({ pid, name, starttime: value.starttime, exe: value.exe,
    uids: Object.freeze([...value.uids]) });
}

async function captureIdentities(rows, readIdentity, uid) {
  const identities = [];
  for (const row of rows) {
    let identity;
    try { identity = verifiedIdentity(await readIdentity(row.pid), row.pid); }
    catch (_) { return failure('process_unavailable'); }
    if (!identity) return failure('process_unavailable');
    if (!identity.uids.every((owner) => owner === uid)) return failure('not_owner');
    if (identity.starttime !== row.starttime) return failure('process_changed');
    identities.push(identity);
  }
  return { identities };
}

// La salida describe una simulación. No contiene un adaptador de ejecución.
async function prepareProcessGroup(value, options = {}) {
  const rootPid = pidNumber(value);
  if (rootPid === null || rootPid <= 1) return failure('invalid_pid');
  const { readTree, readIdentity, confirm, uid } = options || {};
  if (![readTree, readIdentity, confirm].every((fn) => typeof fn === 'function')) return failure('action_unavailable');
  if (!validUid(uid)) return failure('owner_unavailable');
  if (pending.has(rootPid)) return failure('action_in_progress');
  pending.add(rootPid);
  try {
    const first = await captureGroup(rootPid, readTree);
    if (!first.rows) return first;
    const captured = await captureIdentities(first.rows, readIdentity, uid);
    if (!captured.identities) return captured;
    const targets = Object.freeze(captured.identities.map(({ pid, name }) => Object.freeze({ pid, name })));
    const preview = Object.freeze({ mode: 'simulated', executes: false,
      title_key: 'process.group.preview_title', message_key: 'process.group.preview_message',
      targets, count: targets.length });
    let accepted;
    try { accepted = await confirm(preview); }
    catch (_) { return failure('confirmation_failed'); }
    if (accepted !== true) return failure('cancelled');
    const current = await captureGroup(rootPid, readTree);
    if (!current.rows) return failure(current.reason_code === 'group_too_large' ? 'group_too_large' : 'group_changed');
    if (current.rows.length !== first.rows.length) return failure('group_changed');
    for (let index = 0; index < first.rows.length; index++) {
      const previous = first.rows[index], row = current.rows[index];
      if (previous.pid !== row.pid || previous.ppid !== row.ppid) return failure('group_changed');
      if (previous.starttime !== row.starttime) return failure('process_changed');
    }
    const checked = await captureIdentities(current.rows, readIdentity, uid);
    if (!checked.identities) return checked;
    if (checked.identities.some((identity, index) => identity.name !== captured.identities[index].name
        || identity.exe !== captured.identities[index].exe)) return failure('process_changed');
    return { ok: true, reason_code: 'preview_ready', mode: 'simulated', executes: false,
      targets, would_signal: 'SIGTERM' };
  } finally { pending.delete(rootPid); }
}

module.exports = { prepareProcessGroup, MAX_GROUP_SIZE };
