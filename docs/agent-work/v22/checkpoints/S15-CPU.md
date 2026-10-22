# S15-CPU — Información de CPU y paridad TUI

Estado: TESTED · Base: `fa45860`.

`cpu_info.py` recoge topología, frecuencias declaradas, microcódigo, cachés y
virtualización desde fuentes de lectura. Datos estáticos cacheados, copias independientes.
Las máscaras PMU explícitas determinan P/E; no se infiere por SMT. Soporte de
virtualización no implica firmware habilitado. Las cachés se deduplican por
paquete/tipo/CPUs compartidas; los totales incompletos permanecen null.

El modal de núcleos añade Información, conserva la rejilla y gestiona pestañas,
Escape y retorno del foco. La tarjeta CPU abre el mismo detalle con ratón o teclado.
En TUI, `i` abre el detalle, `[` / `]` cambian página y Escape cierra. La vista
respeta 60×20 en ocho idiomas. Los estados de navegación no salen en el JSON.

RED: módulos ausentes; cableado sin cpu.info; cachés parciales y detalle TUI
recortado. Cada fallo tiene regresión y GREEN posterior.

Verificación integrada:
- `python -m unittest tests.test_cpu_info tests.test_cpu_info_view tests.test_app_orchestration tests.test_tui_render`: **115**, rc=0, con guard y fixtures.
- `node --test desktop/test/cpu-info.test.js`: **7/7**, rc=0.
- `node scripts/validate-i18n.mjs`: **1142 claves × 8 idiomas**, rc=0.
- CDP `evidence/S15/check-cpu-info.mjs`: **27/27**, rc=0, eventos Input reales,
  dos tamaños, ocho idiomas, pestañas, detalle por núcleo, tarjeta y foco.
- Suite Node durante integración: **441/441**, **99,05 %** de líneas, rc=0.
- Última suite Python aislada: **1077 OK**, un skip, **94,70 %**, anterior a
  las últimas regresiones de completitud y paginación; se repetirá al cerrar la tanda.

El arnés desactiva transiciones y desplazamiento suave para medir posiciones
estables. No se consultó hardware real. Reversión: revertir el commit.
