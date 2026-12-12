# Pack smoke for POSIX shells (bash, zsh; Git Bash on Windows). Run by scripts/pack-smoke.mjs
# with the installed shim first on PATH, AI4SNOW_HOME on an empty folder and
# AI4SNOW_EXPECT_VERSION set. Exits non-zero on the first failed check.
set -u
if [ -n "${ZSH_VERSION:-}" ]; then shell=zsh; else shell=bash; fi
v=$AI4SNOW_EXPECT_VERSION

fail() {
  printf 'pack smoke (%s): %s\n' "$shell" "$1" >&2
  exit 1
}

out=$(ai-4-snow --version) || fail "--version exited $?"
[ "$out" = "$v" ] || fail "--version printed '$out', expected '$v'"

out=$(ai-4-snow --help) || fail "--help exited $?"
case $out in *"ai-4-snow guide"*) ;; *) fail "--help lacks the command list" ;; esac

out=$(ai-4-snow guide) || fail "guide exited $?"
case $out in "<!-- ai-4-snow v$v -->"*) ;; *) fail "guide does not start with its version marker" ;; esac

out=$(ai-4-snow instances) || fail "instances exited $?"
case $out in *'"ok":true'*'"instances":[]}') ;; *) fail "instances printed '$out'" ;; esac

out=$(ai-4-snow --no-such-option 2>/dev/null)
code=$?
[ "$code" -eq 64 ] || fail "an unknown option exited $code, expected 64"
case $out in *'"failure":"usage"'*) ;; *) fail "an unknown option printed '$out'" ;; esac

printf 'pack smoke (%s): --version, --help, guide, instances and exit 64 ok\n' "$shell"
