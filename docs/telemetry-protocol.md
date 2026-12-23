# Transporte de telemetría

El contrato de datos conserva `schema:1`. La CLI lo emite por defecto:

```sh
python -m rog_monitor --json-stream
python -m rog_monitor --json-stream --telemetry-schema 2
```

El escritorio solicita schema 2 y reconstruye el snapshot antes de enviarlo a
dashboard y overlay. La TUI conserva su muestreo directo.

Schema 2 usa objetos NDJSON con `schema:2`, `stream`, `seq`, `type` y `data`.
`stream` cambia al reiniciar el productor y `seq` comienza en cero. El primer
mensaje y cada trigésimo son `type:"snapshot"`; `data` contiene el snapshot
schema 1 completo. Los deltas contienen todos los campos actuales excepto
`series`; cada operación de serie admite exactamente una de estas formas:

```json
{"cpu_temp":{"drop":1,"append":[null]}}
```

`drop` elimina puntos iniciales antes de añadir `append`. `{ "replace": [...] }`
reemplaza una serie y `{ "remove": true }` la retira. Las claves son los IDs
existentes; `ts`, cuando existe, es el timestamp epoch de la muestra. No se
fabrican timestamps para snapshots schema 1 antiguos ni se convierten huecos
`null` en ceros.

Los mensajes conocidos inválidos, pérdidas, repeticiones, cambios de stream
sin snapshot y orden inverso invalidan la reconstrucción. Hasta el próximo
snapshot válido no se publican muestras ni se reinicia el reloj de frescura.
Versiones y tipos desconocidos se ignoran. Una línea rota invalida la secuencia
en su posición exacta; un snapshot anterior en el mismo chunk no la recupera.

El parser limita cada línea a 1.048.576 caracteres y descarta el exceso hasta
el siguiente salto. Los historiales admiten como máximo 128 series de 86.400
puntos por serie, sujetos también al límite de línea. No existe una cola de
reintentos de deltas: la recuperación usa snapshots periódicos o el reinicio
supervisado del backend. El pipe aplica contrapresión al productor.

## Sensors and battery voltage

The snapshot also carries two additive keys.

- `sensors`: one row per hwmon temperature input,
  `{"chip":"iwlwifi_1","label":"temp1","temp_c":47.0,"kind":"wifi"}`. `kind` is `cpu`, `gpu`,
  `disk`, `wifi`, `board` or `other`. The list is `[]` when nothing can be read, which is always
  the case on Windows and macOS. A graphics chip that is suspended or suspending is not read and
  has no row.
- `battery.voltage_v`: the present voltage in volts, from `voltage_now`, or `null` when it cannot
  be read. Only the Linux reader sends it. `battery` stays `null` with no battery.

## Graphics cards and processes

- `gpu.active` is the dedicated card that is awake, `gpu.igpu` the integrated one. `gpu.dgpu`
  appears only when an AMD or Intel dedicated card is asleep: it identifies the card without
  waking it.
- Each listed process also carries `ppid`, `uid`, `user`, `state` (the letter of
  `/proc/<pid>/stat`), `starttime` (clock ticks since boot, which tells a reused pid apart) and
  `rss_bytes`. `uid` and `user` are `null` when the owner cannot be read.

## Medición reproducible sin sensores

```sh
PYTHONPATH=src python scripts/measure-telemetry.py --schema 1
PYTHONPATH=src python scripts/measure-telemetry.py --schema 2
node --test desktop/test/telemetry-protocol.test.js desktop/test/backend-bridge.test.js
PYTHONPATH=src python -m unittest tests.test_telemetry_protocol tests.test_contract tests.test_cli_modes
```

El escenario usa el fixture completo, ocho series, ventanas de 600 puntos y
1.000 ticks. Incluye la serialización inicial de `snapshot_json` en ambos modos.
PSS mide únicamente el proceso de simulación; no representa la aplicación ni
el coste de sus sensores.
