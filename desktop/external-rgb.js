'use strict';
/* Music mode on external keyboards and mice (OpenRGB), main process.
 *
 * Runs `python -m rog_monitor.openrgb_music` and hands it the music engine's
 * frames, one JSON line each ({colours, brightness}). The helper paints only
 * the external devices OpenRGB already drives and puts their colours and mode
 * back when its stdin closes. Nothing here talks to a device.
 *
 * Frames are sent at most every MIN_GAP_MS, only when they change, and never
 * while the pipe is full (a slow helper drops frames instead of piling them up).
 */

const MIN_GAP_MS = 30;
const STOP_WAIT_MS = 2000;

function frameLine(frame) {
  if (!frame || !Array.isArray(frame.colours) || !frame.colours.length) return null;
  const colours = frame.colours.slice(0, 16).map((c) => String(c).replace(/^#/, '').toLowerCase())
    .filter((c) => /^[0-9a-f]{6}$/.test(c));
  if (!colours.length) return null;
  const brightness = ['low', 'med', 'high'].includes(frame.brightness) ? frame.brightness : 'high';
  return `${JSON.stringify({ colours, brightness })}\n`;
}

function createExternalRgb({ spawn, command, args, env, cwd, now = Date.now, onStatus, minGapMs = MIN_GAP_MS }) {
  let proc = null;
  let lastLine = null;
  let lastAt = -Infinity;
  let blocked = false;
  let status = null;
  let out = '';
  let exited = false;

  try {
    proc = spawn(command, args, { stdio: ['pipe', 'pipe', 'ignore'], env, cwd });
  } catch (_) {
    proc = null;
  }
  if (!proc) {
    status = { ok: false, reason: 'spawn_failed' };
    if (onStatus) onStatus(status);
  } else {
    proc.once('error', () => {
      if (!status) {
        status = { ok: false, reason: 'spawn_failed' };
        if (onStatus) onStatus(status);
      }
    });
    proc.stdin.on('error', () => { blocked = true; });
    proc.stdin.on('drain', () => { blocked = false; });
    proc.stdout.on('data', (chunk) => {
      if (status) return;
      out += chunk.toString('utf-8');
      const nl = out.indexOf('\n');
      if (nl < 0) {
        if (out.length > 65536) out = '';
        return;
      }
      try {
        const parsed = JSON.parse(out.slice(0, nl));
        status = parsed && parsed.ok === true
          ? { ok: true, devices: (Array.isArray(parsed.devices) ? parsed.devices : []).map(String).slice(0, 16) }
          : { ok: false, reason: String((parsed && parsed.reason) || 'openrgb_error') };
      } catch (_) {
        status = { ok: false, reason: 'openrgb_error' };
      }
      if (onStatus) onStatus(status);
    });
    proc.once('exit', () => { exited = true; });
  }

  function send(frame) {
    if (!proc || exited || blocked || !status || !status.ok) return false;
    const line = frameLine(frame);
    if (!line || line === lastLine) return false;
    const ts = now();
    if (ts - lastAt < minGapMs) return false;
    lastLine = line;
    lastAt = ts;
    if (!proc.stdin.write(line)) blocked = true;
    return true;
  }

  // Closing stdin lets the helper restore the devices; SIGTERM if it hangs.
  function stop() {
    if (!proc || exited) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        try { proc.kill('SIGTERM'); } catch (_) { /* gone */ }
        resolve();
      }, STOP_WAIT_MS);
      proc.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      try { proc.stdin.end(); } catch (_) { /* gone */ }
    });
  }

  return { send, stop, get status() { return status; } };
}

module.exports = { createExternalRgb, frameLine, MIN_GAP_MS };
