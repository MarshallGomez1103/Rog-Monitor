(() => {
  const CMDS = {"linux": "git clone https://github.com/MarshallGomez1103/Rog-Monitor.git && cd Rog-Monitor && bash install.sh", "win": "git clone https://github.com/MarshallGomez1103/Rog-Monitor.git; cd Rog-Monitor; py -m pip install rich; $env:PYTHONPATH = \"src\"; py -m rog_monitor", "mac": "git clone https://github.com/MarshallGomez1103/Rog-Monitor.git && cd Rog-Monitor && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt && PYTHONPATH=src .venv/bin/python -m rog_monitor"}, NOTES = {"es": {"linux": "Necesitas git y Python 3. Al final pregunta una vez si quieres el control de ventiladores (pide sudo); puedes decir que no.", "win": "En PowerShell, con git y Python 3. Abre la terminal, solo lectura.", "mac": "En Terminal, con git y Python 3. Abre la terminal, solo lectura. Sin sudo."}, "en": {"linux": "You need git and Python 3. At the end it asks once whether you want fan control (needs sudo); you can say no.", "win": "In PowerShell, with git and Python 3. Opens the terminal UI, read-only.", "mac": "In Terminal, with git and Python 3. Opens the terminal UI, read-only. No sudo."}}, EN = {"Funciones": "Features", "Instalar": "Install", "Créditos": "Credits", "Temperaturas, potencia, ventiladores y procesos de tu portátil ASUS ROG, en una ventana o en la terminal.": "Temperatures, power, fans and processes of your ASUS ROG laptop, in a window or in the terminal.", "Qué mide": "What it measures", "Memoria": "Memory", "Discos": "Disks", "Red": "Network", "Ventiladores": "Fans", "Batería y energía": "Battery and power", "Eventos": "Events", "Temas": "Themes", "Claro": "Light", "Oscuro": "Dark", "Neón": "Neon", "Uso por núcleo, reloj, potencia del paquete y las tres temperaturas, con cuál creer.": "Per-core usage, clock, package power and the three temperatures, with which one to trust.", "RAM, VRAM, swap y zram, con lo que está en uso, en caché y libre.": "RAM, VRAM, swap and zram: in use, cached and free.", "La integrada y la dedicada por separado: uso, VRAM, video, temperatura y potencia.": "Integrated and dedicated apart: usage, VRAM, video, temperature and power.", "Cada NVMe con actividad, temperatura, horas de uso y salud.": "Every NVMe with activity, temperature, power-on hours and health.", "Wi-Fi, Ethernet y cada VPN, con IPv4, IPv6, puerta de enlace y chip.": "Wi-Fi, Ethernet and every VPN, with IPv4, IPv6, gateway and chip.", "Una curva por ventilador, con la zona de riesgo marcada.": "One curve per fan, with the risk zone marked.", "Carga, salud, límite de carga y qué procesos gastan más.": "Charge, health, charge limit and which processes use the most.", "Apagados y juegos que se cierran, con los 5 minutos de antes.": "Shutdowns and game crashes, with the 5 minutes before.", "Cada ventilador tiene su curva. El resumen muestra a qué velocidad va cada uno frente al límite que le pusiste.": "Every fan has its own curve. The summary shows how fast each one runs against the limit you set.", "Cuando un juego se cierra": "When a game crashes", "Rog-Monitor guarda los últimos minutos de temperaturas, potencia y memoria. Un botón los junta con el registro del sistema en un .zip para revisarlo tú o pasárselo a una IA.": "Rog-Monitor keeps the last minutes of temperatures, power and memory. One button packs them with the system log into a .zip to review yourself or hand to an AI.", "Todos los discos de una vez": "Every disk at once", "El uso del disco recorre todas las unidades y particiones a la vez. Haz clic en una carpeta para ver qué la llena.": "Disk usage walks every drive and partition at once. Click a folder to see what fills it.", "Ventana y terminal. Control de ventiladores, energía, GPU y luces.": "Window and terminal. Fan, power, GPU and lighting control.", "Terminal, solo lectura. Hay un instalador de escritorio temprano y sin firma en las versiones de prueba.": "Terminal, read-only. An early unsigned desktop installer is in the test builds.", "Terminal, solo lectura. Apple Silicon e Intel.": "Terminal, read-only. Apple Silicon and Intel.", "Probado sobre todo en portátiles ASUS ROG": "Tested mostly on ASUS ROG laptops", "Sin root ni sudo": "No root, no sudo", "Copiar comando": "Copy command", "Copiar": "Copy", "Copiado": "Copied", "Código": "Code", "Cambios": "Changelog", "Reportar un problema": "Report a problem", "Rog-Monitor · Licencia MIT": "Rog-Monitor · MIT License"}, CRED_EN = "The design is inspired by <a href=\"https://missioncenter.io\" style=\"color: #1c71d8\">Mission Center</a>, <a href=\"https://github.com/nokyan/resources\" style=\"color: #1c71d8\">Resources</a> and <a href=\"https://tmog.org\" style=\"color: #1c71d8\">TMOG</a>, and the Neon theme by <a href=\"https://github.com/aristocratos/btop\" style=\"color: #1c71d8\">btop</a>. Thanks to the people who make them.";
  const N = { linux: 'Linux', win: 'Windows', mac: 'macOS' };
  let os = 'linux';
  const u = (navigator.userAgent || '') + ' ' + (navigator.platform || '');
  if (/Win/i.test(u)) os = 'win'; else if (/Mac/i.test(u)) os = 'mac';
  const auto = os;
  let lang = 'es';
  try { lang = new URLSearchParams(location.search).get('lang') || localStorage.getItem('lang') || ((navigator.language || '').startsWith('es') ? 'es' : 'en'); } catch (_) {}
  const ES = new Map();
  const nodes = [...document.querySelectorAll('h1, h2, h3, p, span, a, button, figcaption')].filter((el) => el.children.length === 0 && el.textContent.trim());
  nodes.forEach((el) => ES.set(el, el.textContent));
  const cred = document.getElementById('cred'); const credEs = cred.innerHTML;
  const t = (es) => (lang === 'en' && EN[es]) || es;
  const render = () => {
    nodes.forEach((el) => { const es = ES.get(el); if (EN[es] !== undefined || lang === 'es') el.textContent = t(es); });
    cred.innerHTML = lang === 'en' ? CRED_EN : credEs;
    document.getElementById('cmd').textContent = CMDS[os];
    document.getElementById('note').textContent = NOTES[lang][os];
    document.getElementById('detected').textContent = os === auto ? (lang === 'en' ? 'Detected: ' : 'Detectamos ') + N[auto] : '';
    document.querySelectorAll('[data-os]').forEach((b) => b.classList.toggle('on', b.dataset.os === os));
    document.documentElement.lang = lang;
    document.getElementById('lang').textContent = lang === 'en' ? 'ES' : 'EN';
  };
  const copy = (k, btn) => {
    try { navigator.clipboard.writeText(CMDS[k]); } catch (_) {}
    os = k; render();
    const lbl = btn.querySelector('.copied') || btn; const old = lbl.textContent;
    lbl.textContent = t('Copiado'); setTimeout(() => { lbl.textContent = old; }, 1600);
  };
  document.querySelectorAll('[data-os]').forEach((b) => b.addEventListener('click', () => { os = b.dataset.os; render(); }));
  document.getElementById('copy').addEventListener('click', (e) => copy(os, e.currentTarget));
  document.querySelectorAll('[data-copyos]').forEach((b) => b.addEventListener('click', () => copy(b.dataset.copyos, b)));
  document.getElementById('lang').addEventListener('click', () => { lang = lang === 'en' ? 'es' : 'en'; try { localStorage.setItem('lang', lang); } catch (_) {} render(); });
  render();
})();
