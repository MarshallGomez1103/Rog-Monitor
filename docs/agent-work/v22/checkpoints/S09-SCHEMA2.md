# S09 — Gate F2-08 y transporte schema 2

Estado: TESTED · Base: `e7cc7b9` · VERSION 22.0.0.

Comprende F2-08 (regresión), N-F2-SCHEMA-01/02, F2-09, F2-10 y N-F2-PERF-01.
Contrato y comandos reproducibles: [telemetry-protocol.md](../../../telemetry-protocol.md).

## Cambios

- `telemetry_protocol.py` y `desktop/telemetry-protocol.js`: snapshot inicial,
  deltas de series, reinicio, secuencias y recuperación periódica.
- `app.py`, `cli.py`, `main.js`, `backend-bridge.js`: selección optativa del
  transporte y reconstrucción antes del IPC. Schema 1 continúa por defecto en CLI.
- Fixture schema 1 intacto, incluido su timestamp ausente. Fixture schema 2
  compartido por Python y Node; ceros y huecos conservados.
- Tests de contrato y terminal usan lectores simulados. Se aislaron también
  fuentes de CPU, DMI, potencia, SMART y driver en tests anteriores.

## RED y GREEN

- Encoder: módulo ausente produjo RED; GREEN 17 pruebas con 150 ticks,
  rollover, altas/bajas, mutación, límites y entradas inválidas; 100 % del módulo.
- Decoder: módulo ausente produjo RED; GREEN 10 pruebas, incluida secuencia
  de 10.000 mensajes con corrupción y resincronización.
- Bridge: dos fallos iniciales de integración; regresión adicional del orden
  `snapshot + línea rota + delta` falló antes de preservar el orden del parser.
  GREEN: decoder + bridge 57/57, rc=0.
- CLI: cuatro errores RED al solicitar schema 2; GREEN específico Python
  130/130, rc=0, incluidos 35 ticks con fallo intermedio del muestreador.
- Aislamiento: los guards detectaron accesos reales anteriores antes de abrir
  sus fuentes. Tras sustituirlos por fakes, suite completa protegida:
  **1.037 tests OK, 1 skipped**, rc=0; cobertura **94,60 %** (piso 80).
- Node completo: **374/374**, cobertura líneas **98,84 %**, rc=0 (piso 90).
- i18n **1109 × 8**, documentos y versión: rc=0.
- Electron real con backend simulado schema 2: **31/31**, sin excepciones ni
  errores de consola; CDP de Eventos integrado **43/43** con eventos Input reales.

La cobertura histórica 95,20 % incluía rutas ejercidas mediante lectores del
host. El resultado protegido actual se registra sin reutilizar aquella evidencia.
La ejecución heredada anterior al aislamiento no sirve como prueba de seguridad.

## Rendimiento simulado (1.000 ticks)

| Transporte | Bytes/tick | CPU ms/tick | PSS KiB |
|---|---:|---:|---:|
| Schema 1 | 40.753,230 | 0,454 | 8.899 |
| Schema 2 | 12.616,414 | 2,461 | 9.535 |

Reducción de bytes: **69,04 %**. La codificación adicional cuesta CPU; esta
medición no demuestra reducción del consumo total de la aplicación. Se mantiene
optativa para clientes CLI y usa un backend compartido en el escritorio.

Validaciones físicas de GPU, overlay en juegos, carga térmica e instalación
siguen BLOCKED_OWNER. No se modificó el diseño del overlay.
Siguiente: S18-SMART, tokens y extracciones S08.
Reversión: revertir el commit y volver a omitir `--telemetry-schema 2`.
