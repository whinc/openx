#!/bin/sh
# Both distribution channels, one suite.
#
#   1. build the two artifacts a release produces: an AOT+trim compiled binary
#      and an npm pack tarball installed into a throwaway prefix
#   2. run the whole end-to-end suite against each (OPENX_E2E_CLI)
#   3. start one daemon per channel and compare what they serve: asset bytes
#      byte for byte, and a marker set from the generated page, since entry ids,
#      URLs and nonces differ per run and full HTML cannot match
#
# Slow (a compile plus two suites), network-free, and on demand: CI runs the
# working-tree channel; this proves the artifacts are the same program.
set -u

repo=$(cd "$(dirname "$0")/.." && pwd)
bun_bin=$(command -v bun) || { echo "bun not found" >&2; exit 1; }
npm_bin=$(command -v npm) || { echo "npm not found" >&2; exit 1; }
tmp=$(mktemp -d)
# Isolate HOME so a real ~/.openx/config.toml cannot change the asserted copy.
mkdir -p "$tmp/e2e-home"
export HOME="$tmp/e2e-home"
# Both suites and the channel comparisons share one claim directory, so a port
# released by free_port is never handed out to a second caller.
export OPENX_E2E_PORT_CLAIMS="$tmp/port-claims"
mkdir -p "$OPENX_E2E_PORT_CLAIMS"
trap 'cleanup' EXIT INT TERM
fail=0
pass() { printf 'ok %s\n' "$1"; }
bad() { printf 'not ok %s - %s\n' "$1" "${2:-}"; fail=$((fail + 1)); }

cleanup() {
  for rt in "$tmp"/rt-*; do
    pid=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$rt/server.json" 2>/dev/null)
    [ -n "$pid" ] && kill "$pid" 2>/dev/null
  done
  [ "${OPENX_KEEP_TMP:-}" = "1" ] || rm -rf "$tmp"
}

free_port() {
  i=0
  while [ "$i" -lt 100 ]; do
    p=$("$bun_bin" -e 'const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("x") }); console.log(s.port); s.stop(true);')
    if mkdir "$OPENX_E2E_PORT_CLAIMS/$p" 2>/dev/null; then
      printf '%s\n' "$p"
      return 0
    fi
    i=$((i + 1))
  done
  echo "openx channels: no unclaimed port after 100 tries" >&2
  return 1
}

req() { curl -sS --noproxy '*' --max-time 10 "$@"; }

mkdir -p "$tmp/rt-bin" "$tmp/rt-npm" "$tmp/prefix" "$tmp/work"
chmod 700 "$tmp/rt-bin" "$tmp/rt-npm"
printf '# Channel\n\n- alpha\n- beta\n\n```js\nlet x = 1;\n```\n\n```mermaid\ngraph TD; A-->B;\n```\n' >"$tmp/work/page.md"

# --- the two artifacts ----------------------------------------------------
"$bun_bin" build --compile --aot --trim --outfile "$tmp/openx-bin" "$repo/src/main.ts" >"$tmp/build.out" 2>"$tmp/build.err"
if [ $? -eq 0 ] && [ -x "$tmp/openx-bin" ]; then
  pass "the compiled binary builds"
else
  bad "the compiled binary builds" "$(cat "$tmp/build.err")"
  printf '\n%s failure(s)\n' "$fail"
  exit 1
fi

(cd "$repo" && "$npm_bin" pack --pack-destination "$tmp" --silent >"$tmp/pack.out" 2>"$tmp/pack.err")
tarball="$tmp/$(tail -n 1 "$tmp/pack.out" 2>/dev/null)"
if [ -f "$tarball" ]; then
  pass "npm pack writes a tarball"
else
  bad "npm pack writes a tarball" "$(cat "$tmp/pack.err")"
  printf '\n%s failure(s)\n' "$fail"
  exit 1
fi
"$npm_bin" install --global --prefix "$tmp/prefix" --no-audit --no-fund --loglevel=error "$tarball" \
  >"$tmp/install.out" 2>"$tmp/install.err"
if [ $? -eq 0 ] && [ -x "$tmp/prefix/bin/openx" ]; then
  pass "npm install -g puts the shim on PATH"
else
  bad "npm install -g puts the shim on PATH" "$(cat "$tmp/install.err")"
  printf '\n%s failure(s)\n' "$fail"
  exit 1
fi

