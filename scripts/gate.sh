#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

MODE="full"
while [ "$#" -gt 0 ]; do
  case "$1" in
    --fast)
      MODE="fast"
      ;;
    -h|--help)
      cat <<'EOF'
Usage: scripts/gate.sh [--fast]

Options:
  --fast    Run fast pre-flight checks (py_compile, core Python tests,
            device_profiles.json, node --check, node --test, i18n, docs,
            shell syntax, installer dry-run).
  (default) Run full CI-parity checks including full unittest discover
            (with coverage >= 80% when installed), Node test coverage >= 90%,
            and optional Cargo fmt/clippy/test when cargo is installed.
EOF
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
  shift
done

if [ -x ".venv/bin/python" ]; then
  PY=".venv/bin/python"
else
  PY="python3"
fi

CUR_NOFILE="$(ulimit -n 2>/dev/null || echo 0)"
if [ "$CUR_NOFILE" != "unlimited" ] && [ "$CUR_NOFILE" -lt 4096 ] 2>/dev/null; then
  ulimit -n 4096 2>/dev/null || true
fi
EFFECTIVE_NOFILE="$(ulimit -n 2>/dev/null || echo unknown)"

if [ -z "${VK_ICD_FILENAMES:-}" ] && [ -f "/usr/share/vulkan/icd.d/lvp_icd.x86_64.json" ]; then
  export VK_ICD_FILENAMES="/usr/share/vulkan/icd.d/lvp_icd.x86_64.json"
fi

