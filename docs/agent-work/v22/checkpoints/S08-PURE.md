# S08-PURE — Funciones puras del proceso principal

Estado: TESTED · Base: `e82e1fa`.

Extraídas literalmente las conversiones y mezcla de color a `aura-color.js`,
la selección de reinicio a `settings-model.js` y la normalización de estado GPU
a `gpu-pending.js`. `main.js` importa sus funciones sin alterar sus contratos.

RED: los tres módulos faltaban. GREEN y repetición integrada:
`node --test desktop/test/aura-color.test.js desktop/test/settings-model.test.js
desktop/test/gpu-pending.test.js`: **11/11**, rc=0. Casos de canales inválidos,
ceros, límites, propiedades propias/heredadas, marcadores y modo actual.
`node --check desktop/main.js`: rc=0. Módulos extraídos: 100 % líneas en la
medición específica. No se ejecutaron órdenes GPU ni acciones de Aura.

Siguiente: S18-TOKENS y utilidades del renderer.
Reversión: revertir el commit de este checkpoint.
