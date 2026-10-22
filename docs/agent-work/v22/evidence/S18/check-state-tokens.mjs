export default async ({ ev }) => {
  const result = await ev(`(() => {
    const root = document.documentElement;
    const previous = { theme: root.dataset.theme, mode: root.dataset.mode };
    const themes = ['magma', 'nebula', 'oceano', 'glaciar', 'reactor', 'grafito',
      'neon', 'atardecer', 'neon-nights', 'cyberpunk', 'aurora', 'alba'];
    const keys = ['--state-cold', '--state-normal', '--state-hot', '--state-critical', '--state-warn',
      '--state-cold-glow', '--state-normal-glow', '--state-hot-glow', '--state-critical-glow'];
    const failures = [];
    let total = 0;
    try {
      for (const theme of themes) for (const mode of ['dark', 'light']) {
        root.dataset.theme = theme; root.dataset.mode = mode;
        const style = getComputedStyle(root);
        for (const key of keys) {
          total++;
          if (!style.getPropertyValue(key).trim()) failures.push({ theme, mode, key });
        }
      }
    } finally { root.dataset.theme = previous.theme; root.dataset.mode = previous.mode; }
    return { total, failures };
  })()`);
  if (!result || result.total !== 216 || result.failures.length) {
    console.log('RESULT: FAIL', JSON.stringify(result));
    throw new Error('Los tokens de estado deben resolverse en los doce temas y ambos modos.');
  }
  console.log(`${result.total}/${result.total} tokens CSS calculados OK`);
  console.log('RESULT: PASS');
};
