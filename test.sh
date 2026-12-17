#!/usr/bin/env bash
set -Eeuo pipefail

# Aether Mirror integrity test runner.
# Usage:
#   ./test.sh              fast repository + unit tests
#   ./test.sh --live       include read-only HTTPS/ADB checks
#   ./test.sh --build      also compile and sign the production build
#   ./test.sh --live --build

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

LIVE=0
BUILD=0
for arg in "$@"; do
  case "$arg" in
    --live) LIVE=1 ;;
    --build) BUILD=1 ;;
    -h|--help)
      sed -n '1,12p' "$0"
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 2
      ;;
  esac
done

STEP=0
TOTAL=5
if (( LIVE )); then TOTAL=$((TOTAL + 1)); fi
if (( BUILD )); then TOTAL=$((TOTAL + 1)); fi

pass=0
fail=0

run_stage() {
  local title="$1"
  shift
  STEP=$((STEP + 1))
  printf '\n[%d/%d] %s\n' "$STEP" "$TOTAL" "$title"
  printf '      $ %s\n' "$*"
  if "$@"; then
    printf '      PASS: %s\n' "$title"
    pass=$((pass + 1))
  else
    printf '      FAIL: %s\n' "$title" >&2
    fail=$((fail + 1))
    exit 1
  fi
}

printf 'Aether Mirror integrity test\n'
printf 'Workspace: %s\n' "$ROOT_DIR"
printf 'Mode:     %s%s\n' "$([[ $LIVE -eq 1 ]] && echo 'live ' || echo 'fast ')" "$([[ $BUILD -eq 1 ]] && echo '+ production build' || true)"

run_stage "Checking required tools" bash -c '
  command -v python3 >/dev/null
  command -v node >/dev/null
  test -d node_modules
  test -f test_suite.py
  test -d tests
'

run_stage "Running repository smoke suite" python3 test_suite.py

for test_file in tests/*.test.cjs; do
  [[ -e "$test_file" ]] || continue
  run_stage "Running $(basename "$test_file")" node --import tsx --test "$test_file"
done

run_stage "Checking TypeScript types" node node_modules/typescript/bin/tsc --noEmit --incremental false

if (( LIVE )); then
  live_args=(--live --url "${AETHER_TEST_URL:-https://127.0.0.1:3000}")
  [[ -n "${AETHER_TEST_CA:-}" ]] && live_args+=(--ca-file "$AETHER_TEST_CA")
  [[ -n "${AETHER_TEST_ADB:-}" ]] && live_args+=(--adb "$AETHER_TEST_ADB")
  run_stage "Running live read-only checks" python3 test_suite.py "${live_args[@]}"
fi

if (( BUILD )); then
  run_stage "Building and signing production assets" npm run build
fi

printf '\nIntegrity test complete: %d/%d stages passed.\n' "$pass" "$TOTAL"
printf 'Result: PASS\n'
