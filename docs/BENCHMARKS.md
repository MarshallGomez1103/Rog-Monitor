# Benchmarks reproducibles

Cómo mide ROG Monitor (`src/rog_monitor/benchmarks.py`), qué guarda cada
resultado y cómo comparar dos corridas sin engañarse. Solo biblioteca estándar.

## Método

- **CPU**: N procesos Python (N = hilos lógicos) en un bucle de punto flotante
  al 100 %. Cada uno cuenta iteraciones completadas (lotes de 100 000) y escribe
  el acumulado en un archivo temporal propio; el padre lo lee una vez por
  muestra. **Rendimiento = Δiteraciones / Δt** sobre la fase medida (`iter/s`,
  y por hilo). Es un score sintético para comparar *esta* máquina consigo misma,
  no un benchmark entre equipos.
- **GPU local**: `glmark2`/`vkmark` si existen; si no, 4× `vkcube` en modo
  IMMEDIATE (sin vsync). No expone métrica de trabajo: solo telemetría térmica.
- **Muestreo**: 1 muestra/s con los lectores del monitor (hwmon, RAPL, NVML,
  `/proc/stat`, cpufreq). No se lanza ningún comando externo por muestra.
- **Fases por repetición**: aviso de arranque en caliente → **calentamiento**
  (`--warmup`, por defecto 5 s; sus muestras llevan `warmup: true` y quedan
  **fuera** de toda estadística y del `summary`) → fase **medida** (`--seconds`).
  Entre repeticiones hay una pausa de enfriamiento (`--cooldown`, 10 s).
- **Arranque en caliente**: si la CPU arranca por encima de
  `--idle-baseline + --start-margin` (55 + 10 = 65 °C por defecto) el resultado
  trae `warnings: [{code: "start_hot", ...}]`. **Solo avisa**, nunca bloquea.

```
python3 -m rog_monitor.benchmarks cpu --seconds 45 --warmup 5 --reps 3
python3 -m rog_monitor.benchmarks cpu --seconds 45 --split-seconds 3 --text --lang es
python3 -m rog_monitor.benchmarks gpu --seconds 45 --reps 2 --idle-baseline 42 --start-margin 8
python3 -m rog_monitor.benchmarks split --seconds 3 --warmup 1 --text
```

`--text` imprime un informe legible para la terminal (veredicto con sus razones,
p50/p95/p99, rendimiento y la tabla de sub-pruebas) en vez de JSON; `--lang`
elige el idioma (por defecto `$LANG`). El CLI es la salida de terminal del
benchmark: la TUI no lanza cargas.

En la app: Benchmark térmico → Calentamiento (s) y Repeticiones (por defecto
5 s y 1); la prueba de CPU añade las sub-pruebas (`--split-seconds 3`). Al abrir
un resultado del historial se ven el veredicto, percentiles, sub-pruebas y
condiciones. `SIGTERM` (el plazo de la app) se convierte en `KeyboardInterrupt`:
cada carga se detiene en su `finally` y no quedan procesos huérfanos.

## Métricas

Por magnitud presente (`cpu_temp`, `cpu_package`, `cpu_watts`, `cpu_freq_ghz`,
`cpu_util`, `gpu_temp`, `gpu_watts`, `gpu_util`, `gpu_clock_mhz`): `n`, `mean`,
`min`, `max`, `stdev` y `p50`/`p95`/`p99`. Se calculan **por repetición**
(`runs[i].stats`) y **agregadas** (todas las muestras medidas juntas,
`stats.aggregate`). Con ≥ 2 repeticiones, `stats.cv_across_reps_pct` da el
coeficiente de variación de las medias por repetición y `throughput.cv_pct` el
del score.

### Definición de percentiles

Interpolación lineal **inclusiva** (tipo 7 de Hyndman-Fan; equivale a
`statistics.quantiles(..., method='inclusive')`): con la serie ordenada
`v[0..n-1]`, `h = (n-1)·q/100`, `p = v[⌊h⌋] + (h-⌊h⌋)·(v[⌊h⌋+1] - v[⌊h⌋])`.
Ej.: `1..10` → p50 = 5.5, p95 = 9.55, p99 = 9.91. Con 45 muestras, p99 es casi
el máximo: con series cortas lee p95/p99 como "pico típico", no como cola real.

