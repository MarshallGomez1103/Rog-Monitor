'use strict';
// Escaneo de espacio en disco bajo demanda (vista tipo WizTree). El escáner es
// `python -m rog_monitor.disk_usage` en un proceso APARTE: el stream de telemetría
// nunca espera. Aquí: validación de la carpeta (sin shell), un escaneo a la vez,
// progreso NDJSON reenviado al renderer y cancelación (SIGTERM → resultado parcial;
// SIGKILL si no sale a tiempo). Sin Electron: spawn, fs y temporizadores se inyectan.
const nodePath = require('path');
const { StringDecoder } = require('string_decoder');
const { createParserState, parseNdjson } = require('./backend-bridge');

const VIRTUAL_ROOTS = ['/proc', '/sys', '/dev', '/run'];
const MAX_PATH_LENGTH = 4096;
const RESULT_MAX_BUFFER = 32 * 1024 * 1024; // el árbol recortado pesa < 1 MB; holgura amplia
const KILL_GRACE_MS = 3000;
const HARD_TIMEOUT_MS = 180000; // el escáner corta solo a los 120 s; esto es la red de seguridad

function isVirtual(p) {
  return VIRTUAL_ROOTS.some((v) => p === v || p.startsWith(v + '/'));
}

// Valida la carpeta elegida: string, absoluta, sin NUL, existe y es un directorio
// (el enlace simbólico de la raíz se resuelve UNA vez con realpath; dentro no se siguen).
function validateScanPath(input, fs) {
  if (typeof input !== 'string' || !input) return { ok: false, reason: 'invalid_path' };
  if (input.length > MAX_PATH_LENGTH || input.includes('\0')) return { ok: false, reason: 'invalid_path' };
  if (!nodePath.isAbsolute(input)) return { ok: false, reason: 'not_absolute' };
  let real;
  try {
    real = fs.realpathSync(nodePath.normalize(input));
  } catch (_) {
    return { ok: false, reason: 'missing' };
  }
  let st;
  try {
    st = fs.statSync(real);
  } catch (_) {
    return { ok: false, reason: 'missing' };
  }
  if (!st.isDirectory()) return { ok: false, reason: 'not_directory' };
  if (isVirtual(real)) return { ok: false, reason: 'virtual_fs' };
  return { ok: true, path: real };
}

// Progreso para el renderer: solo números acotados y la ruta actual (texto plano).
function cleanProgress(msg, id) {
  const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
  return {
    id,
    entries: num(msg.entries), bytes: num(msg.bytes), files: num(msg.files), dirs: num(msg.dirs),
    errors: num(msg.errors), elapsed_s: num(msg.elapsed_s),
    current: typeof msg.current === 'string' ? msg.current.slice(0, 1024) : '',
  };
}

// opts: spawn, command, baseArgs (antes de --root), env, cwd, fs, onProgress(p), onDone(d),
// logger, setTimeout/clearTimeout, killGraceMs, hardTimeoutMs, maxBuffer.
function createDiskScanManager(opts) {
  const {
    spawn, command, env, cwd, fs,
    baseArgs = ['-m', 'rog_monitor.disk_usage'],
    onProgress = () => {}, onDone = () => {},
    logger = console,
    killGraceMs = KILL_GRACE_MS, hardTimeoutMs = HARD_TIMEOUT_MS, maxBuffer = RESULT_MAX_BUFFER,
  } = opts;
  const timers = { setTimeout: opts.setTimeout || setTimeout, clearTimeout: opts.clearTimeout || clearTimeout };
  let current = null; // { id, proc, killTimer, hardTimer, cancelled, result, error, stderr }
  let nextId = 1;

  function clear(job) {
    if (job.killTimer) { timers.clearTimeout(job.killTimer); job.killTimer = null; }
    if (job.hardTimer) { timers.clearTimeout(job.hardTimer); job.hardTimer = null; }
  }

  function finish(job, code) {
    if (job.done) return;
    job.done = true;
    clear(job);
    if (current === job) current = null;
    if (job.result) {
      onDone({ id: job.id, ok: true, cancelled: job.cancelled, result: job.result });
    } else if (job.error) {
      onDone({ id: job.id, ok: false, reason: job.error.reason || 'scan_error', err: String(job.error.err || '') });
    } else {
      onDone({
        id: job.id, ok: false, cancelled: job.cancelled,
        reason: job.cancelled ? 'cancelled' : 'crashed',
        err: job.stderr.slice(-400) || (code == null ? '' : `exit ${code}`),
      });
    }
  }

  function start(input) {
    if (current) return { ok: false, reason: 'busy' };
    const v = validateScanPath(input, fs);
    if (!v.ok) return v;
    const id = nextId++;
    let proc;
    try {
      // argv sin shell: la ruta viaja como un argumento más, nunca se interpreta
      proc = spawn(command, [...baseArgs, '--root', v.path], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (err) {
      return { ok: false, reason: 'spawn_failed', err: String(err && err.message) };
    }
    const job = { id, proc, killTimer: null, hardTimer: null, cancelled: false, result: null, error: null, stderr: '', done: false };
    current = job;
    let parser = createParserState();
    const decoder = new StringDecoder('utf8');
    proc.stdout.on('data', (chunk) => {
      const r = parseNdjson(parser, decoder.write(chunk), maxBuffer);
      parser = r.state;
      if (r.overflow) logger.warn('[disk-usage] línea demasiado grande; descartada');
      for (const msg of r.messages) {
        if (msg.type === 'progress') onProgress(cleanProgress(msg, id));
        else if (msg.type === 'result' && msg.ok === true && msg.tree) job.result = msg;
        else if (msg.type === 'error') job.error = msg;
      }
    });
    proc.stderr.on('data', (d) => { job.stderr = (job.stderr + d.toString()).slice(-4000); });
    proc.on('error', (err) => { job.stderr += String(err && err.message); finish(job, null); });
    proc.on('close', (code) => finish(job, code));
    job.hardTimer = timers.setTimeout(() => { job.hardTimer = null; cancel(); }, hardTimeoutMs);
    return { ok: true, id, path: v.path };
  }

  // SIGTERM: el escáner corta y aún imprime el árbol parcial. Si no sale en killGraceMs, SIGKILL.
  function cancel() {
    const job = current;
    if (!job) return { ok: false, reason: 'idle' };
    if (job.cancelled) return { ok: true, id: job.id };
    job.cancelled = true;
    try { job.proc.kill('SIGTERM'); } catch (_) { /* ya salió */ }
    job.killTimer = timers.setTimeout(() => {
      job.killTimer = null;
      try { job.proc.kill('SIGKILL'); } catch (_) { /* ya salió */ }
    }, killGraceMs);
    return { ok: true, id: job.id };
  }

  return { start, cancel, isRunning: () => !!current };
}

module.exports = { VIRTUAL_ROOTS, validateScanPath, cleanProgress, createDiskScanManager, isVirtual };
