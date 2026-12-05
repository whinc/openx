#!/bin/sh
# Packaging: prove both install channels work from what a release produces.
#   1. npm pack -> install the tarball globally -> smoke a served file
#   2. bun build --compile -> the same file, the same bytes
#   3. the workflow that ties the two to a v* tag
# Slow (a compile is ~10 s) but network-free; "bun test" covers the shim's
# branches, this covers the artifacts themselves.
set -u

repo=$(cd "$(dirname "$0")/.." && pwd)
bun_bin=$(command -v bun) || { echo "bun not found" >&2; exit 1; }
npm_bin=$(command -v npm) || { echo "npm not found" >&2; exit 1; }
tmp=$(mktemp -d)
trap 'cleanup' EXIT INT TERM
fail=0
pass() { printf 'ok %s\n' "$1"; }
bad() { printf 'not ok %s - %s\n' "$1" "${2:-}"; fail=$((fail + 1)); }

cleanup() {
  for rt in "$tmp/rt-npm" "$tmp/rt-bin"; do
    pid=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$rt/server.json" 2>/dev/null)
    [ -n "$pid" ] && kill "$pid" 2>/dev/null
  done
  [ "${OPENX_KEEP_TMP:-}" = "1" ] || rm -rf "$tmp"
}

free_port() {
  "$bun_bin" -e 'const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("x") }); console.log(s.port); s.stop(true);'
}

req() { curl -sS --noproxy '*' --max-time 10 "$@"; }

mkdir -p "$tmp/work" "$tmp/rt-npm" "$tmp/rt-bin" "$tmp/prefix"
chmod 700 "$tmp/rt-npm" "$tmp/rt-bin"
printf 'hello from the package\nsecond line\n' >"$tmp/work/notes.txt"
want=$(cat "$tmp/work/notes.txt")

version=$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$repo/package.json")

# --- npm pack -------------------------------------------------------------
(cd "$repo" && "$npm_bin" pack --pack-destination "$tmp" --silent >"$tmp/pack.out" 2>"$tmp/pack.err")
rc=$?
tarball="$tmp/$(tail -n 1 "$tmp/pack.out" 2>/dev/null)"
if [ "$rc" -eq 0 ] && [ -f "$tarball" ]; then
  pass "npm pack writes a tarball"
else
  bad "npm pack writes a tarball" "rc=$rc $(cat "$tmp/pack.err")"
  printf '\n%s failure(s)\n' "$fail"
  exit 1
fi

tar -tzf "$tarball" >"$tmp/list"
for want_file in package/package.json package/bin/openx package/src/main.ts package/src/shared.ts package/src/cli.ts package/src/daemon.ts package/src/page.ts package/src/render-policy.ts package/src/assets.ts package/src/assets.generated.ts package/assets/prism.js package/assets/pele.js package/assets/LICENSE.prismjs package/assets/LICENSE.pele; do
  if grep -qx "$want_file" "$tmp/list"; then
    pass "tarball contains $want_file"
  else
    bad "tarball contains $want_file" "$(tr '\n' ' ' <"$tmp/list")"
  fi
done
case $tarball in
  *whinc-openx-"$version".tgz) pass "the tarball is named for the scope and version" ;;
  *) bad "the tarball is named for the scope and version" "$tarball" ;;
esac

# --- install the tarball the way the ticket's command does ----------------
"$npm_bin" install --global --prefix "$tmp/prefix" --no-audit --no-fund --loglevel=error "$tarball" \
  >"$tmp/install.out" 2>"$tmp/install.err"
rc=$?
if [ "$rc" -eq 0 ] && [ -x "$tmp/prefix/bin/openx" ]; then
  pass "npm install -g puts openx on PATH"
else
  bad "npm install -g puts openx on PATH" "rc=$rc $(cat "$tmp/install.err")"
  printf '\n%s failure(s)\n' "$fail"
  exit 1
fi

npm_out=$(OPENX_RUNTIME_DIR="$tmp/rt-npm" "$tmp/prefix/bin/openx" --version 2>"$tmp/v.err")
[ "$npm_out" = "$version" ] && pass "the installed shim prints $version" || bad "the installed shim prints $version" "$npm_out $(cat "$tmp/v.err")"