`stdev` es **muestral** (n-1; `null` con una sola muestra). `CV = stdev/media·100`.
Las funciones puras (`percentile`, `describe`, `cv_percent`, `build_stats`,
`throughput`) tienen tests con series fijas en `tests/test_benchmarks.py`.

## Veredicto (`verdict`)

Cada run trae `verdict = {verdict, severity, reasons, signals, thresholds}`,
calculado por la función pura `compute_verdict` (tests table-driven en
`tests/test_bench_verdict.py`) **solo con lo que el run ya guarda**: muestras
medidas (sin calentamiento), `stats.aggregate`, `summary` y `conditions`.

| Señal | Cómo se mide |
|---|---|
| Caída entre tercios | CPU: tasa `Δwork/Δt` del primer tercio vs el último de cada repetición (media de repeticiones). GPU (sin métrica de trabajo): media del reloj de la GPU en el primer vs el último tercio. Necesita `VERDICT_MIN_SAMPLES` muestras por repetición. |
| Throttling de paquete | Delta de `package_throttle_total_time_ms` por repetición, en ms y en % del tiempo medido. Solo CPU. |
| Temperatura vs límite | p95 del paquete (si no, media de núcleos) o de la GPU frente a `cpu_temp_limit_c` / `gpu_temp_limit_c`. |
| Reloj vs máximo | p50 de `cpu_freq_ghz` frente a `cpu_max_ghz` (media de `cpuinfo_max_freq` por política, la misma media que las muestras). Solo CPU. |
| Tope de ventiladores | El veredicto existente `summary.fan_cap` (no se toca la lógica de ventiladores). |

Umbrales (constantes con nombre en `benchmarks.py`; se guardan en
`verdict.thresholds` con cada run):

| Constante | Valor | Significado |
|---|---|---|
| `VERDICT_MIN_SAMPLES` | 6 | muestras medidas por repetición para comparar tercios |
| `VERDICT_DROP_THROTTLE_PCT` | 8 % | caída entre tercios que ya es THROTTLING |
| `VERDICT_DROP_STEADY_PCT` | 3 % | caída máxima para llamar "sostenido" al rendimiento |
| `VERDICT_DROP_CRIT_FACTOR` | 2 | caída ≥ 2 × 8 % = severidad crítica |
| `VERDICT_THROTTLE_TIME_PCT` | 2 % | tiempo medido con throttling de paquete que ya es THROTTLING |
| `VERDICT_TEMP_AT_LIMIT_C` | 3 °C | p95 a ≤ 3 °C del límite = en el límite (crítico) |
| `VERDICT_HEADROOM_MARGIN_C` | 15 °C | p95 a ≥ 15 °C del límite = margen térmico |
| `VERDICT_CLOCK_LOW_RATIO` | 0.55 | reloj p50 bajo el 55 % del máximo = THROTTLING |
| `VERDICT_REASONS_MAX` | 2 | razones que se muestran |

Reglas, en orden:

1. **THROTTLING** si hay alguna señal mala (en el límite térmico, caída ≥ 8 %,
   throttling ≥ 2 % del tiempo, reloj < 55 % del máximo). Severidad `crit`
   (rojo) si toca el límite térmico o la caída es ≥ 16 %; si no `warn` (ámbar).
   Razones: las críticas primero.
2. **HEADROOM** si no hay señales malas, el p95 queda a ≥ 15 °C del límite, la
   caída es ≤ 3 % y ningún ventilador pasó su tope. Razones: margen térmico y
   rendimiento sostenido.
3. **STABLE** en el resto. Razones: primero lo que impidió HEADROOM (tope de
   ventilador superado, margen < 15 °C, caída entre 3 y 8 %, temperatura o
   muestras insuficientes), luego la confirmación.
4. Sin temperatura, ni rendimiento, ni throttling, ni reloj medibles:
   `verdict: null` ("sin veredicto").

Cada razón es `{code, ...cifras}` (p. ej. `{code: "throughput_drop", value: 10,
limit: 8}`); la app y la terminal la traducen con las mismas plantillas
(`src/rog_monitor/bench_view.py` y `desktop/renderer/bench-detail.js`).