now_ms() {
  if [ -n "${EPOCHREALTIME:-}" ]; then
    local sec="${EPOCHREALTIME%.*}"
    local usec="${EPOCHREALTIME#*.}"
    usec="${usec:0:3}"
    echo $((10#$sec * 1000 + 10#$usec))
  else
    echo $(($(date +%s) * 1000))
  fi
}

fmt_dur() {
  local ms="$1"
  local sec=$((ms / 1000))
  local tenths=$(((ms % 1000) / 100))
  echo "${sec}.${tenths}s"
}

run_capture() {
  local out_var="$1"
  shift
  local tmp_out rc=0
  if tmp_out="$("$@" 2>&1)"; then
    rc=0
  else
    rc=$?
  fi
  printf -v "$out_var" '%s' "$tmp_out"
  return "$rc"
}

GATE_START_MS="$(now_ms)"

PYTHON_STATUS="FAIL"
PYTHON_DUR="0.0s"
PYTHON_DETAIL=""
NODE_STATUS="FAIL"
NODE_DUR="0.0s"
NODE_DETAIL=""
I18N_STATUS="FAIL"
I18N_DUR="0.0s"
I18N_DETAIL=""
DOCS_STATUS="FAIL"
DOCS_DUR="0.0s"
DOCS_DETAIL=""
SHELL_STATUS="FAIL"
SHELL_DUR="0.0s"
SHELL_DETAIL=""
RUST_STATUS="SKIP"
RUST_DUR="0.0s"
RUST_DETAIL="cargo not installed"

echo "=== CI-Parity Gate (mode: $MODE | python: $PY | nofile: $EFFECTIVE_NOFILE | vk_icd: ${VK_ICD_FILENAMES:-unset}) ==="

# 1. Python
echo ""
echo "[1/6] Python ($MODE)..."
t0="$(now_ms)"
"$PY" -m py_compile src/rog_monitor/*.py
py_files="$(ls -1 src/rog_monitor/*.py | wc -l | tr -d ' ')"

py_out=""
cov_note=""
if [ "$MODE" = "fast" ]; then
  if ! run_capture py_out env PYTHONPATH=src "$PY" -m unittest -v \
    tests/test_architecture_fitness.py \
    tests/test_contract.py \
    tests/test_cli_modes.py; then
    printf '%s\n' "$py_out"
    exit 1
  fi
  printf '%s\n' "$py_out"
else
  if "$PY" -m coverage --version >/dev/null 2>&1; then
    if ! run_capture py_out env PYTHONPATH=src "$PY" -m coverage run --source=src/rog_monitor -m unittest discover -s tests -v; then
      printf '%s\n' "$py_out"
      exit 1
    fi
    printf '%s\n' "$py_out"
    "$PY" -m coverage report --sort=cover --fail-under=80
    cov_note="; coverage >=80% OK"
  else
    cov_note="; coverage not installed (plain unittest)"
    echo "Note: Python 'coverage' module not installed; running plain unittest."
    if ! run_capture py_out env PYTHONPATH=src "$PY" -m unittest discover -s tests -v; then
      printf '%s\n' "$py_out"
      exit 1
    fi
    printf '%s\n' "$py_out"
  fi
fi

"$PY" -c "import json; json.load(open('src/rog_monitor/device_profiles.json')); print('device_profiles.json OK')"
py_ran="$(printf '%s\n' "$py_out" | grep -E '^Ran [0-9]+ tests?' | tail -n 1 || true)"
t1="$(now_ms)"
PYTHON_STATUS="PASS"
PYTHON_DUR="$(fmt_dur $((t1 - t0)))"
PYTHON_DETAIL="${py_files} modules compiled; ${py_ran:-unittest OK}; device_profiles.json OK${cov_note}"

# 2. Node
echo ""
echo "[2/6] Node ($MODE)..."
t0="$(now_ms)"
js_checked=0
for f in desktop/main.js desktop/preload.js desktop/renderer/*.js packaging/plasma/contents/ui/logic.js; do
  node --check "$f"
  js_checked=$((js_checked + 1))
done

node_out=""
if [ "$MODE" = "fast" ]; then
  if ! run_capture node_out node --test desktop/test/*.test.js; then
    printf '%s\n' "$node_out"
    exit 1
  fi
else
  if ! run_capture node_out node --test --experimental-test-coverage --test-coverage-lines=90 desktop/test/*.test.js; then
    printf '%s\n' "$node_out"
    exit 1
  fi
fi
printf '%s\n' "$node_out"
node_tests="$(printf '%s\n' "$node_out" | grep -E '^(#|ℹ) tests [0-9]+' | tail -n 1 | awk '{print $3}' || true)"
node_pass="$(printf '%s\n' "$node_out" | grep -E '^(#|ℹ) pass [0-9]+' | tail -n 1 | awk '{print $3}' || true)"
node_fail="$(printf '%s\n' "$node_out" | grep -E '^(#|ℹ) fail [0-9]+' | tail -n 1 | awk '{print $3}' || true)"
node_cov="$(printf '%s\n' "$node_out" | grep -E '^(#|ℹ) all files[[:space:]]*\|' | tail -n 1 | sed -E 's/^(#|ℹ) //' | tr -s ' ' || true)"
t1="$(now_ms)"
NODE_STATUS="PASS"
NODE_DUR="$(fmt_dur $((t1 - t0)))"
NODE_DETAIL="${js_checked} files checked; ${node_pass:-?}/${node_tests:-?} tests passed (fail ${node_fail:-0})"
if [ -n "$node_cov" ]; then
  NODE_DETAIL="$NODE_DETAIL; $node_cov"
fi

# 3. i18n
echo ""
echo "[3/6] i18n..."
t0="$(now_ms)"
if ! run_capture i18n_out node scripts/validate-i18n.mjs; then
  printf '%s\n' "$i18n_out"
  exit 1
fi
printf '%s\n' "$i18n_out"
t1="$(now_ms)"
I18N_STATUS="PASS"
I18N_DUR="$(fmt_dur $((t1 - t0)))"
I18N_DETAIL="$(printf '%s\n' "$i18n_out" | tail -n 1)"

# 4. Docs
echo ""
echo "[4/6] Docs..."
t0="$(now_ms)"
if ! run_capture docs_out node scripts/check-docs.mjs; then
  printf '%s\n' "$docs_out"
  exit 1
fi
printf '%s\n' "$docs_out"
t1="$(now_ms)"
DOCS_STATUS="PASS"
DOCS_DUR="$(fmt_dur $((t1 - t0)))"
DOCS_DETAIL="$(printf '%s\n' "$docs_out" | tail -n 1)"

# 5. Shell
echo ""
echo "[5/6] Shell..."
t0="$(now_ms)"
sh_count=0
for f in install.sh uninstall.sh scripts/*.sh desktop/start.sh packaging/flatpak/*.sh; do
  bash -n "$f"
  sh_count=$((sh_count + 1))
done
bash scripts/install-system.sh --dry-run >/dev/null
t1="$(now_ms)"
SHELL_STATUS="PASS"
SHELL_DUR="$(fmt_dur $((t1 - t0)))"
SHELL_DETAIL="${sh_count} scripts syntax OK; install-system.sh --dry-run OK"

# 6. Rust (optional)
echo ""
echo "[6/6] Rust..."
t0="$(now_ms)"
if [ "$MODE" = "fast" ]; then
  RUST_STATUS="SKIP"
  RUST_DETAIL="skipped in --fast mode"
  echo "Skipping Rust checks in --fast mode."
elif command -v cargo >/dev/null 2>&1 && [ -f "desktop/src-tauri/Cargo.toml" ]; then
  (
    cd desktop/src-tauri
    cargo fmt --check
    cargo clippy --locked --all-targets -- -D warnings
    cargo test --locked
  )
  t1="$(now_ms)"
  RUST_STATUS="PASS"
  RUST_DUR="$(fmt_dur $((t1 - t0)))"
  RUST_DETAIL="cargo fmt, clippy (-D warnings), cargo test OK"
else
  t1="$(now_ms)"
  RUST_STATUS="SKIP"
  RUST_DUR="$(fmt_dur $((t1 - t0)))"
  RUST_DETAIL="cargo not installed"
  echo "cargo not installed; skipping Rust checks."
fi

GATE_END_MS="$(now_ms)"
TOTAL_DUR="$(fmt_dur $((GATE_END_MS - GATE_START_MS)))"

echo ""
echo "=== Gate Summary (mode: $MODE | total: $TOTAL_DUR) ==="
printf "  Python : %-4s (%6s) — %s\n" "$PYTHON_STATUS" "$PYTHON_DUR" "$PYTHON_DETAIL"
printf "  Node   : %-4s (%6s) — %s\n" "$NODE_STATUS" "$NODE_DUR" "$NODE_DETAIL"
printf "  i18n   : %-4s (%6s) — %s\n" "$I18N_STATUS" "$I18N_DUR" "$I18N_DETAIL"
printf "  Docs   : %-4s (%6s) — %s\n" "$DOCS_STATUS" "$DOCS_DUR" "$DOCS_DETAIL"
printf "  Shell  : %-4s (%6s) — %s\n" "$SHELL_STATUS" "$SHELL_DUR" "$SHELL_DETAIL"
printf "  Rust   : %-4s (%6s) — %s\n" "$RUST_STATUS" "$RUST_DUR" "$RUST_DETAIL"
