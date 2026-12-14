'use strict';

function cleanGpuPending(value, current) {
  const raw = String(value || '').trim();
  const norm = raw.toLowerCase();
  if (!raw || norm === 'none' || norm === 'unknown' || norm === String(current || '').toLowerCase()) {
    return null;
  }
  return raw;
}

function cleanGpuAction(value) {
  const raw = String(value || '').trim();
  const norm = raw.toLowerCase();
  if (!raw || norm === 'none' || norm === 'noaction' || norm === 'unknown') return null;
  return raw;
}

module.exports = { cleanGpuPending, cleanGpuAction };