# --- the whole suite, once per channel ------------------------------------
# Each run gets its own OPENX_RUNTIME_DIR tree from the suite's own mktemp, and
# every daemon it starts asks the OS for a port, so the two runs cannot collide.
run_suite() {  # label binary logfile
  OPENX_E2E_CLI="$2" sh "$repo/tests/e2e.sh" >"$3" 2>&1
  rc=$?
  ok_count=$(grep -c '^ok ' "$3" 2>/dev/null || true)
  [ -n "$ok_count" ] || ok_count=0
  if [ "$rc" -eq 0 ]; then
    pass "$1: e2e.sh passes ($ok_count assertions)"
  else
    bad "$1: e2e.sh passes" "$ok_count ok, $(grep -c '^not ok' "$3" || true) failed; $(grep '^not ok' "$3" | head -n 3 | tr '\n' ' ')"
  fi
  [ "$ok_count" -ge 380 ] && pass "$1: the suite printed $ok_count assertions" \
    || bad "$1: the suite printed $ok_count assertions" "expected at least 380"
}

run_suite "compiled binary" "$tmp/openx-bin" "$tmp/e2e-bin.log"
run_suite "npm tarball" "$tmp/prefix/bin/openx" "$tmp/e2e-npm.log"

# --- the same program serves the same page --------------------------------
serve_channel() {  # label runtime-dir binary
  rt=$2
  ch_bin=$3
  ch_port=$(free_port)
  ch_url=$(OPENX_RUNTIME_DIR="$rt" "$ch_bin" --no-open --port "$ch_port" "$tmp/work/page.md" 2>"$tmp/$1.err" | head -n 1)
  ch_path=${ch_url%%\?*}
  ch_jar="$tmp/$1.jar"
  req -L -c "$ch_jar" -b "$ch_jar" -H 'Sec-Fetch-Dest: document' -o "$tmp/$1-page.html" "$ch_url"
  ch_build=$(sed -n 's|.*<script src="/__assets/\([0-9a-f]\{16\}\)/pele.js".*|\1|p' "$tmp/$1-page.html" | head -n 1)
  if [ -n "$ch_build" ]; then
    pass "$1: the page names a build hash"
  else
    bad "$1: the page names a build hash" "$(head -c 200 "$tmp/$1-page.html")"
  fi
  # the origin is everything before /<id>/
  ch_origin=${ch_url%/*}
  ch_origin=${ch_origin%/*}
  req -o "$tmp/$1-prism.js" -b "$ch_jar" "$ch_origin/__assets/$ch_build/prism.js"
  req -o "$tmp/$1-pele.js" -b "$ch_jar" "$ch_origin/__assets/$ch_build/pele.js"
  printf '%s' "$ch_build" >"$tmp/$1-build"
}

serve_channel bin "$tmp/rt-bin" "$tmp/openx-bin"
serve_channel npm "$tmp/rt-npm" "$tmp/prefix/bin/openx"

build_bin=$(cat "$tmp/bin-build")
build_npm=$(cat "$tmp/npm-build")
[ "$build_bin" = "$build_npm" ] && pass "both channels name the same asset build" \
  || bad "both channels name the same asset build" "bin=$build_bin npm=$build_npm"

cmp -s "$tmp/bin-prism.js" "$tmp/npm-prism.js" && pass "Prism bytes are identical across channels" \
  || bad "Prism bytes are identical across channels" "$(wc -c <"$tmp/bin-prism.js" | tr -d ' ') vs $(wc -c <"$tmp/npm-prism.js" | tr -d ' ')"
cmp -s "$tmp/bin-prism.js" "$repo/assets/prism.js" && pass "the compiled binary serves the committed Prism" \
  || bad "the compiled binary serves the committed Prism"
cmp -s "$tmp/npm-prism.js" "$repo/assets/prism.js" && pass "the npm tarball serves the committed Prism" \
  || bad "the npm tarball serves the committed Prism"
cmp -s "$tmp/bin-pele.js" "$tmp/npm-pele.js" && pass "mermaid bytes are identical across channels" \
  || bad "mermaid bytes are identical across channels"

# A marker set, not the whole page: ids, URLs and nonces differ per run.
markers='script src="/__assets/
pele.js" defer></script>
class="language-js"
class="language-mermaid"
Mermaid render failed
--pele-font:
--token-keyword: #b31d28
prefers-color-scheme: dark
data-theme="'
printf '%s\n' "$markers" >"$tmp/markers"
while IFS= read -r marker; do
  [ -n "$marker" ] || continue
  in_bin=no
  in_npm=no
  grep -qF -- "$marker" "$tmp/bin-page.html" && in_bin=yes
  grep -qF -- "$marker" "$tmp/npm-page.html" && in_npm=yes
  if [ "$in_bin" = yes ] && [ "$in_npm" = yes ]; then
    printf 'ok marker %s in both\n' "$marker"
  else
    printf 'not ok marker %s - bin=%s npm=%s\n' "$marker" "$in_bin" "$in_npm"
    fail=$((fail + 1))
  fi
done <"$tmp/markers"

printf '\n%s failure(s)\n' "$fail"
[ "$fail" -eq 0 ]
