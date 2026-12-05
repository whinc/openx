#!/bin/sh
# End-to-end: the real CLI against an isolated runtime directory and a port the
# OS handed out, asserting through stdout and HTTP only.
set -u

repo=$(cd "$(dirname "$0")/.." && pwd)
bun_bin=$(command -v bun) || { echo "bun not found" >&2; exit 1; }
tmp=$(mktemp -d)
trap 'cleanup' EXIT INT TERM
fail=0
pass() { printf 'ok %s\n' "$1"; }
bad() { printf 'not ok %s - %s\n' "$1" "${2:-}"; fail=$((fail + 1)); }

extra_pids=""
cleanup() {
  for srv in "$tmp"/rt*/server.json; do
    [ -f "$srv" ] || continue
    pid=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$srv" 2>/dev/null)
    [ -n "$pid" ] && kill "$pid" 2>/dev/null
  done
  for pid in $extra_pids; do kill "$pid" 2>/dev/null; done
  [ "${OPENX_KEEP_TMP:-}" = "1" ] || rm -rf "$tmp"
}

free_port() {
  "$bun_bin" -e 'const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("x") }); console.log(s.port); s.stop(true);'
}

req() { curl -sS --noproxy '*' --max-time 5 "$@"; }
code() { req -o /dev/null -w '%{http_code}' "$@"; }

mkdir -p "$tmp/work" "$tmp/rt" "$tmp/rt-idle" "$tmp/bin"
chmod 700 "$tmp/rt" "$tmp/rt-idle"
printf 'hello\nworld\n' >"$tmp/work/notes.txt"
printf '\000\001\002BINARY' >"$tmp/work/data.bin"
printf '<!doctype html><html><body><h1>inline html</h1><script>document.title="served"</script></body></html>' >"$tmp/work/page.html"
printf '# Heading One\n\n- alpha\n- beta\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n```js\nlet x = 1;\n```\n\n<script>alert(1)</script>\n\n[bad](javascript:alert(1)) [good](https://example.com/x)\n' >"$tmp/work/readme.md"
printf '# Upper Case\n' >"$tmp/work/UPPER.MD"

port=$(free_port)
origin="http://127.0.0.1:$port"
cd "$tmp/work" || exit 1

# --- cold start prints one bare URL per path -------------------------------
out=$(OPENX_RUNTIME_DIR="$tmp/rt" "$bun_bin" "$repo/src/main.ts" --no-open --port "$port" notes.txt 2>"$tmp/start.err")
rc=$?
[ "$rc" -eq 0 ] && pass "cold start exits 0" || bad "cold start exits 0" "rc=$rc $(cat "$tmp/start.err")"
lines=$(printf '%s\n' "$out" | wc -l | tr -d ' ')
[ "$lines" -eq 1 ] && pass "prints exactly one line" || bad "prints exactly one line" "got $lines"
url=$(printf '%s' "$out" | head -n 1)
case $url in
  "$origin"/f/*/notes.txt\?token=*) pass "prints the canonical file URL with a token" ;;
  *) bad "prints the canonical file URL with a token" "$url" ;;
esac
path=${url%%\?*}
token=${url##*token=}

# --- server.json and the log ----------------------------------------------
srv="$tmp/rt/server.json"
if [ -f "$srv" ]; then pass "server.json exists" ; else bad "server.json exists" ; fi
mode=$(ls -l "$srv" 2>/dev/null | cut -c1-10)
[ "$mode" = "-rw-------" ] && pass "server.json is 0600" || bad "server.json is 0600" "$mode"
logmode=$(ls -l "$tmp/rt/openx.log" 2>/dev/null | cut -c1-10)
[ "$logmode" = "-rw-------" ] && pass "log is 0600" || bad "log is 0600" "$logmode"
daemon_pid=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$srv")
[ -n "$daemon_pid" ] && pass "server.json records the pid" || bad "server.json records the pid"

# --- the daemon outlives the caller ---------------------------------------
pgid=$(ps -o pgid= -p "$daemon_pid" 2>/dev/null | tr -d ' ')
if [ -z "$pgid" ]; then
  # ps is refused in some sandboxes; fall back to the observable requirement.
  [ "$(code -H 'Sec-Fetch-Dest: document' "$url" 2>/dev/null || true)" = "302" ] && pass "daemon outlives its caller" || bad "daemon outlives its caller"
elif [ "$pgid" = "$daemon_pid" ]; then
  pass "daemon is its own session leader"
else
  bad "daemon is its own session leader" "pgid=$pgid pid=$daemon_pid"
fi

# --- auth -----------------------------------------------------------------
body="$tmp/forbidden.body"
got=$(req -o "$body" -w '%{http_code}' "$origin${path#"$origin"}")
[ "$got" = "403" ] && pass "no token is 403" || bad "no token is 403" "got $got"
expected='openx: token missing or expired — re-run the command that printed this URL'
[ "$(cat "$body")" = "$expected" ] && pass "the 403 body is the fixed line" || bad "the 403 body is the fixed line" "$(cat "$body")"

redirect=$(req -o /dev/null -w '%{http_code} %{redirect_url}' -H 'Sec-Fetch-Dest: document' "$url")
case $redirect in
  302\ http://127.0.0.1:"$port"/*token=*) bad "first navigation redirects to the token-free path" "$redirect" ;;
  302\ *) pass "first navigation redirects to the token-free path" ;;
  *) bad "first navigation redirects to the token-free path" "$redirect" ;;
esac

jar="$tmp/jar"
final=$(req -L -c "$jar" -b "$jar" -o "$tmp/page.out" -w '%{http_code} %{url_effective}' -H 'Sec-Fetch-Dest: document' "$url")
case $final in
  200\ http://127.0.0.1:"$port"/*) pass "following one redirect yields the body" ;;
  *) bad "following one redirect yields the body" "$final" ;;
esac
[ "$(cat "$tmp/page.out")" = "hello
world" ] && pass "text serves its raw bytes" || bad "text serves its raw bytes" "$(cat "$tmp/page.out")"

if grep -q "$token" "$tmp/rt/openx.log" 2>/dev/null; then
  bad "log has no token after tokenised requests"
else
  pass "log has no token after tokenised requests"
fi

tokenless=${path}
got=$(code -b "$jar" "$tokenless")
[ "$got" = "200" ] && pass "the cookie authorises the token-free URL" || bad "the cookie authorises the token-free URL" "got $got"

# --- types ----------------------------------------------------------------
got=$(req -o /dev/null -w '%{http_code} %{content_type}' -b "$jar" -H 'Sec-Fetch-Dest: document' "$tokenless")
case $got in
  "200 text/plain"*) pass "plain text is text/plain" ;;
  *) bad "plain text is text/plain" "$got" ;;
esac
disp=$(req -o /dev/null -D - -b "$jar" -H 'Sec-Fetch-Dest: document' "$tokenless" | tr -d '\r' | sed -n 's/^[Cc]ontent-[Dd]isposition: //p')
case $disp in
  inline*) pass "plain text is inline" ;;
  *) bad "plain text is inline" "$disp" ;;
esac

bin_url=$(OPENX_RUNTIME_DIR="$tmp/rt" "$bun_bin" "$repo/src/main.ts" --no-open --port "$port" data.bin 2>/dev/null | head -n 1)
bin_path=${bin_url%%\?*}
got=$(req -o /dev/null -w '%{http_code} %{content_type}' -b "$jar" -H 'Sec-Fetch-Dest: document' "$bin_path")
case $got in
  "200 application/octet-stream"*) pass "unknown binary is octet-stream" ;;
  *) bad "unknown binary is octet-stream" "$got" ;;
esac
disp=$(req -o /dev/null -D - -b "$jar" -H 'Sec-Fetch-Dest: document' "$bin_path" | tr -d '\r' | sed -n 's/^[Cc]ontent-[Dd]isposition: //p')
case $disp in
  attachment*) pass "unknown binary downloads" ;;
  *) bad "unknown binary downloads" "$disp" ;;
esac

html_url=$(OPENX_RUNTIME_DIR="$tmp/rt" "$bun_bin" "$repo/src/main.ts" --no-open --port "$port" page.html 2>/dev/null | head -n 1)
html_path=${html_url%%\?*}
got=$(req -o "$tmp/html.out" -w '%{http_code} %{content_type}' -b "$jar" -H 'Sec-Fetch-Dest: document' "$html_path")
case $got in
  "200 text/html"*) pass "html keeps its own type" ;;
  *) bad "html keeps its own type" "$got" ;;
esac
grep -q '<h1>inline html</h1>' "$tmp/html.out" && pass "html is served as written" || bad "html is served as written"

# --- markdown rendering ---------------------------------------------------
md_url=$(OPENX_RUNTIME_DIR="$tmp/rt" "$bun_bin" "$repo/src/main.ts" --no-open --port "$port" readme.md 2>/dev/null | head -n 1)
md_path=$(printf '%s' "$md_url" | cut -d'?' -f1)
got=$(req -D "$tmp/md.headers" -o "$tmp/md.out" -w '%{http_code} %{content_type}' -b "$jar" -H 'Sec-Fetch-Dest: document' "$md_path")
case $got in
  "200 text/html"*) pass "markdown is rendered as html" ;;
  *) bad "markdown is rendered as html" "$got" ;;
esac
grep -q '<h1>Heading One</h1>' "$tmp/md.out" && pass "markdown heading is rendered" || bad "markdown heading is rendered"
grep -q '<title>Heading One</title>' "$tmp/md.out" && pass "the title comes from the first heading" || bad "the title comes from the first heading"
grep -q '<ul>' "$tmp/md.out" && grep -q '<li>alpha</li>' "$tmp/md.out" && pass "lists keep their structure" || bad "lists keep their structure"
grep -q '<table>' "$tmp/md.out" && grep -q '<th>a</th>' "$tmp/md.out" && pass "tables keep their structure" || bad "tables keep their structure"
grep -q 'class="language-js"' "$tmp/md.out" && pass "fenced code carries a language class" || bad "fenced code carries a language class"
grep -q '&lt;script&gt;alert(1)&lt;/script&gt;' "$tmp/md.out" && pass "raw html is escaped" || bad "raw html is escaped"
grep -q '<script>alert(1)</script>' "$tmp/md.out" && bad "raw html does not execute" || pass "raw html does not execute"
grep -q 'href="#"' "$tmp/md.out" && pass "a javascript: link is neutralised" || bad "a javascript: link is neutralised"
grep -q 'href="https://example.com/x"' "$tmp/md.out" && pass "an ordinary link passes" || bad "an ordinary link passes"
grep -q 'src="https\?://' "$tmp/md.out" && bad "no external script is referenced" || pass "no external script is referenced"
grep -q 'src="//' "$tmp/md.out" && bad "no protocol-relative script is referenced" || pass "no protocol-relative script is referenced"
grep -qi '<link' "$tmp/md.out" && bad "no external stylesheet is referenced" || pass "no external stylesheet is referenced"
csp=$(tr -d '\r' <"$tmp/md.headers" | sed -n 's/^[Cc]ontent-[Ss]ecurity-[Pp]olicy: //p')
script_nonce=$(sed -n 's/.*<script nonce="\([^"]*\)".*/\1/p' "$tmp/md.out" | head -n 1)
case $csp in
  *"default-src 'none'"*) pass "the page carries a locking csp" ;;
  *) bad "the page carries a locking csp" "$csp" ;;
esac
case $csp in
  *"nonce-$script_nonce"*) pass "the csp nonce matches the inline script" ;;
  *) bad "the csp nonce matches the inline script" "nonce=$script_nonce csp=$csp" ;;
esac
case $csp in
  *"connect-src 'self'"*) pass "the page may open its own change stream" ;;
  *) bad "the page may open its own change stream" "$csp" ;;
esac
head_len=$(req -I -o /dev/null -w '%{http_code} %{content_type}' -b "$jar" -H 'Sec-Fetch-Dest: document' "$md_path")
case $head_len in
  "200 text/html"*) pass "head on markdown answers the page headers" ;;
  *) bad "head on markdown answers the page headers" "$head_len" ;;
