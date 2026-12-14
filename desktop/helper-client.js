'use strict';
/*
 * Client for the resident root helper (scripts/rog-helperd.py, started by
 * rog-monitor-helper.socket). One JSON line out, one JSON line back.
 *
 * It is only a faster road to the same three helpers pkexec runs: the daemon asks polkit
 * about this process with the same action ids, and each helper validates its arguments
 * itself. When the socket is missing (not installed, Flatpak, macOS) or the connection
 * fails before an answer, the caller falls back to pkexec. A polkit "no" is an answer:
 * it is returned as is, never retried through pkexec.
 */
const fs = require('node:fs');
const netDefault = require('node:net');

const SOCKET_PATH = '/run/rog-monitor/helper.sock';
// Same set as the daemon's HELPERS and the polkit policy's auth_admin_keep actions.
const DAEMON_HELPERS = Object.freeze(['rog-ctl.sh', 'apply-power-control.sh', 'apply-gpu-clocks.sh']);
const MAX_REPLY = 4 * 1024 * 1024;

// The fan path (`rog-ctl.sh fans-restart`) stays on pkexec, exactly as before.
function eligible(name, args = []) {
  return DAEMON_HELPERS.includes(name) && !(name === 'rog-ctl.sh' && String(args[0]) === 'fans-restart');
}

function available(name, args = [], { fsImpl = fs, socketPath = SOCKET_PATH } = {}) {
  if (!eligible(name, args)) return false;
  try {
    return fsImpl.statSync(socketPath).isSocket();
  } catch (_e) {
    return false;
  }
}

// The daemon's reply as {ok, out, err} like run(), plus `denied` when polkit said no.
function toResult(reply) {
  if (!reply || typeof reply !== 'object') return null;
  const res = { ok: reply.ok === true, out: String(reply.out || ''), err: String(reply.err || '') };
  if (reply.denied) res.denied = String(reply.denied);
  if (reply.denied === 'dismissed') res.cancelled = true;
  return res;
}

// Resolves to a result, or to null when the daemon could not be used (fall back to pkexec).
function request(name, args, timeoutMs, { net = netDefault, socketPath = SOCKET_PATH } = {}) {
  return new Promise((resolve) => {
    let done = false;
    let buf = '';
    let answered = false;
    let timer = null;
    const finish = (v) => { if (!done) { done = true; clearTimeout(timer); try { sock.destroy(); } catch (_e) { /* closed */ } resolve(v); } };
    const sock = net.createConnection(socketPath);
    // A password prompt can take a while: allow the action's own timeout plus two minutes.
    timer = setTimeout(() => finish(answered ? { ok: false, out: '', err: 'helper timed out' } : null), timeoutMs + 120000);
    sock.setEncoding('utf8');
    sock.on('connect', () => {
      answered = true; // from here on, a failure is not a reason to run the action again
      sock.write(JSON.stringify({ helper: name, args: args.map(String) }) + '\n');
    });
    sock.on('data', (d) => {
      buf += d;
      if (buf.length > MAX_REPLY) return finish({ ok: false, out: '', err: 'helper reply too large' });
      const nl = buf.indexOf('\n');
      if (nl < 0) return undefined;
      let reply = null;
      try { reply = JSON.parse(buf.slice(0, nl)); } catch (_e) { reply = null; }
      return finish(toResult(reply) || { ok: false, out: '', err: 'bad helper reply' });
    });
    sock.on('error', () => finish(answered ? { ok: false, out: '', err: 'helper connection lost' } : null));
    sock.on('close', () => finish(answered ? { ok: false, out: '', err: 'helper closed the connection' } : null));
  });
}

module.exports = { SOCKET_PATH, DAEMON_HELPERS, eligible, available, toResult, request };
