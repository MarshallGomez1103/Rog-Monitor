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
- **GPU local**: un **path tracer en Vulkan** propio (`native/vk_pathtrace.c` +
  `pathtrace.comp`). Escena de unos 40 000 triángulos con su BVH armado en la CPU
  (SAH por cubetas), 1920×1080, 4 rebotes por camino. El shader de cómputo recorre
  el BVH por software, así que no necesita núcleos RT y corre en cualquier GPU
  Vulkan 1.0. Elige primero una GPU dedicada, luego la integrada; un dispositivo
  Vulkan por software (llvmpipe/lavapipe) se rechaza. Cuenta caminos terminados y
  los escribe como el CPU: **rendimiento = Δcaminos / Δt** (`paths/s`). Solo
  necesita un compilador de C y el driver Vulkan de la GPU; se compila una vez y
  queda en caché.
  Si no puede correr (sin compilador, sin `libvulkan`, solo dispositivo por
  software, error del driver) usa lo de antes y dice por qué en `pathtrace.reason`:
  `glmark2`/`vkmark` si existen; si no, 4× `vkcube` en modo IMMEDIATE (sin
  vsync). Esas herramientas no exponen métrica de trabajo: solo telemetría
  térmica. `ROG_MONITOR_GPU_LOAD=demos` fuerza ese camino.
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

`--text` prints a readable report for the terminal (verdict with its reasons,
p50/p95/p99, throughput and the sub-test table) instead of JSON; `--lang`
picks the language (default `$LANG`). The CLI is the terminal output of the
benchmark: the TUI does not start loads.