esac
head_headers=$(req -I -D - -o /dev/null -b "$jar" -H 'Sec-Fetch-Dest: document' "$md_path" | tr -d '\r')
if printf '%s' "$head_headers" | grep -qi '^content-length: '; then
  pass "head on markdown reports its length"
else
  bad "head on markdown reports its length"
fi
upper_url=$(OPENX_RUNTIME_DIR="$tmp/rt" "$bun_bin" "$repo/src/main.ts" --no-open --port "$port" UPPER.MD 2>/dev/null | head -n 1)
upper_path=$(printf '%s' "$upper_url" | cut -d'?' -f1)
got=$(req -o "$tmp/upper.out" -w '%{http_code} %{content_type}' -b "$jar" -H 'Sec-Fetch-Dest: document' "$upper_path")
case $got in
  "200 text/html"*) grep -q '<h1>Upper Case</h1>' "$tmp/upper.out" && pass "the extension match ignores case" || bad "the extension match ignores case" "body" ;;
  *) bad "the extension match ignores case" "$got" ;;
esac
headers=$(req -o /dev/null -D - -b "$jar" -H 'Sec-Fetch-Dest: document' "$tokenless" | tr -d '\r')
case $headers in
  *"Referrer-Policy: no-referrer"*) pass "Referrer-Policy on a file" ;;
  *) bad "Referrer-Policy on a file" ;;
esac
case $headers in
  *"X-Content-Type-Options: nosniff"*) pass "nosniff on a file" ;;
  *) bad "nosniff on a file" ;;
esac

# --- embedded assets ------------------------------------------------------
asset_build=$(sed -n 's|.*<script src="/__assets/\([0-9a-f]\{16\}\)/pele.js" defer></script>.*|\1|p' "$tmp/md.out" | head -n 1)
[ -n "$asset_build" ] && pass "the page names a 16-hex build hash" || bad "the page names a 16-hex build hash"
grep -q "<script src=\"/__assets/$asset_build/prism.js\" defer></script>" "$tmp/md.out" \
  && pass "the page loads Prism from its own origin" || bad "the page loads Prism from its own origin"

asset_url="$origin/__assets/$asset_build/prism.js"
asset_headers=$(req -D - -o "$tmp/prism.js" -b "$jar" "$asset_url" | tr -d '\r')
case $asset_headers in
  *"HTTP/1.1 200"*|*"HTTP/1.0 200"*) pass "an asset is 200 with a cookie" ;;
  *) bad "an asset is 200 with a cookie" "$(printf '%s' "$asset_headers" | head -n 1)" ;;
esac
case $asset_headers in
  *"Cache-Control: public, max-age=31536000, immutable"*) pass "an asset is immutable-cached" ;;
  *) bad "an asset is immutable-cached" "$(printf '%s' "$asset_headers" | sed -n 's/^[Cc]ache-[Cc]ontrol: //p')" ;;
esac
case $asset_headers in
  *"Content-Type: text/javascript"*) pass "an asset is typed as javascript" ;;
  *) bad "an asset is typed as javascript" "$(printf '%s' "$asset_headers" | sed -n 's/^[Cc]ontent-[Tt]ype: //p')" ;;
esac
case $asset_headers in
  *"X-Content-Type-Options: nosniff"*) pass "an asset is still nosniff" ;;
  *) bad "an asset is still nosniff" ;;
esac
case $asset_headers in
  *"Referrer-Policy: no-referrer"*) pass "an asset is still referrer-free" ;;
  *) bad "an asset is still referrer-free" ;;
esac
want_bytes=$(wc -c <"$repo/assets/prism.js" | tr -d ' ')
got_bytes=$(wc -c <"$tmp/prism.js" | tr -d ' ')
[ "$want_bytes" = "$got_bytes" ] && pass "Prism is served byte for byte" \
  || bad "Prism is served byte for byte" "want $want_bytes got $got_bytes"

req -o "$tmp/pele.js" -b "$jar" "$origin/__assets/$asset_build/pele.js"
cmp -s "$tmp/pele.js" "$repo/assets/pele.js" && pass "the mermaid renderer is served byte for byte" \
  || bad "the mermaid renderer is served byte for byte"

asset_head=$(req -I -D - -o /dev/null -b "$jar" "$origin/__assets/$asset_build/pele.js" | tr -d '\r')
pele_bytes=$(wc -c <"$repo/assets/pele.js" | tr -d ' ')
asset_length=$(printf '%s' "$asset_head" | tr 'A-Z' 'a-z' | sed -n 's/^content-length: //p')
[ "$asset_length" = "$pele_bytes" ] && pass "HEAD on an asset reports its length" \
  || bad "HEAD on an asset reports its length" "got $asset_length want $pele_bytes"

[ "$(code -b "$jar" "$origin/__assets/$asset_build/nope.js")" = "404" ] \
  && pass "an unknown asset name is 404" || bad "an unknown asset name is 404"
[ "$(code -b "$jar" "$origin/__assets/0000000000000000/prism.js")" = "404" ] \
  && pass "a stale build hash is 404" || bad "a stale build hash is 404"
[ "$(code "$origin/__assets/$asset_build/prism.js")" = "403" ] \
  && pass "an asset without a token is 403" || bad "an asset without a token is 403"
[ "$(code -X POST -b "$jar" "$origin/__assets/$asset_build/prism.js")" = "405" ] \
  && pass "POST on an asset is 405" || bad "POST on an asset is 405"

# Two diagrams in one document: pele's render() does not prefix ids itself, so
# the page hands each fence a different prefix and shows why a broken one failed.
printf '# Two diagrams\n\n```mermaid\ngraph TD; A-->B;\n```\n\n```mermaid\ngraph LR; C-->D;\n```\n' >"$tmp/work/diagram.md"
diagram_url=$(OPENX_RUNTIME_DIR="$tmp/rt" "$bun_bin" "$repo/src/main.ts" --no-open --port "$port" diagram.md 2>/dev/null | head -n 1)
diagram_path=$(printf '%s' "$diagram_url" | cut -d'?' -f1)
req -o "$tmp/diagram.out" -b "$jar" -H 'Sec-Fetch-Dest: document' "$diagram_path"
[ "$(grep -c 'language-mermaid' "$tmp/diagram.out")" -ge 2 ] \
  && pass "both mermaid fences reach the page" || bad "both mermaid fences reach the page"
grep -q 'idPrefix: "md" + index' "$tmp/diagram.out" \
  && pass "each diagram is rendered under its own id prefix" || bad "each diagram is rendered under its own id prefix"
grep -q 'Mermaid render failed' "$tmp/diagram.out" \
  && pass "a broken diagram has a failure notice" || bad "a broken diagram has a failure notice"

# --- directory index ------------------------------------------------------
mkdir -p "$tmp/work/tree/sub"
printf 'a\n' >"$tmp/work/tree/a.txt"
printf 'inner\n' >"$tmp/work/tree/sub/inner.txt"
printf 'hidden\n' >"$tmp/work/tree/.hidden"
real_tree=$(cd "$tmp/work/tree" && pwd -P)

dir_url=$(OPENX_RUNTIME_DIR="$tmp/rt" "$bun_bin" "$repo/src/main.ts" --no-open --port "$port" tree 2>/dev/null | head -n 1)
dir_path=${dir_url%%\?*}
rest=${dir_path##*/d/}
dir_id=${rest%/}
case $dir_path in
  "$origin"/d/*/) pass "a directory prints a slashed index URL" ;;
  *) bad "a directory prints a slashed index URL" "$dir_path" ;;
esac

got=$(req -o "$tmp/index.out" -w '%{http_code} %{content_type}' -b "$jar" -H 'Sec-Fetch-Dest: document' "$dir_path")
case $got in
  "200 text/html"*) pass "the root index is html" ;;
  *) bad "the root index is html" "$got" ;;
esac
grep -q "<h1 class=\"path\">$real_tree</h1>" "$tmp/index.out" && pass "the index title is the absolute path" || bad "the index title is the absolute path" "$(head -c 300 "$tmp/index.out")"
grep -q ">a.txt</a>" "$tmp/index.out" && pass "the index lists files" || bad "the index lists files"
grep -q "/d/$dir_id/sub/\">sub/</a>" "$tmp/index.out" && pass "directory children link with a trailing slash" || bad "directory children link with a trailing slash"
grep -q 'class=" hid"' "$tmp/index.out" && pass "hidden entries are dimmed" || bad "hidden entries are dimmed"
grep -q '/__assets/' "$tmp/index.out" && bad "the directory index ships no renderer" || pass "the directory index ships no renderer"
if grep -q '>..</a>' "$tmp/index.out"; then bad "the root index has no parent link"; else pass "the root index has no parent link"; fi

got=$(req -o "$tmp/sub.out" -w '%{http_code}' -b "$jar" -H 'Sec-Fetch-Dest: document' "${dir_path}sub/")
[ "$got" = "200" ] && pass "a subdirectory index is 200" || bad "a subdirectory index is 200" "got $got"
grep -q "/d/$dir_id/\">..</a>" "$tmp/sub.out" && pass "a subdirectory links back to its parent" || bad "a subdirectory links back to its parent"
grep -q ">inner.txt</a>" "$tmp/sub.out" && pass "the subdirectory lists its own children" || bad "the subdirectory lists its own children"

for target in "sub/" "sub/inner.txt" "a.txt"; do
  got=$(code -b "$jar" -H 'Sec-Fetch-Dest: document' "${dir_path}$target")
  [ "$got" = "200" ] && pass "clicking $target is 200" || bad "clicking $target is 200" "got $got"
done

got=$(req -o /dev/null -w '%{http_code} %{redirect_url}' -b "$jar" -H 'Sec-Fetch-Dest: document' "${dir_path}sub")
case $got in
  "302 "*"/sub/") pass "an un-slashed directory redirects to the slashed form" ;;
  *) bad "an un-slashed directory redirects to the slashed form" "$got" ;;
esac
got=$(req -o /dev/null -w '%{http_code}' -I -b "$jar" -H 'Sec-Fetch-Dest: document' "${dir_path}sub")
[ "$got" = "200" ] && pass "HEAD on an un-slashed directory answers 200" || bad "HEAD on an un-slashed directory answers 200" "got $got"

file_id=${path#*/f/}
file_id=${file_id%%/*}
got=$(code -b "$jar" -H 'Sec-Fetch-Dest: document' "$origin/f/$file_id/tree/")
[ "$got" = "404" ] && pass "a directory under a file entry is 404" || bad "a directory under a file entry is 404" "got $got"
got=$(code -b "$jar" -H 'Sec-Fetch-Dest: document' "$origin/f/$file_id/tree")
[ "$got" = "404" ] && pass "a directory under a file entry does not index" || bad "a directory under a file entry does not index" "got $got"

# --- entry registry -------------------------------------------------------
# A tree outside every earlier entry, so these registrations start cold.
mkdir -p "$tmp/work/reg/nested" "$tmp/work/solo/sub" "$tmp/work/cov/sub"
printf '# Deep\n' >"$tmp/work/reg/deep.md"
printf 'flat\n' >"$tmp/work/reg/flat.txt"
printf 'other\n' >"$tmp/work/reg/nested/other.txt"
printf 'solo\n' >"$tmp/work/solo/solo.txt"
printf 'deep\n' >"$tmp/work/solo/sub/deep.txt"
printf 'covered\n' >"$tmp/work/cov/c.txt"
printf 'covered deep\n' >"$tmp/work/cov/sub/d.md"
printf 'odd\n' >"$tmp/work/odd #1%.txt"
printf 'atomic\n' >"$tmp/work/atomic.txt"
reg_real=$(cd "$tmp/work/reg" && pwd -P)
work_real=$(cd "$tmp/work" && pwd -P)

cli_reg() {
  OPENX_RUNTIME_DIR="$tmp/rt" "$bun_bin" "$repo/src/main.ts" --no-open --port "$port" "$@"
}
cli_cmd() {
  OPENX_RUNTIME_DIR="$tmp/rt" "$bun_bin" "$repo/src/main.ts" "$@"
}
status_of() {
  OPENX_RUNTIME_DIR="$tmp/rt" "$bun_bin" "$repo/src/main.ts" status 2>/dev/null
}
id_of() {
  printf '%s' "$1" | sed -n 's#^.*/[fd]/\([0-9a-z]*\)/.*#\1#p'
}
url_path() {
  printf '%s' "$1" | sed 's/?.*//'
}

