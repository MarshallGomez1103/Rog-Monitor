# S16-NO-WAKE — Evitar inicialización de NVML en suspensión

Estado: TESTED · Base: `ecae86f`.

PowerControl comprueba que todos los dispositivos NVIDIA estén confirmados como
activos antes de consultar offsets mediante NVML. Ausencia, suspensión o estado
indeterminado bloquean esa consulta. `--no-gpu` desactiva también este camino,
conservando los controles de potencia independientes de la GPU.

RED previo: la lectura NVML se intentaba sin comprobar suspensión. GREEN integrado:
`python -m unittest test_power_control_flows test_app_orchestration`: **173 tests**,
rc=0, con fixtures y guard contra hardware real. Cinco regresiones cubren
suspensión, estados desconocidos, ausencia, dispositivos múltiples y GPU desactivada.
Las aserciones de construcción verifican la propagación de `--no-gpu`.

La comprobación física de suspensión permanece BLOCKED_OWNER (OWNER-06).
No se inicializó NVML real. Reversión: revertir el commit.