**Límites térmicos** (`conditions`): `cpu_temp_limit_c` = TjMax del sensor de
paquete (`temp*_crit` de coretemp/k10temp, `cpu_temp_limit_source: "tjmax"`); si
no se lee, el umbral de alerta configurado (`alerts.cpu_temp_warn`, 92 °C por
defecto, fuente `"alert"`). `gpu_temp_limit_c` = `alerts.gpu_temp_warn` (85 °C
por defecto): el umbral de *slowdown* de NVML no se lee. Lo estricto de estos
límites define el veredicto: con un umbral de alerta bajo, HEADROOM es más
difícil.

Límites honestos: con 1 Hz y 45 s, cada tercio son ~15 muestras; un run corto
(< 6 muestras por repetición) no decide la caída. El reloj máximo es el turbo de
un núcleo: bajo carga en todos los núcleos lo normal es 60-80 %, por eso el
umbral es 55 %. Un perfil silencioso con PL1 bajo puede salir THROTTLING por
reloj sin estar caliente: es correcto, la CPU no corre a lo que podría.

## Sub-pruebas de CPU por tipo (`cpu_split`)

Mismo estilo que la carga principal: un proceso Python por CPU lógica que
escribe su contador con `pwrite`. Tres kernels:

- **int**: LCG entero (`(v·1103515245 + 12345) & 0x7FFFFFFF`), `iter/s`.
- **float**: el bucle de coma flotante de la prueba principal, `iter/s`.
- **bulk**: `zlib.crc32` sobre un buffer de 1 MiB (C de la biblioteca
  estándar), `MiB/s`.

**AVX no se mide.** Python puro no puede emitir instrucciones vectoriales y un
kernel "vectorial" escrito en Python solo mediría el intérprete. "bulk" es lo
más cercano sin código nativo: rutinas C sobre buffers, que pueden o no usar
SIMD (p. ej. PCLMULQDQ en el CRC) según cómo se compiló zlib. El resultado lo
declara (`avx: {measured: false, reason: "native_code_required"}`) y la app y
la terminal lo dicen. Una medida AVX honesta necesita un helper nativo.

**Grupos de núcleos**: en Intel híbrido, `/sys/devices/cpu_core/cpus` (P) y
`/sys/devices/cpu_atom/cpus` (E); si no existen, son inválidas o se solapan,
un solo grupo `all`. Solo se usan las CPUs permitidas al proceso
(`sched_getaffinity`, respeta cgroups). Cada worker se fija a **una** CPU
lógica con `os.sched_setaffinity` desde el padre, tras el spawn; si falla
(`OSError`, CPU fuera del cpuset) el worker sigue sin fijar y el grupo se marca
`pinned: false` ("sin fijar"). Sin `sched_setaffinity` no se puede separar P de
E: un grupo `all` sin fijar.

**Medida**: por grupo y kernel, `--warmup` s fuera de la medida (arranque de
intérpretes) y `--seconds` s medidos; `rate = Δcontador/Δt` y `per_thread =
rate / hilos`. Los grupos corren **por separado** (los demás núcleos quedan
libres, así que el turbo puede ser algo mayor que con todo cargado). En P-cores
con Hyper-Threading hay dos workers por núcleo físico: la cifra por hilo es la
de un hilo con su hermano ocupado. Corre justo después de la prueba principal
(la máquina ya está caliente; el orden es siempre int → float → bulk).

**Duración** ≈ grupos × 3 × (warm-up + medido) + spawn: 12.0 s medidos en el
contenedor de desarrollo (4 CPUs, un grupo, 3 + 1 s); en un portátil híbrido
(2 grupos) ≈ 24-26 s. `--seconds` y `--warmup` se acotan a 30 s.

Las cifras sirven para comparar tipos de operación y P contra E en **esta**
máquina; no para comparar contra otras CPUs.

## Condiciones guardadas (`conditions`, esquema 2)

