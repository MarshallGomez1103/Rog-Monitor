'use strict';
// The XDG autostart entry says how the app starts with the computer. Pure: main.js does the files.
const MODES = ['off', 'background', 'window'];
// --minimized is what entries written before the choice existed carry.
const FLAGS = ['--background', '--minimized'];

const hasStartupFlag = (argv) => argv.some((a) => FLAGS.includes(a));

// null: not a mode. The older on/off switch sent booleans.
function requestedMode(value) {
  if (typeof value === 'boolean') return value ? 'background' : 'off';
  return MODES.includes(value) ? value : null;
}

// text: the entry, or null when there is none.
function entryMode(text) {
  if (text === null) return 'off';
  const exec = /^Exec=(.*)$/m.exec(text);
  // The flags follow the quoted command path, which may hold anything.
  const args = exec ? exec[1].split('"').pop() : '';
  return hasStartupFlag(args.split(/\s+/)) ? 'background' : 'window';
}

// Desktop Entry quoting: reserved characters inside the quotes, then the string escape, then field codes.
const quoted = (s) => `"${s.replace(/["`$\\]/g, '\\$&').replace(/\\/g, '\\\\').replace(/%/g, '%%')}"`;

function entryText(mode, { command, icon }) {
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=Rog-Monitor',
    'Comment=Monitor de hardware para portátiles ASUS ROG',
    `Exec=${quoted(command)}${mode === 'background' ? ' --background' : ''}`,
    `Icon=${icon}`,
    'Terminal=false',
    'Categories=System;Monitor;',
    'StartupWMClass=rog-monitor',
    'X-GNOME-Autostart-enabled=true',
    '',
  ].join('\n');
}

module.exports = { hasStartupFlag, requestedMode, entryMode, entryText };
