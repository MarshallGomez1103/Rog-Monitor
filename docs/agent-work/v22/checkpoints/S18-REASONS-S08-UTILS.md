# S18-REASONS / S08-UTILS — Razones localizadas y utilidades compartidas

Estado: TESTED · Base: `8c76ed9`.

Aura y los controles de potencia añaden `reason_code`, manteniendo `reason`
para consumidores anteriores. El renderer traduce cinco códigos a los ocho
idiomas y actualiza los motivos con el panel abierto. Los mensajes heredados
conocidos también se traducen; los desconocidos conservan su texto.

`ui-utils.js` concentra escape HTML, almacenamiento y clasificación térmica.
Los adaptadores conservan los contratos diferentes de null, clases y umbrales.
Las dos funciones drawChart mantienen contratos distintos (historial de valores
y series temporales múltiples); su unificación no es una extracción equivalente.

RED integrado: dos suites no cargan al faltar los módulos. GREEN:
- `node --test desktop/test/ui-utils.test.js desktop/test/capability-reasons.test.js`: **9/9**, rc=0.
- `python -m unittest test_aura_payloads test_power_control_flows`, con fixtures y guard de hardware: **175**, rc=0.
- `node scripts/validate-i18n.mjs`: **1114 claves × 8 idiomas**, rc=0.
- CDP `evidence/S18/check-utilities-reasons.mjs`: **11/11**, rc=0, ratón real,
  clasificación de núcleos conservada y traducción de NVML en ocho idiomas.
- `node --check desktop/renderer/app.js`: rc=0.

Sin órdenes de Aura ni consultas NVML reales. Reversión: revertir el commit.

Regresión del arnés heredado: escape.test.js evaluaba el adaptador sin window.
Se inyecta RogUiUtils real; conserva las tres aserciones de escape existentes.
RED 0/3 → GREEN 3/3. Suite Node completa: 441/441, 99,05 % líneas, rc=0.
