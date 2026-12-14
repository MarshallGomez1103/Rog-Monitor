# S18-PROCESS — Confirmación y propiedad de procesos

Estado: TESTED · Base: `cfc6934`.

El IPC valida PID estricto y los cuatro UID. Captura starttime, ejecutable y
nombre saneado antes del diálogo nativo; los revalida antes de SIGTERM.
Cancelar es la opción predeterminada. Una solicitud pendiente bloquea duplicados.
La confirmación usa identidad y traducciones del proceso principal; el renderer
muestra códigos localizados y trata la cancelación sin error.

RED: módulo ausente; regresión adicional de controles bidi RED→GREEN.
Verificación integrada:
- `node --test desktop/test/process-actions.test.js desktop/test/process-action-view.test.js desktop/test/process-ipc.test.js`: **19/19**, rc=0.
- Cobertura específica de los dos módulos de producto: **100 % de líneas**.
- `node scripts/validate-i18n.mjs`: **1118 claves × 8 idiomas**, rc=0.
- `node --check desktop/main.js` y renderer/app.js: rc=0.
- CDP `evidence/S18/check-process-confirmation.mjs`: **2/2**, rc=0; clic real,
  diálogo principal interceptado con respuesta Cancelar y PID inválido rechazado.
  Las señales y lecturas de identidad del arnés son simuladas.

Límite: process.kill no ofrece la atomicidad de pidfd; existe una carrera entre
la última revalidación y SIGTERM. No se enviaron señales a procesos reales.
Reversión: revertir el commit de este checkpoint.

Regresión de idioma automático: con `lang=auto` y locale `es-CO`, el diálogo
usaba inglés. Test IPC RED 0/1 → GREEN 1/1; ahora resuelve el locale antes de traducir.
