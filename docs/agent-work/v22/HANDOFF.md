# HANDOFF v22
Actualizado: 2026-10-21. Rama `feat/v22`, VERSION 22.0.0.
- Últimos checkpoints: BUG-EVENTS-CLOSE `e7cc7b9` y S09-SCHEMA2 TESTED; Python 1037 OK (1 skip), 94,60 %; Node 374/374, 98,84 %; e2e simulado 31/31, CDP Eventos 43/43.
- Último avance: S18-SMART TESTED, 19/19 Node; S09 en `8d0b772`.
- Último avance: S08-PURE TESTED (11/11 Node); main.js importa color, reinicios y estado pendiente GPU.
- S18-TOKENS TESTED: CDP 216/216. S18-REASONS/S08-UTILS TESTED: Python 175, Node 9/9, CDP 11/11, i18n 1114×8.
- S16-NO-WAKE TESTED: PowerControl solo consulta NVML con PCI confirmado activo; --no-gpu lo desactiva.
- S18-PROCESS TESTED: 19/19 Node y 2/2 CDP con señales simuladas.
- S15-CPU TESTED: 115 Python, 7 Node y CDP 27/27; TUI i y páginas [ / ].
- En curso: integración GPU; preparados árbol y vista previa de procesos; benchmarks simulados.
- Bloqueos del propietario: juegos/overlay, VM, despliegue privilegiado y cargas térmicas; se conserva el diseño del overlay.
- Los cambios permanecen locales; el remoto conserva la versión anterior.
- Siguiente comando seguro: `git status --short --branch && node --test desktop/test/cpu-info.test.js`.

## Estado anterior
Actualizado: 2026-10-16 · Claude terminó el overlay; **sigue Codex**: leer `docs/agent-work/v22/CODEX-TRASPASO.md` primero.
- Rama `feat/v22`, HEAD = origin/feat/v22 (ver `git log -1`). VERSION 22.0.0. origin/master = 45cb9dc.
- Último CP: S11b overlay v2 (merge d0e3adf + 4d6dea2). Overlay TERMINADO. CP en curso: ninguno. Archivos sin commit: ninguno. Worktrees: ninguno.
- Siguiente (Codex): S09 schema 2 (F2-08 gate → N-F2-SCHEMA-01). Cola completa en CODEX-TRASPASO.md §2.
- Overlay v2 S11b (estilo MangoHud, S/M/L/XL, métricas elegibles) integrado 2026-10-16 (`checkpoints/S11b-OVERLAY-V2.md`).
- Overlay (Claude) **HECHO e integrado** 2026-10-15: S11 TESTED (ADR-0007 accepted: A2 por auto-relanzamiento + capa B MangoHud), ficha `checkpoints/S11-OVERLAY.md`. S12 con juego real = BLOCKED_OWNER (OWNER-03). Codex: no reescribir overlay-window.js, mangohud-block.js, overlay-metrics.js, overlay-prefs.js, overlay-editor.js, overlay.*.
- Calientes: app.js, main.js, style.css, i18n.js, src/rog_monitor/app.py — un solo dueño por tanda.
- Bloqueos de el propietario: sudo install-system.sh (22.0.0); validar arrastre, Acerca de, minimizar/restaurar; overlay con juegos; VM; carga térmica.
- Push: confirmar con el propietario (V22-D6 autorizó a Claude; el playbook pide permiso por acción). Nunca force ni master.
- Siguiente comando seguro:
  `cd ~/MyFiles/Dev/Rog-Monitor && git status --short --branch && sed -n 1,80p docs/agent-work/v22/CODEX-TRASPASO.md`

## Historial
Actualizado: 2026-10-15 (S08 cortes F3-02 y F3-03/04 integrados; S10 spike + ADR-0007 propuesto).
- Rama: `feat/v22` (base master 7d49333 = origin/master), pusheada a origin/feat/v22 el 2026-10-12 con permiso; CI verde.
- Último CP completado: F0-10. F0 cerrada con excepciones D-01 (CI e2e) y D-02 (app visible 25–52 % CPU).
- Tests ejecutados (rc): unittest 162 OK (0), node 46/46 (0), i18n (0), node --check/bash -n (0), e2e 29/29 local (0). CI remoto master: rojo solo en e2e (D-01).
- Decisiones: DECISIONS.md V22-D1..D5; ADR-0006.
- Riesgos: RISKS.md. Bloqueos humanos: F1-08/09 (VM), F1-10, F6-01, F7-10.
- Siguiente comando seguro al retomar:
  `cd ~/MyFiles/Dev/Rog-Monitor && git status --short --branch && cat docs/agent-work/v22/STATUS.md`
- 2026-10-12: avance post-F0 en STATUS.md (tabla 'Hecho tras F0'). Último commit: ver `git log -1`. Suite: py OK, node 49/49, e2e 31/31.
- Siguiente paso: propietario corre `sudo bash scripts/install-system.sh` y confirma ventiladores; luego F2-08/F2-09/F3-06/F4.
- 2026-10-14: arreglo de ventiladores (checkpoints/BUG-fans-reactive.md) en PR #9; Dependabot al día; curvas del propietario migradas a 50 °C (backup fan-curves.json.pre-50c.bak).
  PENDIENTE propietario: `sudo bash scripts/install-system.sh` (vigilante nuevo + PL1/PL2 en quiet) y `cd desktop && npm ci` (Electron 44 local).
  Siguiente: F2-08 (ts/stale), F2-09 (deltas), F3-06 (timeout VRAM), F4; subir cobertura de power_control/app.py.

- 2026-10-14 (cierre): pedidos nuevos del propietario (bugs visuales benchmarks/procesos/editor, cobertura 80 %, README/roadmap, overlay, benchmarks, paridad Administrador de tareas) consolidados en ~/Desktop/ROG-Monitor-Siguiente-Plan.md para su agente de plan. NADA de eso empezado.