port=$(free_port)
origin="http://127.0.0.1:$port"
npm_url=$(OPENX_RUNTIME_DIR="$tmp/rt-npm" "$tmp/prefix/bin/openx" --no-open --port "$port" "$tmp/work/notes.txt" 2>"$tmp/npm.err")
rc=$?
[ "$rc" -eq 0 ] && pass "the installed shim registers a file" || bad "the installed shim registers a file" "rc=$rc $(cat "$tmp/npm.err")"
npm_path=${npm_url%%\?*}
case $npm_url in
  "$origin"/f/*/notes.txt\?token=*) pass "the installed shim prints the canonical URL" ;;
  *) bad "the installed shim prints the canonical URL" "$npm_url" ;;
esac
npm_id=${npm_path#*/f/}
npm_id=${npm_id%%/*}
[ ${#npm_id} -eq 8 ] && pass "the entry id is eight characters" || bad "the entry id is eight characters" "$npm_id"

jar="$tmp/jar"
body=$(req -L -c "$jar" -b "$jar" -H 'Sec-Fetch-Dest: document' "$npm_url")
[ "$body" = "$want" ] && pass "the tarball install serves the file" || bad "the tarball install serves the file" "$body"

forbidden=$(req "$npm_path")
case $forbidden in
  "openx: token missing or expired"*) pass "the tarball install keeps the fixed 403 line" ;;
  *) bad "the tarball install keeps the fixed 403 line" "$forbidden" ;;
esac

# --- the vendored bundles, as the tarball install serves them --------------
build=$(sed -n 's/.*ASSET_BUILD = "\([0-9a-f]\{16\}\)".*/\1/p' "$repo/src/assets.generated.ts")
[ -n "$build" ] && pass "the published source records a build hash" || bad "the published source records a build hash"

npm_asset_headers=$(req -D - -o "$tmp/npm-prism.js" -b "$jar" "$origin/__assets/$build/prism.js" | tr -d '\r')
case $npm_asset_headers in
  *"immutable"*) pass "the tarball install caches assets immutably" ;;
  *) bad "the tarball install caches assets immutably" ;;
esac
cmp -s "$tmp/npm-prism.js" "$repo/assets/prism.js" && pass "the tarball install serves the committed Prism bytes" \
  || bad "the tarball install serves the committed Prism bytes"
req -o "$tmp/npm-pele.js" -b "$jar" "$origin/__assets/$build/pele.js"
cmp -s "$tmp/npm-pele.js" "$repo/assets/pele.js" && pass "the tarball install serves the committed mermaid renderer" \
  || bad "the tarball install serves the committed mermaid renderer"

# --- the same page from both channels -------------------------------------
printf '# Packaged\n\n```js\nlet x = 1;\n```\n\n```mermaid\ngraph TD; A-->B;\n```\n' >"$tmp/work/pack.md"
npm_md_url=$(OPENX_RUNTIME_DIR="$tmp/rt-npm" "$tmp/prefix/bin/openx" --no-open --port "$port" "$tmp/work/pack.md" 2>/dev/null | head -n 1)
npm_md_path=$(printf '%s' "$npm_md_url" | cut -d'?' -f1)
req -o "$tmp/npm-page.html" -b "$jar" -H 'Sec-Fetch-Dest: document' "$npm_md_path"

# --- the compiled binary --------------------------------------------------
"$bun_bin" build --compile --outfile "$tmp/openx-bin" "$repo/src/main.ts" >"$tmp/build.out" 2>"$tmp/build.err"
rc=$?
if [ "$rc" -eq 0 ] && [ -x "$tmp/openx-bin" ]; then
  pass "bun build --compile produces a binary"
else
  bad "bun build --compile produces a binary" "rc=$rc $(cat "$tmp/build.err")"
  printf '\n%s failure(s)\n' "$fail"
  exit 1
fi

bin_version=$("$tmp/openx-bin" --version 2>"$tmp/bv.err")
[ "$bin_version" = "$npm_out" ] && pass "the binary reports the same version" || bad "the binary reports the same version" "$bin_version vs $npm_out"