# one call, several paths: one URL per path, in argument order
out=$(cli_reg reg reg/deep.md reg/nested/other.txt 2>"$tmp/reg.err")
rc=$?
[ "$rc" -eq 0 ] && pass "a batch registration exits 0" || bad "a batch registration exits 0" "rc=$rc $(cat "$tmp/reg.err")"
count=$(printf '%s\n' "$out" | wc -l | tr -d ' ')
[ "$count" = "3" ] && pass "a batch prints one URL per path in argument order" || bad "a batch prints one URL per path in argument order" "got $count"
reg_url=$(printf '%s\n' "$out" | sed -n 1p)
deep_url=$(printf '%s\n' "$out" | sed -n 2p)
other_url=$(printf '%s\n' "$out" | sed -n 3p)
reg_id=$(id_of "$reg_url")
printf '%s' "$reg_id" | grep -Eq '^[0-9a-z]{8}$' && pass "an entry id is eight base-36 characters" || bad "an entry id is eight base-36 characters" "$reg_id"
printf '%s' "$reg_url" | grep -Eq "^.*/d/[0-9a-z]{8}/\?token=[0-9a-f]{32}$" && pass "a directory prints its slashed URL" || bad "a directory prints its slashed URL" "$reg_url"
printf '%s' "$deep_url" | grep -Fq "$origin/d/$reg_id/deep.md?token=" && pass "a path inside a directory entry reuses its id" || bad "a path inside a directory entry reuses its id" "$deep_url"
printf '%s' "$other_url" | grep -Fq "$origin/d/$reg_id/nested/other.txt?token=" && pass "a deeper path keeps every segment" || bad "a deeper path keeps every segment" "$other_url"
reused_count=$(grep -c '^reused: ' "$tmp/reg.err")
[ "$reused_count" = "2" ] && pass "each reused path is noted on stderr" || bad "each reused path is noted on stderr" "got $reused_count: $(cat "$tmp/reg.err")"
[ "$(grep -c "^reused: $reg_real/" "$tmp/reg.err")" = "2" ] && pass "the reused note names the absolute path" || bad "the reused note names the absolute path" "$(cat "$tmp/reg.err")"

# status: six tab-separated columns, percent-encoded paths, + lines under the entry
status=$(status_of)
entry_line=$(printf '%s\n' "$status" | awk -F '\t' -v want="$reg_id" '$1 == want')
[ -n "$entry_line" ] && pass "status lists the directory entry" || bad "status lists the directory entry"
[ "$(printf '%s' "$entry_line" | awk -F '\t' '{print NF}')" = "6" ] && pass "an entry line has six tab-separated columns" || bad "an entry line has six tab-separated columns" "$entry_line"
[ "$(printf '%s' "$entry_line" | awk -F '\t' '{print $2}')" = "$reg_real" ] && pass "status records the entry path" || bad "status records the entry path" "$entry_line"
[ "$(printf '%s' "$entry_line" | awk -F '\t' '{print $3}')" = "$reg_real" ] && pass "status records the served root" || bad "status records the served root" "$entry_line"
case $(printf '%s' "$entry_line" | awk -F '\t' '{print $4}') in
  watching|polling|off) pass "the watcher column is a contract value" ;;
  *) bad "the watcher column is a contract value" "$entry_line" ;;
esac
[ "$(printf '%s' "$entry_line" | awk -F '\t' '{print $5}')" = "0" ] && pass "a live entry is not missing" || bad "a live entry is not missing" "$entry_line"
printf '%s' "$entry_line" | awk -F '\t' '{print $6}' | grep -Eq '^[0-9]{4}-[0-9]{2}-[0-9]{2}T.*Z$' && pass "the timestamp is RFC 3339 UTC" || bad "the timestamp is RFC 3339 UTC" "$entry_line"
printf '%s\n' "$status" | grep -Fq "origin $origin" && pass "the status header names the advertised origin" || bad "the status header names the advertised origin"
printf '%s\n' "$status" | grep -Eq 'remaining (-|[0-9]+s)' && pass "the status header reports the remaining budget" || bad "the status header reports the remaining budget"
plus_for=$(printf '%s\n' "$status" | awk -F '\t' -v want="$reg_id" '
  $1 == want { on = 1; next }
  on && $1 == "+" { print $2; next }
  { on = 0 }')
printf '%s\n' "$plus_for" | grep -Fxq "$reg_real/deep.md" && pass "a reused path has a + line under its entry" || bad "a reused path has a + line under its entry" "$plus_for"
printf '%s\n' "$plus_for" | grep -Fxq "$reg_real/nested/other.txt" && pass "every reused path has its own + line" || bad "every reused path has its own + line" "$plus_for"

# a vanished path sets only the missing flag
printf 'vanish\n' >"$tmp/work/vanish.txt"
vanish_url=$(cli_reg vanish.txt)
vanish_id=$(id_of "$vanish_url")
rm -f "$tmp/work/vanish.txt"
vanish_line=$(printf '%s\n' "$(status_of)" | awk -F '\t' -v want="$vanish_id" '$1 == want')
[ "$(printf '%s' "$vanish_line" | awk -F '\t' '{print $5}')" = "1" ] && pass "a vanished path sets the missing flag" || bad "a vanished path sets the missing flag" "$vanish_line"
[ "$(printf '%s' "$vanish_line" | awk -F '\t' '{print $4}')" != "-" ] && pass "a missing path keeps a watcher state" || bad "a missing path keeps a watcher state" "$vanish_line"

# the same path again: same URL, no new entry, no new + line
before_count=$(printf '%s\n' "$(status_of)" | awk -F '\t' 'NF == 6' | wc -l | tr -d ' ')
same=$(cli_reg reg 2>"$tmp/reg2.err")
[ "$same" = "$reg_url" ] && pass "registering the same path returns the same URL" || bad "registering the same path returns the same URL" "$same"
[ ! -s "$tmp/reg2.err" ] && pass "a repeated path is not reported as reused" || bad "a repeated path is not reported as reused" "$(cat "$tmp/reg2.err")"
status2=$(status_of)
after_count=$(printf '%s\n' "$status2" | awk -F '\t' 'NF == 6' | wc -l | tr -d ' ')
[ "$after_count" = "$before_count" ] && pass "a repeated path adds no entry" || bad "a repeated path adds no entry" "before=$before_count after=$after_count"

# a deep path under a directory entry renders by its own type
got=$(req -o "$tmp/regdeep.out" -w '%{http_code} %{content_type}' -b "$jar" -H 'Sec-Fetch-Dest: document' "$(url_path "$deep_url")")
case $got in
  "200 text/html"*) pass "a reused markdown path is rendered, not indexed" ;;
  *) bad "a reused markdown path is rendered, not indexed" "$got" ;;
esac
grep -q '<h1>Deep</h1>' "$tmp/regdeep.out" && pass "the reused markdown body is the document" || bad "the reused markdown body is the document"
got=$(req -o "$tmp/regother.out" -w '%{http_code} %{content_type}' -b "$jar" -H 'Sec-Fetch-Dest: document' "$(url_path "$other_url")")
case $got in
  "200 text/plain"*) pass "a reused text path keeps its type" ;;
  *) bad "a reused text path keeps its type" "$got" ;;
esac

# a filename with a space, a # and a % survives the status line
odd_url=$(cli_reg "odd #1%.txt")
odd_id=$(id_of "$odd_url")
odd_line=$(printf '%s\n' "$(status_of)" | awk -F '\t' -v want="$odd_id" '$1 == want')
[ "$(printf '%s' "$odd_line" | awk -F '\t' '{print $2}')" = "$work_real/odd%20%231%25.txt" ] && pass "status percent-encodes a special filename" || bad "status percent-encodes a special filename" "$odd_line"
[ "$(printf '%s' "$odd_line" | awk -F '\t' '{print NF}')" = "6" ] && pass "a special filename keeps six columns" || bad "a special filename keeps six columns" "$odd_line"
got=$(code -b "$jar" -H 'Sec-Fetch-Dest: document' "$(url_path "$odd_url")")
[ "$got" = "200" ] && pass "the special filename is served" || bad "the special filename is served" "got $got"

