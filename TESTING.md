# Testing & Verification

ROG Monitor keeps runtime dependencies minimal (Python standard library + `rich` on the backend; Node.js standard test runner for desktop logic) and gates changes across Python, Node.js, shell scripts, Rust (Tauri), and packaging metadata.

## Test Pyramid

| Layer | Scope | Command | Gate |
| --- | --- | --- | --- |
| Static & syntax | Python compile, JSON validity, JS syntax, shell syntax, i18n, docs | See [Static checks](#static-checks) | Exit 0 |
| Unit & contract | Python readers, alerts, CLI, NDJSON schema v1/v2, TUI PTY, Node helpers, Rust logic | `unittest`, `node --test`, `cargo test` | Python ≥ 80% line coverage; Node ≥ 90% line coverage |
| Packaging & dry-run | Installer `--dry-run`, `.pyz` bundle, Flatpak manifest/AppStream, Electron `dir` build | See [Packaging & smoke](#packaging--smoke) | Exit 0 |
| Headless E2E & perf | Electron CDP smoke under `xvfb`, Tauri launch + PSS memory smoke | `scripts/e2e-smoke.mjs`, `scripts/measure.py` | Exit 0; Tauri PSS < 400 MB |
| Live hardware (opt-in) | Real GPU/fan thermal runs and hardware benchmarks | Manual / explicit opt-in | Not run by default in CI |

## Python Suite (`unittest`)

Run the unit, contract, and TUI PTY tests from the repository root:

```bash
PYTHONPATH=src python3 -m unittest discover -s tests
```

Run with the CI coverage gate (must remain **≥ 80%**):

```bash
PYTHONPATH=src python3 -m coverage run --source=src/rog_monitor -m unittest discover -s tests -v
PYTHONPATH=src python3 -m coverage report --sort=cover --fail-under=80
```

Quick JSON snapshot smoke:

```bash
PYTHONPATH=src python3 -m rog_monitor --json | python3 -m json.tool > /dev/null
```

### Environment Notes (Linux Hosts)

- **Open file descriptor limit (`ulimit -n 4096`)**: Running the full PTY/TUI and desktop test suites can hit low default soft limits (such as `1024`). Raise the soft limit in your shell first if tests fail with `EMFILE` / too many open files:

  ```bash
  ulimit -n 4096
  ```

- **Vulkan path-tracer tests on hosts with a discrete GPU**: The GPU path-tracer tests target a software Vulkan device in CI (`mesa-vulkan-drivers` / Lavapipe). On a laptop or workstation with a discrete GPU, force Mesa's software ICD so tests do not wake or stress the dGPU:

  ```bash
  VK_ICD_FILENAMES=/usr/share/vulkan/icd.d/lvp_icd.x86_64.json \
    PYTHONPATH=src python3 -m unittest discover -s tests
  ```

- **Hardware-waking GPU/fan live tests are opt-in**: The default `unittest` discovery uses simulated/fake `sysfs` and mocked readers so it never wakes a powered-down dGPU, spins fans, or writes to `/sys`. Live thermal, fan-calibration, and GPU stress runs (or Windows/macOS live-API suites such as `tests.test_winsys_live` and `tests.test_macsys_live`) are run explicitly on target machines.

## Desktop JS Suite (`node:test`)

Run unit, privilege-helper, snapshot-contract, escaping, chart, and Tauri-bridge tests with the CI **≥ 90%** line-coverage gate:

```bash
node --test --experimental-test-coverage --test-coverage-lines=90 desktop/test/*.test.js
```

Syntax-check all desktop and widget scripts:

```bash
for f in desktop/main.js desktop/preload.js desktop/renderer/*.js packaging/plasma/contents/ui/logic.js; do
  node --check "$f"
done
```

## i18n, Docs & Shell Checks

```bash
# Translation keys (en/es mandatory, data-i18n refs in index.html, system commands)
node scripts/validate-i18n.mjs

# README.md and CHANGELOG.md consistency (36 rules, no private paths, valid relative links)
node scripts/check-docs.mjs

# Shell syntax across installers, helpers, launcher, and Flatpak scripts
for f in install.sh uninstall.sh scripts/*.sh desktop/start.sh packaging/flatpak/*.sh; do
  bash -n "$f" || exit 1
done

# Installer dry-run (prints actions, changes nothing, needs no root)
bash scripts/install-system.sh --dry-run
```

To test the system installer end-to-end without root, target a scratch directory:

```bash
ROG_PREFIX=/tmp/rog-test bash scripts/install-system.sh
```

## Rust / Tauri Shell (`desktop/src-tauri/`)

Run inside `desktop/src-tauri/` (Linux CI requires `libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`, `librsvg2-dev`, `libxdo-dev`, and `libssl-dev`):

```bash
cargo fmt --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
cargo build --locked --release
```

Note: On macOS, CI runs `cargo clippy --locked --all-targets -- -D warnings` and `cargo build --locked --release` without `cargo test` because several Rust tests read `/proc`. On Windows, CI runs `cargo clippy --locked -- -D warnings` and `cargo tauri build --bundles nsis`.

## Static Checks, Packaging & Smoke

Commands executed by `.github/workflows/ci.yml` and `.github/workflows/flatpak.yml`:

```bash
# Python bytecode & device profiles
python3 -m py_compile src/rog_monitor/*.py
python3 -c "import json; json.load(open('src/rog_monitor/device_profiles.json'))"

# Portable TUI bundle (.pyz)
python3 scripts/build-portable.py --out /tmp/rog-monitor.pyz

# Flatpak manifest, desktop entry, and AppStream metadata
python3 -m json.tool packaging/flatpak/io.github.marshallgomez1103.RogMonitor.json > /dev/null
python3 -m json.tool packaging/plasma/metadata.json > /dev/null
desktop-file-validate packaging/flatpak/io.github.marshallgomez1103.RogMonitor.desktop
appstreamcli validate --no-net packaging/flatpak/io.github.marshallgomez1103.RogMonitor.metainfo.xml

# Electron unpacked directory smoke (from desktop/)
cd desktop && npm ci && npx electron-builder --linux dir --publish never

# Headless Electron E2E smoke (requires xvfb-run and downloaded Electron binary)
xvfb-run -a node scripts/e2e-smoke.mjs --out /tmp/rog-e2e
```

For performance before/after measurements on sampling loops or the desktop shell, see [docs/BENCHMARKS.md](docs/BENCHMARKS.md) and `scripts/measure.py`. For the pre-release verification checklist, see [docs/runbooks/release.md](docs/runbooks/release.md).
