#!/bin/sh
# Packaging: prove both install channels work from what a release produces.
#   1. npm pack -> install the tarball globally -> smoke a served file
#   2. bun build --compile --aot --trim -> the same file, the same bytes
#   3. the workflow that ties the two to a v* tag
# Slow (a compile is ~10 s) but network-free; "bun test" covers the shim's
# branches, this covers the artifacts themselves.
set -u

repo=$(cd "$(dirname "$0")/.." && pwd)
bun_bin=$(command -v bun) || { echo "bun not found" >&2; exit 1; }
npm_bin=$(command -v npm) || { echo "npm not found" >&2; exit 1; }
tmp=$(mktemp -d)
# Isolate HOME so a real ~/.openx/config.toml cannot change the asserted copy.
mkdir -p "$tmp/e2e-home"
export HOME="$tmp/e2e-home"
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
for want_file in package/package.json package/bin/openx package/src/main.ts package/src/shared.ts package/src/cli.ts package/src/daemon.ts package/src/format.ts package/src/content-safety.ts package/src/page-style.ts package/src/stream-script.ts package/src/page-shell.ts package/src/markdown.ts package/src/http.ts package/src/system-pages.ts package/src/render-policy.ts package/src/highlight.ts package/src/html.ts package/src/viewers.ts package/src/assets.ts package/src/assets.generated.ts package/assets/prism.js package/assets/pele.js package/assets/directory.js package/assets/LICENSE.prismjs package/assets/LICENSE.pele package/assets/LICENSE.trees; do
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

npm_out=$(OPENX_RUNTIME_DIR="$tmp/rt-npm" "$tmp/prefix/bin/openx" --version 2>"$tmp/v.err" | head -n 1)
[ "$npm_out" = "$version" ] && pass "the installed shim prints $version" || bad "the installed shim prints $version" "$npm_out $(cat "$tmp/v.err")"

port=$(free_port)
origin="http://127.0.0.1:$port"
npm_url=$(OPENX_RUNTIME_DIR="$tmp/rt-npm" "$tmp/prefix/bin/openx" --no-open --port "$port" "$tmp/work/notes.txt" 2>"$tmp/npm.err")
rc=$?
[ "$rc" -eq 0 ] && pass "the installed shim registers a file" || bad "the installed shim registers a file" "rc=$rc $(cat "$tmp/npm.err")"
npm_path=${npm_url%%\?*}
case $npm_url in
  "$origin"/*/notes.txt\?token=*) pass "the installed shim prints the canonical URL" ;;
  *) bad "the installed shim prints the canonical URL" "$npm_url" ;;
esac
npm_id=${npm_path#$origin/}
npm_id=${npm_id%%/*}
[ ${#npm_id} -eq 8 ] && pass "the entry id is eight characters" || bad "the entry id is eight characters" "$npm_id"

jar="$tmp/jar"
body=$(req -L -c "$jar" -b "$jar" -H 'Sec-Fetch-Dest: document' "$npm_url")
printf '%s' "$body" | grep -q 'hello from the package' \
  && pass "the tarball install serves the rendered page" || bad "the tarball install serves the rendered page" "$body"
npm_raw=$(req -b "$jar" "$npm_path")
[ "$npm_raw" = "$want" ] && pass "the tarball install serves the file bytes" || bad "the tarball install serves the file bytes" "$npm_raw"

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
"$bun_bin" build --compile --aot --trim --outfile "$tmp/openx-bin" "$repo/src/main.ts" >"$tmp/build.out" 2>"$tmp/build.err"
rc=$?
if [ "$rc" -eq 0 ] && [ -x "$tmp/openx-bin" ]; then
  pass "bun build --compile --aot --trim produces a binary"
else
  bad "bun build --compile --aot --trim produces a binary" "rc=$rc $(cat "$tmp/build.err")"
  printf '\n%s failure(s)\n' "$fail"
  exit 1
fi

if grep -q 'trimmed' "$tmp/build.out"; then
  pass "the compile trims the runtime"
else
  bad "the compile trims the runtime" "$(cat "$tmp/build.out")"
fi

"$bun_bin" build --compile --outfile "$tmp/openx-jit" "$repo/src/main.ts" >"$tmp/jit.out" 2>"$tmp/jit.err"
rc=$?
if [ "$rc" -eq 0 ] && [ -x "$tmp/openx-jit" ]; then
  trimmed_size=$(wc -c <"$tmp/openx-bin" | tr -d ' ')
  jit_size=$(wc -c <"$tmp/openx-jit" | tr -d ' ')
  if [ "$trimmed_size" -lt $((jit_size * 80 / 100)) ]; then
    pass "the AOT binary is trimmed smaller than a plain compile"
  else
    bad "the AOT binary is trimmed smaller than a plain compile" "aot=$trimmed_size plain=$jit_size"
  fi
else
  bad "the AOT binary is trimmed smaller than a plain compile" "rc=$rc $(cat "$tmp/jit.err")"
fi

bin_version=$("$tmp/openx-bin" --version 2>"$tmp/bv.err" | head -n 1)
[ "$bin_version" = "$npm_out" ] && pass "the binary reports the same version" || bad "the binary reports the same version" "$bin_version vs $npm_out"

port2=$(free_port)
origin2="http://127.0.0.1:$port2"
bin_url=$(OPENX_RUNTIME_DIR="$tmp/rt-bin" "$tmp/openx-bin" --no-open --port "$port2" "$tmp/work/notes.txt" 2>"$tmp/bin.err")
rc=$?
[ "$rc" -eq 0 ] && pass "the binary registers a file" || bad "the binary registers a file" "rc=$rc $(cat "$tmp/bin.err")"
bin_path=${bin_url%%\?*}
case $bin_url in
  "$origin2"/*/notes.txt\?token=*) pass "the binary prints the canonical URL" ;;
  *) bad "the binary prints the canonical URL" "$bin_url" ;;