# file entries absorb nothing; a directory inside one gets its own entry
solo_file_url=$(cli_reg solo/solo.txt)
solo_file_id=$(id_of "$solo_file_url")
deep_file_url=$(cli_reg solo/sub/deep.txt)
deep_file_id=$(id_of "$deep_file_url")
[ "$deep_file_id" != "$solo_file_id" ] && pass "a second file beside a file entry gets its own entry" || bad "a second file beside a file entry gets its own entry"
solo_sub_url=$(cli_reg solo/sub)
solo_sub_id=$(id_of "$solo_sub_url")
case $solo_sub_url in
  "$origin"/d/*) pass "a directory inside a file entry's tree gets its own entry" ;;
  *) bad "a directory inside a file entry's tree gets its own entry" "$solo_sub_url" ;;
esac
got=$(code -b "$jar" -H 'Sec-Fetch-Dest: document' "$(url_path "$solo_sub_url")")
[ "$got" = "200" ] && pass "the directory inside a file entry serves its index" || bad "the directory inside a file entry serves its index" "got $got"
solo_root_url=$(cli_reg solo)
solo_root_id=$(id_of "$solo_root_url")
[ "$solo_root_id" != "$solo_sub_id" ] && [ "$solo_root_id" != "$solo_file_id" ] && pass "registering a parent directory creates its own entry" || bad "registering a parent directory creates its own entry" "$solo_root_url"
got=$(code -b "$jar" -H 'Sec-Fetch-Dest: document' "$origin/d/$solo_root_id/sub/deep.txt")
[ "$got" = "200" ] && pass "the parent directory serves the file as well" || bad "the parent directory serves the file as well" "got $got"
got=$(code -b "$jar" -H 'Sec-Fetch-Dest: document' "$(url_path "$deep_file_url")")
[ "$got" = "200" ] && pass "registering the parent absorbs nothing" || bad "registering the parent absorbs nothing" "got $got"

# close: the id goes away, a file another entry also covers stays 200
cov_file_url=$(cli_reg cov/c.txt)
cov_file_id=$(id_of "$cov_file_url")
cov_dir_url=$(cli_reg cov)
cov_dir_id=$(id_of "$cov_dir_url")
[ "$cov_file_id" != "$cov_dir_id" ] && pass "a directory over an existing file entry is its own entry" || bad "a directory over an existing file entry is its own entry"
[ "$(code -b "$jar" -H 'Sec-Fetch-Dest: document' "$origin/f/$cov_file_id/c.txt")" = "200" ] && pass "the file entry serves the file" || bad "the file entry serves the file"
[ "$(code -b "$jar" -H 'Sec-Fetch-Dest: document' "$origin/d/$cov_dir_id/c.txt")" = "200" ] && pass "the directory entry serves the same file" || bad "the directory entry serves the same file"
close_out=$(cli_cmd close "$cov_file_id" 2>"$tmp/close.err")
rc=$?
[ "$rc" -eq 0 ] && pass "close exits 0" || bad "close exits 0" "rc=$rc $(cat "$tmp/close.err")"
printf '%s' "$close_out" | grep -Fq "closed $cov_file_id" && pass "close names the closed entry" || bad "close names the closed entry" "$close_out"
grep -q 'still served by' "$tmp/close.err" && pass "close says a covered path is still served" || bad "close says a covered path is still served" "$(cat "$tmp/close.err")"
[ "$(code -b "$jar" -H 'Sec-Fetch-Dest: document' "$origin/f/$cov_file_id/c.txt")" = "404" ] && pass "the closed id is 404" || bad "the closed id is 404"
[ "$(code -b "$jar" -H 'Sec-Fetch-Dest: document' "$origin/d/$cov_dir_id/c.txt")" = "200" ] && pass "the other entry still serves the file" || bad "the other entry still serves the file"

# close: an unknown id is an error, a mixed batch closes the known ones
cli_cmd close 00000000 >/dev/null 2>"$tmp/close2.err"
rc=$?
[ "$rc" -eq 1 ] && pass "close with an unknown id exits 1" || bad "close with an unknown id exits 1" "rc=$rc"
cli_cmd close "$cov_dir_id" 00000000 >/dev/null 2>"$tmp/close3.err"
rc=$?
[ "$rc" -eq 1 ] && pass "a mixed close exits 1" || bad "a mixed close exits 1" "rc=$rc"
[ "$(code -b "$jar" -H 'Sec-Fetch-Dest: document' "$origin/d/$cov_dir_id/c.txt")" = "404" ] && pass "a mixed close still closes the known id" || bad "a mixed close still closes the known id"

# closing a directory revokes the reused paths registered under it
[ "$(code -b "$jar" -H 'Sec-Fetch-Dest: document' "$(url_path "$other_url")")" = "200" ] && pass "a reused path is served before close" || bad "a reused path is served before close"
cli_cmd close "$reg_id" >/dev/null 2>&1
[ "$(code -b "$jar" -H 'Sec-Fetch-Dest: document' "$(url_path "$other_url")")" = "404" ] && pass "closing a directory revokes its reused paths" || bad "closing a directory revokes its reused paths"
[ "$(code -b "$jar" -H 'Sec-Fetch-Dest: document' "$(url_path "$reg_url")")" = "404" ] && pass "closing a directory revokes its root" || bad "closing a directory revokes its root"

# a batch with one bad path publishes nothing
before_count=$(printf '%s\n' "$(status_of)" | awk -F '\t' 'NF == 6' | wc -l | tr -d ' ')
out=$(cli_reg atomic.txt definitely-missing 2>"$tmp/atomic.err")
rc=$?
[ "$rc" -eq 1 ] && pass "a batch with a missing path exits 1" || bad "a batch with a missing path exits 1" "rc=$rc"
[ -z "$out" ] && pass "a failed batch prints no URL" || bad "a failed batch prints no URL" "$out"
after_count=$(printf '%s\n' "$(status_of)" | awk -F '\t' 'NF == 6' | wc -l | tr -d ' ')
[ "$after_count" = "$before_count" ] && pass "a failed batch publishes nothing" || bad "a failed batch publishes nothing" "before=$before_count after=$after_count"

# --- request safety -------------------------------------------------------
# A path that leaves the served root, names an unregistered entry or carries a
# NUL byte is a plain 404; --path-as-is stops curl from normalising it first.
# hget pulls one header value out of a header-only response.
hget() { tr -d '\r' | grep -i "^$1:" | head -n 1 | cut -d' ' -f2-; }

printf 'secret\n' >"$tmp/work/secret.txt"
ln -s "$tmp/work/secret.txt" "$tmp/work/tree/escape.txt"
ln -s "$tmp/work/tree/a.txt" "$tmp/work/tree/alias.txt"

for raw in \
  "/f/$file_id/../notes.txt" \
  "/f/$file_id/%2e%2e%2fnotes.txt" \
  "/f/$file_id/%2E%2E%2Fnotes.txt" \
  "/f/$file_id/..%2f..%2fetc%2fpasswd" \
  "/d/$dir_id/%2e%2e%2f%2e%2e%2fsecret.txt" \
  "/d/$dir_id/%00x" \
  "/f/$file_id/%c0%ae%c0%ae/notes.txt" \
  "/f/$file_id/a.txt%2f" \
  "/d/$file_id/" \
  "/f/00000000/notes.txt" \
  "/d/00000000/"; do
  got=$(req --path-as-is -b "$jar" -o /dev/null -w '%{http_code}' "$origin$raw")
  [ "$got" = "404" ] && pass "404 for $raw" || bad "404 for $raw" "got $got"
done

got=$(req -b "$jar" -H 'Sec-Fetch-Dest: document' -o /dev/null -w '%{http_code}' "$dir_path"escape.txt)
[ "$got" = "404" ] && pass 'a symlink that leaves the tree is 404' || bad 'a symlink that leaves the tree is 404' "got $got"
got=$(req -b "$jar" -H 'Sec-Fetch-Dest: document' -o /dev/null -w '%{http_code}' "$dir_path"alias.txt)
[ "$got" = "200" ] && pass 'a symlink that stays inside still serves' || bad 'a symlink that stays inside still serves' "got $got"

if command -v mkfifo >/dev/null 2>&1; then
  mkfifo "$tmp/work/pipe"
  OPENX_RUNTIME_DIR="$tmp/rt" "$bun_bin" "$repo/src/main.ts" --no-open --port "$port" pipe >"$tmp/fifo.out" 2>"$tmp/fifo.err"
  rc=$?
  [ "$rc" -eq 1 ] && pass 'registering a FIFO exits 1' || bad 'registering a FIFO exits 1' "rc=$rc"
  grep -q 'not a regular file or directory' "$tmp/fifo.err" && pass 'the FIFO error names the rule' || bad 'the FIFO error names the rule' "$(cat "$tmp/fifo.err")"
  [ -s "$tmp/fifo.out" ] && bad 'a rejected FIFO prints no URL' || pass 'a rejected FIFO prints no URL'

  mkfifo "$tmp/work/tree/pipe.fifo"
  mkfifo "$tmp/work/tree/pipe.md"
  for name in pipe.fifo pipe.md; do
    got=$(req -b "$jar" -H 'Sec-Fetch-Dest: document' --max-time 5 -o /dev/null -w '%{http_code}' "$dir_path$name")
    [ "$got" = "404" ] && pass "a $name in a served directory is 404" || bad "a $name in a served directory is 404" "got $got"
  done
  got=$(req -o /dev/null -w '%{http_code}' "$origin/__openx")
  [ "$got" = "200" ] && pass 'the daemon still answers after a FIFO request' || bad 'the daemon still answers after a FIFO request' "got $got"

  # A symlink is resolved before the type check, so it cannot smuggle a special file in.
  ln -s pipe "$tmp/work/linkpipe"
  ln -s /dev/null "$tmp/work/linknull"
  for link in linkpipe linknull; do
    OPENX_RUNTIME_DIR="$tmp/rt" "$bun_bin" "$repo/src/main.ts" --no-open --port "$port" "$link" >/dev/null 2>"$tmp/link.err"
    rc=$?
    [ "$rc" -eq 1 ] && pass "registering $link exits 1" || bad "registering $link exits 1" "rc=$rc"
  done
else
  bad 'mkfifo is unavailable, FIFO cases were skipped'
fi

OPENX_RUNTIME_DIR="$tmp/rt" "$bun_bin" "$repo/src/main.ts" --no-open --port "$port" /dev/null >/dev/null 2>"$tmp/dev.err"
rc=$?
[ "$rc" -eq 1 ] && pass 'registering a device exits 1' || bad 'registering a device exits 1' "rc=$rc"
grep -q 'not a regular file or directory' "$tmp/dev.err" && pass 'the device error names the rule' || bad 'the device error names the rule' "$(cat "$tmp/dev.err")"

SOCKSOCK="$tmp/work/sock" "$bun_bin" -e 'const s = Bun.listen({ unix: process.env.SOCKSOCK, socket: { data() {} } }); setTimeout(() => {}, 30000);' >/dev/null 2>&1 &
sock_pid=$!
i=0
while [ ! -S "$tmp/work/sock" ] && [ "$i" -lt 40 ]; do sleep 0.05; i=$((i + 1)); done
OPENX_RUNTIME_DIR="$tmp/rt" "$bun_bin" "$repo/src/main.ts" --no-open --port "$port" sock >/dev/null 2>"$tmp/sock.err"
rc=$?
[ "$rc" -eq 1 ] && pass 'registering a socket exits 1' || bad 'registering a socket exits 1' "rc=$rc"
kill "$sock_pid" 2>/dev/null
wait "$sock_pid" 2>/dev/null

# --- HEAD parity ----------------------------------------------------------
get_len=$(req -b "$jar" -o /dev/null -w '%{size_download}' "$tokenless")
head_code=$(req -I -b "$jar" -o /dev/null -w '%{http_code}' "$tokenless")
[ "$head_code" = "200" ] && pass 'HEAD on a file is 200' || bad 'HEAD on a file is 200' "got $head_code"
head_file="$tmp/head.headers"
req -I -b "$jar" -o /dev/null -D "$head_file" "$tokenless"
head_len=$(hget content-length <"$head_file")
[ "$head_len" = "$get_len" ] && pass 'HEAD reports the GET length' || bad 'HEAD reports the GET length' "head=$head_len get=$get_len"
grep -qi '^location:' "$head_file" && bad 'HEAD does not redirect' "$(cat "$head_file")" || pass 'HEAD does not redirect'
grep -qi '^set-cookie:' "$head_file" && bad 'HEAD sets no cookie' "$(cat "$head_file")" || pass 'HEAD sets no cookie'

req -I -b "$jar" -o /dev/null -D "$head_file" "$origin/f/$file_id"
head_code=$(head -n 1 "$head_file" | tr -d '\r')
case $head_code in
  "HTTP/1.1 200"*) pass 'HEAD /f/<id> answers the file' ;;
  *) bad 'HEAD /f/<id> answers the file' "$head_code" ;;
esac
hget content-type <"$head_file" | grep -q '^text/plain' && pass 'HEAD /f/<id> carries the file type' || bad 'HEAD /f/<id> carries the file type' "$(hget content-type <"$head_file")"
head_len=$(hget content-length <"$head_file")
[ "$head_len" = "$get_len" ] && pass 'HEAD /f/<id> carries the file length' || bad 'HEAD /f/<id> carries the file length' "got $head_len"

req -I -o /dev/null -D "$head_file" "$origin/f/$file_id?token=$token"
grep -qi '^location:' "$head_file" && bad 'HEAD with a token does not redirect' "$(cat "$head_file")" || pass 'HEAD with a token does not redirect'
grep -qi '^set-cookie:' "$head_file" && bad 'HEAD with a token sets no cookie' "$(cat "$head_file")" || pass 'HEAD with a token sets no cookie'
hget content-type <"$head_file" | grep -q '^text/plain' && pass 'HEAD with a token still answers the file' || bad 'HEAD with a token still answers the file' "$(hget content-type <"$head_file")"

req -I -b "$jar" -o /dev/null -D "$head_file" "$origin/d/$dir_id"
head_code=$(head -n 1 "$head_file" | tr -d '\r')
case $head_code in
  "HTTP/1.1 200"*) pass 'HEAD /d/<id> answers the index' ;;
  *) bad 'HEAD /d/<id> answers the index' "$head_code" ;;
esac
grep -qi '^location:' "$head_file" && bad 'HEAD /d/<id> does not redirect' "$(cat "$head_file")" || pass 'HEAD /d/<id> does not redirect'
hget content-type <"$head_file" | grep -q '^text/html' && pass 'HEAD /d/<id> carries the index type' || bad 'HEAD /d/<id> carries the index type' "$(hget content-type <"$head_file")"
head_len=$(hget content-length <"$head_file")
index_len=$(req -b "$jar" -H 'Sec-Fetch-Dest: document' -o /dev/null -w '%{size_download}' "$origin/d/$dir_id/")
[ "$head_len" = "$index_len" ] && pass 'HEAD /d/<id> carries the index length' || bad 'HEAD /d/<id> carries the index length' "head=$head_len get=$index_len"

# --- ranges ---------------------------------------------------------------
printf '%%PDF-1.4\n%%fake body padding padding padding padding padding padding\n' >"$tmp/work/media.pdf"
head -c 65536 /dev/zero >"$tmp/work/clip.mp4"
pdf_url=$(OPENX_RUNTIME_DIR="$tmp/rt" "$bun_bin" "$repo/src/main.ts" --no-open --port "$port" media.pdf 2>/dev/null | head -n 1)
pdf_path=$(printf '%s' "$pdf_url" | cut -d'?' -f1)
mp4_url=$(OPENX_RUNTIME_DIR="$tmp/rt" "$bun_bin" "$repo/src/main.ts" --no-open --port "$port" clip.mp4 2>/dev/null | head -n 1)
mp4_path=$(printf '%s' "$mp4_url" | cut -d'?' -f1)

got=$(req -b "$jar" -H 'Range: bytes=0-3' -o "$tmp/range.body" -w '%{http_code}' "$tokenless")
[ "$got" = "206" ] && pass 'a range request on text is 206' || bad 'a range request on text is 206' "got $got"
[ "$(cat "$tmp/range.body")" = "hell" ] && pass 'a range request returns the slice' || bad 'a range request returns the slice' "$(cat "$tmp/range.body")"
range_headers=$(req -b "$jar" -H 'Range: bytes=0-3' -D - -o /dev/null "$tokenless" | tr -d '\r')
case $range_headers in
  *"content-range: bytes 0-3/12"*) pass 'a range response names the range' ;;
  *) bad 'a range response names the range' "$range_headers" ;;
esac

got=$(req -b "$jar" -H 'Range: bytes=0-4' -o /dev/null -w '%{http_code} %{content_type}' "$pdf_path")
case $got in
  "206 application/pdf"*) pass 'a pdf range is 206 and keeps its type' ;;
  *) bad 'a pdf range is 206 and keeps its type' "$got" ;;
esac

got=$(req -b "$jar" -H 'Range: bytes=100-199' -o /dev/null -w '%{http_code} %{size_download}' "$mp4_path")
[ "$got" = "206 100" ] && pass 'a video range is 206 with the slice length' || bad 'a video range is 206 with the slice length' "got $got"
range_headers=$(req -b "$jar" -H 'Range: bytes=100-199' -D - -o /dev/null "$mp4_path" | tr -d '\r')
case $range_headers in
  *"content-range: bytes 100-199/65536"*) pass 'a video range names the slice' ;;
  *) bad 'a video range names the slice' "$range_headers" ;;
esac
case $range_headers in
  *"accept-ranges: bytes"*) pass 'a video range advertises byte ranges' ;;
  *) bad 'a video range advertises byte ranges' "$range_headers" ;;
esac
got=$(req -b "$jar" -H 'Range: bytes=65500-' -o /dev/null -w '%{http_code} %{size_download}' "$mp4_path")
[ "$got" = "206 36" ] && pass 'an open-ended video range seeks to the end' || bad 'an open-ended video range seeks to the end' "got $got"

plain_headers=$(req -b "$jar" -H 'Sec-Fetch-Dest: document' -D - -o /dev/null "$mp4_path" | tr -d '\r')
printf '%s' "$plain_headers" | grep -qi '^accept-ranges: bytes' && pass 'a plain video GET advertises byte ranges' || bad 'a plain video GET advertises byte ranges' "$plain_headers"
head_headers=$(req -I -b "$jar" -H 'Sec-Fetch-Dest: document' "$mp4_path" | tr -d '\r')
printf '%s' "$head_headers" | grep -qi '^accept-ranges: bytes' && pass 'a video HEAD advertises byte ranges too' || bad 'a video HEAD advertises byte ranges too' "$head_headers"
page_headers=$(req -b "$jar" -H 'Sec-Fetch-Dest: document' -D - -o /dev/null "$origin/d/$dir_id/" | tr -d '\r')
printf '%s' "$page_headers" | grep -qi '^accept-ranges' && bad 'a generated page advertises no byte ranges' "$page_headers" || pass 'a generated page advertises no byte ranges'

# --- attachment and the filename* ----------------------------------------
printf '\000\001BIN' >"$tmp/work/数据 集.bin"
printf 'unknown\n' >"$tmp/work/thing.xyz"
for name in '数据 集.bin' thing.xyz; do
  u=$(OPENX_RUNTIME_DIR="$tmp/rt" "$bun_bin" "$repo/src/main.ts" --no-open --port "$port" "$name" 2>/dev/null | head -n 1)
  p=$(printf '%s' "$u" | cut -d'?' -f1)
  req -b "$jar" -H 'Sec-Fetch-Dest: document' -o /dev/null -D "$tmp/disp.headers" "$p"
  grep -qi '^content-disposition: attachment;' "$tmp/disp.headers" && pass "$name downloads" || bad "$name downloads" "$(hget content-disposition <"$tmp/disp.headers")"
done
req -b "$jar" -H 'Sec-Fetch-Dest: document' -o /dev/null -D "$tmp/disp.headers" "$(OPENX_RUNTIME_DIR="$tmp/rt" "$bun_bin" "$repo/src/main.ts" --no-open --port "$port" '数据 集.bin' 2>/dev/null | head -n 1 | cut -d'?' -f1)"
disp=$(hget content-disposition <"$tmp/disp.headers")
case $disp in
  *"filename*=UTF-8''%E6%95%B0%E6%8D%AE%20%E9%9B%86.bin"*) pass 'a non-ascii name is percent-encoded in filename*' ;;
  *) bad 'a non-ascii name is percent-encoded in filename*' "$disp" ;;
esac

# --- method before auth ---------------------------------------------------
for method in POST PUT DELETE; do
  got=$(req -X "$method" -o /dev/null -w '%{http_code}' "$tokenless")
  [ "$got" = "405" ] && pass "$method without a token is 405" || bad "$method without a token is 405" "got $got"
done
got=$(req -X POST -o "$tmp/post.body" -w '%{http_code}' "$tokenless?token=$token")
[ "$got" = "405" ] && pass 'POST with a token is still 405' || bad 'POST with a token is still 405' "got $got"
[ "$(cat "$tmp/post.body")" = "Method Not Allowed" ] && pass 'the 405 body is the method line' || bad 'the 405 body is the method line' "$(cat "$tmp/post.body")"
# --- browser handoff ------------------------------------------------------
cat >"$tmp/bin/open" <<'SH'
#!/bin/sh
printf '%s' "$1" >"$OPENX_TEST_OPENED"
SH
chmod 755 "$tmp/bin/open"
OPENX_TEST_OPENED="$tmp/opened" PATH="$tmp/bin:$PATH" OPENX_RUNTIME_DIR="$tmp/rt" \
  "$bun_bin" "$repo/src/main.ts" --port "$port" notes.txt >"$tmp/open.out" 2>"$tmp/open.err"
rc=$?
[ "$rc" -eq 0 ] && pass "handoff exits 0" || bad "handoff exits 0" "rc=$rc $(cat "$tmp/open.err")"
sleep 0.5
opened=$(cat "$tmp/opened" 2>/dev/null)
[ "$opened" = "$url" ] && pass "the opener receives the printed URL" || bad "the opener receives the printed URL" "got=$opened want=$url tmp=$tmp"

cat >"$tmp/bin/open" <<'SH'
#!/bin/sh
exit 1
SH
chmod 755 "$tmp/bin/open"
OPENX_RUNTIME_DIR="$tmp/rt" PATH="$tmp/bin:$PATH" \
  "$bun_bin" "$repo/src/main.ts" --port "$port" notes.txt >"$tmp/fail.out" 2>"$tmp/fail.err"
rc=$?
[ "$rc" -eq 0 ] && pass "a failing opener is not an error" || bad "a failing opener is not an error" "rc=$rc"
[ "$(cat "$tmp/fail.out")" = "$url" ] && pass "the URL is printed even when the opener fails" || bad "the URL is printed even when the opener fails" "$(cat "$tmp/fail.out")"

# a missing opener is not an error either
mkdir -p "$tmp/nobin"
OPENX_RUNTIME_DIR="$tmp/rt" PATH="$tmp/nobin" \
  "$bun_bin" "$repo/src/main.ts" --port "$port" notes.txt >"$tmp/missing.out" 2>"$tmp/missing.err"
rc=$?
[ "$rc" -eq 0 ] && pass "a missing opener is not an error" || bad "a missing opener is not an error" "rc=$rc"
[ "$(cat "$tmp/missing.out")" = "$url" ] && pass "the URL is printed without an opener" || bad "the URL is printed without an opener" "$(cat "$tmp/missing.out")"

rm -f "$tmp/opened"
OPENX_TEST_OPENED="$tmp/opened" PATH="$tmp/bin:$PATH" OPENX_RUNTIME_DIR="$tmp/rt" \
  "$bun_bin" "$repo/src/main.ts" --no-open --port "$port" notes.txt >/dev/null 2>&1
sleep 0.5
[ -f "$tmp/opened" ] && bad "--no-open does not launch the opener" || pass "--no-open does not launch the opener"

# --- idle exit and a stale link -------------------------------------------
port2=$(free_port)
old_url=$(OPENX_RUNTIME_DIR="$tmp/rt-idle" "$bun_bin" "$repo/src/main.ts" --no-open --port "$port2" --idle 2 notes.txt 2>/dev/null | head -n 1)
pid2=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$tmp/rt-idle/server.json")
i=0
while [ "$i" -lt 80 ] && kill -0 "$pid2" 2>/dev/null; do sleep 0.25; i=$((i + 1)); done
if kill -0 "$pid2" 2>/dev/null; then bad "idle exit" "still alive after 20s"; else pass "idle exit"; fi
[ -f "$tmp/rt-idle/server.json" ] && bad "a clean exit clears server.json" || pass "a clean exit clears server.json"

OPENX_RUNTIME_DIR="$tmp/rt-idle" "$bun_bin" "$repo/src/main.ts" --no-open --port "$port2" notes.txt >"$tmp/new.out" 2>/dev/null
got=$(req -o /dev/null -w '%{http_code}' "$old_url")
[ "$got" = "403" ] && pass "an old URL is 403 after a restart" || bad "an old URL is 403 after a restart" "got $got"

# --- idle 0 never exits ---------------------------------------------------
mkdir -p "$tmp/rt-keep"
chmod 700 "$tmp/rt-keep"
port3=$(free_port)
OPENX_RUNTIME_DIR="$tmp/rt-keep" "$bun_bin" "$repo/src/main.ts" --no-open --port "$port3" --idle 0 notes.txt >/dev/null 2>&1
pid3=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$tmp/rt-keep/server.json")
sleep 2
if kill -0 "$pid3" 2>/dev/null; then pass "--idle 0 keeps the daemon alive"; else bad "--idle 0 keeps the daemon alive"; fi
OPENX_RUNTIME_DIR="$tmp/rt-keep" "$bun_bin" "$repo/src/main.ts" stop >/dev/null 2>&1

# --- stop -----------------------------------------------------------------
OPENX_RUNTIME_DIR="$tmp/rt" "$bun_bin" "$repo/src/main.ts" stop >/dev/null 2>&1
rc=$?
[ "$rc" -eq 0 ] && pass "stop exits 0" || bad "stop exits 0" "rc=$rc"
sleep 0.3
kill -0 "$daemon_pid" 2>/dev/null && bad "stop ends the daemon" || pass "stop ends the daemon"


# --- two cold starts race into one daemon ---------------------------------
mkdir -p "$tmp/rt-race"
chmod 700 "$tmp/rt-race"
port4=$(free_port)
OPENX_RUNTIME_DIR="$tmp/rt-race" "$bun_bin" "$repo/src/main.ts" --no-open --port "$port4" notes.txt >"$tmp/race1.out" 2>"$tmp/race1.err" &
race1=$!
OPENX_RUNTIME_DIR="$tmp/rt-race" "$bun_bin" "$repo/src/main.ts" --no-open --port "$port4" page.html >"$tmp/race2.out" 2>"$tmp/race2.err" &
race2=$!
wait "$race1"
race_rc1=$?
wait "$race2"
race_rc2=$?
if [ "$race_rc1" -eq 0 ] && [ "$race_rc2" -eq 0 ]; then
  pass "two cold starts both exit 0"
else
  bad "two cold starts both exit 0" "rc=$race_rc1,$race_rc2 $(cat "$tmp/race1.err") $(cat "$tmp/race2.err")"
fi
race_url1=$(head -n 1 "$tmp/race1.out")
race_url2=$(head -n 1 "$tmp/race2.out")
case $race_url1 in
  "http://127.0.0.1:$port4/"*) pass "the first race prints its own URL" ;;
  *) bad "the first race prints its own URL" "$race_url1" ;;
esac
case $race_url2 in
  "http://127.0.0.1:$port4/"*) pass "the loser registers into the same daemon" ;;
  *) bad "the loser registers into the same daemon" "$race_url2" ;;
esac
race_code=$(req -L -c "$tmp/race.jar" -b "$tmp/race.jar" -o /dev/null -w '%{http_code}' "$race_url1")
[ "$race_code" = "200" ] && pass "the racing daemon serves" || bad "the racing daemon serves" "got $race_code"
race_pid=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$tmp/rt-race/server.json")
kill -0 "$race_pid" 2>/dev/null && pass "exactly one daemon survived the race" || bad "exactly one daemon survived the race"
if grep -q "another openx is starting" "$tmp/race1.err" "$tmp/race2.err" 2>/dev/null; then
  bad "the loser waited instead of erroring"
else
  pass "the loser waited instead of erroring"
fi
OPENX_RUNTIME_DIR="$tmp/rt-race" "$bun_bin" "$repo/src/main.ts" stop >/dev/null 2>&1

# --- SIGKILL leftovers do not block the next start ------------------------
mkdir -p "$tmp/rt-kill"
chmod 700 "$tmp/rt-kill"
port5=$(free_port)
kill_url=$(OPENX_RUNTIME_DIR="$tmp/rt-kill" "$bun_bin" "$repo/src/main.ts" --no-open --port "$port5" notes.txt 2>/dev/null | head -n 1)
kill_pid=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$tmp/rt-kill/server.json")
kill -9 "$kill_pid" 2>/dev/null
sleep 0.3
[ -e "$tmp/rt-kill/openx.sock" ] && [ -f "$tmp/rt-kill/server.json" ] && [ -d "$tmp/rt-kill/lock" ]   && pass "a SIGKILL leaves socket, record and lock behind"   || bad "a SIGKILL leaves socket, record and lock behind"
kill_url2=$(OPENX_RUNTIME_DIR="$tmp/rt-kill" "$bun_bin" "$repo/src/main.ts" --no-open --port "$port5" notes.txt 2>"$tmp/kill.err")
kill_rc=$?
[ "$kill_rc" -eq 0 ] && pass "a start after SIGKILL exits 0" || bad "a start after SIGKILL exits 0" "rc=$kill_rc $(cat "$tmp/kill.err")"
kill_pid2=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$tmp/rt-kill/server.json")
[ "$kill_pid2" != "$kill_pid" ] && pass "the restart is a new daemon" || bad "the restart is a new daemon"
kill_code=$(req -L -c "$tmp/kill.jar" -b "$tmp/kill.jar" -o /dev/null -w '%{http_code}' "$kill_url2")
[ "$kill_code" = "200" ] && pass "the restarted daemon serves" || bad "the restarted daemon serves" "got $kill_code"
kill_old=$(req -o /dev/null -w '%{http_code}' "$kill_url")
[ "$kill_old" = "403" ] && pass "the pre-SIGKILL URL is 403 after the restart" || bad "the pre-SIGKILL URL is 403 after the restart" "got $kill_old"
OPENX_RUNTIME_DIR="$tmp/rt-kill" "$bun_bin" "$repo/src/main.ts" stop >/dev/null 2>&1

# --- a live lock holder is waited for, never displaced ---------------------
mkdir -p "$tmp/rt-lock-live"
chmod 700 "$tmp/rt-lock-live"
sleep 30 &
holder_pid=$!
extra_pids="$extra_pids $holder_pid"
mkdir "$tmp/rt-lock-live/lock"
chmod 700 "$tmp/rt-lock-live/lock"
printf '%s' "$holder_pid" >"$tmp/rt-lock-live/lock/pid"
printf '' >"$tmp/rt-lock-live/lock/start"
printf 'held-nonce' >"$tmp/rt-lock-live/lock/nonce"
port6=$(free_port)
lock_start=$(date +%s)
OPENX_RUNTIME_DIR="$tmp/rt-lock-live" "$bun_bin" "$repo/src/main.ts" --no-open --port "$port6" notes.txt \
  >"$tmp/livelock.out" 2>"$tmp/livelock.err"
lock_rc=$?
lock_elapsed=$(( $(date +%s) - lock_start ))
[ "$lock_rc" -eq 1 ] && pass "a live starter makes the waiter exit 1" || bad "a live starter makes the waiter exit 1" "rc=$lock_rc"
grep -q "another openx is starting, retry in a moment" "$tmp/livelock.err" \
  && pass "the waiter explains it is not the starter" || bad "the waiter explains it is not the starter" "$(cat "$tmp/livelock.err")"
[ "$lock_elapsed" -ge 4 ] && [ "$lock_elapsed" -le 12 ] \
  && pass "the waiter waits out the lock window" || bad "the waiter waits out the lock window" "elapsed=$lock_elapsed"
[ -f "$tmp/rt-lock-live/server.json" ] && bad "a waiter never spawns a competitor" || pass "a waiter never spawns a competitor"
kill "$holder_pid" 2>/dev/null

# --- a holder that disappears mid-start is taken over ---------------------
mkdir -p "$tmp/rt-take"
chmod 700 "$tmp/rt-take"
sleep 30 &
vanishing_pid=$!
extra_pids="$extra_pids $vanishing_pid"
mkdir "$tmp/rt-take/lock"
chmod 700 "$tmp/rt-take/lock"
printf '%s' "$vanishing_pid" >"$tmp/rt-take/lock/pid"
printf '' >"$tmp/rt-take/lock/start"
printf 'vanishing' >"$tmp/rt-take/lock/nonce"
port7=$(free_port)
OPENX_RUNTIME_DIR="$tmp/rt-take" "$bun_bin" "$repo/src/main.ts" --no-open --port "$port7" notes.txt \
  >"$tmp/take.out" 2>"$tmp/take.err" &
take_job=$!
sleep 0.5
kill -9 "$vanishing_pid" 2>/dev/null
wait "$take_job"
take_rc=$?
[ "$take_rc" -eq 0 ] && pass "the waiter becomes the starter once the holder is gone" \
  || bad "the waiter becomes the starter once the holder is gone" "rc=$take_rc $(cat "$tmp/take.err")"
take_pid=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$tmp/rt-take/server.json")
[ -n "$take_pid" ] && [ "$take_pid" != "$vanishing_pid" ] \
  && pass "the takeover records the new daemon" || bad "the takeover records the new daemon"
OPENX_RUNTIME_DIR="$tmp/rt-take" "$bun_bin" "$repo/src/main.ts" stop >/dev/null 2>&1

# --- port collisions: four different stories ------------------------------
# 1. a program that is not openx
mkdir -p "$tmp/rt-foreign"
chmod 700 "$tmp/rt-foreign"
foreign_port=$(free_port)
"$bun_bin" -e "Bun.serve({hostname:'127.0.0.1',port:$foreign_port,fetch:()=>new Response('busy')});" \
  >/dev/null 2>&1 &
foreign_pid=$!
extra_pids="$extra_pids $foreign_pid"
sleep 0.5
OPENX_RUNTIME_DIR="$tmp/rt-foreign" "$bun_bin" "$repo/src/main.ts" --no-open --port "$foreign_port" notes.txt \
  >"$tmp/foreign.out" 2>"$tmp/foreign.err"
foreign_rc=$?
[ "$foreign_rc" -eq 1 ] && pass "a foreign port fails the start" || bad "a foreign port fails the start" "rc=$foreign_rc"
grep -q "not openx" "$tmp/foreign.err" && grep -q "pass --port" "$tmp/foreign.err" \
  && pass "a non-openx occupant is named with the --port advice" \
  || bad "a non-openx occupant is named with the --port advice" "$(cat "$tmp/foreign.err")"
kill "$foreign_pid" 2>/dev/null

# 2. an orphan whose runtime directory was cleaned: name its pid
mkdir -p "$tmp/rt-orphan"
chmod 700 "$tmp/rt-orphan"
orphan_port=$(free_port)
OPENX_RUNTIME_DIR="$tmp/rt-orphan" "$bun_bin" "$repo/src/main.ts" --no-open --port "$orphan_port" notes.txt >/dev/null 2>&1
orphan_pid=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$tmp/rt-orphan/server.json")
rm -f "$tmp/rt-orphan/server.json" "$tmp/rt-orphan/openx.sock"
rm -rf "$tmp/rt-orphan/lock"
OPENX_RUNTIME_DIR="$tmp/rt-orphan" "$bun_bin" "$repo/src/main.ts" --no-open --port "$orphan_port" notes.txt \
  >"$tmp/orphan.out" 2>"$tmp/orphan.err"
orphan_rc=$?
[ "$orphan_rc" -eq 1 ] && pass "an orphaned port fails the start" || bad "an orphaned port fails the start" "rc=$orphan_rc"
grep -q "runtime directory is gone" "$tmp/orphan.err" && grep -q "kill $orphan_pid" "$tmp/orphan.err" \
  && pass "an orphan is named by pid with the kill command" \
  || bad "an orphan is named by pid with the kill command" "$(cat "$tmp/orphan.err")"
kill -9 "$orphan_pid" 2>/dev/null

# 3. our own recorded daemon, unreachable on its socket
mkdir -p "$tmp/rt-own"
chmod 700 "$tmp/rt-own"
own_port=$(free_port)
OPENX_RUNTIME_DIR="$tmp/rt-own" "$bun_bin" "$repo/src/main.ts" --no-open --port "$own_port" notes.txt >/dev/null 2>&1
own_pid=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$tmp/rt-own/server.json")
rm -f "$tmp/rt-own/openx.sock"
rm -rf "$tmp/rt-own/lock"
OPENX_RUNTIME_DIR="$tmp/rt-own" "$bun_bin" "$repo/src/main.ts" --no-open --port "$own_port" notes.txt \
  >"$tmp/own.out" 2>"$tmp/own.err"
own_rc=$?
[ "$own_rc" -eq 1 ] && pass "an unreachable own daemon fails the start" || bad "an unreachable own daemon fails the start" "rc=$own_rc"
grep -q "own daemon" "$tmp/own.err" && grep -q "openx stop" "$tmp/own.err" \
  && pass "our own daemon is recognised and openx stop is advised" \
  || bad "our own daemon is recognised and openx stop is advised" "$(cat "$tmp/own.err")"
OPENX_RUNTIME_DIR="$tmp/rt-own" "$bun_bin" "$repo/src/main.ts" stop >/dev/null 2>&1
sleep 0.3
kill -0 "$own_pid" 2>/dev/null && bad "stop reached a daemon with no socket" || pass "stop reached a daemon with no socket"

# 4. a live pid in this directory that is not the daemon on the port
mkdir -p "$tmp/rt-other" "$tmp/rt-elsewhere"
chmod 700 "$tmp/rt-other" "$tmp/rt-elsewhere"
other_port=$(free_port)
OPENX_RUNTIME_DIR="$tmp/rt-elsewhere" "$bun_bin" "$repo/src/main.ts" --no-open --port "$other_port" notes.txt >/dev/null 2>&1
sleep 30 &
other_pid=$!
extra_pids="$extra_pids $other_pid"
printf '{"app":"openx","version":"0.1.0","protocol":1,"pid":%s,"startedAt":"","bind":"127.0.0.1","origin":"http://127.0.0.1:9999","port":9999,"token":"t","nonce":"n"}\n' \
  "$other_pid" >"$tmp/rt-other/server.json"
chmod 600 "$tmp/rt-other/server.json"
OPENX_RUNTIME_DIR="$tmp/rt-other" "$bun_bin" "$repo/src/main.ts" --no-open --port "$other_port" notes.txt \
  >"$tmp/other.out" 2>"$tmp/other.err"
other_rc=$?
[ "$other_rc" -eq 1 ] && pass "a mismatched runtime directory fails the start" || bad "a mismatched runtime directory fails the start" "rc=$other_rc"
grep -q "different runtime directory" "$tmp/other.err" && grep -q "OPENX_RUNTIME_DIR" "$tmp/other.err" \
  && pass "a different context is answered with align or --port, never kill" \
  || bad "a different context is answered with align or --port, never kill" "$(cat "$tmp/other.err")"
kill "$other_pid" 2>/dev/null
OPENX_RUNTIME_DIR="$tmp/rt-elsewhere" "$bun_bin" "$repo/src/main.ts" stop >/dev/null 2>&1

# --- a protocol mismatch is fatal, and stop still works via the pid --------
mkdir -p "$tmp/rt-old"
chmod 700 "$tmp/rt-old"
old_port=$(free_port)
FAKE_RUNTIME_DIR="$tmp/rt-old" FAKE_PORT="$old_port" "$bun_bin" "$repo/tests/fixtures/old-daemon.ts" \
  >"$tmp/old.out" 2>"$tmp/old.err" &
fake_pid=$!
extra_pids="$extra_pids $fake_pid"
i=0
while [ "$i" -lt 40 ] && [ ! -f "$tmp/rt-old/server.json" ]; do sleep 0.1; i=$((i + 1)); done
OPENX_RUNTIME_DIR="$tmp/rt-old" "$bun_bin" "$repo/src/main.ts" --no-open --port "$old_port" notes.txt \
  >"$tmp/mismatch.out" 2>"$tmp/mismatch.err"
mismatch_rc=$?
[ "$mismatch_rc" -eq 1 ] && pass "a protocol mismatch is fatal" || bad "a protocol mismatch is fatal" "rc=$mismatch_rc $(cat "$tmp/mismatch.err")"
grep -q "another version" "$tmp/mismatch.err" && grep -q "openx stop" "$tmp/mismatch.err" \
  && pass "the mismatch message says to run openx stop" \
  || bad "the mismatch message says to run openx stop" "$(cat "$tmp/mismatch.err")"
OPENX_RUNTIME_DIR="$tmp/rt-old" "$bun_bin" "$repo/src/main.ts" stop >/dev/null 2>&1
stop_rc=$?
[ "$stop_rc" -eq 0 ] && pass "stop exits 0 on a mismatched daemon" || bad "stop exits 0 on a mismatched daemon" "rc=$stop_rc"
sleep 0.3
kill -0 "$fake_pid" 2>/dev/null && bad "stop ended the mismatched daemon" || pass "stop ended the mismatched daemon"

# --- live reload ----------------------------------------------------------
# A tree of its own, so these registrations start cold and the watcher is the
# only thing under test.
mkdir -p "$tmp/live/sub" "$tmp/rt-live"
chmod 700 "$tmp/rt-live"
printf '# live\n' >"$tmp/live/doc.md"
printf 'one\n' >"$tmp/live/sub/b.txt"
portL=$(free_port)
live_url=$(OPENX_RUNTIME_DIR="$tmp/rt-live" "$bun_bin" "$repo/src/main.ts" --no-open --port "$portL" "$tmp/live" 2>"$tmp/live.err" | head -n 1)
live_id=$(id_of "$live_url")
live_tok=$(printf '%s' "$live_url" | sed 's/.*token=//')
live_origin="http://127.0.0.1:$portL"
sse="$tmp/sse-live"
: >"$sse"

sse_open() {  # file [last]
  if [ "$#" -ge 2 ]; then
    curl -sS --noproxy '*' -N --max-time 40 -H 'Accept: text/event-stream' \
      "$live_origin/__events/$live_id?token=$live_tok&last=$2" >"$1" &
  else
    curl -sS --noproxy '*' -N --max-time 40 -H 'Accept: text/event-stream' \
      "$live_origin/__events/$live_id?token=$live_tok" >"$1" &
  fi
  extra_pids="$extra_pids $!"
}

changes_in() {
  n=$(grep -c '^event: change' "$1" 2>/dev/null) || n=0
  [ -n "$n" ] || n=0
  printf '%s' "$n"
}

wait_changes() {  # file count tries
  i=0
  while [ "$i" -lt "$3" ]; do
    [ "$(changes_in "$1")" -ge "$2" ] && return 0
    sleep 0.1
    i=$((i + 1))
  done
  return 1
}

got=$(code "$live_origin/__events/$live_id")
[ "$got" = "403" ] && pass "a stream without a token is 403" || bad "a stream without a token is 403" "got $got"
got=$(code -X POST "$live_origin/__events/$live_id?token=$live_tok")
[ "$got" = "405" ] && pass "a stream method other than GET is 405" || bad "a stream method other than GET is 405" "got $got"
got=$(code "$live_origin/__events/zzzzzzzz?token=$live_tok")
[ "$got" = "404" ] && pass "a stream for an unknown id is 404" || bad "a stream for an unknown id is 404" "got $got"

sse_open "$sse"
i=0
while [ "$i" -lt 30 ] && ! grep -q '^event: sync' "$sse" 2>/dev/null; do sleep 0.1; i=$((i + 1)); done
grep -q '^event: sync' "$sse" && pass "a stream opens with a sync" || bad "a stream opens with a sync" "$(cat "$sse")"
grep -q '^id: 0' "$sse" && pass "the sync carries the current counter" || bad "the sync carries the current counter" "$(cat "$sse")"

printf 'two\n' >>"$tmp/live/sub/b.txt"
wait_changes "$sse" 1 30 && pass "a direct write raises a change" || bad "a direct write raises a change" "$(cat "$sse")"
grep -q '"path":"sub/b.txt"' "$sse" && pass "the change names the path relative to the root" || bad "the change names the path relative to the root" "$(cat "$sse")"

printf 'three\n' >"$tmp/live/sub/.atomic"
mv "$tmp/live/sub/.atomic" "$tmp/live/sub/b.txt"
wait_changes "$sse" 2 30 && pass "an atomic rename-over raises a change" || bad "an atomic rename-over raises a change" "$(cat "$sse")"
grep -q 'atomic' "$sse" && bad "the temporary name is not reported" "$(grep atomic "$sse" | head -n 1)" || pass "the temporary name is not reported"

printf 'four\n' >>"$tmp/live/sub/b.txt"
printf 'five\n' >>"$tmp/live/sub/b.txt"
sleep 1
if [ "$(changes_in "$sse")" -eq 3 ]; then
  pass "two touches inside one debounce window raise one change"
else
  bad "two touches inside one debounce window raise one change" "count=$(changes_in "$sse")"
fi

body=$(curl -sS --noproxy '*' --max-time 3 "$live_origin/__events/$live_id?token=$live_tok&last=0")
printf '%s' "$body" | grep -q '^event: sync' && printf '%s' "$body" | grep -q '^event: replay' \
  && pass "a stale last is answered with sync and one replay" \
  || bad "a stale last is answered with sync and one replay" "$body"
[ "$(printf '%s' "$body" | grep -c '^event: replay')" -eq 1 ] \
  && pass "only one replay answers a stale last" \
  || bad "only one replay answers a stale last" "$body"

body=$(curl -sS --noproxy '*' --max-time 3 "$live_origin/__events/$live_id?token=$live_tok")
if printf '%s' "$body" | grep -q '^event: sync' && ! printf '%s' "$body" | grep -q '^event: replay'; then
  pass "a reconnect without last replays nothing"
else
  bad "a reconnect without last replays nothing" "$body"
fi

# already holding one stream; three more fill the four slots
for n in 2 3 4; do sse_open "$tmp/sse-extra-$n"; done
sleep 0.5
fifth=$(curl -sS --noproxy '*' --max-time 3 -H 'Accept: text/event-stream' "$live_origin/__events/$live_id?token=$live_tok")
printf '%s' "$fifth" | grep -q '^event: poll' && pass "a fifth stream is answered with poll" || bad "a fifth stream is answered with poll" "$fifth"
printf '%s' "$fifth" | grep -q '^event: change' && bad "the poll answer carries no change" || pass "the poll answer carries no change"

body=$(curl -sS --noproxy '*' --max-time 3 "$live_origin/__events/$live_id?token=$live_tok&last=0")
printf '%s' "$body" | grep -q '^event: sync' && pass "a poll request is answered with sync and closed" || bad "a poll request is answered with sync and closed" "$body"

printf 'other\n' >"$tmp/live/other.txt"
other_url=$(OPENX_RUNTIME_DIR="$tmp/rt-live" "$bun_bin" "$repo/src/main.ts" --no-open --port "$portL" "$tmp/live/other.txt" 2>/dev/null | head -n 1)
got=$(code "$other_url")
[ "$got" = "200" ] && pass "another page still opens while four streams are held" || bad "another page still opens while four streams are held" "got $got"

live_status=$(OPENX_RUNTIME_DIR="$tmp/rt-live" "$bun_bin" "$repo/src/main.ts" status 2>/dev/null)
printf '%s' "$live_status" | grep -q "	watching	0	" \
  && pass "status reports a watching entry" \
  || bad "status reports a watching entry" "$live_status"

OPENX_RUNTIME_DIR="$tmp/rt-live" "$bun_bin" "$repo/src/main.ts" close "$live_id" >/dev/null 2>&1
i=0
while [ "$i" -lt 30 ] && ! grep -q '^event: closed' "$sse" 2>/dev/null; do sleep 0.1; i=$((i + 1)); done
grep -q '^event: closed' "$sse" && pass "closing an entry ends its stream with closed" || bad "closing an entry ends its stream with closed" "$(cat "$sse")"
got=$(code "$live_origin/d/$live_id/?token=$live_tok")
[ "$got" = "404" ] && pass "a closed entry is 404" || bad "a closed entry is 404" "got $got"

# --- idle with streams ----------------------------------------------------
mkdir -p "$tmp/rt-live-idle"
chmod 700 "$tmp/rt-live-idle"
portI=$(free_port)
idle_url=$(OPENX_RUNTIME_DIR="$tmp/rt-live-idle" "$bun_bin" "$repo/src/main.ts" --no-open --port "$portI" --idle 2 "$tmp/live/doc.md" 2>/dev/null | head -n 1)
idle_pid=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$tmp/rt-live-idle/server.json")
i=0
while [ "$i" -lt 80 ] && kill -0 "$idle_pid" 2>/dev/null; do
  curl -sS --noproxy '*' --max-time 1 "http://127.0.0.1:$portI/f/00000000/x?token=wrong" >/dev/null 2>&1
  sleep 0.3
  i=$((i + 1))
done
if kill -0 "$idle_pid" 2>/dev/null; then
  bad "an unauthorised request does not reset the idle budget"
else
  pass "an unauthorised request does not reset the idle budget"
fi

mkdir -p "$tmp/rt-live-hold"
chmod 700 "$tmp/rt-live-hold"
portH=$(free_port)
hold_url=$(OPENX_RUNTIME_DIR="$tmp/rt-live-hold" "$bun_bin" "$repo/src/main.ts" --no-open --port "$portH" --idle 2 "$tmp/live/doc.md" 2>/dev/null | head -n 1)
hold_pid=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$tmp/rt-live-hold/server.json")
hold_id=$(id_of "$hold_url")
hold_tok=$(printf '%s' "$hold_url" | sed 's/.*token=//')
hold_sse="$tmp/sse-hold"
curl -sS --noproxy '*' -N --max-time 30 -H 'Accept: text/event-stream' \
  "http://127.0.0.1:$portH/__events/$hold_id?token=$hold_tok" >"$hold_sse" &
hold_curl=$!
extra_pids="$extra_pids $hold_curl"
sleep 3.5
kill -0 "$hold_pid" 2>/dev/null && pass "a held stream keeps the daemon past the idle window" || bad "a held stream keeps the daemon past the idle window"
kill "$hold_curl" 2>/dev/null
sleep 1.2
kill -0 "$hold_pid" 2>/dev/null && pass "closing the last stream leaves a full idle window" || bad "closing the last stream leaves a full idle window"
i=0
while [ "$i" -lt 80 ] && kill -0 "$hold_pid" 2>/dev/null; do sleep 0.25; i=$((i + 1)); done
kill -0 "$hold_pid" 2>/dev/null && bad "the daemon exits one window after the stream closes" || pass "the daemon exits one window after the stream closes"

OPENX_RUNTIME_DIR="$tmp/rt-live" "$bun_bin" "$repo/src/main.ts" stop >/dev/null 2>&1

# --- network scope --------------------------------------------------------
# The default is loopback-only; a LAN listener is announced where it is used,
# and every explicit start-up flag a running daemon cannot honour fails with
# its real bind and port instead of silently reusing it.
mkdir -p "$tmp/rt-loop" "$tmp/rt-net" "$tmp/rt-net2"
chmod 700 "$tmp/rt-loop" "$tmp/rt-net" "$tmp/rt-net2"

local_ips=$("$bun_bin" -e 'const os = require("node:os"); const out = []; for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a.family === "IPv4" && !a.internal) out.push(a.address); console.log(out.join(" "))')

loop_port=$(free_port)
loop_prefix="http://127.0.0.1:$loop_port/f/"
host_url=$(OPENX_RUNTIME_DIR="$tmp/rt-loop" "$bun_bin" "$repo/src/main.ts" --no-open --host 127.0.0.1 --port "$loop_port" notes.txt 2>"$tmp/host.err")
host_rc=$?
[ "$host_rc" -eq 0 ] && pass "--host starts a daemon" || bad "--host starts a daemon" "rc=$host_rc $(cat "$tmp/host.err")"
case $host_url in
  "$loop_prefix"*/notes.txt\?token=*) pass "--host 127.0.0.1 advertises loopback" ;;
  *) bad "--host 127.0.0.1 advertises loopback" "$host_url" ;;
