'use strict';
// Caché de SMART (funciones puras + escritura atómica, sin Electron).
//
// Leer SMART fresco exige root: SIEMPRE es una acción explícita del usuario
// (pkexec desde el panel de discos). Cuando esa lectura sale bien, se guarda un
// resumen en ~/.cache/rog-monitor/smart.json para que el backend/TUI lo muestren
// sin root. Formato: { "/dev/nvme0n1": {ts_epoch, ok, health_passed, temp_c,
// percentage_used, power_on_hours, media_errors, critical_warning, err, power_cycles,
// self_test}, ... } (the last two are additive: old entries do not have them).
// Lo lee src/rog_monitor/sysinfo.py (smart_cached). Sólo se guardan lecturas con
// veredicto SMART: un fallo (pkexec cancelado, smartctl ausente) nunca pisa datos buenos.

const fs = require('fs');
const os = require('os');
const path = require('path');
const fsutil = require('./fsutil');

function cachePath(env = process.env, home = os.homedir()) {
  const base = env.XDG_CACHE_HOME || path.join(home, '.cache');
  return path.join(base, 'rog-monitor', 'smart.json');
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 80) : null);

// NVMe result (self_test_result.value): 0 = no error; 5..7 = failure; 1..4, 8, 9 =
// aborted (neither passed nor failed). 15 = unused entry.
function nvmePassed(v) {
  if (v === 0) return true;
  if (v === 5 || v === 6 || v === 7) return false;
  return null;
}

// `smartctl -j -a` self-test log -> {count, in_progress, remaining_percent, last}
// or null if the JSON has no log (old smartctl / no support). smartctl lists the most
// recent first. `last`'s power_on_hours = the disk's usage hours when it ran:
// smartctl does NOT give the wall-clock date of the test.
function selfTest(json) {
  if (!json || typeof json !== 'object') return null;
  const nv = json.nvme_self_test_log;
  if (nv && typeof nv === 'object') {
    const table = Array.isArray(nv.table) ? nv.table.filter((e) => e && typeof e === 'object') : [];
    const op = num((nv.current_self_test_operation || {}).value);
    const running = op != null && op !== 0;
    const done = num(nv.current_self_test_completion_percent);
    const last = table[0];
    return {
      count: table.length,
      in_progress: running,
      remaining_percent: running && done != null ? Math.max(0, 100 - done) : null,
      last: last ? {
        type: str((last.self_test_code || {}).string),
        result: str((last.self_test_result || {}).string),
        passed: nvmePassed(num((last.self_test_result || {}).value)),
        power_on_hours: num(last.power_on_hours),
      } : null,
    };
  }
  const ata = json.ata_smart_self_test_log;
  if (ata && typeof ata === 'object') {
    const std = ata.standard || {};
    const table = Array.isArray(std.table) ? std.table.filter((e) => e && typeof e === 'object') : [];
    const cur = ((json.ata_smart_data || {}).self_test || {}).status || {};
    const remaining = num(cur.remaining_percent);
    const last = table[0];
    const status = (last && last.status) || {};
    return {
      count: num(std.count) ?? table.length,
      in_progress: remaining != null,
      remaining_percent: remaining,
      last: last ? {
        type: str((last.type || {}).string),
        result: str(status.string),
        passed: typeof status.passed === 'boolean' ? status.passed : null,
        power_on_hours: num(last.lifetime_hours),
      } : null,
    };
  }
  return null;
}

