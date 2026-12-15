'use strict';
/* The "Servers" view's data: one `python -m rog_monitor --fleet-json` process, only while the
 * view is open. It owns every SSH link; this side only reads its JSON lines, checks their shape
 * and hands them to the window, and writes the two commands it knows (retry, silence).
 * Closing stdin makes the Python side stop every link (see src/rog_monitor/fleet_json.py). */

const MAX_LINE = 4 * 1024 * 1024;
const MAX_SERVERS = 500;
const COMMANDS = new Set(['retry', 'silence']);

/** One stdout line -> the frame the window gets, or null if it is not a valid frame. */
function parseFrame(line) {
  if (typeof line !== 'string' || !line || line.length > MAX_LINE) return null;
  let v;
  try { v = JSON.parse(line); } catch (_) { return null; }
  if (!v || typeof v !== 'object' || v.schema !== 1 || !Array.isArray(v.servers)) return null;
  const servers = v.servers
    .filter((s) => s && typeof s === 'object' && typeof s.alias === 'string' && typeof s.state === 'string')
    .slice(0, MAX_SERVERS);
  return { schema: 1, t: Number.isFinite(v.t) ? v.t : null, servers };
}

/** A command line for stdin, or null when it is not one of ours. */
function commandLine(cmd, alias) {
  if (!COMMANDS.has(cmd) || typeof alias !== 'string' || !alias || alias.length > 64) return null;
  return JSON.stringify({ cmd, alias }) + '\n';
}

function createFleetStream({ spawn, command, env, cwd, onFrame, onState, interval = 2 }) {
  let proc = null;
  let buf = '';
  const state = (s) => { if (onState) onState(s); };

  function start() {
    if (proc) return { ok: true, already: true };
    try {
      proc = spawn(command, ['-m', 'rog_monitor', '--fleet-json', '--interval', String(interval)],
        { cwd, env, stdio: ['pipe', 'pipe', 'ignore'] });
    } catch (e) {
      proc = null;
      state({ running: false, reason: 'spawn_failed' });
      return { ok: false, reason: 'spawn_failed' };
    }
    const me = proc;
    buf = '';
    me.stdout.setEncoding('utf8');
    me.stdout.on('data', (chunk) => {
      if (me !== proc) return;
      buf += chunk;
      if (buf.length > MAX_LINE * 2) buf = buf.slice(-MAX_LINE);
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const frame = parseFrame(buf.slice(0, i));
        buf = buf.slice(i + 1);
        if (frame && onFrame) onFrame(frame);
      }
    });
    me.on('error', () => { if (me === proc) { proc = null; state({ running: false, reason: 'spawn_failed' }); } });
    me.on('exit', (code) => { if (me === proc) { proc = null; state({ running: false, reason: code === 0 ? 'stopped' : 'exited', code }); } });
    if (me.stdin && me.stdin.on) me.stdin.on('error', () => {});
    state({ running: true });
    return { ok: true };
  }

  function stop() {
    const me = proc;
    if (!me) return { ok: true };
    proc = null;
    try { me.stdin.end(); } catch (_) { /* already closed */ }
    const t = setTimeout(() => { try { me.kill(); } catch (_) { /* gone */ } }, 3000);
    if (t.unref) t.unref();
    state({ running: false, reason: 'stopped' });
    return { ok: true };
  }

  function send(cmd, alias) {
    const line = commandLine(cmd, alias);
    if (!line) return { ok: false, reason: 'invalid' };
    if (!proc) return { ok: false, reason: 'not_running' };
    try { proc.stdin.write(line); } catch (_) { return { ok: false, reason: 'not_running' }; }
    return { ok: true };
  }

  return { start, stop, send, running: () => Boolean(proc) };
}

module.exports = { createFleetStream, parseFrame, commandLine, MAX_SERVERS };