esac
loop_bind=$(sed -n 's/.*"bind": *"\([^"]*\)".*/\1/p' "$tmp/rt-loop/server.json")
[ "$loop_bind" = "127.0.0.1" ] && pass "the default bind is 127.0.0.1" || bad "the default bind is 127.0.0.1" "$loop_bind"
if grep -q "serving over LAN" "$tmp/host.err"; then
  bad "a loopback listener is not announced as LAN"
else
  pass "a loopback listener is not announced as LAN"
fi

# An exported default is a preference: it never fights the daemon already up.
env_url=$(OPENX_RUNTIME_DIR="$tmp/rt-loop" env OPENX_PORT=1 OPENX_HOST=10.99.99.99 "$bun_bin" "$repo/src/main.ts" --no-open notes.txt 2>"$tmp/env.err")
env_rc=$?
[ "$env_rc" -eq 0 ] && pass "exported OPENX_PORT and OPENX_HOST do not break a running daemon" \
  || bad "exported OPENX_PORT and OPENX_HOST do not break a running daemon" "rc=$env_rc $(cat "$tmp/env.err")"
case $env_url in
  "$loop_prefix"*/notes.txt\?token=*) pass "an exported default is ignored in favour of the listening daemon" ;;
  *) bad "an exported default is ignored in favour of the listening daemon" "$env_url" ;;