// JSON de `smartctl -j -a` -> entrada de caché, o null si no hay veredicto SMART
// (p. ej. permiso denegado: smartctl devuelve JSON sin smart_status).
function buildEntry(json, nowMs = Date.now()) {
  if (!json || typeof json !== 'object') return null;
  const st = json.smart_status;
  if (!st || typeof st.passed !== 'boolean') return null;
  const nvme = json.nvme_smart_health_information_log || {};
  const ata = {};
  (((json.ata_smart_attributes || {}).table) || []).forEach((a) => {
    if (a && a.name && a.raw) ata[a.name] = a.raw.value;
  });
  const hours = num(nvme.power_on_hours) ?? num((json.power_on_time || {}).hours) ?? num(ata.Power_On_Hours);
  const cycles = num(nvme.power_cycles) ?? num(json.power_cycle_count) ?? num(ata.Power_Cycle_Count);
  const dataUnits = num(nvme.data_units_written);
  const ataLbas = num(ata.Total_LBAs_Written);
  const rawTb = dataUnits != null && dataUnits >= 0
    ? (dataUnits * 512000) / 1e12
    : (ataLbas != null && ataLbas >= 0 ? (ataLbas * 512) / 1e12 : null);
  return {
    ts_epoch: Math.floor(nowMs / 1000),
    ok: true,
    health_passed: st.passed,
    temp_c: num((json.temperature || {}).current) ?? num(nvme.temperature),
    percentage_used: num(nvme.percentage_used),
    power_on_hours: hours,
    media_errors: num(nvme.media_errors),
    critical_warning: num(nvme.critical_warning),
    err: null,
    // Additive (v22): sysinfo.smart_cached treats them as optional (old caches without them).
    power_cycles: cycles,
    self_test: selfTest(json),
    // Additive (v24): early-failure counters for rog_monitor.disk_depth.smart_risk.
    available_spare: num(nvme.available_spare),
    available_spare_threshold: num(nvme.available_spare_threshold),
    reallocated: num(ata.Reallocated_Sector_Ct),
    pending_sectors: num(ata.Current_Pending_Sector),
    uncorrectable: num(ata.Offline_Uncorrectable) ?? num(ata.Reported_Uncorrect),
    // Additive (v25): wear / power-loss counters for Disk detail pages.
    unsafe_shutdowns: num(nvme.unsafe_shutdowns) ?? num(ata.Unsafe_Shutdown_Count) ?? num(ata['Power-Off_Retract_Count']),
    data_units_written: dataUnits,
    data_written_tb: rawTb != null ? Math.round(rawTb * 100) / 100 : null,
  };
}

// Mezcla una entrada en el objeto de caché (lo normaliza si estaba corrupto).
function mergeEntry(cache, device, entry) {
  const base = cache && typeof cache === 'object' && !Array.isArray(cache) ? cache : {};
  return entry ? { ...base, [device]: entry } : base;
}

// Directorio 0700; fsutil sincroniza el temporal 0600 antes de rename.
function writeAtomic(file, obj, fsImpl = fs) {
  fsImpl.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fsutil.writeAtomic(file, JSON.stringify(obj) + '\n', { mode: 0o600 }, fsImpl);
}

function readCache(file, fsImpl = fs) {
  try { return JSON.parse(fsImpl.readFileSync(file, 'utf-8')); } catch (_) { return {}; }
}

// Registra una lectura SMART buena. Devuelve true si escribió; nunca lanza
// (la caché es una comodidad: no debe romper el panel si el disco está lleno).
function recordSmart(device, json, opts = {}) {
  const fsImpl = opts.fsImpl || fs;
  const entry = buildEntry(json, opts.nowMs);
  if (!entry) return false;
  const file = opts.file || cachePath();
  try {
    writeAtomic(file, mergeEntry(readCache(file, fsImpl), device, entry), fsImpl);
    return true;
  } catch (_) { return false; }
}

// Por qué falló una lectura sin salida útil. `res` = {out, err, needsInstall} de runPriv.
// Códigos: needs_install | cancelled | denied | no_smartctl | empty. El renderer los traduce.
function classifyFailure(res) {
  if (res && res.needsInstall) return 'needs_install';
  const err = String((res && res.err) || '').toLowerCase();
  if (/dismiss|cancel/.test(err)) return 'cancelled';
  if (/not authorized|authentication/.test(err)) return 'denied';
  if (/smartctl.*(not found|no such file)|(not found|no such file).*smartctl/.test(err)) return 'no_smartctl';
  return 'empty';
}

// smartctl devuelve JSON aun sin permiso o sin veredicto; si no trae ningún dato útil,
// el primer mensaje suyo explica el motivo. null = el JSON sí trae datos.
function noDataReason(json) {
  if (!json || typeof json !== 'object') return 'JSON vacío';
  if (buildEntry(json, 0) || json.nvme_smart_health_information_log || json.ata_smart_attributes) return null;
  const m = (((json.smartctl || {}).messages) || []).find((x) => x && x.string);
  return m ? m.string : 'smartctl no devolvió datos SMART';
}

module.exports = {
  cachePath, buildEntry, selfTest, mergeEntry, writeAtomic, readCache, recordSmart, classifyFailure, noDataReason,
};
