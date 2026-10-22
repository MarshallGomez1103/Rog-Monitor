# S18-TOKENS — Tokens de estado CSS

Estado: TESTED · Base: `ea21c9f`.

El comentario de inventario contenía un cierre de comentario dentro del nombre
`--shadow-*`, que invalidaba el selector raíz. Se separa la barra del asterisco;
los valores y el diseño se conservan.

RED previo: 216 tokens vacíos en CDP. GREEN integrado: **216/216** valores
calculados en 12 temas y dos modos, rc=0. Comprobación reproducible:
`evidence/S18/check-state-tokens.mjs`, ejecutada con Electron y backend simulado.
El script restaura el tema y modo originales.

Reversión: revertir el commit de este checkpoint.
