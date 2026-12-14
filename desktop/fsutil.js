'use strict';
// Escritura atómica (F1-06): tmp en el mismo directorio + fsync + rename.
// Un corte a mitad (crash, apagón, disco lleno) deja el archivo anterior intacto, nunca uno truncado.
const fs = require('node:fs');
const path = require('node:path');

function writeAtomic(file, data, opts, fsImpl = fs) {
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.tmp`);
  let fd;
  try {
    fd = fsImpl.openSync(tmp, 'w', opts && opts.mode);
    fsImpl.writeFileSync(fd, data);
    fsImpl.fsyncSync(fd);
    fsImpl.closeSync(fd);
    fd = undefined;
    fsImpl.renameSync(tmp, file);
  } catch (e) {
    if (fd !== undefined) { try { fsImpl.closeSync(fd); } catch (_) {} }
    try { fsImpl.unlinkSync(tmp); } catch (_) {}
    throw e;
  }
}

module.exports = { writeAtomic };