esac

# An explicit flag the loopback daemon cannot honour fails and names it.
OPENX_RUNTIME_DIR="$tmp/rt-loop" "$bun_bin" "$repo/src/main.ts" --no-open --lan --port "$loop_port" notes.txt \
  >"$tmp/lanloop.out" 2>"$tmp/lanloop.err"
lanloop_rc=$?
[ "$lanloop_rc" -eq 1 ] && pass "an explicit --lan against a loopback daemon fails" \
  || bad "an explicit --lan against a loopback daemon fails" "rc=$lanloop_rc $(cat "$tmp/lanloop.err")"
grep -q "127.0.0.1:$loop_port" "$tmp/lanloop.err" && grep -q "openx stop" "$tmp/lanloop.err" \
  && pass "the --lan conflict reports the actual bind and openx stop" \
  || bad "the --lan conflict reports the actual bind and openx stop" "$(cat "$tmp/lanloop.err")"
[ -s "$tmp/lanloop.out" ] && bad "a refused registration prints no URL" || pass "a refused registration prints no URL"

other_port=$(free_port)
OPENX_RUNTIME_DIR="$tmp/rt-loop" "$bun_bin" "$repo/src/main.ts" --no-open --port "$other_port" notes.txt \
  >"$tmp/portloop.out" 2>"$tmp/portloop.err"
