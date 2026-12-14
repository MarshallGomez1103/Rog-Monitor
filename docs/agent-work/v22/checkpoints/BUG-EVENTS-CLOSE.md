# BUG-EVENTS-CLOSE — Cierre del detalle de eventos

Estado: TESTED · Base: `0be5a83` · Versión: 22.0.0.

El diálogo ya existía en `index.html`. La inicialización retornaba al encontrarlo,
sin conectar los manejadores de Cerrar, fondo y Escape. Ahora se conectan una
sola vez tanto al diálogo existente como al creado dinámicamente.

Archivos: `desktop/renderer/event-detail.js`, `desktop/test/event-detail.test.js`.
Se conserva el diseño; el foco entra en Cerrar y vuelve al evento o al listado
si una actualización reemplazó la fila. Enter y Espacio permiten abrir el detalle.

## Evidencia

- RED: siete regresiones fallaron con la implementación anterior; rc=1.
- GREEN: `node --test desktop/test/event-detail.test.js`: 7/7, rc=0.
- CDP con Electron y backend simulado: original 1/4 (tres cierres fallaron),
  corregido 43/43, rc=0. Repetido tras integrar: 43/43, rc=0.
- CDP utiliza `Input.dispatchMouseEvent` y `Input.dispatchKeyEvent`: botón,
  fondo y Escape antes y después de actualizar eventos, reapertura, foco y
  traducción del detalle abierto en los ocho idiomas.
- Suite Node integrada al verificar: 370/370, líneas 98,83 %, rc=0;
  incluye nueve pruebas del protocolo S09 todavía en desarrollo.

No se ejecutaron acciones privilegiadas, cambios de ventiladores ni juegos.
Los logs y capturas permanecen en el directorio privado de pruebas.
Siguiente checkpoint: gate F2-08 y transporte S09.
Reversión: revertir el commit de este checkpoint.
