#!/bin/sh
# openx benchmarks. Reported, never asserted — CI does not run this, and the
# numbers land in docs/performance.md with each release.
#
#   sh tests/bench.sh                 the working tree, warm and cold
#   sh tests/bench.sh --series warm   one series
#   sh tests/bench.sh --all           build a compiled binary and an npm-tarball
#                                     install, then benchmark both
#
# Every run asks the OS for a free port and uses its own throwaway runtime
# directory, so the developer's own daemon never distorts a number.
set -u

repo=$(cd "$(dirname "$0")/.." && pwd)
bun_bin=$(command -v bun) || { echo "bun not found" >&2; exit 1; }
tmp=$(mktemp -d)
trap 'cleanup' EXIT INT TERM

cleanup() {
  for rt in "$tmp"/bench-rt-*; do
    [ -d "$rt" ] || continue
    pid=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$rt/server.json" 2>/dev/null)
    [ -n "$pid" ] && kill "$pid" 2>/dev/null
  done
  rm -rf "$tmp"
}

want_all=0
for arg in "$@"; do
  [ "$arg" = "--all" ] && want_all=1
done

if [ "$want_all" -eq 1 ]; then
  # The artifacts a release produces, so the benchmark measures what users run.
  "$bun_bin" build --compile --aot --trim --outfile "$tmp/openx-bin" "$repo/src/main.ts" >"$tmp/build.out" 2>"$tmp/build.err" \
    || { echo "compile failed: $(cat "$tmp/build.err")" >&2; exit 1; }
  npm_bin=$(command -v npm) || { echo "npm not found" >&2; exit 1; }
  (cd "$repo" && "$npm_bin" pack --pack-destination "$tmp" --silent >"$tmp/pack.out" 2>"$tmp/pack.err") \
    || { echo "npm pack failed: $(cat "$tmp/pack.err")" >&2; exit 1; }
  tarball="$tmp/$(tail -n 1 "$tmp/pack.out")"
  "$npm_bin" install --global --prefix "$tmp/prefix" --no-audit --no-fund --loglevel=error "$tarball" \
    >"$tmp/install.out" 2>"$tmp/install.err" \
    || { echo "npm install failed: $(cat "$tmp/install.err")" >&2; exit 1; }
  set -- "$@" --cli "compiled=$tmp/openx-bin" --cli "npm=$tmp/prefix/bin/openx"
else
  # No --cli given: measure the working tree through a one-line exec shim, so the
  # timing includes the same process start the packaged channels pay.
  printf '#!/bin/sh\nexec "%s" "%s" "$@"\n' "$bun_bin" "$repo/src/main.ts" >"$tmp/openx"
  chmod 755 "$tmp/openx"
  set -- "$@" --cli "tree=$tmp/openx"
fi

"$bun_bin" "$repo/tests/bench.ts" "$@"
rc=$?
exit "$rc"
