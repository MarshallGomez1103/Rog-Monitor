# S18-SMART — Caché SMART con escritura sincronizada

Estado: TESTED · Base: `8d0b772`.

`desktop/smart.js` utiliza `desktop/fsutil.js` con filesystem inyectable.
Conserva directorios 0700 y archivos 0600. La secuencia es escribir el temporal,
fsync, cerrar y renombrar. Un fallo conserva el archivo anterior, limpia el
temporal y mantiene la API `recordSmart()` sin excepciones hacia la UI.

Archivos: `desktop/{smart,fsutil}.js`, `desktop/test/{smart,fsutil}.test.js`.
RED: seis pruebas fallaron por falta de fsync/inyección/limpieza. GREEN y
reverificación integrada: `node --test --experimental-test-coverage
--test-coverage-lines=90 desktop/test/fsutil.test.js desktop/test/smart.test.js`,
19/19, rc=0; módulos de producto 100 % líneas.

Solo se utilizaron archivos temporales y fakes; no se ejecutó smartctl.
Siguiente: extracciones S08 y tokens CSS.
Reversión: revertir el commit correspondiente.
