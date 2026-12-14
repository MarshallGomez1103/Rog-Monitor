(() => {
  const en = {
    nav_features: "Features", nav_install: "Install",
    lead: "Real-time hardware monitor and control center for ASUS ROG laptops on Linux. Desktop app, terminal UI and SSH server monitoring.",
    tag1: "No telemetry", tag2: "Monitoring without root", tag3: "8 languages", tag4: "Open source",
    cta: "Install on Linux", features: "What it does",
    f1t: "Everything at a glance", f1: "CPU, GPU, fans, RAM, disks, network and battery live, with long history and 13 themes.",
    f2t: "Terminal", f2: "The <code>monitor</code> command opens a light terminal UI: full-screen charts, sortable processes you can end, and btop-style mouse. Works over SSH or on a TTY.",
    f3t: "Fans", f3: "Reactive curves in all three profiles, calibrated to real RPM, with a watchdog that re-applies them if the firmware leaves a fan stuck.",
    f4t: "Disks in depth", f4: "Temperature of every disk, SMART only when you ask, and a space map with coloured folders and files to see what fills your disk.",
    f5t: "Lights and music", f5: "Music mode that follows the beat on the laptop keyboard and on external RGB keyboards and mice.",
    f6t: "Servers over SSH", f6: "Watch many servers at once from the terminal: CPU, RAM, disks, temperature and processes, with alarms per server. SSH keys only, never passwords.",
    f7t: "Benchmarks", f7: "CPU (AVX2 and AVX-512) and Vulkan GPU tests to compare your machine before and after a change.",
    f8t: "Windows and macOS", f8: "Linux first. On Windows and macOS the terminal UI runs read-only, and there is an early unsigned Windows installer.",
    install: "Install on Linux", install_p: "You need git and Python 3.10 or newer. Node.js 22 is optional, for the desktop app.",
    copy: "Copy", install_after: "The installer creates the <code>monitor</code> command without sudo. At the end it asks once whether you want system integration (fan service and permissions); you can say no.",
    install_more: "Windows, macOS, Flatpak and uninstalling: see the README.",
    foot: "Early release, improving fast. Tested mostly on ASUS ROG hardware; other machines fall back to read-only instead of guessing.",
  };
  const es = {};
  document.querySelectorAll("[data-i18n]").forEach((el) => { es[el.dataset.i18n] = el.innerHTML; });
  const setLang = (l) => {
    const d = l === "en" ? en : es;
    document.querySelectorAll("[data-i18n]").forEach((el) => { if (d[el.dataset.i18n]) el.innerHTML = d[el.dataset.i18n]; });
    document.documentElement.lang = l;
    document.getElementById("lang").textContent = l === "en" ? "ES" : "EN";
    try { localStorage.setItem("lang", l); } catch (_) {}
  };
  const themes = { "neon-nights": "Neon Nights", neon: "Neón" };
  const setTheme = (t) => {
    document.documentElement.dataset.theme = t;
    document.getElementById("theme").textContent = themes[t === "neon" ? "neon-nights" : "neon"];
    try { localStorage.setItem("theme", t); } catch (_) {}
  };
  let lang = "es", theme = "neon-nights";
  try {
    lang = localStorage.getItem("lang") || ((navigator.language || "es").startsWith("es") ? "es" : "en");
    theme = localStorage.getItem("theme") || theme;
  } catch (_) {}
  setLang(lang === "en" ? "en" : "es");
  setTheme(themes[theme] ? theme : "neon-nights");
  document.getElementById("lang").addEventListener("click", () => setLang(document.documentElement.lang === "en" ? "es" : "en"));
  document.getElementById("theme").addEventListener("click", () => setTheme(document.documentElement.dataset.theme === "neon" ? "neon-nights" : "neon"));
  const copyBtn = document.getElementById("copy");
  copyBtn.addEventListener("click", () => {
    const text = document.getElementById("cmd").textContent;
    const done = () => { const old = copyBtn.textContent; copyBtn.textContent = "✓"; setTimeout(() => { copyBtn.textContent = old; }, 1200); };
    if (navigator.clipboard) navigator.clipboard.writeText(text).then(done, () => {});
  });
})();