port2=$(free_port)
origin2="http://127.0.0.1:$port2"
bin_url=$(OPENX_RUNTIME_DIR="$tmp/rt-bin" "$tmp/openx-bin" --no-open --port "$port2" "$tmp/work/notes.txt" 2>"$tmp/bin.err")
rc=$?
[ "$rc" -eq 0 ] && pass "the binary registers a file" || bad "the binary registers a file" "rc=$rc $(cat "$tmp/bin.err")"
bin_path=${bin_url%%\?*}
case $bin_url in
  "$origin2"/f/*/notes.txt\?token=*) pass "the binary prints the canonical URL" ;;
  *) bad "the binary prints the canonical URL" "$bin_url" ;;
esac
bin_id=${bin_path#*/f/}
bin_id=${bin_id%%/*}
[ ${#bin_id} -eq 8 ] && pass "the binary mints an id of the same shape" || bad "the binary mints an id of the same shape" "$bin_id"

jar2="$tmp/jar2"
bin_body=$(req -L -c "$jar2" -b "$jar2" -H 'Sec-Fetch-Dest: document' "$bin_url")
[ "$bin_body" = "$want" ] && pass "the binary serves the same bytes" || bad "the binary serves the same bytes" "$bin_body"

bin_forbidden=$(req "$bin_path")
[ "$bin_forbidden" = "$forbidden" ] && pass "both channels answer 403 identically" || bad "both channels answer 403 identically" "$bin_forbidden"

bin_asset_headers=$(req -D - -o "$tmp/bin-prism.js" -b "$jar2" "$origin2/__assets/$build/prism.js" | tr -d '\r')
case $bin_asset_headers in
  *"immutable"*) pass "the binary caches assets immutably" ;;
  *) bad "the binary caches assets immutably" ;;
esac
cmp -s "$tmp/bin-prism.js" "$tmp/npm-prism.js" && pass "both channels serve identical Prism bytes" \
  || bad "both channels serve identical Prism bytes"
req -o "$tmp/bin-pele.js" -b "$jar2" "$origin2/__assets/$build/pele.js"
cmp -s "$tmp/bin-pele.js" "$tmp/npm-pele.js" && pass "both channels serve identical mermaid bytes" \
  || bad "both channels serve identical mermaid bytes"

bin_md_url=$(OPENX_RUNTIME_DIR="$tmp/rt-bin" "$tmp/openx-bin" --no-open --port "$port2" "$tmp/work/pack.md" 2>/dev/null | head -n 1)
bin_md_path=$(printf '%s' "$bin_md_url" | cut -d'?' -f1)
req -o "$tmp/bin-page.html" -b "$jar2" -H 'Sec-Fetch-Dest: document' "$bin_md_path"
for marker in "script src=\"/__assets/$build/prism.js\"" "script src=\"/__assets/$build/pele.js\"" "Prism.manual = true" "language-js" "language-mermaid" "Mermaid render failed" "--pele-font:"; do
  if grep -qF -- "$marker" "$tmp/npm-page.html" && grep -qF -- "$marker" "$tmp/bin-page.html"; then
    pass "both channels carry $marker"
  else
    bad "both channels carry $marker"
  fi
done

# --- a package that lost its assets fails at module load -------------------
mkdir -p "$tmp/missing"
tar -xzf "$tarball" -C "$tmp/missing"
rm -rf "$tmp/missing/package/assets"
missing_err=$("$bun_bin" "$tmp/missing/package/src/main.ts" --version 2>&1)
missing_rc=$?
if [ "$missing_rc" -ne 0 ]; then
  pass "a package without assets fails at module load"
else
  bad "a package without assets fails at module load" "rc=$missing_rc out=$missing_err"
fi
case $missing_err in
  *"Cannot find module"*|*assets*) pass "the failure names the missing assets" ;;
  *) bad "the failure names the missing assets" "$missing_err" ;;
esac
"$bun_bin" "$tmp/missing/package/src/main.ts" status >/dev/null 2>&1
missing_status=$?
[ "$missing_status" -ne 0 ] && pass "status fails too, not only --version" \
  || bad "status fails too, not only --version" "rc=$missing_status"

# --- the release workflow -------------------------------------------------
workflow="$repo/.github/workflows/release.yml"
if [ -f "$workflow" ]; then
  pass "the release workflow exists"
else
  bad "the release workflow exists" "$workflow"
fi
for asset in "openx-darwin-arm64" "openx-darwin-x64" "openx-linux-arm64" "openx-linux-x64"; do
  if grep -q "$asset" "$workflow" 2>/dev/null; then
    pass "the workflow builds $asset"
  else
    bad "the workflow builds $asset"
  fi
done
if grep -q 'tags:' "$workflow" 2>/dev/null && grep -q '"v\*"' "$workflow" 2>/dev/null; then
  pass "the workflow runs on a v* tag"
else
  bad "the workflow runs on a v* tag"
fi
grep -q 'npm publish' "$workflow" 2>/dev/null && pass "the workflow publishes npm" || bad "the workflow publishes npm"
grep -q 'xattr' "$workflow" 2>/dev/null && pass "the release note explains the Gatekeeper quarantine" || bad "the release note explains the Gatekeeper quarantine"
grep -q '"assets"' "$repo/package.json" && pass "the package files list reserves the assets directory" || bad "the package files list reserves the assets directory"

printf '\n%s failure(s)\n' "$fail"
[ "$fail" -eq 0 ]