portloop_rc=$?
[ "$portloop_rc" -eq 1 ] && pass "an explicit --port the daemon does not hold fails" \
  || bad "an explicit --port the daemon does not hold fails" "rc=$portloop_rc $(cat "$tmp/portloop.err")"
grep -q "127.0.0.1:$loop_port" "$tmp/portloop.err" && grep -q "openx stop" "$tmp/portloop.err" \
  && pass "the --port conflict reports the actual bind and openx stop" \
  || bad "the --port conflict reports the actual bind and openx stop" "$(cat "$tmp/portloop.err")"

# --host wins over --lan, and the overridden --lan takes no part in the check.
both_url=$(OPENX_RUNTIME_DIR="$tmp/rt-loop" "$bun_bin" "$repo/src/main.ts" --no-open --host 127.0.0.1 --lan notes.txt 2>"$tmp/both.err")
both_rc=$?
[ "$both_rc" -eq 0 ] && pass "--host wins over --lan on a loopback daemon" \
  || bad "--host wins over --lan on a loopback daemon" "rc=$both_rc $(cat "$tmp/both.err")"
case $both_url in
  "$loop_prefix"*/notes.txt\?token=*) pass "--host decides the advertised origin when both are given" ;;
  *) bad "--host decides the advertised origin when both are given" "$both_url" ;;
