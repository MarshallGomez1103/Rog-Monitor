'use strict';

function settingsNeedBackendRestart(payload = {}) {
  return ['alerts', 'temp_colors', 'notifications', 'lang']
    .some((key) => Object.prototype.hasOwnProperty.call(payload || {}, key));
}

module.exports = { settingsNeedBackendRestart };