In the app: Thermal benchmark → Warm-up (s) and Repetitions (default 5 s and 1);
the CPU test adds the sub-tests (`--split-seconds 3`). Opening a result from the
history shows the verdict, percentiles, sub-tests and conditions. `SIGTERM` (the
app's deadline) becomes `KeyboardInterrupt`: each load stops in its `finally`
and no orphan processes are left.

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

## Verdict (`verdict`)

Every run carries `verdict = {verdict, severity, reasons, signals, thresholds}`,
computed by the pure function `compute_verdict` (table-driven tests in
`tests/test_bench_verdict.py`) **only from what the run already stores**: measured
samples (no warm-up), `stats.aggregate`, `summary` and `conditions`.

| Signal | How it is measured |
|---|---|
| Drop between thirds | CPU: `Δwork/Δt` rate of the first third vs the last one of each repetition (mean over repetitions). GPU with the path tracer: the same `Δpaths/Δt` rate. GPU with the demo tools (no work metric): mean GPU clock in the first vs the last third. Needs `VERDICT_MIN_SAMPLES` samples per repetition. |
| Package throttling | Delta of `package_throttle_total_time_ms` per repetition, in ms and in % of the measured time. CPU only. |
| Temperature vs limit | p95 of the package (otherwise the core mean) or of the GPU against `cpu_temp_limit_c` / `gpu_temp_limit_c`. |
| Clock vs maximum | p50 of `cpu_freq_ghz` against `cpu_max_ghz` (mean of `cpuinfo_max_freq` per policy, the same mean as the samples). CPU only. |
| Fan cap | The existing `summary.fan_cap` verdict (the fan logic is not touched). |

Thresholds (named constants in `benchmarks.py`; stored in
`verdict.thresholds` with every run):

| Constant | Value | Meaning |
|---|---|---|
| `VERDICT_MIN_SAMPLES` | 6 | measured samples per repetition needed to compare thirds |
| `VERDICT_DROP_THROTTLE_PCT` | 8 % | drop between thirds that already counts as THROTTLING |
| `VERDICT_DROP_STEADY_PCT` | 3 % | largest drop that still counts as "sustained" throughput |
| `VERDICT_DROP_CRIT_FACTOR` | 2 | drop ≥ 2 × 8 % = critical severity |
| `VERDICT_THROTTLE_TIME_PCT` | 2 % | measured time with package throttling that already counts as THROTTLING |
| `VERDICT_TEMP_AT_LIMIT_C` | 3 °C | p95 within ≤ 3 °C of the limit = at the limit (critical) |
| `VERDICT_HEADROOM_MARGIN_C` | 15 °C | p95 ≥ 15 °C below the limit = thermal headroom |
| `VERDICT_CLOCK_LOW_RATIO` | 0.55 | p50 clock below 55 % of the maximum = THROTTLING |
| `VERDICT_REASONS_MAX` | 2 | reasons shown |

Rules, in order:

1. **THROTTLING** if there is any bad signal (at the thermal limit, drop ≥ 8 %,
   throttling ≥ 2 % of the time, clock < 55 % of the maximum). Severity `crit`
   (red) if it hits the thermal limit or the drop is ≥ 16 %; otherwise `warn` (amber).
   Reasons: critical ones first.
2. **HEADROOM** if there are no bad signals, the p95 stays ≥ 15 °C below the limit,
   the drop is ≤ 3 % and no fan went past its cap. Reasons: thermal headroom and
   sustained throughput.
3. **STABLE** otherwise. Reasons: first what prevented HEADROOM (fan cap
   exceeded, margin < 15 °C, drop between 3 and 8 %, not enough temperature
   or samples), then the confirmation.
4. No measurable temperature, throughput, throttling or clock:
   `verdict: null` ("no verdict").

Each reason is `{code, ...numbers}` (e.g. `{code: "throughput_drop", value: 10,
limit: 8}`); the app and the terminal translate it with the same templates
(`src/rog_monitor/bench_view.py` and `desktop/renderer/bench-detail.js`).

**Thermal limits** (`conditions`): `cpu_temp_limit_c` = TjMax of the package
sensor (`temp*_crit` from coretemp/k10temp, `cpu_temp_limit_source: "tjmax"`); if
it cannot be read, the configured alert threshold (`alerts.cpu_temp_warn`, 92 °C by
default, source `"alert"`). `gpu_temp_limit_c` = `alerts.gpu_temp_warn` (85 °C
by default): the NVML *slowdown* threshold is not read. How strict these limits
are defines the verdict: with a low alert threshold, HEADROOM is harder to get.

Honest limits: at 1 Hz and 45 s, each third is ~15 samples; a short run
(< 6 samples per repetition) does not decide the drop. The maximum clock is the
single-core turbo: under an all-core load 60-80 % is normal, which is why the
threshold is 55 %. A quiet profile with a low PL1 can come out as THROTTLING on
clock without being hot: that is correct, the CPU is not running as fast as it could.

## CPU sub-tests by type (`cpu_split`)

Same style as the main load: one Python process per logical CPU that
writes its counter with `pwrite`. Three kernels:

- **int**: integer LCG (`(v·1103515245 + 12345) & 0x7FFFFFFF`), `iter/s`.
- **float**: the floating-point loop of the main test, `iter/s`.
- **bulk**: `zlib.crc32` over a 1 MiB buffer (C from the standard
  library), `MiB/s`.

**AVX, measured with native code.** Pure Python cannot emit vector instructions, so
`native_bench.py` builds one small C file, `src/rog_monitor/native/vec_fma.c`, with the
system C compiler (`cc`, `gcc` or `clang`, `-O2`, no `-march`) the first time it is needed
and keeps the program in `~/.cache/rog-monitor/native/` (a new version of the file builds
again). Each kernel asks for its own instruction set and the program checks the CPU
(`__builtin_cpu_supports`) before it runs one, so the same build works on any x86-64.
It runs ten independent fp32 chains per thread, one pinned worker per logical CPU, and
writes its MFLOP count the same way as the Python kernels:

- **vec_scalar**: one float per instruction (`mulss` + `addss`), the baseline.
- **vec_avx2**: 8 floats per instruction (`vfmadd` on ymm), only with AVX2 + FMA.
- **vec_avx512**: 16 floats per instruction (`vfmadd` on zmm), only with AVX-512F.

Shown in GFLOP/s per thread next to the other columns. Compared with the scalar column it
shows what the vector units give; a vector column far below what the width promises usually
means the clock drops under that load (heat, power limit or an AVX offset). The result says
`avx: {measured: true, modes: [...], compiler}`; without a C compiler (`no_compiler`), on a
CPU that is not x86 (`not_x86`) or if the build fails (`build_failed`) it says
`measured: false` with that reason, and the app and the terminal explain it. Nothing is
downloaded, no root is needed, and "bulk" (zlib.crc32) is still not an AVX measurement.

**Core groups**: on Intel hybrid CPUs, `/sys/devices/cpu_core/cpus` (P) and
`/sys/devices/cpu_atom/cpus` (E); if they do not exist, are invalid or overlap,
a single `all` group. Only the CPUs the process is allowed to use are used
(`sched_getaffinity`, respects cgroups). Each worker is pinned to **one** logical
CPU with `os.sched_setaffinity` from the parent, after the spawn; if that fails
(`OSError`, CPU outside the cpuset) the worker stays unpinned and the group is marked
`pinned: false` ("unpinned"). Without `sched_setaffinity`, P cannot be separated from
E: one unpinned `all` group.

**Measurement**: per group and kernel, `--warmup` s outside the measurement (interpreter
start-up) and `--seconds` s measured; `rate = Δcounter/Δt` and `per_thread =
rate / threads`. The groups run **separately** (the other cores stay idle, so
turbo can be somewhat higher than with everything loaded). On P-cores
with Hyper-Threading there are two workers per physical core: the per-thread figure is
that of one thread with its sibling busy. It runs right after the main test
(the machine is already hot; the order is always int → float → bulk).

**Duration** ≈ groups × 3 × (warm-up + measured) + spawn: 12.0 s measured in the
development container (4 CPUs, one group, 3 + 1 s); on a hybrid laptop
(2 groups) ≈ 24-26 s. `--seconds` and `--warmup` are capped at 30 s.

The figures are for comparing operation types and P against E on **this**
machine, not for comparing against other CPUs.

## Condiciones guardadas (`conditions`, esquema 2)

Versión de la app y del esquema, kernel, modelo de CPU, nombre y driver de la
GPU, fuente de energía (AC/batería), perfil ASUS y PPD, EPP y governor, topes de
ventiladores del perfil, estado del guardián térmico, temperaturas de arranque
(CPU/GPU), hilos de carga, duración, calentamiento, repeticiones y los umbrales
de arranque. Se leen una vez al inicio de los lectores existentes (el perfil PPD
usa `busctl` una sola vez). Resultados anteriores al esquema 2 no las tienen.
Since the verdict, also `cpu_temp_limit_c`/`_source`, `gpu_temp_limit_c`/`_source`
and `cpu_max_ghz` (added fields, the schema stays at 2; old results have no
`verdict` or `cpu_split` and the app simply does not show them).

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
- AVX needs a C compiler the first time (see "CPU sub-tests by type"). No Vulkan
  path-tracing stress test (pending in the roadmap).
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
