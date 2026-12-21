'use strict';
// Switching the power profile, answered with what the system really keeps.
// While it switches, TuneD writes the old value to the firmware profile file; tuned-ppd can take
// that for a key press and switch back about a second later. So one read-back proves nothing: the
// D-Bus property has to hold, or it is set again. Only that property is read here, because every
// open of the firmware file makes the switch back more likely.
// src-tauri/src/commands.rs ("set-profile") follows the same rules and constants.

const PPD = [
  'org.freedesktop.UPower.PowerProfiles',
  '/org/freedesktop/UPower/PowerProfiles',
  'org.freedesktop.UPower.PowerProfiles',
];
const STABLE_MS = 1500;
const MAX_ATTEMPTS = 4;
const RETRY_WINDOW_MS = 12000; // no new set after this, so the reply stays under 20 s
const POLL_MS = 250;
const SET_TIMEOUT_MS = 5000;
const READ_TIMEOUT_MS = 2000;

let latest = 0; // the newest switch wins

async function switchProfile(profile, { run, sleep, now }) {
  const id = ++latest;
  const start = now();
  let real = null;
  const failed = (code, err) => ({ ok: false, code, err, requested: profile, profile: real, applied: false });
  const superseded = () => failed('superseded', 'a newer profile switch replaced this one');
  const read = async () => {
    const res = await run('busctl', ['--system', 'get-property', ...PPD, 'ActiveProfile'], READ_TIMEOUT_MS);
    const value = res.ok ? /"(.*)"/.exec(res.out) : null;
    real = value ? value[1] : null;
    return res;
  };

  for (let attempt = 1; ; attempt++) {
    const set = await run('busctl', ['--system', 'set-property', ...PPD, 'ActiveProfile', 's', profile], SET_TIMEOUT_MS);
    if (id !== latest) return superseded();
    if (!set.ok) {
      await read();
      if (id !== latest) return superseded();
      return failed('profile_set_failed', set.err || 'the profile could not be set');
    }
    const since = now();
    do {
      await sleep(POLL_MS);
      if (id !== latest) return superseded();
      const got = await read();
      if (id !== latest) return superseded();
      if (real === null) return failed('profile_read_failed', got.err || 'the active profile could not be read');
      if (real === profile && now() - since >= STABLE_MS) return { ok: true, profile, applied: true };
    } while (real === profile);
    if (attempt >= MAX_ATTEMPTS || now() - start >= RETRY_WINDOW_MS) {
      return failed('profile_not_held', 'the system went back to another profile');
    }
  }
}

module.exports = { switchProfile };