esac
grep -q "serving over LAN" "$tmp/both.err" && bad "the overridden --lan is not announced" || pass "the overridden --lan is not announced"

if [ -z "$local_ips" ]; then
  pass "no non-loopback IPv4 to exercise --lan with (skipped)"
else
  lan_port=$(free_port)
  lan_out=$(OPENX_RUNTIME_DIR="$tmp/rt-net" "$bun_bin" "$repo/src/main.ts" --no-open --lan --port "$lan_port" notes.txt 2>"$tmp/lan.err")
  lan_rc=$?
  [ "$lan_rc" -eq 0 ] && pass "--lan starts a daemon" || bad "--lan starts a daemon" "rc=$lan_rc $(cat "$tmp/lan.err")"
  lan_url=$(printf '%s\n' "$lan_out" | head -n 1)
  lan_host=${lan_url#http://}
  lan_host=${lan_host%%:*}
  lan_prefix="http://$lan_host:$lan_port/f/"
  case $lan_url in
    "http://127.0.0.1:"*) bad "--lan does not advertise loopback" "$lan_url" ;;
    "$lan_prefix"*) pass "--lan prints one non-loopback URL on its port" ;;
    *) bad "--lan prints one non-loopback URL on its port" "$lan_url" ;;
  esac
  lan_lines=$(printf '%s\n' "$lan_out" | wc -l | tr -d ' ')
  [ "$lan_lines" -eq 1 ] && pass "stdout stays one line under --lan" || bad "stdout stays one line under --lan" "got $lan_lines"
  case " $local_ips " in
    *" $lan_host "*) pass "--lan advertises a local interface address" ;;
    *) bad "--lan advertises a local interface address" "$lan_host vs $local_ips" ;;
  esac
  grep -q "serving over LAN at http://$lan_host:$lan_port" "$tmp/lan.err" \
    && pass "the starting invocation announces the LAN origin on stderr" \
    || bad "the starting invocation announces the LAN origin on stderr" "$(cat "$tmp/lan.err")"
  lan_bind=$(sed -n 's/.*"bind": *"\([^"]*\)".*/\1/p' "$tmp/rt-net/server.json")
  [ "$lan_bind" = "0.0.0.0" ] && pass "--lan records the wildcard bind" || bad "--lan records the wildcard bind" "$lan_bind"
  lan_code=$(req -L -c "$tmp/lan.jar" -b "$tmp/lan.jar" -o "$tmp/lan.body" -w '%{http_code}' "$lan_url")
  [ "$lan_code" = "200" ] && pass "the LAN URL serves through the interface" || bad "the LAN URL serves through the interface" "got $lan_code"
  [ "$(cat "$tmp/lan.body")" = "hello
world" ] && pass "the LAN URL serves the file bytes" || bad "the LAN URL serves the file bytes" "$(cat "$tmp/lan.body")"

  # A later registration inherits the listener and is told so.
  lan2_out=$(OPENX_RUNTIME_DIR="$tmp/rt-net" "$bun_bin" "$repo/src/main.ts" --no-open page.html 2>"$tmp/lan2.err")
  case $lan2_out in
    "http://$lan_host:$lan_port/f/"*) pass "a later registration inherits the LAN origin" ;;
    *) bad "a later registration inherits the LAN origin" "$lan2_out" ;;
  esac
  grep -q "serving over LAN at http://$lan_host:$lan_port" "$tmp/lan2.err" \
    && pass "a later registration is told it lands on the LAN" \
    || bad "a later registration is told it lands on the LAN" "$(cat "$tmp/lan2.err")"

  # A wildcard daemon still refuses a loopback-only request, per the rule that
  # an explicit bind address must match the one in force.
  OPENX_RUNTIME_DIR="$tmp/rt-net" "$bun_bin" "$repo/src/main.ts" --no-open --host 127.0.0.1 --port "$lan_port" page.html \
    >"$tmp/lanrefuse.out" 2>"$tmp/lanrefuse.err"
  lanrefuse_rc=$?
  [ "$lanrefuse_rc" -eq 1 ] && pass "a bind the wildcard daemon does not hold fails" \
    || bad "a bind the wildcard daemon does not hold fails" "rc=$lanrefuse_rc $(cat "$tmp/lanrefuse.err")"
  grep -q "0.0.0.0:$lan_port" "$tmp/lanrefuse.err" && grep -q "openx stop" "$tmp/lanrefuse.err" \
    && pass "the bind conflict names the wildcard bind and openx stop" \
    || bad "the bind conflict names the wildcard bind and openx stop" "$(cat "$tmp/lanrefuse.err")"

  # An explicit non-wildcard LAN bind is advertised as written.
  spec_port=$(free_port)
  spec_prefix="http://$lan_host:$spec_port/f/"
  spec_out=$(OPENX_RUNTIME_DIR="$tmp/rt-net2" "$bun_bin" "$repo/src/main.ts" --no-open --host "$lan_host" --port "$spec_port" notes.txt 2>"$tmp/spec.err")
  spec_rc=$?
  [ "$spec_rc" -eq 0 ] && pass "--host binds a specific LAN address" || bad "--host binds a specific LAN address" "rc=$spec_rc $(cat "$tmp/spec.err")"
  case $spec_out in
    "$spec_prefix"*/notes.txt\?token=*) pass "--host advertises the address it was given" ;;
    *) bad "--host advertises the address it was given" "$spec_out" ;;
  esac
  grep -q "serving over LAN at http://$lan_host:$spec_port" "$tmp/spec.err" \
    && pass "a specific LAN bind is announced on stderr" \
    || bad "a specific LAN bind is announced on stderr" "$(cat "$tmp/spec.err")"
  spec_bind=$(sed -n 's/.*"bind": *"\([^"]*\)".*/\1/p' "$tmp/rt-net2/server.json")
  [ "$spec_bind" = "$lan_host" ] && pass "--host records the requested bind" || bad "--host records the requested bind" "$spec_bind"
  OPENX_RUNTIME_DIR="$tmp/rt-net2" "$bun_bin" "$repo/src/main.ts" stop >/dev/null 2>&1
fi

# IPv6 is a usage error in this version.
OPENX_RUNTIME_DIR="$tmp/rt-loop" "$bun_bin" "$repo/src/main.ts" --no-open --host ::1 notes.txt \
  >"$tmp/v6.out" 2>"$tmp/v6.err"
v6_rc=$?
[ "$v6_rc" -eq 2 ] && pass "--host ::1 is a usage error" || bad "--host ::1 is a usage error" "rc=$v6_rc"
grep -q "invalid --host" "$tmp/v6.err" && pass "the IPv6 refusal names --host" || bad "the IPv6 refusal names --host" "$(cat "$tmp/v6.err")"
[ -s "$tmp/v6.out" ] && bad "a usage error prints nothing on stdout" || pass "a usage error prints nothing on stdout"

OPENX_RUNTIME_DIR="$tmp/rt-net" "$bun_bin" "$repo/src/main.ts" stop >/dev/null 2>&1
OPENX_RUNTIME_DIR="$tmp/rt-loop" "$bun_bin" "$repo/src/main.ts" stop >/dev/null 2>&1

printf '\n%s failure(s)\n' "$fail"
[ "$fail" -eq 0 ]