esac
bin_id=${bin_path#$origin2/}
bin_id=${bin_id%%/*}
[ ${#bin_id} -eq 8 ] && pass "the binary mints an id of the same shape" || bad "the binary mints an id of the same shape" "$bin_id"

jar2="$tmp/jar2"
bin_body=$(req -L -c "$jar2" -b "$jar2" -H 'Sec-Fetch-Dest: document' "$bin_url")
printf '%s' "$bin_body" | grep -q 'hello from the package' \
  && pass "the binary serves the rendered page" || bad "the binary serves the rendered page" "$bin_body"
bin_raw=$(req -b "$jar2" "$bin_path")
[ "$bin_raw" = "$want" ] && pass "the binary serves the same bytes" || bad "the binary serves the same bytes" "$bin_raw"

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
for marker in "script src=\"/__assets/$build/pele.js\"" "token keyword" "language-js" "language-mermaid" "Mermaid render failed" "--pele-font:"; do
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
grep -q 'gh release create.*dist/SHA256SUMS.*scripts/install.sh' "$workflow" 2>/dev/null \
  && pass "the release carries both the checksums and the installer" \
  || bad "the release carries both the checksums and the installer"
grep -q "git tag -l --format='%(contents)'" "$workflow" 2>/dev/null \
  && pass "the release body is the annotated tag's message" \
  || bad "the release body is the annotated tag's message"
grep -q 'xattr' "$repo/README.md" 2>/dev/null && pass "README explains the Gatekeeper quarantine" || bad "README explains the Gatekeeper quarantine"
grep -q '"assets"' "$repo/package.json" && pass "the package files list reserves the assets directory" || bad "the package files list reserves the assets directory"

# --- the curl installer ---------------------------------------------------
# Only the platform mapping is checked here; the download needs a real release.
installer="$repo/scripts/install.sh"
sh -n "$installer" && pass "the installer parses" || bad "the installer parses"
for target in darwin-arm64 darwin-x64 linux-arm64 linux-x64; do
  got=$(OPENX_DRYRUN=1 OPENX_OS=${target%%-*} OPENX_ARCH=${target#*-} sh "$installer" 2>&1)
  case $got in
    "https://github.com/whinc/openx/releases/latest/download/openx-$target") pass "the installer picks openx-$target" ;;
    *) bad "the installer picks openx-$target" "$got" ;;
  esac
done
got=$(OPENX_DRYRUN=1 OPENX_VERSION="v$version" OPENX_OS=Linux OPENX_ARCH=x86_64 sh "$installer" 2>&1)
case $got in
  "https://github.com/whinc/openx/releases/download/v$version/openx-linux-x64") pass "the installer pins a version and reads uname spellings" ;;
  *) bad "the installer pins a version and reads uname spellings" "$got" ;;
esac
OPENX_DRYRUN=1 OPENX_OS=plan9 sh "$installer" >/dev/null 2>&1 \
  && bad "the installer refuses an unknown OS" || pass "the installer refuses an unknown OS"

# The download path: a local directory stands in for the release and the
# compiled binary is the asset, so checksum, install and both refusals run here.
rel="$tmp/rel"
mkdir -p "$rel" "$tmp/rel-bin"
asset="openx-linux-x64"
cp "$tmp/openx-bin" "$rel/$asset"
hash_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1"; else shasum -a 256 "$1"; fi
}
(cd "$rel" && hash_of "$asset" >SHA256SUMS)
inst_out=$(OPENX_OS=Linux OPENX_ARCH=x86_64 OPENX_BASE_URL="file://$rel" OPENX_INSTALL_DIR="$tmp/rel-bin" sh "$installer" 2>&1)
rc=$?
[ "$rc" -eq 0 ] && [ -x "$tmp/rel-bin/openx" ] && pass "the installer installs a verified asset" \
  || bad "the installer installs a verified asset" "rc=$rc $inst_out"
[ "$("$tmp/rel-bin/openx" --version 2>/dev/null | head -n 1)" = "$version" ] && pass "the installed binary runs" \
  || bad "the installed binary runs"

# A shadowing openx earlier on PATH is named rather than silently ignored.
mkdir -p "$tmp/shadow"
printf '#!/bin/sh\necho 9.9.9\n' >"$tmp/shadow/openx"
chmod 755 "$tmp/shadow/openx"
inst_out=$(PATH="$tmp/shadow:$PATH" OPENX_OS=Linux OPENX_ARCH=x86_64 OPENX_BASE_URL="file://$rel" OPENX_INSTALL_DIR="$tmp/rel-shadow" sh "$installer" 2>&1)
case $inst_out in
  *"$tmp/shadow/openx wins on PATH"*) pass "the installer names a shadowing openx" ;;
  *) bad "the installer names a shadowing openx" "$inst_out" ;;
esac

# http is refused before any download, so a redirect cannot downgrade it.
inst_out=$(OPENX_OS=Linux OPENX_ARCH=x86_64 OPENX_BASE_URL="http://127.0.0.1:9/rel" OPENX_INSTALL_DIR="$tmp/rel-http" sh "$installer" 2>&1) && rc=0 || rc=$?
[ "$rc" -ne 0 ] && [ ! -e "$tmp/rel-http/openx" ] && pass "an http base is refused" \
  || bad "an http base is refused" "rc=$rc $inst_out"

# A release that ships the compressed asset too: the installer prefers it.
relgz="$tmp/rel-gz"
mkdir -p "$relgz" "$tmp/gz-bin"
cp "$tmp/openx-bin" "$relgz/$asset"
( cd "$relgz" && gzip -9 -c "$asset" >"$asset.gz" && hash_of "$asset" >SHA256SUMS && hash_of "$asset.gz" >>SHA256SUMS )
inst_out=$(OPENX_OS=Linux OPENX_ARCH=x86_64 OPENX_BASE_URL="file://$relgz" OPENX_INSTALL_DIR="$tmp/gz-bin" sh "$installer" 2>&1)
rc=$?
case $inst_out in
  *"downloading $asset.gz"*) pass "the installer prefers the compressed asset" ;;
  *) bad "the installer prefers the compressed asset" "$inst_out" ;;
esac
[ "$rc" -eq 0 ] && [ "$("$tmp/gz-bin/openx" --version 2>/dev/null | head -n 1)" = "$version" ] \
  && pass "the compressed asset installs the same binary" \
  || bad "the compressed asset installs the same binary" "rc=$rc $inst_out"

printf 'x' >>"$rel/$asset"
inst_out=$(OPENX_OS=Linux OPENX_ARCH=x86_64 OPENX_BASE_URL="file://$rel" OPENX_INSTALL_DIR="$tmp/rel-bad" sh "$installer" 2>&1) && rc=0 || rc=$?
[ "$rc" -ne 0 ] && [ ! -e "$tmp/rel-bad/openx" ] && pass "a corrupt download installs nothing" \
  || bad "a corrupt download installs nothing" "rc=$rc $inst_out"
case $inst_out in
  *"checksum mismatch"*) pass "the refusal names the mismatch" ;;
  *) bad "the refusal names the mismatch" "$inst_out" ;;
esac

printf 'short  openx-linux-x64\n' >"$rel/SHA256SUMS"
inst_out=$(OPENX_OS=Linux OPENX_ARCH=x86_64 OPENX_BASE_URL="file://$rel" OPENX_INSTALL_DIR="$tmp/rel-bad" sh "$installer" 2>&1) && rc=0 || rc=$?
[ "$rc" -ne 0 ] && pass "a malformed checksum is refused" || bad "a malformed checksum is refused" "rc=$rc $inst_out"

printf '\n%s failure(s)\n' "$fail"
[ "$fail" -eq 0 ]
