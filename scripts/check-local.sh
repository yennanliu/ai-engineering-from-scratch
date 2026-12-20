#!/usr/bin/env bash
# Run the fork's pre-push checks locally (docs/fork-sync.md, step 4). Fork-only.
#
# It runs the lesson audit, upstream's site and script tests, the fork's own
# tests, and the zh-Hant gates from fork-tooling.yml. It never stops at the
# first problem. A test that needs a toolchain this machine lacks (rustc, go,
# julia, pandoc, Chrome) is reported as SKIP with the missing tool, not as a
# failure. A python3 shim that is on PATH but broken, such as a mise/pyenv
# loop, is replaced for the run by the first working python3 it finds.
#
#   scripts/check-local.sh                 # everything
#   scripts/check-local.sh gates scripts   # only these sections
#   scripts/check-local.sh --tools         # only report the toolchains
#
# Sections: audit, site, scripts, gates. Exits 1 if anything failed.
# Logs of failed checks are kept under $CHECK_LOG_DIR (default: a temp dir).

# No set -u: bash 3.2 (macOS) treats an empty array as unbound.
cd "$(dirname "$0")/.." || exit 2

LOG_DIR=${CHECK_LOG_DIR:-$(mktemp -d "${TMPDIR:-/tmp}/check-local.XXXXXX")}
mkdir -p "$LOG_DIR"
PASS=0; FAIL=0; SKIP=0; FAILED=()

# ── Toolchains ───────────────────────────────────────────────────────
python_ok() { "$1" -c 'import sys; sys.exit(sys.version_info < (3, 10))' >/dev/null 2>&1; }

PY=""
for c in python3 /opt/homebrew/bin/python3 /usr/local/bin/python3 /usr/bin/python3; do
  if command -v "$c" >/dev/null 2>&1 && python_ok "$c"; then PY=$(command -v "$c"); break; fi
done
PY_NOTE=""
if [ -n "$PY" ] && ! python_ok python3; then
  # Tests shell out to a bare "python3", so the working one must win on PATH.
  SHIM="$LOG_DIR/bin"; mkdir -p "$SHIM"; ln -sf "$PY" "$SHIM/python3"
  export PATH="$SHIM:$PATH"
  PY_NOTE=" (python3 on PATH is broken; using $PY for this run)"
fi

CHROME=""
for c in "${CHROME_PATH:-}" "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
         google-chrome google-chrome-stable chromium chromium-browser; do
  [ -n "$c" ] || continue
  if [ -x "$c" ] || command -v "$c" >/dev/null 2>&1; then CHROME=$c; break; fi
done

have() {
  case "$1" in
    python3) [ -n "$PY" ] ;;
    chrome) [ -n "$CHROME" ] ;;
    *) command -v "$1" >/dev/null 2>&1 ;;
  esac
}

report_tools() {
  echo "Toolchains:"
  for t in node python3 git rustc go julia pandoc chrome; do
    if have "$t"; then
      case "$t" in
        python3) v="$PY$PY_NOTE" ;;
        chrome) v="$CHROME" ;;
        *) v=$(command -v "$t") ;;
      esac
      printf '  %-8s ok       %s\n' "$t" "$v"
    else
      printf '  %-8s MISSING  tests that need it are skipped\n' "$t"
    fi
  done
  echo
}

# Tests that shell out to a toolchain, beyond node and python3. Kept in sync
# by hand: grep a new test for execFileSync/spawnSync when it fails here.
needs() {
  case "$1" in
    site/test_projects_data.js) echo "rustc go" ;;
    site/test_playground_loader.js) echo "julia" ;;
    site/test_lesson_screen.js|site/test_overlays.js|site/test_theme_menu.js) echo "chrome" ;;
    site/test_lesson_dates.js|site/test_playground_build.js) echo "git" ;;
    scripts/test_book_rendering.py) echo "pandoc" ;;
    *) echo "" ;;
  esac
}

# Fails on a fresh checkout for reasons outside the code under test: these
# read pages the build generates, which CI builds first and a checkout lacks.
known_issue() {
  case "$1" in
    scripts/test_agent_readiness.py) echo "needs a full site build first" ;;
    site/test_clean_urls.js)
      [ -d site/projects ] || echo "needs node site/build.js && node site/build-projects.js first" ;;
    *) echo "" ;;
  esac
}

# ── Runner ───────────────────────────────────────────────────────────
check() {  # check <name> <command...>
  local name=$1; shift
  local missing="" t
  for t in $(needs "$name"); do have "$t" || missing="$missing $t"; done
  if [ -n "$missing" ]; then
    printf '  SKIP  %s  (missing:%s)\n' "$name" "$missing"; SKIP=$((SKIP + 1)); return
  fi
  local why; why=$(known_issue "$name")
  if [ -n "$why" ]; then
    printf '  SKIP  %s  (%s)\n' "$name" "$why"; SKIP=$((SKIP + 1)); return
  fi
  local log="$LOG_DIR/$(echo "$name" | tr '/ ' '__').log"
  if CHROME_PATH="$CHROME" "$@" >"$log" 2>&1; then
    printf '  ok    %s\n' "$name"; PASS=$((PASS + 1)); rm -f "$log"
  else
    printf '  FAIL  %s  -> %s\n' "$name" "$log"; FAIL=$((FAIL + 1)); FAILED+=("$name")
  fi
}

section_audit() {
  echo "Lesson audit:"
  check "audit_lessons.py" "$PY" scripts/audit_lessons.py
}

section_site() {
  echo "Site tests (site/test_*.js):"
  local t
  for t in site/test_*.js; do check "$t" node --test "$t"; done
}

section_scripts() {
  echo "Script tests (scripts/test_*):"
  local t
  for t in scripts/test_*.py; do
    case "$t" in
      # Imports its target as a package module, so it only runs this way.
      scripts/test_link_check.py) check "$t" "$PY" -m unittest scripts.test_link_check ;;
      *) check "$t" "$PY" "$t" ;;
    esac
  done
  for t in scripts/test_*.mjs; do check "$t" node --test "$t"; done
}

section_gates() {
  echo "zh-Hant gates (fork-tooling.yml):"
  check "check_quiz_translations.py" "$PY" scripts/check_quiz_translations.py
  check "i18n_status.py --verify" "$PY" scripts/i18n_status.py --verify
  check "zh_terms.py --strict" "$PY" scripts/zh_terms.py --strict
  check "i18n_curriculum.py --check" "$PY" scripts/i18n_curriculum.py --check
}

# ── Main ─────────────────────────────────────────────────────────────
SECTIONS=()
for a in "$@"; do
  case "$a" in
    --tools) report_tools; exit 0 ;;
    -h|--help) sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    audit|site|scripts|gates) SECTIONS+=("$a") ;;
    *) echo "unknown argument: $a (sections: audit site scripts gates; --tools; --help)" >&2; exit 2 ;;
  esac
done
[ ${#SECTIONS[@]} -gt 0 ] || SECTIONS=(audit site scripts gates)

report_tools
if ! have node || [ -z "$PY" ]; then
  echo "node and a working python3 (3.10+) are required; install them and rerun." >&2
  exit 2
fi

for s in "${SECTIONS[@]}"; do "section_$s"; echo; done

echo "Summary: $PASS passed, $FAIL failed, $SKIP skipped."
if [ "$FAIL" -gt 0 ]; then
  echo "Failed:"; printf '  %s\n' "${FAILED[@]}"
  echo "Logs: $LOG_DIR"
  exit 1
fi
