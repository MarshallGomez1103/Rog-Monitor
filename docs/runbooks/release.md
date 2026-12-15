# Release Runbook

`VERSION` is the single source of truth for the release version.

## 1. Bump `VERSION` and Synced Manifests

Preview first, then apply:

```bash
node scripts/bump-version.mjs X.Y.Z --dry-run
node scripts/bump-version.mjs X.Y.Z
```

`bump-version.mjs` updates:
- `VERSION`
- `desktop/package.json`
- `desktop/package-lock.json`
- `desktop/src-tauri/Cargo.toml`
- `desktop/src-tauri/Cargo.lock`
- `packaging/plasma/metadata.json` (when present)

`src/rog_monitor/__init__.py` and `desktop/main.js` read `VERSION` directly at runtime.

## 2. Manual Release Updates

Complete these before running the verification gate:

1. **`CHANGELOG.md`**: add `## X.Y.Z — YYYY-MM-DD` at the top matching `VERSION`. `scripts/check-docs.mjs` requires non-empty content in all of these subsections for the current version:
   - `### Security`
   - `### Fixed`
   - `### Changed`
   - `### Added`
   - `### Tests & CI`
   - `### Performance`
   - `### Docs`
   - `### Known limits / pending validation` (must honestly address Wayland, installer VM status, and thermal validation; plus `partial` / `future` honesty)
2. **`desktop/renderer/roadmap.js`**: add the `'vX.Y.Z'` entry at the end of `ROADMAP_DONE` (8 languages).
3. **`docs/roadmap.md`**: update `## Current (done) — through vX` and list the shipped changes.
4. **`packaging/flatpak/io.github.marshallgomez1103.RogMonitor.metainfo.xml`**: prepend `<release version="X.Y.Z" date="YYYY-MM-DD">` as the first `<release>` element.
5. **`README.md`**: update if root scripts or major requirements changed, keeping all 36 `scripts/check-docs.mjs` rules green.

## 3. Verification Gate

Run all local checks (see [TESTING.md](../../TESTING.md) for environment notes):

```bash
node scripts/bump-version.mjs --check
node scripts/check-docs.mjs
node scripts/validate-i18n.mjs
PYTHONPATH=src python3 -m coverage run --source=src/rog_monitor -m unittest discover -s tests -v
PYTHONPATH=src python3 -m coverage report --sort=cover --fail-under=80
node --test --experimental-test-coverage --test-coverage-lines=90 desktop/test/*.test.js
for f in install.sh uninstall.sh scripts/*.sh desktop/start.sh packaging/flatpak/*.sh; do bash -n "$f" || exit 1; done
bash scripts/install-system.sh --dry-run
```

If updating a local machine after bumping `VERSION`, reinstall the system helpers so `/usr/local/libexec/rog-monitor/VERSION` matches:

```bash
sudo bash scripts/install-system.sh
```

## 4. Tag & CI Release Flow

AS-IS CI workflows:
- **`.github/workflows/ci.yml`** runs on every `push` and `pull_request`:
  - `lint-and-smoke` (Python 3.12, Node 22, coverage gates, `validate-i18n.mjs`, `check-docs.mjs`, Electron `dir` smoke, `e2e-smoke.mjs` under `xvfb`, uploads `rog-monitor-portable` `.pyz` and `e2e-smoke-screenshot`).
  - `tui-windows`, `tui-macos`, `tui-linux-distros` (`fedora:latest`, `archlinux:latest`).
  - `tauri-shell` (Ubuntu 24.04 `fmt`, `clippy`, `test`, release build, launch + RAM smoke), `tauri-macos` (`clippy` + release build), `tauri-windows` (`clippy` + NSIS bundle, uploads `rog-monitor-windows`).
- **`.github/workflows/flatpak.yml`** runs on `push` to `master`, PRs touching Flatpak/`VERSION`/locks, and `workflow_dispatch`: builds with `org.flatpak.Builder`, runs `packaging/flatpak/smoke.sh` and an Electron `xvfb` smoke, and uploads the `rog-monitor-flatpak` bundle (`rog-monitor.flatpak`).

Wait for both CI workflows on `master` to pass, then create and push an annotated release tag (`git tag -a vX.Y.Z -m "Release vX.Y.Z"`).

> **Planned (v25 — not yet implemented):** Automated release workflow triggered on `v*` tags to publish a GitHub Release with attached portable `.pyz`, `.flatpak`, and Windows NSIS/exe artifacts and generated release notes.