Versión de la app y del esquema, kernel, modelo de CPU, nombre y driver de la
GPU, fuente de energía (AC/batería), perfil ASUS y PPD, EPP y governor, topes de
ventiladores del perfil, estado del guardián térmico, temperaturas de arranque
(CPU/GPU), hilos de carga, duración, calentamiento, repeticiones y los umbrales
de arranque. Se leen una vez al inicio de los lectores existentes (el perfil PPD
usa `busctl` una sola vez). Resultados anteriores al esquema 2 no las tienen.
Desde el veredicto también `cpu_temp_limit_c`/`_source`, `gpu_temp_limit_c`/`_source`
y `cpu_max_ghz` (campos añadidos, el esquema sigue en 2; los resultados viejos no
traen `verdict` ni `cpu_split` y la app simplemente no los muestra).

## Exportar

Botón EXPORTAR (ventana de benchmark = último resultado; detalle de un
resultado = ese resultado). Un diálogo de guardado escribe:

- `*.json`: `export_schema` (`rog-monitor-benchmark-export/1`), `exported_at`,
  `schema`, `app_version` y el resultado completo (condiciones, stats, runs,
  warnings, throughput, muestras).
- `*.csv` junto al JSON (mismo nombre): líneas `# clave: valor` con esquema,
  versión y condiciones, luego una fila por muestra (`t, rep, warmup, cpu_*,
  gpu_*, work, fan_*`). Con pandas: `read_csv(f, comment='#')`. Las filas con
  `warmup=true` deben excluirse al analizar.

## Costo del monitor sobre la carga (CP-7.08)

```
python3 scripts/measure.py --bench-overhead --duration 12 --reps 3
```

Corre el benchmark de CPU con un backend extra `--json-stream` apagado y
encendido, alternando el orden (off,on / on,off / off,on) para repartir la
deriva térmica, y compara el score (iter/s). Si `|delta| < CV` es ruido.

Medición real (20 hilos, i7-13650HX, perfil performance, AC, 12 s + 3 s de
calentamiento, 3 pares): score medio **142 210 447 iter/s sin backend vs
141 580 849 con backend, delta -0.44 %** (CV 1.94 % sin, 0.97 % con). Es decir:
indistinguible del ruido. Honestidad sobre el montaje: la app de escritorio y su
backend ya corrían en la máquina en ambos brazos, así que esto mide el costo de
**un backend adicional**, no de "monitor vs. nada"; y las temperaturas de
arranque variaron 60-64 °C. Para el costo propio del backend (CPU %, RSS,
ctx/s, procesos lanzados) usa `scripts/measure.py --cmd "python3 -m rog_monitor
--json-stream --interval 1" --duration 60`.

## Limitaciones

- **Deriva térmica**: el score baja y las temperaturas suben durante el run
  (saturación del disipador, throttling). Dos corridas solo son comparables con
  la misma duración, el mismo calentamiento y temperatura de arranque parecida;
  mira `ambient_start` y los avisos `start_hot`.
- **Carga de fondo**: cualquier otro proceso (juegos, navegador, IA local)
  roba ciclos y calor. Cierra lo demás; `cpu_util` < 100 % durante la fase
  medida delata interferencia.
- **Estados de energía del portátil**: AC vs batería, perfil ASUS/PPD, EPP,
  topes de ventilador y el guardián cambian PL1/PL2 y la curva térmica. Se
  registran, pero **no se igualan**: compara con las mismas condiciones.
- Muestreo de 1 Hz: no ve picos de milisegundos. RAPL mide el paquete (no la
  pared). El score es una carga Python sintética: sirve para tendencia, no para
  comparar contra otras CPUs.
- Sin medida AVX (ver «Sub-pruebas de CPU por tipo»). Sin estrés de Path
  Tracing en Vulkan (pendiente en el roadmap).
- Una sola repetición no tiene CV: usa `--reps 3` o más para saber cuánto vale
  una diferencia.

## Cómo comparar dos corridas

1. Verifica en `conditions` que coincidan: versión, kernel, fuente de energía,
   perfil, EPP, topes de ventilador, guardián, hilos, `seconds`/`warmup`.
2. Descarta o anota las que tengan `warnings` de arranque en caliente.
3. Compara **medianas (p50) y p95** y el score por repetición, no un solo máximo.
4. Con ≥ 3 repeticiones por lado, una diferencia solo es real si supera el
   mayor de los dos `cv_across_reps_pct`/`throughput.cv_pct`.
5. Si las temperaturas de arranque difieren > 5 °C, repite tras enfriar.
