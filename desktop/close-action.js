'use strict';
// What the window's close button does. Pure: main.js does the window and bus work.
const ACTIONS = ['quit', 'minimize', 'tray', 'ask'];

// Anything else, or nothing, means quit.
const closeAction = (raw) => (ACTIONS.includes(raw) ? raw : 'quit');

// Linux: does something on the desktop show tray icons? Only an explicit yes counts.
const TRAY_HOST_QUERY = [
  '--user', 'get-property', 'org.kde.StatusNotifierWatcher', '/StatusNotifierWatcher',
  'org.kde.StatusNotifierWatcher', 'IsStatusNotifierHostRegistered',
];
const hasTrayHost = (reply) => reply.ok && reply.out === 'b true';

module.exports = { closeAction, TRAY_HOST_QUERY, hasTrayHost };
