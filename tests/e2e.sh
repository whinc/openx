#!/bin/sh
# End-to-end: the real CLI against an isolated runtime directory and a port the
# OS handed out, asserting through stdout and HTTP only.
#
# Shards run concurrently by default, each in its own temp directory: core,
# attach, stalled, cli, idle, locks, serving, gitignore, streams, restart, write.
# E2E_SHARD=<name> runs one shard inline; E2E_ONLY=attach,gitignore runs only the
# named shards (in parallel). Slow idle/timeout waits still belong to their shard.
#
# The CLI under test is the working tree by default; tests/channels.sh sets
# OPENX_E2E_CLI to the compiled binary or to an npm-tarball install and runs the
# same file against it, so no assertion here may assume src/main.ts.
set -u

repo=$(cd "$(dirname "$0")/.." && pwd)
bun_bin=$(command -v bun) || { echo "bun not found" >&2; exit 1; }
tmp=$(mktemp -d)
# Isolate the default HOME so a real ~/.openx/config.toml cannot change what
# the suite asserts; tests that need their own HOME set it explicitly.
mkdir -p "$tmp/e2e-home"
export HOME="$tmp/e2e-home"
# One claim directory shared by every shard and, via tests/channels.sh, by
# both channel suites: free_port releases the port before the CLI binds it, so
# two callers could otherwise be handed the same port.
if [ -z "${OPENX_E2E_PORT_CLAIMS:-}" ]; then
  OPENX_E2E_PORT_CLAIMS=$tmp/port-claims
fi
export OPENX_E2E_PORT_CLAIMS
mkdir -p "$OPENX_E2E_PORT_CLAIMS"
trap 'cleanup' EXIT INT TERM
fail=0
pass() { printf 'ok %s\n' "$1"; }
bad() { printf 'not ok %s - %s\n' "$1" "${2:-}"; fail=$((fail + 1)); }

extra_pids=""
child_pids=""
logs=""
cleanup() {
  for pid in $child_pids; do kill "$pid" 2>/dev/null; done
  for srv in "$tmp"/rt*/server.json; do
    [ -f "$srv" ] || continue
    pid=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$srv" 2>/dev/null)
    [ -n "$pid" ] && kill "$pid" 2>/dev/null
  done
  for pid in $extra_pids; do kill "$pid" 2>/dev/null; done
  [ -n "$logs" ] && rm -rf "$logs"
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
  echo "openx e2e: no unclaimed port after 100 tries" >&2
  return 1
}

req() { curl -sS --noproxy '*' --max-time 15 "$@"; }
code() { req -o /dev/null -w '%{http_code}' "$@"; }
id_of() {
  printf '%s' "$1" | sed -n 's#^[A-Za-z]*://[^/]*/\([0-9a-z][0-9a-z]*\)/.*#\1#p'
}
url_path() {
  printf '%s' "$1" | sed 's/?.*//'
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

want() { [ "${E2E_SHARD:-}" = "$1" ]; }

# Drivers only: a child runs one shard in its own temp directory; the driver
# spawns every selected shard and prints their logs in a fixed order.
all_shards="core attach stalled cli idle locks serving gitignore streams restart write"
if [ -n "${E2E_SHARD:-}" ]; then
  case " $all_shards " in *" $E2E_SHARD "*) ;; *)
    echo "openx e2e: unknown E2E_SHARD: $E2E_SHARD (known: $all_shards)" >&2
    exit 2 ;;
  esac
else
  wanted=$(printf '%s' "${E2E_ONLY:-$all_shards}" | tr ',' ' ')
  selected=""
  for w in $wanted; do
    case " $all_shards " in *" $w "*) ;; *)
      echo "openx e2e: unknown E2E_ONLY shard: $w (known: $all_shards)" >&2
      exit 2 ;;
    esac
  done
  for s in $all_shards; do
    case " $wanted " in *" $s "*) selected="$selected $s" ;; esac
  done
  selected=${selected# }
  if [ -z "$selected" ]; then
    echo "openx e2e: E2E_ONLY selected no shards (known: $all_shards)" >&2
    exit 2
  fi
  if [ "$(printf '%s' "$selected" | wc -w | tr -d ' ')" -gt 1 ]; then
    logs=$(mktemp -d)
    for s in $selected; do
      E2E_SHARD="$s" E2E_CHILD=1 sh "$0" >"$logs/$s.log" 2>&1 &
      child_pids="$child_pids $!"
      eval "pid_$s=$!"
    done
    fail=0
    for s in $selected; do
      eval "pid=\$pid_$s"
      rc=0
      wait "$pid" || rc=$?
      cat "$logs/$s.log"
      n=$(grep -c '^not ok' "$logs/$s.log" 2>/dev/null) || n=0
      if [ "$rc" -ne 0 ] && [ "$n" -eq 0 ]; then n=1; fi
      fail=$((fail + n))
    done
    printf '\n%s failure(s)\n' "$fail"
    [ "$fail" -eq 0 ]
    exit $?
  fi
  E2E_SHARD=$selected
fi

mkdir -p "$tmp/work" "$tmp/rt" "$tmp/rt-idle" "$tmp/bin"
chmod 700 "$tmp/rt" "$tmp/rt-idle"

# $cli_bin is one executable path, so every invocation below is a plain command
# with an environment prefix — the same shape for the tree, the compiled binary
# and the npm shim. The tree is reached through a one-line exec shim.
if [ -n "${OPENX_E2E_CLI:-}" ]; then
  cli_bin=$OPENX_E2E_CLI
else
  cli_bin=$tmp/bin/e2e-openx
  printf '#!/bin/sh\nexec "%s" "%s" "$@"\n' "$bun_bin" "$repo/src/main.ts" >"$cli_bin"
  chmod 755 "$cli_bin"
fi
[ -x "$cli_bin" ] || { echo "CLI under test is not executable: $cli_bin" >&2; exit 1; }
printf 'hello\nworld\n' >"$tmp/work/notes.txt"
printf '\000\001\002BINARY' >"$tmp/work/data.bin"
printf '<!doctype html><html><body><h1>inline html</h1><script>document.title="served"</script></body></html>' >"$tmp/work/page.html"
# An AI-generated report is one html file that pulls its charting library from a
# CDN at load time; the served-file policy must let that script through.
printf '<!doctype html><html><head><script src="https://cdn.example.com/chart.js"></script></head><body><h1>remote script</h1></body></html>' >"$tmp/work/report-cdn.html"
printf '# Heading One\n\n- alpha\n- beta\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n```js\nlet x = 1;\n```\n\n<b>bold</b>\n\n<script>alert(1)</script>\n\n[bad](javascript:alert(1)) [good](https://example.com/x)\n' >"$tmp/work/readme.md"
printf '# Upper Case\n' >"$tmp/work/UPPER.MD"

port=$(free_port)
origin="http://127.0.0.1:$port"
cd "$tmp/work" || exit 1

if want core; then
# --- cold start prints one bare URL per path -------------------------------
out=$(OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" --no-open --port "$port" notes.txt 2>"$tmp/start.err")
rc=$?
[ "$rc" -eq 0 ] && pass "cold start exits 0" || bad "cold start exits 0" "rc=$rc $(cat "$tmp/start.err")"
lines=$(printf '%s\n' "$out" | wc -l | tr -d ' ')
[ "$lines" -eq 1 ] && pass "prints exactly one line" || bad "prints exactly one line" "got $lines"
url=$(printf '%s' "$out" | head -n 1)
case $url in
  "$origin"/*/notes.txt\?token=*) pass "prints the canonical file URL with a token" ;;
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

# --- the landing page --------------------------------------------------------
# A local tool answers the port itself: the root is public, and a browser that
# hits a miss gets a page it can act on rather than a bare status line.
root_code=$(req -o "$tmp/root.html" -w '%{http_code}' "$origin/")
[ "$root_code" = "200" ] && pass "the port root is 200" || bad "the port root is 200" "got $root_code"
grep -q 'github.com/whinc/openx' "$tmp/root.html" && pass "the root page names the repository" \
  || bad "the root page names the repository"
grep -q 'bun install -g github:whinc/openx' "$tmp/root.html" && pass "the root page carries the install command" \
  || bad "the root page carries the install command"

miss_code=$(req -o "$tmp/miss.html" -w '%{http_code}' -H 'Sec-Fetch-Dest: document' "$origin/nope.txt?token=$token")
[ "$miss_code" = "404" ] && pass "a missed path is still 404" || bad "a missed path is still 404" "got $miss_code"
grep -q 'not registered on this daemon' "$tmp/miss.html" && pass "a missed path renders the landing page" \
  || bad "a missed path renders the landing page"

badtok_code=$(req -o "$tmp/badtok.html" -w '%{http_code}' -H 'Sec-Fetch-Dest: document' "$origin/00000000/x.txt?token=wrong")
[ "$badtok_code" = "403" ] && pass "a wrong token is still 403" || bad "a wrong token is still 403" "got $badtok_code"
grep -q 'token is no longer valid' "$tmp/badtok.html" && pass "a wrong token renders the landing page" \
  || bad "a wrong token renders the landing page"

gone_code=$(req -o "$tmp/gone.html" -w '%{http_code}' -H 'Sec-Fetch-Dest: document' "$origin/00000000/x.txt?token=$token")
[ "$gone_code" = "404" ] && pass "an unregistered id is 404" || bad "an unregistered id is 404" "got $gone_code"
grep -q 'no longer registered' "$tmp/gone.html" && pass "an unregistered id renders the landing page" \
  || bad "an unregistered id renders the landing page"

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
grep -q 'hello' "$tmp/page.out" && grep -q 'world' "$tmp/page.out" \
  && pass "a navigation renders the text file as a page" || bad "a navigation renders the text file as a page"
notes_id=$(id_of "$url")
grep -q 'aside class="tree" aria-label="[^"]*" data-drawer="" data-collapsed=""' "$tmp/page.out" \
  && pass "the single-file page carries a collapsed tree drawer" \
  || bad "the single-file page carries a collapsed tree drawer" "$(grep -o '<aside[^>]*>' "$tmp/page.out" | head -n 1)"
grep -q '<script src="/__assets/[0-9a-f]*/directory.js" defer></script>' "$tmp/page.out" \
  && pass "the browser page ships its tree bundle" \
  || bad "the browser page ships its tree bundle"
grep -q 'window.__openxTree=' "$tmp/page.out" && ! grep -q '"mode":' "$tmp/page.out" \
  && pass "the unified tree boots without a mode switch" \
  || bad "the unified tree boots without a mode switch"
grep -q '"selected":"notes.txt"' "$tmp/page.out" \
  && pass "the single-file tree marks the open file" \
  || bad "the single-file tree marks the open file"
grep -q 'data-item-path="notes.txt"' "$tmp/page.out" \
  && grep -q 'data-item-path="page.html"' "$tmp/page.out" \
  && pass "the single-file tree lists the containing folder" \
  || bad "the single-file tree lists the containing folder"
grep -q 'class="sessions-drawer"' "$tmp/page.out" \
  && pass "the single-file page carries the sessions entry" \
  || bad "the single-file page carries the sessions entry"
grep -q 'class="session-link"[^>]*aria-current="page"' "$tmp/page.out" \
  && pass "the sessions list marks the current file entry" \
  || bad "the sessions list marks the current file entry"
notes_tree=$(req -b "$jar" "$origin/__tree/$notes_id/")
printf '%s' "$notes_tree" | grep -q '"notes.txt"' \
  && pass "a file entry's tree expands the containing folder" \
  || bad "a file entry's tree expands the containing folder" "$(printf '%s' "$notes_tree" | head -c 200)"
printf '%s' "$notes_tree" | grep -q '"editable"' \
  && bad "a file entry's tree is read-only" \
  || pass "a file entry's tree is read-only"

if grep -q "$token" "$tmp/rt/openx.log" 2>/dev/null; then
  bad "log has no token after tokenised requests"
else
  pass "log has no token after tokenised requests"
fi

tokenless=${path}
got=$(code -b "$jar" "$tokenless")
[ "$got" = "200" ] && pass "the cookie authorises the token-free URL" || bad "the cookie authorises the token-free URL" "got $got"

# --- types ----------------------------------------------------------------
# A text file is the text viewer's page on a navigation; the same URL without
# one still serves the file's own bytes, which is the `curl` contract.
got=$(req -o /dev/null -w '%{http_code} %{content_type}' -b "$jar" -H 'Sec-Fetch-Dest: document' "$tokenless")
case $got in
  "200 text/html"*) pass "plain text is rendered as a page" ;;
  *) bad "plain text is rendered as a page" "$got" ;;
esac
req -o "$tmp/raw.out" -b "$jar" "$tokenless"
[ "$(cat "$tmp/raw.out")" = "hello
world" ] && pass "the same text URL serves the raw bytes without a navigation" \
  || bad "the same text URL serves the raw bytes without a navigation" "$(cat "$tmp/raw.out")"
disp=$(req -o /dev/null -D - -b "$jar" -H 'Sec-Fetch-Dest: document' "$tokenless" | tr -d '\r' | sed -n 's/^[Cc]ontent-[Dd]isposition: //p')
case $disp in
  inline*) pass "plain text is inline" ;;
  *) bad "plain text is inline" "$disp" ;;
esac

bin_url=$(OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" --no-open --port "$port" data.bin 2>/dev/null | head -n 1)
bin_path=${bin_url%%\?*}
got=$(req -o /dev/null -w '%{http_code} %{content_type}' -b "$jar" "$bin_path")
case $got in
  "200 application/octet-stream"*) pass "unknown binary is octet-stream" ;;
  *) bad "unknown binary is octet-stream" "$got" ;;
esac
got=$(req -o "$tmp/bin-page.html" -w '%{http_code} %{content_type}' -b "$jar" -H 'Sec-Fetch-Dest: document' "$bin_path")
case $got in
  "200 text/html"*) pass "unknown binary shows the download page" ;;
  *) bad "unknown binary shows the download page" "$got" ;;
esac
grep -q 'class="download-button" href="data.bin?download=1"' "$tmp/bin-page.html" \
  && pass "the download page links the attachment" || bad "the download page links the attachment"
got=$(req -o "$tmp/bin-download.out" -w '%{http_code} %{content_type}' -b "$jar" -H 'Sec-Fetch-Dest: document' "$bin_path?download=1")
case $got in
  "200 application/octet-stream"*) pass "unknown binary downloads with the query" ;;
  *) bad "unknown binary downloads with the query" "$got" ;;
esac
cmp -s "$tmp/bin-download.out" "$tmp/work/data.bin" && pass "the download returns the raw bytes" || bad "the download returns the raw bytes"
disp=$(req -o /dev/null -D - -b "$jar" -H 'Sec-Fetch-Dest: document' "$bin_path?download=1" | tr -d '\r' | sed -n 's/^[Cc]ontent-[Dd]isposition: //p')
case $disp in
  attachment*) pass "unknown binary downloads" ;;
  *) bad "unknown binary downloads" "$disp" ;;
esac

html_url=$(OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" --no-open --port "$port" page.html 2>/dev/null | head -n 1)
html_path=${html_url%%\?*}
got=$(req -o "$tmp/html.out" -w '%{http_code} %{content_type}' -b "$jar" -H 'Sec-Fetch-Dest: document' "$html_path")
case $got in
  "200 text/html"*) pass "html keeps its own type" ;;
  *) bad "html keeps its own type" "$got" ;;
esac
grep -q '<iframe class="native-frame" src="page.html"' "$tmp/html.out" \
  && pass "html navigation gets the native frame page" \
  || bad "html navigation gets the native frame page" "$(grep -o '<iframe[^>]*>' "$tmp/html.out")"
grep -q '<body class="browser native frame">' "$tmp/html.out" \
  && pass "the html frame page fills the viewport" \
  || bad "the html frame page fills the viewport" "$(grep -o '<body[^>]*>' "$tmp/html.out")"
req -o "$tmp/html.raw" -b "$jar" -H 'Sec-Fetch-Dest: iframe' "$html_path"
grep -q '<h1>inline html</h1>' "$tmp/html.raw" && pass "html is served as written" || bad "html is served as written"
got=$(req -o "$tmp/html-bare.out" -w '%{http_code} %{content_type}' -b "$jar" -H 'Sec-Fetch-Dest: document' "$html_path?shell=0")
case $got in
  "200 text/html"*) pass "shell=0 on html serves the file itself" ;;
  *) bad "shell=0 on html serves the file itself" "$got" ;;
esac
grep -q '<h1>inline html</h1>' "$tmp/html-bare.out" \
  && pass "shell=0 html is the file's own markup" \
  || bad "shell=0 html is the file's own markup"
if grep -q '<header class="browser-bar"\|<iframe class="native-frame"' "$tmp/html-bare.out"; then
  bad "shell=0 html carries no viewer shell"
else
  pass "shell=0 html carries no viewer shell"
fi
# A remote script is admitted by the served-file policy and nothing else moves:
# the frame loads the file itself, which keeps its own bytes and policy.
cdn_url=$(OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" --no-open --port "$port" report-cdn.html 2>/dev/null | head -n 1)
cdn_path=${cdn_url%%\?*}
cdn_page=$(req -o "$tmp/cdn.page" -H 'Sec-Fetch-Dest: document' -b "$jar" "$cdn_path")
grep -q '<iframe class="native-frame" src="report-cdn.html"' "$tmp/cdn.page" \
  && pass "html with a remote script is framed too" \
  || bad "html with a remote script is framed too" "$(grep -o '<iframe[^>]*>' "$tmp/cdn.page")"
cdn_headers=$(req -D - -o "$tmp/cdn.out" -H 'Sec-Fetch-Dest: iframe' -b "$jar" "$cdn_path" | tr -d '\r')
case $(printf '%s' "$cdn_headers" | sed -n 's/^[Cc]ontent-[Tt]ype: //p') in
  text/html*) pass "html with a remote script keeps its own type" ;;
  *) bad "html with a remote script keeps its own type" "$(printf '%s' "$cdn_headers" | grep -i '^content-type:')" ;;
esac
grep -q 'src="https://cdn.example.com/chart.js"' "$tmp/cdn.out" && pass "the remote script tag is served as written" || bad "the remote script tag is served as written"
printf '%s' "$cdn_headers" | grep -qiF "content-security-policy: script-src 'self' 'unsafe-inline' https:; object-src 'none'; base-uri 'self'; form-action 'self'" \
  && pass "the served html csp admits https scripts" || bad "the served html csp admits https scripts" "$(printf '%s' "$cdn_headers" | grep -i content-security-policy)"

# --- code and text pages ---------------------------------------------------
# A navigation of a source file is the text viewer's page: line numbers, token
# spans for the extension's grammar and the entry's change stream. The same URL
# without a navigation keeps the file's bytes and its reported type.
printf 'const answer: number = 42;\n// note\n' >"$tmp/work/app.ts"
ts_url=$(OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" --no-open --port "$port" app.ts 2>/dev/null | head -n 1)
ts_path=${ts_url%%\?*}
got=$(req -o "$tmp/ts.html" -w '%{http_code} %{content_type}' -b "$jar" -H 'Sec-Fetch-Dest: document' "$ts_path")
case $got in
  "200 text/html"*) pass "a source file is rendered as a page" ;;
  *) bad "a source file is rendered as a page" "$got" ;;
esac
grep -q '<span class="token keyword">const</span>' "$tmp/ts.html" \
  && pass "the grammar is highlighted on the server" || bad "the grammar is highlighted on the server"
tr '\n' '|' <"$tmp/ts.html" >"$tmp/ts.flat"
grep -q 'aria-hidden="true">1|2</pre>' "$tmp/ts.flat" \
  && pass "every line of the file carries its number" || bad "every line of the file carries its number"
grep -q 'class="language-typescript"' "$tmp/ts.html" \
  && pass "the extension names the grammar" || bad "the extension names the grammar"
grep -q '<script src="/__assets/[0-9a-f]*/directory.js" defer></script>' "$tmp/ts.html" \
  && pass "the code page ships the tree bundle" \
  || bad "the code page ships the tree bundle"
grep -q 'aside.tree\[data-drawer\] .tree-handle' "$tmp/ts.html" && pass "the single-file page carries the tree drawer" \
  || bad "the single-file page carries the tree drawer"
grep -q '/__assets/[0-9a-f]*/directory.js' "$tmp/ts.html" && pass "the single-file page loads the tree bundle" \
  || bad "the single-file page loads the tree bundle"
grep -q 'class="sessions-drawer"' "$tmp/ts.html" && pass "the single-file page carries the sessions entry" \
  || bad "the single-file page carries the sessions entry"
grep -q '__events' "$tmp/ts.html" && pass "the code page carries the change stream" \
  || bad "the code page carries the change stream"
raw_type=$(req -o "$tmp/ts.raw" -w '%{content_type}' -b "$jar" "$ts_path")
case $raw_type in
  text/javascript*) pass "a non-navigation keeps the reported type" ;;
  *) bad "a non-navigation keeps the reported type" "$raw_type" ;;
esac
cmp -s "$tmp/work/app.ts" "$tmp/ts.raw" && pass "a non-navigation gets the original bytes" \
  || bad "a non-navigation gets the original bytes"
code_head=$(req -I -b "$jar" -H 'Sec-Fetch-Dest: document' -o /dev/null -w '%{http_code} %{content_type}' "$ts_path")
case $code_head in
  "200 text/html"*) pass "HEAD on a code page answers the page headers" ;;
  *) bad "HEAD on a code page answers the page headers" "$code_head" ;;
esac
code_head_headers=$(req -I -b "$jar" -H 'Sec-Fetch-Dest: document' -D - -o /dev/null "$ts_path" | tr -d '\r')
if printf '%s' "$code_head_headers" | grep -qi '^content-length: '; then
  bad "HEAD on a streamed code page omits the length" "$code_head_headers"
else
  pass "HEAD on a streamed code page omits the length"
fi
got=$(req -o "$tmp/ts-bare.html" -w '%{http_code} %{content_type}' -b "$jar" -H 'Sec-Fetch-Dest: document' "$ts_path?shell=0")
case $got in
  "200 text/html"*) pass "shell=0 on code renders the code page" ;;
  *) bad "shell=0 on code renders the code page" "$got" ;;
esac
grep -q '<span class="token keyword">const</span>' "$tmp/ts-bare.html" \
  && pass "shell=0 keeps the highlighted code" \
  || bad "shell=0 keeps the highlighted code"
if grep -q '<header class="browser-bar"\|<aside class="tree"\|<file-tree-container\|class="sessions-drawer"' "$tmp/ts-bare.html"; then
  bad "shell=0 drops the code page shell"
else
  pass "shell=0 drops the code page shell"
fi

# an extension nothing claims is escaped text with numbers and no grammar
printf 'plain <b>text</b>\n' >"$tmp/work/sample.zzz"
zzz_url=$(OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" --no-open --port "$port" sample.zzz 2>/dev/null | head -n 1)
zzz_path=${zzz_url%%\?*}
req -o "$tmp/zzz.html" -b "$jar" -H 'Sec-Fetch-Dest: document' "$zzz_path"
grep -q '&lt;b&gt;text&lt;/b&gt;' "$tmp/zzz.html" && pass "an unknown extension is escaped text" \
  || bad "an unknown extension is escaped text"
grep -q 'class="language-' "$tmp/zzz.html" && bad "an unknown extension has no grammar" \
  || pass "an unknown extension has no grammar"
grep -q 'aria-hidden="true">1</pre>' "$tmp/zzz.html" && pass "an unknown extension still has a line number" \
  || bad "an unknown extension still has a line number"

# a diff extension keeps the added and removed lines visible
printf -- '--- a\n+++ b\n-old\n+new\n' >"$tmp/work/change.diff"
diff_url=$(OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" --no-open --port "$port" change.diff 2>/dev/null | head -n 1)
diff_path=${diff_url%%\?*}
req -o "$tmp/diff.html" -b "$jar" -H 'Sec-Fetch-Dest: document' "$diff_path"
grep -q 'token inserted-sign' "$tmp/diff.html" && pass "a diff marks the added line" \
  || bad "a diff marks the added line"

# an empty file says so rather than showing a blank page
: >"$tmp/work/empty.log"
empty_url=$(OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" --no-open --port "$port" empty.log 2>/dev/null | head -n 1)
empty_path=${empty_url%%\?*}
got=$(req -o "$tmp/empty.html" -w '%{http_code} %{content_type}' -b "$jar" -H 'Sec-Fetch-Dest: document' "$empty_path")
case $got in
  "200 text/html"*) pass "an empty file is still a page" ;;
  *) bad "an empty file is still a page" "$got" ;;
esac
grep -q 'This file is empty.' "$tmp/empty.html" && pass "an empty file says it is empty" \
  || bad "an empty file says it is empty"

# a file past the old 4 MiB cap still renders as a page, streamed from disk
head -c 4194305 /dev/zero | tr '\0' 'a' >"$tmp/work/big.txt"
big_url=$(OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" --no-open --port "$port" big.txt 2>/dev/null | head -n 1)
big_path=${big_url%%\?*}
got=$(req -o /dev/null -w '%{http_code} %{content_type}' -b "$jar" -H 'Sec-Fetch-Dest: document' "$big_path")
case $got in
  "200 text/html"*) pass "a large text file is rendered as a page" ;;
  *) bad "a large text file is rendered as a page" "$got" ;;
esac

# A .sql is reported as application/x-sql, which is not a text/* type, so the
# extension has to decide: it is the text page, not a download.
printf 'select 1;\n' >"$tmp/work/report.sql"
sql_url=$(OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" --no-open --port "$port" report.sql 2>/dev/null | head -n 1)
sql_path=${sql_url%%\?*}
got=$(req -o /dev/null -w '%{http_code} %{content_type}' -b "$jar" -H 'Sec-Fetch-Dest: document' "$sql_path")
case $got in
  "200 text/html"*) pass "a sql file is rendered as a page" ;;
  *) bad "a sql file is rendered as a page" "$got" ;;
esac

# A page can be larger than the file it came from, because every token becomes
# a span. It still streams instead of falling back to the raw bytes.
yes 'const x = 1;' | head -c 3900000 >"$tmp/work/spans.ts"
spans_url=$(OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" --no-open --port "$port" spans.ts 2>/dev/null | head -n 1)
spans_path=${spans_url%%\?*}
got=$(req -o /dev/null -w '%{http_code} %{content_type}' -b "$jar" -H 'Sec-Fetch-Dest: document' "$spans_path")
case $got in
  "200 text/html"*) pass "a large highlighted code page streams without a cap" ;;
  *) bad "a large highlighted code page streams without a cap" "$got" ;;
esac

# --- csv and tsv tables ----------------------------------------------------
# A navigation of a csv is a table: the first row is the header, a quoted comma
# stays in its cell, a doubled quote is one quote, and a quoted newline does not
# split the row. The same URL without a navigation still serves the bytes.
printf 'name,note\r\n"Smith, John","He said ""hi"""\r\nAda,"two\r\nlines"\r\n' >"$tmp/work/people.csv"
csv_url=$(OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" --no-open --port "$port" people.csv 2>/dev/null | head -n 1)
csv_path=${csv_url%%\?*}
got=$(req -o "$tmp/csv.html" -w '%{http_code} %{content_type}' -b "$jar" -H 'Sec-Fetch-Dest: document' "$csv_path")
case $got in
  "200 text/html"*) pass "a csv is rendered as a table" ;;
  *) bad "a csv is rendered as a table" "$got" ;;
esac
grep -q '<th>name</th><th>note</th>' "$tmp/csv.html" && pass "the first row is the header" \
  || bad "the first row is the header"
grep -q '<td>Smith, John</td>' "$tmp/csv.html" && pass "a quoted comma stays in its cell" \
  || bad "a quoted comma stays in its cell"
grep -q '<td>He said &quot;hi&quot;</td>' "$tmp/csv.html" && pass "a doubled quote is one quote" \
  || bad "a doubled quote is one quote"
tr '\n' '|' <"$tmp/csv.html" >"$tmp/csv.flat"
grep -q '<td>two|lines</td>' "$tmp/csv.flat" && pass "a quoted newline keeps the row whole" \
  || bad "a quoted newline keeps the row whole"
tr -d '\r' <"$tmp/csv.html" | cmp -s - "$tmp/csv.html" && pass "CRLF does not reach the page" \
  || bad "CRLF does not reach the page"
csv_type=$(req -o "$tmp/csv.raw" -w '%{content_type}' -b "$jar" "$csv_path")
case $csv_type in
  text/csv*) pass "a non-navigation keeps the csv type" ;;
  *) bad "a non-navigation keeps the csv type" "$csv_type" ;;
esac
cmp -s "$tmp/work/people.csv" "$tmp/csv.raw" && pass "a non-navigation gets the original csv bytes" \
  || bad "a non-navigation gets the original csv bytes"
csv_head=$(req -I -b "$jar" -H 'Sec-Fetch-Dest: document' -o /dev/null -w '%{http_code} %{content_type}' "$csv_path")
case $csv_head in
  "200 text/html"*) pass "HEAD on a csv table answers the page headers" ;;
  *) bad "HEAD on a csv table answers the page headers" "$csv_head" ;;
esac
csv_head_headers=$(req -I -b "$jar" -H 'Sec-Fetch-Dest: document' -D - -o /dev/null "$csv_path" | tr -d '\r')
if printf '%s' "$csv_head_headers" | grep -qi '^content-length: '; then
  bad "HEAD on a streamed csv omits the length" "$csv_head_headers"
else
  pass "HEAD on a streamed csv omits the length"
fi

# a tsv shares the page, split on its own separator
printf 'a\tb\n1\t2\n' >"$tmp/work/sample.tsv"
tsv_url=$(OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" --no-open --port "$port" sample.tsv 2>/dev/null | head -n 1)
tsv_path=${tsv_url%%\?*}
req -o "$tmp/tsv.html" -b "$jar" -H 'Sec-Fetch-Dest: document' "$tsv_path"
grep -q '<td>1</td><td>2</td>' "$tmp/tsv.html" && pass "a tsv splits on its tab" \
  || bad "a tsv splits on its tab"

# a large csv becomes a streamed table, not a fallback to text
head -c 4194305 /dev/zero | tr '\0' 'a' >"$tmp/work/big.csv"
big_csv_url=$(OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" --no-open --port "$port" big.csv 2>/dev/null | head -n 1)
big_csv_path=${big_csv_url%%\?*}
got=$(req -o /dev/null -w '%{http_code} %{content_type}' -b "$jar" -H 'Sec-Fetch-Dest: document' "$big_csv_path")
case $got in
  "200 text/html"*) pass "a large csv is rendered as a table" ;;
  *) bad "a large csv is rendered as a table" "$got" ;;
esac

# --- notebook pages -------------------------------------------------------
# A navigation of a .ipynb is the notebook page: the stored cells in the order
# they were written, the code highlighted and the outputs inline. The same URL
# without a navigation still returns the JSON bytes, which the scripts read.
cat >"$tmp/work/analysis.ipynb" <<'NB'
{"cells":[
 {"cell_type":"markdown","metadata":{},"source":["# Notebook heading\n","\n","Markdown *body*.\n"]},
 {"cell_type":"code","execution_count":1,"metadata":{},"outputs":[
  {"output_type":"stream","name":"stdout","text":["hello from the cell\n"]},
  {"output_type":"execute_result","execution_count":1,"metadata":{},"data":{"text/plain":["42"]}},
  {"output_type":"display_data","metadata":{},"data":{"image/png":"iVBORw0KGgo=","text/plain":["<Figure>"]}},
  {"output_type":"error","ename":"ValueError","evalue":"boom","traceback":["ValueError: boom"]}
 ],"source":["print('hi')\n"]},
 {"cell_type":"raw","metadata":{},"source":["raw text <b>here</b>\n"]}
],"metadata":{"language_info":{"name":"python"}},"nbformat":4,"nbformat_minor":5}
NB
nb_url=$(OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" --no-open --port "$port" analysis.ipynb 2>/dev/null | head -n 1)
nb_path=${nb_url%%\?*}
got=$(req -o "$tmp/nb.html" -w '%{http_code} %{content_type}' -b "$jar" -H 'Sec-Fetch-Dest: document' "$nb_path")
case $got in
  "200 text/html"*) pass "a notebook is rendered as a page" ;;
  *) bad "a notebook is rendered as a page" "$got" ;;
esac
tr '\n' '|' <"$tmp/nb.html" >"$tmp/nb.flat"
grep -q '<h1>Notebook heading</h1>' "$tmp/nb.html" && pass "a markdown cell is rendered" \
  || bad "a markdown cell is rendered"
grep -q 'class="language-python"' "$tmp/nb.html" && pass "a code cell is highlighted in python" \
  || bad "a code cell is highlighted in python"
grep -q 'hello from the cell' "$tmp/nb.html" && pass "a stream output is shown" \
  || bad "a stream output is shown"
grep -q '<pre class="output">42</pre>' "$tmp/nb.html" && pass "a text result is shown" \
  || bad "a text result is shown"
grep -q 'src="data:image/png;base64,iVBORw0KGgo="' "$tmp/nb.html" && pass "a png is inlined" \
  || bad "a png is inlined"
grep -q 'ValueError: boom' "$tmp/nb.html" && pass "an error output is shown" \
  || bad "an error output is shown"
grep -q 'raw text &lt;b&gt;here&lt;/b&gt;' "$tmp/nb.html" && pass "a raw cell is escaped text" \
  || bad "a raw cell is escaped text"
grep -q 'Notebook heading.*Markdown .*<pre class="source">' "$tmp/nb.flat" \
  && pass "the cells keep the order they were written in" \
  || bad "the cells keep the order they were written in"
grep -q '<script src="/__assets/[0-9a-f]*/directory.js" defer></script>' "$tmp/nb.html" \
  && pass "the notebook page ships the tree bundle" \
  || bad "the notebook page ships the tree bundle"
grep -q '__events' "$tmp/nb.html" && pass "the notebook page carries the change stream" \
  || bad "the notebook page carries the change stream"
raw_nb_type=$(req -o "$tmp/nb.raw" -w '%{content_type}' -b "$jar" "$nb_path")
case $raw_nb_type in
  application/octet-stream*|application/json*) pass "a non-navigation keeps the notebook's own type" ;;
  *) bad "a non-navigation keeps the notebook's own type" "$raw_nb_type" ;;
esac
cmp -s "$tmp/work/analysis.ipynb" "$tmp/nb.raw" && pass "a non-navigation gets the notebook's raw json" \
  || bad "a non-navigation gets the notebook's raw json"
nb_head=$(req -I -o /dev/null -w '%{http_code} %{content_type}' -b "$jar" -H 'Sec-Fetch-Dest: document' "$nb_path")
case $nb_head in
  "200 text/html"*) pass "HEAD on a notebook answers the page headers" ;;
  *) bad "HEAD on a notebook answers the page headers" "$nb_head" ;;
esac
nb_head_headers=$(req -I -b "$jar" -H 'Sec-Fetch-Dest: document' -D - -o /dev/null "$nb_path" | tr -d '\r')
if printf '%s' "$nb_head_headers" | grep -qi '^content-length: '; then
  bad "HEAD on a streamed notebook omits the length" "$nb_head_headers"
else
  pass "HEAD on a streamed notebook omits the length"
fi

# a large unreadable notebook is still the notebook page, not a text fallback
head -c 4194305 /dev/zero | tr '\0' 'a' >"$tmp/work/huge.ipynb"
huge_nb_url=$(OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" --no-open --port "$port" huge.ipynb 2>/dev/null | head -n 1)
huge_nb_path=${huge_nb_url%%\?*}
got=$(req -o "$tmp/huge-nb.html" -w '%{http_code} %{content_type}' -b "$jar" -H 'Sec-Fetch-Dest: document' "$huge_nb_path")
case $got in
  "200 text/html"*) pass "a large unreadable notebook is still a page" ;;
  *) bad "a large unreadable notebook is still a page" "$got" ;;
esac
grep -q 'This notebook could not be read.' "$tmp/huge-nb.html" && pass "a large unreadable notebook says so" \
  || bad "a large unreadable notebook says so"

# --- markdown rendering ---------------------------------------------------
md_url=$(OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" --no-open --port "$port" readme.md 2>/dev/null | head -n 1)
md_path=$(printf '%s' "$md_url" | cut -d'?' -f1)
got=$(req -D "$tmp/md.headers" -o "$tmp/md.out" -w '%{http_code} %{content_type}' -b "$jar" -H 'Sec-Fetch-Dest: document' "$md_path")
case $got in
  "200 text/html"*) pass "markdown is rendered as html" ;;
  *) bad "markdown is rendered as html" "$got" ;;
esac
grep -q '<h1>Heading One</h1>' "$tmp/md.out" && pass "markdown heading is rendered" || bad "markdown heading is rendered"
grep -q '<title>Heading One</title>' "$tmp/md.out" && pass "the title comes from the first heading" || bad "the title comes from the first heading"
got=$(req -o "$tmp/md-iframe.out" -w '%{http_code} %{content_type}' -b "$jar" -H 'Sec-Fetch-Dest: iframe' "$md_path")
case $got in
  "200 text/html"*) pass "a framed markdown link renders a page" ;;
  *) bad "a framed markdown link renders a page" "$got" ;;
esac
grep -q '<h1>Heading One</h1>' "$tmp/md-iframe.out" \
  && pass "a framed markdown link renders the markdown" \
  || bad "a framed markdown link renders the markdown"
if grep -q '<header class="browser-bar"\|<aside class="tree"\|<file-tree-container\|class="sessions-drawer"' "$tmp/md-iframe.out"; then
  bad "a framed markdown link does not nest the viewer shell"
else
  pass "a framed markdown link does not nest the viewer shell"
fi
got=$(req -o "$tmp/md-bare.out" -w '%{http_code} %{content_type}' -b "$jar" -H 'Sec-Fetch-Dest: document' "$md_path?shell=0")
case $got in
  "200 text/html"*) pass "shell=0 on markdown renders a page" ;;
  *) bad "shell=0 on markdown renders a page" "$got" ;;
esac
grep -q '<h1>Heading One</h1>' "$tmp/md-bare.out" \
  && pass "shell=0 keeps the rendered markdown" \
  || bad "shell=0 keeps the rendered markdown"
if grep -q '<header class="browser-bar"\|<aside class="tree"\|<file-tree-container\|class="sessions-drawer"' "$tmp/md-bare.out"; then
  bad "shell=0 drops the viewer shell"
else
  pass "shell=0 drops the viewer shell"
fi
got=$(req -o "$tmp/md-fetch.out" -w '%{http_code} %{content_type}' -b "$jar" "$md_path")
case $got in
  "200 text/markdown"*)
    cmp -s "$tmp/work/readme.md" "$tmp/md-fetch.out" \
      && pass "a plain fetch of markdown keeps the file's bytes" \
      || bad "a plain fetch of markdown keeps the file's bytes" ;;
  *) bad "a plain fetch of markdown keeps the file's bytes" "$got" ;;
esac
req -D "$tmp/md-dl.headers" -o "$tmp/md-dl.out" -b "$jar" -H 'Sec-Fetch-Dest: document' "$md_path?download=1"
grep -qi '^content-disposition: attachment' "$tmp/md-dl.headers" && cmp -s "$tmp/work/readme.md" "$tmp/md-dl.out" \
  && pass "markdown downloads with the query" || bad "markdown downloads with the query"
grep -q '<ul>' "$tmp/md.out" && grep -q '<li>alpha</li>' "$tmp/md.out" && pass "lists keep their structure" || bad "lists keep their structure"
grep -q '<table>' "$tmp/md.out" && grep -q '<th>a</th>' "$tmp/md.out" && pass "tables keep their structure" || bad "tables keep their structure"
grep -q 'class="language-js"' "$tmp/md.out" && pass "fenced code carries a language class" || bad "fenced code carries a language class"
grep -q 'class="token keyword">let</span>' "$tmp/md.out" && pass "a fence is highlighted in the daemon" || bad "a fence is highlighted in the daemon"
grep -q 'prism\.js' "$tmp/md.out" && bad "the page ships no highlighter" || pass "the page ships no highlighter"
grep -q '&lt;script>alert(1)&lt;/script>' "$tmp/md.out" && pass "disallowed raw html is escaped" || bad "disallowed raw html is escaped"
grep -q '<b>bold</b>' "$tmp/md.out" && pass "allowed raw html renders" || bad "allowed raw html renders"
grep -q '<script>alert(1)</script>' "$tmp/md.out" && bad "raw html does not execute" || pass "raw html does not execute"
grep -q 'href="#"' "$tmp/md.out" && pass "a javascript: link is neutralised" || bad "a javascript: link is neutralised"
grep -q 'href="https://example.com/x"' "$tmp/md.out" && pass "an ordinary link passes" || bad "an ordinary link passes"
grep -q 'src="https\?://' "$tmp/md.out" && bad "no external script is referenced" || pass "no external script is referenced"
grep -q 'src="//' "$tmp/md.out" && bad "no protocol-relative script is referenced" || pass "no protocol-relative script is referenced"
grep -qi '<link[^>]*rel="stylesheet"' "$tmp/md.out" && bad "no external stylesheet is referenced" || pass "no external stylesheet is referenced"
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
head_plain=$(req -I -o /dev/null -w '%{http_code} %{content_type}' -b "$jar" "$md_path")
case $head_plain in
  "200 text/html"*) pass "head on markdown without fetch metadata answers the page" ;;
  *) bad "head on markdown without fetch metadata answers the page" "$head_plain" ;;
esac
head_headers=$(req -I -D - -o /dev/null -b "$jar" -H 'Sec-Fetch-Dest: document' "$md_path" | tr -d '\r')
if printf '%s' "$head_headers" | grep -qi '^content-length: '; then
  bad "head on markdown omits the streamed length" "$head_headers"
else
  pass "head on markdown omits the streamed length"
fi
if tr -d '\r' <"$tmp/md.headers" | grep -qi '^content-length: '; then
  bad "a streamed markdown page omits the length"
else
  pass "a streamed markdown page omits the length"
fi
upper_url=$(OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" --no-open --port "$port" UPPER.MD 2>/dev/null | head -n 1)
upper_path=$(printf '%s' "$upper_url" | cut -d'?' -f1)
got=$(req -o "$tmp/upper.out" -w '%{http_code} %{content_type}' -b "$jar" -H 'Sec-Fetch-Dest: document' "$upper_path")
case $got in
  "200 text/html"*) grep -q '<h1>Upper Case</h1>' "$tmp/upper.out" && pass "the extension match ignores case" || bad "the extension match ignores case" "body" ;;
  *) bad "the extension match ignores case" "$got" ;;
esac

# A large document streams its page instead of falling back to its bytes.
mkdir -p "$tmp/work/huge"
awk 'BEGIN { for (i = 0; i < 500000; i++) print "- line " i }' >"$tmp/work/huge/big.md"
huge_url=$(OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" --no-open --port "$port" huge/big.md 2>/dev/null | head -n 1)
huge_path=${huge_url%%\?*}
got=$(req -o /dev/null -w '%{http_code} %{content_type}' -b "$jar" -H 'Sec-Fetch-Dest: document' "$huge_path")
case $got in
  "200 text/html"*) pass "a large markdown document is rendered as a page" ;;
  *) bad "a large markdown document is rendered as a page" "$got" ;;
esac
got=$(req -o /dev/null -w '%{http_code} %{content_type}' -b "$jar" -H 'Accept: text/html' "$huge_path")
case $got in
  "200 text/html"*) pass "the same document is a page with Accept: text/html too" ;;
  *) bad "the same document is a page with Accept: text/html too" "$got" ;;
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
grep -q "<script src=\"/__assets/$asset_build/pele.js\" defer></script>" "$tmp/md.out" \
  && pass "the page loads only the diagram renderer" || bad "the page loads only the diagram renderer"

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
diagram_url=$(OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" --no-open --port "$port" diagram.md 2>/dev/null | head -n 1)
diagram_path=$(printf '%s' "$diagram_url" | cut -d'?' -f1)
req -o "$tmp/diagram.out" -b "$jar" -H 'Sec-Fetch-Dest: document' "$diagram_path"
[ "$(grep -c 'language-mermaid' "$tmp/diagram.out")" -ge 2 ] \
  && pass "both mermaid fences reach the page" || bad "both mermaid fences reach the page"
grep -q 'idPrefix: "md" + index' "$tmp/diagram.out" \
  && pass "each diagram is rendered under its own id prefix" || bad "each diagram is rendered under its own id prefix"
grep -q 'Mermaid render failed' "$tmp/diagram.out" \
  && pass "a broken diagram has a failure notice" || bad "a broken diagram has a failure notice"

# --- directory index ------------------------------------------------------
mkdir -p "$tmp/work/tree/sub" "$tmp/work/tree/chain/one/two" "$tmp/work/tree/with-readme" "$tmp/work/tree/古诗 计划/子层"
printf '# Framed README\n' >"$tmp/work/tree/with-readme/README.md"
printf 'a\n' >"$tmp/work/tree/a.txt"
printf 'inner\n' >"$tmp/work/tree/sub/inner.txt"
printf 'deep\n' >"$tmp/work/tree/chain/one/two/deep.txt"
printf '中文\n' >"$tmp/work/tree/古诗 计划/子层/笔记 #1.md"
printf 'hidden\n' >"$tmp/work/tree/.hidden"
real_tree=$(cd "$tmp/work/tree" && pwd -P)

dir_url=$(OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" --no-open --port "$port" tree 2>/dev/null | head -n 1)
dir_path=${dir_url%%\?*}
dir_id=$(id_of "$dir_url")
case $dir_path in
  "$origin"/*/) pass "a directory prints a slashed index URL" ;;
  *) bad "a directory prints a slashed index URL" "$dir_path" ;;
esac

got=$(req -o "$tmp/index.out" -w '%{http_code} %{content_type}' -b "$jar" -H 'Sec-Fetch-Dest: document' "$dir_path")
case $got in
  "200 text/html"*) pass "the root index is html" ;;
  *) bad "the root index is html" "$got" ;;
esac
grep -q "<title>$(basename "$real_tree")</title>" "$tmp/index.out" && pass "the index title names the folder, not the path" || bad "the index title names the folder, not the path" "$(head -c 300 "$tmp/index.out")"
grep -q "<a href=\"/$dir_id/a.txt\">a.txt</a>" "$tmp/index.out" && pass "the index lists files" || bad "the index lists files"
grep -q "<a href=\"/$dir_id/sub/\">sub/</a>" "$tmp/index.out" && pass "a directory row links to its directory" || bad "a directory row links to its directory"
grep -q "<a href=\"/$dir_id/.hidden\">.hidden</a>" "$tmp/index.out" && pass "hidden entries are listed too" || bad "hidden entries are listed too"
grep -q "/__assets/[0-9a-f]*/directory.js" "$tmp/index.out" && pass "the directory index ships its tree bundle" || bad "the directory index ships its tree bundle"
grep -q 'data-item-flattened-path' "$tmp/index.out" && grep -q 'data-item-path="chain/one/two/"' "$tmp/index.out" \
  && pass "the tree compacts a single-folder chain into one row" || bad "the tree compacts a single-folder chain into one row"
chain_tree=$(req -b "$jar" "$origin/__tree/$dir_id/")
printf '%s' "$chain_tree" | grep -q '"chain/one/two/"' \
  && pass "the tree API carries the chain down to its last folder" \
  || bad "the tree API carries the chain down to its last folder" "$(printf '%s' "$chain_tree" | head -c 200)"
grep -q 'pele.js' "$tmp/index.out" && bad "the directory index ships no diagram renderer" || pass "the directory index ships no diagram renderer"
grep -q 'class="pane-empty"' "$tmp/index.out" && pass "the root index is the directory view" || bad "the root index is the directory view"
grep -q 'class="browser-bar"' "$tmp/index.out" && grep -q 'data-relative="/"' "$tmp/index.out" && grep -q 'class="bar-more"' "$tmp/index.out" \
  && pass "the directory index uses the fixed top bar" || bad "the directory index uses the fixed top bar"
if grep -q 'id="pane-title"' "$tmp/index.out"; then
  bad "the directory index has no file heading in the top bar" "pane-title present"
else
  pass "the directory index has no file heading in the top bar"
fi
grep -q 'class="sessions-drawer"' "$tmp/index.out" && pass "the directory index carries the sessions entry" || bad "the directory index carries the sessions entry"
grep -q 'class="session-link"[^>]*aria-current="page"' "$tmp/index.out" && pass "the sessions list marks the current entry" || bad "the sessions list marks the current entry"

got=$(req -o "$tmp/sub.out" -w '%{http_code}' -b "$jar" -H 'Sec-Fetch-Dest: document' "${dir_path}sub/")
[ "$got" = "200" ] && pass "a subdirectory index is 200" || bad "a subdirectory index is 200" "got $got"
grep -q '<h1>sub</h1>' "$tmp/sub.out" && pass "a subdirectory names itself" || bad "a subdirectory names itself"
grep -q 'data-relative="sub/"' "$tmp/sub.out" && pass "a subdirectory bar names its relative path" || bad "a subdirectory bar names its relative path"
grep -q "<a href=\"/$dir_id/sub/inner.txt\">inner.txt</a>" "$tmp/sub.out" && pass "the subdirectory lists its own children" || bad "the subdirectory lists its own children"

got=$(req -o "$tmp/deep.out" -w '%{http_code}' -b "$jar" -H 'Sec-Fetch-Dest: document' "${dir_path}chain/one/two/deep.txt")
[ "$got" = "200" ] && pass "a deep file page is 200" || bad "a deep file page is 200" "got $got"
grep -q "<a href=\"/$dir_id/chain/\"" "$tmp/deep.out" \
  && grep -q "<a href=\"/$dir_id/chain/one/\"" "$tmp/deep.out" \
  && grep -q "<a href=\"/$dir_id/chain/one/two/\"" "$tmp/deep.out" \
  && pass "the path bar links every ancestor folder" || bad "the path bar links every ancestor folder" "$(grep -o 'class="pane-dir"[^>]*>.*</span></span>' "$tmp/deep.out" | head -c 300)"
grep -q '<span class="pane-dir-name">deep.txt</span>' "$tmp/deep.out" \
  && pass "the path bar keeps the file name as the current item" || bad "the path bar keeps the file name as the current item"
if grep -q '>deep.txt</a>' "$tmp/deep.out"; then
  bad "the path bar never links the file name"
else
  pass "the path bar never links the file name"
fi

cn_path="${dir_path}%E5%8F%A4%E8%AF%97%20%E8%AE%A1%E5%88%92/%E5%AD%90%E5%B1%82/%E7%AC%94%E8%AE%B0%20%231.md"
got=$(req -o "$tmp/cn.out" -w '%{http_code}' -b "$jar" -H 'Sec-Fetch-Dest: document' "$cn_path")
[ "$got" = "200" ] && pass "a Chinese folder file page is 200" || bad "a Chinese folder file page is 200" "got $got"
grep -q "<a href=\"/$dir_id/%E5%8F%A4%E8%AF%97%20%E8%AE%A1%E5%88%92/\"" "$tmp/cn.out" \
  && grep -q "<a href=\"/$dir_id/%E5%8F%A4%E8%AF%97%20%E8%AE%A1%E5%88%92/%E5%AD%90%E5%B1%82/\"" "$tmp/cn.out" \
  && pass "the path bar percent-encodes Chinese and spaced folders" || bad "the path bar percent-encodes Chinese and spaced folders" "$(grep -o 'class="pane-dir"[^>]*>.*</span></span>' "$tmp/cn.out" | head -c 300)"
grep -q '<span class="pane-dir-name">笔记 #1.md</span>' "$tmp/cn.out" \
  && pass "the path bar shows the decoded current file name" || bad "the path bar shows the decoded current file name"
got=$(req -o "$tmp/cn-dir1.out" -w '%{http_code}' -b "$jar" -H 'Sec-Fetch-Dest: document' "${dir_path}%E5%8F%A4%E8%AF%97%20%E8%AE%A1%E5%88%92/")
[ "$got" = "200" ] && grep -q 'data-relative="古诗 计划/"' "$tmp/cn-dir1.out" && grep -q '<h1>古诗 计划</h1>' "$tmp/cn-dir1.out" \
  && pass "path bar links open the linked folder listing" || bad "path bar links open the linked folder listing" "got $got"
got=$(req -o "$tmp/cn-dir2.out" -w '%{http_code}' -b "$jar" -H 'Sec-Fetch-Dest: document' "${dir_path}%E5%8F%A4%E8%AF%97%20%E8%AE%A1%E5%88%92/%E5%AD%90%E5%B1%82/")
[ "$got" = "200" ] && grep -q 'data-relative="古诗 计划/子层/"' "$tmp/cn-dir2.out" && grep -q '<h1>子层</h1>' "$tmp/cn-dir2.out" \
  && pass "a nested path bar link opens its folder listing" || bad "a nested path bar link opens its folder listing" "got $got"

got=$(req -o "$tmp/readme-dir.out" -w '%{http_code} %{content_type}' -b "$jar" -H 'Sec-Fetch-Dest: document' "${dir_path}with-readme/")
case $got in
  "200 text/html"*) pass "a directory README renders at the directory URL" ;;
  *) bad "a directory README renders at the directory URL" "$got" ;;
esac
grep -q '<h1>Framed README</h1>' "$tmp/readme-dir.out" && grep -q '<header class="browser-bar"' "$tmp/readme-dir.out" \
  && pass "a navigated directory README carries the viewer shell" || bad "a navigated directory README carries the viewer shell"
got=$(req -o "$tmp/readme-iframe.out" -w '%{http_code} %{content_type}' -b "$jar" -H 'Sec-Fetch-Dest: iframe' "${dir_path}with-readme/")
case $got in
  "200 text/html"*) pass "a framed directory README renders a page" ;;
  *) bad "a framed directory README renders a page" "$got" ;;
esac
grep -q '<h1>Framed README</h1>' "$tmp/readme-iframe.out" \
  && pass "a framed directory README renders the markdown" \
  || bad "a framed directory README renders the markdown"
if grep -q '<header class="browser-bar"\|<aside class="tree"\|<file-tree-container\|class="sessions-drawer"' "$tmp/readme-iframe.out"; then
  bad "a framed directory README does not nest the viewer shell"
else
  pass "a framed directory README does not nest the viewer shell"
fi

for target in "sub/" "sub/inner.txt" "a.txt"; do
  got=$(code -b "$jar" -H 'Sec-Fetch-Dest: document' "${dir_path}$target")
  [ "$got" = "200" ] && pass "clicking $target is 200" || bad "clicking $target is 200" "got $got"
done

got=$(req -o /dev/null -w '%{http_code} %{redirect_url}' -b "$jar" -H 'Sec-Fetch-Dest: document' "${dir_path}sub")
case $got in
  "200 "*) pass "an un-slashed directory is served directly" ;;
  *) bad "an un-slashed directory is served directly" "$got" ;;
esac
got=$(req -o /dev/null -w '%{http_code}' -I -b "$jar" -H 'Sec-Fetch-Dest: document' "${dir_path}sub")
[ "$got" = "200" ] && pass "HEAD on an un-slashed directory answers 200" || bad "HEAD on an un-slashed directory answers 200" "got $got"

file_id=$(id_of "$url")
got=$(code -b "$jar" -H 'Sec-Fetch-Dest: document' "$origin/$file_id/tree/")
[ "$got" = "200" ] && pass "a file entry browses a subdirectory read-only" || bad "a file entry browses a subdirectory read-only" "got $got"
got=$(code -b "$jar" -H 'Sec-Fetch-Dest: document' "$origin/$file_id/tree")
[ "$got" = "200" ] && pass "a file entry browses an un-slashed subdirectory" || bad "a file entry browses an un-slashed subdirectory" "got $got"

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
  OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" --no-open --port "$port" "$@"
}
cli_cmd() {
  OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" "$@"
}
status_of() {
  OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" status 2>/dev/null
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
printf '%s' "$reg_url" | grep -Eq "^.*/[0-9a-z]{8}/\?token=[0-9a-f]{32}$" && pass "a directory prints its slashed URL" || bad "a directory prints its slashed URL" "$reg_url"
printf '%s' "$deep_url" | grep -Fq "$origin/$reg_id/deep.md?token=" && pass "a path inside a directory entry reuses its id" || bad "a path inside a directory entry reuses its id" "$deep_url"
printf '%s' "$other_url" | grep -Fq "$origin/$reg_id/nested/other.txt?token=" && pass "a deeper path keeps every segment" || bad "a deeper path keeps every segment" "$other_url"
reused_count=$(grep -c '^reused: ' "$tmp/reg.err")
[ "$reused_count" = "2" ] && pass "each reused path is noted on stderr" || bad "each reused path is noted on stderr" "got $reused_count: $(cat "$tmp/reg.err")"
[ "$(grep -c "^reused: $reg_real/" "$tmp/reg.err")" = "2" ] && pass "the reused note names the absolute path" || bad "the reused note names the absolute path" "$(cat "$tmp/reg.err")"

# status: seven tab-separated columns, percent-encoded paths, + lines under the entry
status=$(status_of)
entry_line=$(printf '%s\n' "$status" | awk -F '\t' -v want="$reg_id" '$1 == want')
[ -n "$entry_line" ] && pass "status lists the directory entry" || bad "status lists the directory entry"
[ "$(printf '%s' "$entry_line" | awk -F '\t' '{print NF}')" = "7" ] && pass "an entry line has seven tab-separated columns" || bad "an entry line has seven tab-separated columns" "$entry_line"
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
before_count=$(printf '%s\n' "$(status_of)" | awk -F '\t' 'NF == 7' | wc -l | tr -d ' ')
same=$(cli_reg reg 2>"$tmp/reg2.err")
[ "$same" = "$reg_url" ] && pass "registering the same path returns the same URL" || bad "registering the same path returns the same URL" "$same"
[ ! -s "$tmp/reg2.err" ] && pass "a repeated path is not reported as reused" || bad "a repeated path is not reported as reused" "$(cat "$tmp/reg2.err")"
status2=$(status_of)
after_count=$(printf '%s\n' "$status2" | awk -F '\t' 'NF == 7' | wc -l | tr -d ' ')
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
  "200 text/html"*) pass "a reused text path is rendered, not downloaded" ;;
  *) bad "a reused text path is rendered, not downloaded" "$got" ;;
esac
grep -q 'aria-hidden="true">1</pre>' "$tmp/regother.out" && pass "a reused text path keeps line numbers" \
  || bad "a reused text path keeps line numbers"

# a filename with a space, a # and a % survives the status line
odd_url=$(cli_reg "odd #1%.txt")
odd_id=$(id_of "$odd_url")
odd_line=$(printf '%s\n' "$(status_of)" | awk -F '\t' -v want="$odd_id" '$1 == want')
[ "$(printf '%s' "$odd_line" | awk -F '\t' '{print $2}')" = "$work_real/odd%20%231%25.txt" ] && pass "status percent-encodes a special filename" || bad "status percent-encodes a special filename" "$odd_line"
[ "$(printf '%s' "$odd_line" | awk -F '\t' '{print NF}')" = "7" ] && pass "a special filename keeps seven columns" || bad "a special filename keeps seven columns" "$odd_line"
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
  "$origin"/*) pass "a directory inside a file entry's tree gets its own entry" ;;
  *) bad "a directory inside a file entry's tree gets its own entry" "$solo_sub_url" ;;
esac
got=$(code -b "$jar" -H 'Sec-Fetch-Dest: document' "$(url_path "$solo_sub_url")")
[ "$got" = "200" ] && pass "the directory inside a file entry serves its index" || bad "the directory inside a file entry serves its index" "got $got"
solo_root_url=$(cli_reg solo)
solo_root_id=$(id_of "$solo_root_url")
[ "$solo_root_id" != "$solo_sub_id" ] && [ "$solo_root_id" != "$solo_file_id" ] && pass "registering a parent directory creates its own entry" || bad "registering a parent directory creates its own entry" "$solo_root_url"
got=$(code -b "$jar" -H 'Sec-Fetch-Dest: document' "$origin/$solo_root_id/sub/deep.txt")
[ "$got" = "200" ] && pass "the parent directory serves the file as well" || bad "the parent directory serves the file as well" "got $got"
got=$(code -b "$jar" -H 'Sec-Fetch-Dest: document' "$(url_path "$deep_file_url")")
[ "$got" = "200" ] && pass "registering the parent absorbs nothing" || bad "registering the parent absorbs nothing" "got $got"

# close: the id goes away, a file another entry also covers stays 200
cov_file_url=$(cli_reg cov/c.txt)
cov_file_id=$(id_of "$cov_file_url")
cov_dir_url=$(cli_reg cov)
cov_dir_id=$(id_of "$cov_dir_url")
[ "$cov_file_id" != "$cov_dir_id" ] && pass "a directory over an existing file entry is its own entry" || bad "a directory over an existing file entry is its own entry"
[ "$(code -b "$jar" -H 'Sec-Fetch-Dest: document' "$origin/$cov_file_id/c.txt")" = "200" ] && pass "the file entry serves the file" || bad "the file entry serves the file"
[ "$(code -b "$jar" -H 'Sec-Fetch-Dest: document' "$origin/$cov_dir_id/c.txt")" = "200" ] && pass "the directory entry serves the same file" || bad "the directory entry serves the same file"
close_out=$(cli_cmd close "$cov_file_id" 2>"$tmp/close.err")
rc=$?
[ "$rc" -eq 0 ] && pass "close exits 0" || bad "close exits 0" "rc=$rc $(cat "$tmp/close.err")"
printf '%s' "$close_out" | grep -Fq "closed $cov_file_id" && pass "close names the closed entry" || bad "close names the closed entry" "$close_out"
grep -q 'still served by' "$tmp/close.err" && pass "close says a covered path is still served" || bad "close says a covered path is still served" "$(cat "$tmp/close.err")"
[ "$(code -b "$jar" -H 'Sec-Fetch-Dest: document' "$origin/$cov_file_id/c.txt")" = "404" ] && pass "the closed id is 404" || bad "the closed id is 404"
[ "$(code -b "$jar" -H 'Sec-Fetch-Dest: document' "$origin/$cov_dir_id/c.txt")" = "200" ] && pass "the other entry still serves the file" || bad "the other entry still serves the file"

# close: an unknown id is an error, a mixed batch closes the known ones
cli_cmd close 00000000 >/dev/null 2>"$tmp/close2.err"
rc=$?
[ "$rc" -eq 1 ] && pass "close with an unknown id exits 1" || bad "close with an unknown id exits 1" "rc=$rc"
cli_cmd close --all 00000000 >/dev/null 2>&1
rc=$?
[ "$rc" -eq 2 ] && pass "close --all with an id is a usage error" || bad "close --all with an id is a usage error" "rc=$rc"
cli_cmd close "$cov_dir_id" 00000000 >/dev/null 2>"$tmp/close3.err"
rc=$?
[ "$rc" -eq 1 ] && pass "a mixed close exits 1" || bad "a mixed close exits 1" "rc=$rc"
[ "$(code -b "$jar" -H 'Sec-Fetch-Dest: document' "$origin/$cov_dir_id/c.txt")" = "404" ] && pass "a mixed close still closes the known id" || bad "a mixed close still closes the known id"

# closing a directory revokes the reused paths registered under it
[ "$(code -b "$jar" -H 'Sec-Fetch-Dest: document' "$(url_path "$other_url")")" = "200" ] && pass "a reused path is served before close" || bad "a reused path is served before close"
cli_cmd close "$reg_id" >/dev/null 2>&1
[ "$(code -b "$jar" -H 'Sec-Fetch-Dest: document' "$(url_path "$other_url")")" = "404" ] && pass "closing a directory revokes its reused paths" || bad "closing a directory revokes its reused paths"
[ "$(code -b "$jar" -H 'Sec-Fetch-Dest: document' "$(url_path "$reg_url")")" = "404" ] && pass "closing a directory revokes its root" || bad "closing a directory revokes its root"

# a batch with one bad path publishes nothing
before_count=$(printf '%s\n' "$(status_of)" | awk -F '\t' 'NF == 7' | wc -l | tr -d ' ')
out=$(cli_reg atomic.txt definitely-missing 2>"$tmp/atomic.err")
rc=$?
[ "$rc" -eq 1 ] && pass "a batch with a missing path exits 1" || bad "a batch with a missing path exits 1" "rc=$rc"
[ -z "$out" ] && pass "a failed batch prints no URL" || bad "a failed batch prints no URL" "$out"
after_count=$(printf '%s\n' "$(status_of)" | awk -F '\t' 'NF == 7' | wc -l | tr -d ' ')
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
  "/$file_id/../notes.txt" \
  "/$file_id/%2e%2e%2fnotes.txt" \
  "/$file_id/%2E%2E%2Fnotes.txt" \
  "/$file_id/..%2f..%2fetc%2fpasswd" \
  "/$dir_id/%2e%2e%2f%2e%2e%2fsecret.txt" \
  "/$dir_id/%00x" \
  "/$file_id/%c0%ae%c0%ae/notes.txt" \
  "/$file_id/a.txt%2f" \
  "/f/$file_id/notes.txt" \
  "/d/$dir_id/" \
  "/00000000/notes.txt" \
  "/00000000/"; do
  got=$(req --path-as-is -b "$jar" -o /dev/null -w '%{http_code}' "$origin$raw")
  [ "$got" = "404" ] && pass "404 for $raw" || bad "404 for $raw" "got $got"
done

got=$(req -o /dev/null -w '%{http_code} %{redirect_url}' -b "$jar" -H 'Sec-Fetch-Dest: document' "$origin/$file_id/")
case $got in
  "302 "*"/notes.txt") pass "a file entry's slashed root redirects to the file" ;;
  *) bad "a file entry's slashed root redirects to the file" "$got" ;;
esac

got=$(req -b "$jar" -H 'Sec-Fetch-Dest: document' -o /dev/null -w '%{http_code}' "$dir_path"escape.txt)
[ "$got" = "404" ] && pass 'a symlink that leaves the tree is 404' || bad 'a symlink that leaves the tree is 404' "got $got"
got=$(req -b "$jar" -H 'Sec-Fetch-Dest: document' -o /dev/null -w '%{http_code}' "$dir_path"alias.txt)
[ "$got" = "200" ] && pass 'a symlink that stays inside still serves' || bad 'a symlink that stays inside still serves' "got $got"

if command -v mkfifo >/dev/null 2>&1; then
  mkfifo "$tmp/work/pipe"
  OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" --no-open --port "$port" pipe >"$tmp/fifo.out" 2>"$tmp/fifo.err"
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
    OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" --no-open --port "$port" "$link" >/dev/null 2>"$tmp/link.err"
    rc=$?
    [ "$rc" -eq 1 ] && pass "registering $link exits 1" || bad "registering $link exits 1" "rc=$rc"
  done
else
  bad 'mkfifo is unavailable, FIFO cases were skipped'
fi

OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" --no-open --port "$port" /dev/null >/dev/null 2>"$tmp/dev.err"
rc=$?
[ "$rc" -eq 1 ] && pass 'registering a device exits 1' || bad 'registering a device exits 1' "rc=$rc"
grep -q 'not a regular file or directory' "$tmp/dev.err" && pass 'the device error names the rule' || bad 'the device error names the rule' "$(cat "$tmp/dev.err")"

SOCKSOCK="$tmp/work/sock" "$bun_bin" -e 'const s = Bun.listen({ unix: process.env.SOCKSOCK, socket: { data() {} } }); setTimeout(() => {}, 30000);' >/dev/null 2>&1 &
sock_pid=$!
i=0
while [ ! -S "$tmp/work/sock" ] && [ "$i" -lt 40 ]; do sleep 0.05; i=$((i + 1)); done
OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" --no-open --port "$port" sock >/dev/null 2>"$tmp/sock.err"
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

req -I -b "$jar" -o /dev/null -D "$head_file" "$origin/$file_id"
head_code=$(head -n 1 "$head_file" | tr -d '\r')
case $head_code in
  "HTTP/1.1 302"*) pass 'HEAD /<id> redirects to the slashed entry' ;;
  *) bad 'HEAD /<id> redirects to the slashed entry' "$head_code" ;;
esac
hget location <"$head_file" | grep -Fq "$origin/$file_id/" && pass 'HEAD /<id> keeps the entry id' || bad 'HEAD /<id> keeps the entry id' "$(hget location <"$head_file")"

req -I -b "$jar" -o /dev/null -D "$head_file" "$origin/$file_id/"
head_code=$(head -n 1 "$head_file" | tr -d '\r')
case $head_code in
  "HTTP/1.1 302"*) pass 'HEAD /<id>/ on a file entry redirects to the file' ;;
  *) bad 'HEAD /<id>/ on a file entry redirects to the file' "$head_code" ;;
esac
hget location <"$head_file" | grep -Fq "$origin/$file_id/notes.txt" && pass 'HEAD /<id>/ names the file' || bad 'HEAD /<id>/ names the file' "$(hget location <"$head_file")"

req -I -o /dev/null -D "$head_file" "$origin/$file_id/notes.txt?token=$token"
grep -qi '^location:' "$head_file" && bad 'HEAD with a token does not redirect' "$(cat "$head_file")" || pass 'HEAD with a token does not redirect'
grep -qi '^set-cookie:' "$head_file" && bad 'HEAD with a token sets no cookie' "$(cat "$head_file")" || pass 'HEAD with a token sets no cookie'
hget content-type <"$head_file" | grep -q '^text/plain' && pass 'HEAD with a token still answers the file' || bad 'HEAD with a token still answers the file' "$(hget content-type <"$head_file")"

req -I -b "$jar" -o /dev/null -D "$head_file" "$origin/$dir_id"
head_code=$(head -n 1 "$head_file" | tr -d '\r')
case $head_code in
  "HTTP/1.1 302"*) pass 'HEAD /<id> redirects the directory to its slashed entry' ;;
  *) bad 'HEAD /<id> redirects the directory to its slashed entry' "$head_code" ;;
esac
hget location <"$head_file" | grep -Fq "$origin/$dir_id/" && pass 'HEAD /<id> redirect ends at the directory root' || bad 'HEAD /<id> redirect ends at the directory root' "$(hget location <"$head_file")"

req -I -b "$jar" -o /dev/null -D "$head_file" "$origin/$dir_id/"
head_code=$(head -n 1 "$head_file" | tr -d '\r')
case $head_code in
  "HTTP/1.1 200"*) pass 'HEAD /<id>/ answers the directory index' ;;
  *) bad 'HEAD /<id>/ answers the directory index' "$head_code" ;;
esac
grep -qi '^location:' "$head_file" && bad 'HEAD /<id>/ does not redirect' "$(cat "$head_file")" || pass 'HEAD /<id>/ does not redirect'
hget content-type <"$head_file" | grep -q '^text/html' && pass 'HEAD /<id>/ carries the index type' || bad 'HEAD /<id>/ carries the index type' "$(hget content-type <"$head_file")"
if [ -n "$(hget content-length <"$head_file")" ]; then
  bad 'HEAD /<id>/ omits the streamed length' "$(cat "$head_file")"
else
  pass 'HEAD /<id>/ omits the streamed length'
fi

# --- ranges ---------------------------------------------------------------
printf '%%PDF-1.4\n%%fake body padding padding padding padding padding padding\n' >"$tmp/work/media.pdf"
head -c 65536 /dev/zero >"$tmp/work/clip.mp4"
pdf_url=$(OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" --no-open --port "$port" media.pdf 2>/dev/null | head -n 1)
pdf_path=$(printf '%s' "$pdf_url" | cut -d'?' -f1)
mp4_url=$(OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" --no-open --port "$port" clip.mp4 2>/dev/null | head -n 1)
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

plain_page=$(req -b "$jar" -H 'Sec-Fetch-Dest: document' -o "$tmp/mp4.page" -w '%{http_code} %{content_type}' "$mp4_path")
case $plain_page in
  "200 text/html"*) pass 'a video navigation gets the native player page' ;;
  *) bad 'a video navigation gets the native player page' "$plain_page" ;;
esac
grep -q '<video controls src="clip.mp4"' "$tmp/mp4.page" && pass 'the native page names the video' || bad 'the native page names the video' "$(grep -o '<video[^>]*>' "$tmp/mp4.page")"
plain_headers=$(req -b "$jar" -H 'Sec-Fetch-Dest: video' -D - -o /dev/null "$mp4_path" | tr -d '\r')
printf '%s' "$plain_headers" | grep -qi '^accept-ranges: bytes' && pass 'a plain video GET advertises byte ranges' || bad 'a plain video GET advertises byte ranges' "$plain_headers"
head_headers=$(req -I -b "$jar" "$mp4_path" | tr -d '\r')
printf '%s' "$head_headers" | grep -qi '^accept-ranges: bytes' && pass 'a video HEAD advertises byte ranges too' || bad 'a video HEAD advertises byte ranges too' "$head_headers"
page_headers=$(req -b "$jar" -H 'Sec-Fetch-Dest: document' -D - -o /dev/null "$origin/$dir_id/" | tr -d '\r')
printf '%s' "$page_headers" | grep -qi '^accept-ranges' && bad 'a generated page advertises no byte ranges' "$page_headers" || pass 'a generated page advertises no byte ranges'

# --- attachment and the filename* ----------------------------------------
printf '\000\001BIN' >"$tmp/work/数据 集.bin"
printf 'unknown\n' >"$tmp/work/thing.xyz"
for name in '数据 集.bin' thing.xyz; do
  u=$(OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" --no-open --port "$port" "$name" 2>/dev/null | head -n 1)
  p=$(printf '%s' "$u" | cut -d'?' -f1)
  req -b "$jar" -H 'Sec-Fetch-Dest: document' -o /dev/null -D "$tmp/disp.headers" "$p?download=1"
  grep -qi '^content-disposition: attachment;' "$tmp/disp.headers" && pass "$name downloads" || bad "$name downloads" "$(hget content-disposition <"$tmp/disp.headers")"
done
req -b "$jar" -H 'Sec-Fetch-Dest: document' -o /dev/null -D "$tmp/disp.headers" "$(OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" --no-open --port "$port" '数据 集.bin' 2>/dev/null | head -n 1 | cut -d'?' -f1)?download=1"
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
# --- command surface: ls, url, and the exit-code matrix -------------------
mkdir -p "$tmp/work/cmd"
printf 'one\n' >"$tmp/work/cmd/one.txt"
printf '# cmd doc\n' >"$tmp/work/cmd/doc.md"
printf 'solo\n' >"$tmp/work/cmd-solo.txt"
cmd_dir_url=$(cli_reg cmd)
cmd_dir_id=$(id_of "$cmd_dir_url")
cmd_solo_url=$(cli_reg cmd-solo.txt)
cmd_solo_id=$(id_of "$cmd_solo_url")
reused_cmd_url=$(cli_reg cmd/one.txt)

# ls: the entry lines of status, without the header
ls_out=$(cli_cmd ls 2>"$tmp/ls.err")
rc=$?
[ "$rc" -eq 0 ] && pass "ls exits 0" || bad "ls exits 0" "rc=$rc $(cat "$tmp/ls.err")"
expected_lines=$(status_of | awk -F '\t' 'NF == 7 || $1 == "+"')
[ "$ls_out" = "$expected_lines" ] && pass "ls prints exactly the status entry lines" || bad "ls prints exactly the status entry lines" "ls=$(printf '%s' "$ls_out" | head -n 3)"
printf '%s\n' "$ls_out" | grep -Fq "$cmd_dir_id" && pass "ls lists a registered entry" || bad "ls lists a registered entry" "$ls_out"
printf '%s\n' "$ls_out" | grep -q '^openx ' && bad "ls prints no header" || pass "ls prints no header"
[ -z "$(printf '%s\n' "$ls_out" | awk -F '\t' 'NF != 7 && $1 != "+"')" ] \
  && pass "every ls line is an entry or a reused line" || bad "every ls line is an entry or a reused line" "$ls_out"

# url: the canonical, token-bearing URL of one entry
url_out=$(cli_cmd url "$cmd_dir_id" 2>"$tmp/url.err")
rc=$?
[ "$rc" -eq 0 ] && pass "url exits 0" || bad "url exits 0" "rc=$rc $(cat "$tmp/url.err")"
[ "$url_out" = "$cmd_dir_url" ] && pass "url prints the canonical directory URL" || bad "url prints the canonical directory URL" "got=$url_out want=$cmd_dir_url"
[ "$(printf '%s\n' "$url_out" | wc -l | tr -d ' ')" = "1" ] && pass "url prints exactly one line" || bad "url prints exactly one line" "$url_out"
case $url_out in
  openx:*|*" "*" "*) bad "url keeps its note off stdout" "$url_out" ;;
  *) pass "url keeps its note off stdout" ;;
esac
grep -q 'loopback' "$tmp/url.err" && pass "url notes a loopback daemon on stderr" || bad "url notes a loopback daemon on stderr" "$(cat "$tmp/url.err")"
[ "$(cli_cmd url "$cmd_solo_id" 2>/dev/null)" = "$cmd_solo_url" ] && pass "url prints the canonical file URL" || bad "url prints the canonical file URL"
[ "$(cli_cmd url "$odd_id" 2>/dev/null)" = "$odd_url" ] && pass "url round-trips a percent-encoded name" || bad "url round-trips a percent-encoded name" "$(cli_cmd url "$odd_id" 2>/dev/null)"
[ "$(cli_cmd url "$vanish_id" 2>/dev/null)" = "$vanish_url" ] && pass "url answers for a missing path too" || bad "url answers for a missing path too"
case $(cli_cmd url "$cmd_dir_id" 2>/dev/null) in
  "$origin/$cmd_dir_id/?token="*) pass "url carries the query token" ;;
  *) bad "url carries the query token" "$(cli_cmd url "$cmd_dir_id" 2>/dev/null)" ;;
esac

# url: unknown id, no id, no daemon
cli_cmd url 00000000 >"$tmp/urlbad.out" 2>"$tmp/urlbad.err"
rc=$?
[ "$rc" -eq 1 ] && pass "url with an unknown id exits 1" || bad "url with an unknown id exits 1" "rc=$rc"
[ -s "$tmp/urlbad.out" ] && bad "an unknown id prints nothing on stdout" || pass "an unknown id prints nothing on stdout"
grep -q 'no such entry' "$tmp/urlbad.err" && pass "an unknown id names the miss on stderr" || bad "an unknown id names the miss on stderr" "$(cat "$tmp/urlbad.err")"
cli_cmd url >/dev/null 2>"$tmp/urlnone.err"
rc=$?
[ "$rc" -eq 2 ] && pass "url without an id is a usage error" || bad "url without an id is a usage error" "rc=$rc"
mkdir -p "$tmp/rt-none"
chmod 700 "$tmp/rt-none"
OPENX_RUNTIME_DIR="$tmp/rt-none" "$cli_bin" url "$cmd_dir_id" >"$tmp/urlnd.out" 2>"$tmp/urlnd.err"
rc=$?
[ "$rc" -eq 1 ] && pass "url with no daemon exits 1" || bad "url with no daemon exits 1" "rc=$rc"
[ -s "$tmp/urlnd.out" ] && bad "url with no daemon prints no URL" || pass "url with no daemon prints no URL"
grep -q 'no daemon is running' "$tmp/urlnd.err" && pass "url with no daemon says so" || bad "url with no daemon says so" "$(cat "$tmp/urlnd.err")"
OPENX_RUNTIME_DIR="$tmp/rt-none" "$cli_bin" ls >/dev/null 2>"$tmp/lsnd.err"
rc=$?
[ "$rc" -eq 1 ] && pass "ls with no daemon exits 1" || bad "ls with no daemon exits 1" "rc=$rc"
OPENX_RUNTIME_DIR="$tmp/rt-none" "$cli_bin" status >/dev/null 2>"$tmp/stnd.err"
rc=$?
[ "$rc" -eq 1 ] && pass "status with no daemon exits 1" || bad "status with no daemon exits 1" "rc=$rc"
[ "$(wc -l <"$tmp/stnd.err" | tr -d ' ')" = "1" ] && pass "a failed query prints one line on stderr" || bad "a failed query prints one line on stderr" "$(cat "$tmp/stnd.err")"
OPENX_RUNTIME_DIR="$tmp/rt-none" "$cli_bin" close 00000000 >/dev/null 2>"$tmp/clnd.err"
rc=$?
[ "$rc" -eq 1 ] && pass "close with no daemon exits 1" || bad "close with no daemon exits 1" "rc=$rc"
OPENX_RUNTIME_DIR="$tmp/rt-none" "$cli_bin" stop >"$tmp/spnd.out" 2>"$tmp/spnd.err"
rc=$?
[ "$rc" -eq 0 ] && pass "stop with no daemon exits 0" || bad "stop with no daemon exits 0" "rc=$rc"
grep -q "not running" "$tmp/spnd.out" && pass "stop with no daemon says it is not running" || bad "stop with no daemon says it is not running" "$(cat "$tmp/spnd.out")"

# a start-up flag is ignored by every subcommand
cli_cmd ls --port 1 --host 10.9.8.7 --lan >"$tmp/lsflag.out" 2>"$tmp/lsflag.err"
rc=$?
[ "$rc" -eq 0 ] && pass "ls ignores start-up flags" || bad "ls ignores start-up flags" "rc=$rc $(cat "$tmp/lsflag.err")"
[ "$(cat "$tmp/lsflag.out")" = "$expected_lines" ] && pass "an ignored flag does not change ls" || bad "an ignored flag does not change ls"
cli_cmd status --port 1 --host 10.9.8.7 --lan >"$tmp/stflag.out" 2>/dev/null
rc=$?
[ "$rc" -eq 0 ] && grep -Fq "origin $origin" "$tmp/stflag.out" && pass "status ignores start-up flags" || bad "status ignores start-up flags" "rc=$rc"

# an exported port or host never reaches a read-only subcommand
OPENX_PORT=1 OPENX_HOST=203.0.113.9 OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" status >"$tmp/envstatus.out" 2>"$tmp/envstatus.err"
rc=$?
[ "$rc" -eq 0 ] && pass "an exported OPENX_PORT does not break status" || bad "an exported OPENX_PORT does not break status" "rc=$rc $(cat "$tmp/envstatus.err")"
grep -Fq "origin $origin" "$tmp/envstatus.out" && pass "status still reports the real origin" || bad "status still reports the real origin"
grep -qi 'ignoring OPENX_PORT' "$tmp/envstatus.err" && bad "a read-only subcommand does not even parse OPENX_PORT" || pass "a read-only subcommand does not even parse OPENX_PORT"

# --idle with no paths applies to the running daemon
cli_cmd --idle 42 >"$tmp/idle.out" 2>"$tmp/idle.err"
rc=$?
[ "$rc" -eq 0 ] && pass "--idle with no paths exits 0" || bad "--idle with no paths exits 0" "rc=$rc $(cat "$tmp/idle.err")"
idle_line=$(status_of | grep -E '^origin ')
case $idle_line in
  *"idle 42s"*) pass "--idle with no paths sets the running window" ;;
  *) bad "--idle with no paths sets the running window" "$idle_line" ;;
esac
remaining_seen=$(printf '%s' "$idle_line" | sed -n 's/.*remaining \([0-9]*\)s.*/\1/p')
[ -n "$remaining_seen" ] && [ "$remaining_seen" -le 42 ] && pass "status reports the new remaining budget" || bad "status reports the new remaining budget" "$idle_line"
# Poll rather than sleep a fixed second and a half: the budget ticks once a
# second, and a loaded runner must not turn that into a red assertion.
remaining_later=
i=0
while [ "$i" -lt 40 ]; do
  remaining_later=$(status_of | grep -E '^origin ' | sed -n 's/.*remaining \([0-9]*\)s.*/\1/p')
  if [ -n "$remaining_later" ] && [ "$remaining_later" -lt "$remaining_seen" ]; then break; fi
  sleep 0.25
  i=$((i + 1))
done
[ -n "$remaining_later" ] && [ "$remaining_later" -lt "$remaining_seen" ] \
  && pass "the remaining budget decreases between two status calls" \
  || bad "the remaining budget decreases between two status calls" "before=$remaining_seen after=$remaining_later"
OPENX_RUNTIME_DIR="$tmp/rt-none" "$cli_bin" --idle 42 >/dev/null 2>"$tmp/idlend.err"
rc=$?
[ "$rc" -eq 1 ] && pass "--idle with no paths and no daemon exits 1" || bad "--idle with no paths and no daemon exits 1" "rc=$rc"
grep -q 'no daemon is running' "$tmp/idlend.err" && pass "--idle with no daemon says so" || bad "--idle with no daemon says so" "$(cat "$tmp/idlend.err")"
idle_reg=$(cli_reg --idle 25 cmd-solo.txt 2>"$tmp/idlereg.err")
rc=$?
[ "$rc" -eq 0 ] && pass "--idle with paths still registers" || bad "--idle with paths still registers" "rc=$rc $(cat "$tmp/idlereg.err")"
[ "$idle_reg" = "$cmd_solo_url" ] && pass "--idle with paths prints the URL" || bad "--idle with paths prints the URL" "$idle_reg"
status_of | grep -Eq 'idle 25s' && pass "--idle with paths sets the window" || bad "--idle with paths sets the window" "$(status_of | grep -E '^origin ')"
cli_cmd --idle 600 >/dev/null 2>&1

# no arguments at all is a usage error
cli_cmd >"$tmp/noargs.out" 2>"$tmp/noargs.err"
rc=$?
[ "$rc" -eq 2 ] && pass "no arguments exits 2" || bad "no arguments exits 2" "rc=$rc"
grep -q 'Usage: openx' "$tmp/noargs.out" && pass "no arguments prints usage on stdout" || bad "no arguments prints usage on stdout" "$(cat "$tmp/noargs.out")"
[ -s "$tmp/noargs.err" ] && bad "no arguments keeps stderr quiet" "$(cat "$tmp/noargs.err")" || pass "no arguments keeps stderr quiet"

# --help carries the three disclosures the spec requires of it.
"$cli_bin" --help >"$tmp/help.out" 2>/dev/null
grep -q 'a fifth page polls' "$tmp/help.out" \
  && pass "help discloses the poll fallback" || bad "help discloses the poll fallback" "$(cat "$tmp/help.out")"
grep -q 'occluded window still counts as visible' "$tmp/help.out" \
  && pass "help discloses that an occluded window counts as visible" \
  || bad "help discloses that an occluded window counts as visible"
grep -q 'Binding belongs to the daemon' "$tmp/help.out" \
  && pass "help discloses that binding belongs to the daemon" \
  || bad "help discloses that binding belongs to the daemon"

fi
if want attach; then
# --- attach and the log ---------------------------------------------------
mkdir -p "$tmp/rt-attach"
chmod 700 "$tmp/rt-attach"
port_at=$(free_port)
origin_at="http://127.0.0.1:$port_at"
at_url=$(OPENX_RUNTIME_DIR="$tmp/rt-attach" "$cli_bin" --no-open --port "$port_at" --idle 3 notes.txt 2>/dev/null | head -n 1)
pid_at=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$tmp/rt-attach/server.json")
[ -n "$pid_at" ] && pass "the attach daemon is up" || bad "the attach daemon is up" "$(cat "$tmp/rt-attach/openx.log" 2>/dev/null | tail -3)"

# --attach with no paths follows the log and holds the daemon open
OPENX_RUNTIME_DIR="$tmp/rt-attach" "$cli_bin" --attach >"$tmp/attach.out" 2>"$tmp/attach.err" &
attach_pid=$!
sleep 5
at_id=$(id_of "$at_url")
at_line=$(OPENX_RUNTIME_DIR="$tmp/rt-attach" "$cli_bin" ls 2>/dev/null | awk -F '\t' -v want="$at_id" '$1 == want')
[ "$(printf '%s' "$at_line" | awk -F '\t' '{print $4}')" != "released" ] \
  && pass "an attached follower holds sessions past the idle window" \
  || bad "an attached follower holds sessions past the idle window" "$at_line"
kill -0 "$pid_at" 2>/dev/null && pass "the attach daemon is up" || bad "the attach daemon is up"
[ -s "$tmp/attach.out" ] && bad "attach writes nothing to stdout" "$(cat "$tmp/attach.out")" || pass "attach writes nothing to stdout"
req -o /dev/null "$at_url"
sleep 0.6
grep -Eq "GET /[0-9a-z]+/" "$tmp/attach.err" && pass "the follower streams the request line to stderr" || bad "the follower streams the request line to stderr" "$(tail -3 "$tmp/attach.err")"
at_token=$(sed -n 's/.*"token": *"\([0-9a-f]*\)".*/\1/p' "$tmp/rt-attach/server.json")
grep -q "$at_token" "$tmp/attach.err" && bad "the follower never sees a token" || pass "the follower never sees a token"
kill -INT "$attach_pid"
wait "$attach_pid"
attach_rc=$?
[ "$attach_rc" -eq 0 ] && pass "ctrl-c detaches with exit 0" || bad "ctrl-c detaches with exit 0" "rc=$attach_rc"
kill -0 "$pid_at" 2>/dev/null && pass "the daemon survives a detach" || bad "the daemon survives a detach"

# the follower returns when the daemon exits under it
OPENX_RUNTIME_DIR="$tmp/rt-attach" "$cli_bin" --attach >/dev/null 2>"$tmp/attach2.err" &
attach2_pid=$!
sleep 0.6
OPENX_RUNTIME_DIR="$tmp/rt-attach" "$cli_bin" stop >/dev/null 2>&1
wait "$attach2_pid"
attach2_rc=$?
[ "$attach2_rc" -eq 0 ] && pass "the follower returns 0 when the daemon exits" || bad "the follower returns 0 when the daemon exits" "rc=$attach2_rc"
grep -q "the daemon exited" "$tmp/attach2.err" && pass "the follower says why it stopped" || bad "the follower says why it stopped" "$(cat "$tmp/attach2.err")"

# --attach with a path registers first, prints the URL, and does not open a browser
mkdir -p "$tmp/bin2"
cat >"$tmp/bin2/open" <<'SH'
#!/bin/sh
printf '%s' "$1" >"$OPENX_ATTACH_OPENED"
SH
chmod 755 "$tmp/bin2/open"
# The CLI uses open on macOS and xdg-open elsewhere; stub both so the assertion
# measures the handoff rather than the platform.
cp "$tmp/bin2/open" "$tmp/bin2/xdg-open"
chmod 755 "$tmp/bin2/xdg-open"
OPENX_ATTACH_OPENED="$tmp/attach-opened" PATH="$tmp/bin2:$PATH" OPENX_RUNTIME_DIR="$tmp/rt-attach" \
  "$cli_bin" --attach --idle 3 --port "$port_at" notes.txt >"$tmp/attach3.out" 2>"$tmp/attach3.err" &
attach3_pid=$!
# Wait for the startup and registration instead of guessing a fixed delay: under
# a loaded parallel suite a cold start can take longer than two seconds.
i=0
while [ "$i" -lt 100 ] && [ ! -s "$tmp/attach3.out" ]; do sleep 0.1; i=$((i + 1)); done
case $(head -n 1 "$tmp/attach3.out") in
  "$origin_at"/*) pass "attach with a path prints its URL" ;;
  *) bad "attach with a path prints its URL" "$(cat "$tmp/attach3.out") $(cat "$tmp/attach3.err")" ;;
esac
sleep 0.5
[ -f "$tmp/attach-opened" ] && bad "attach does not open a browser" "$(cat "$tmp/attach-opened")" || pass "attach does not open a browser"
[ -f "$tmp/rt-attach/openx.log.1" ] && pass "a restart keeps the previous log as .1" || bad "a restart keeps the previous log as .1" "$(ls "$tmp/rt-attach")"
grep -Eq "GET /[0-9a-z]+/" "$tmp/rt-attach/openx.log.1" && pass "the rotated log holds the previous session" || bad "the rotated log holds the previous session"
grep -Eq "GET /[0-9a-z]+/" "$tmp/rt-attach/openx.log" && bad "a restart starts a fresh log" || pass "a restart starts a fresh log"
pid_at3=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$tmp/rt-attach/server.json")
kill -INT "$attach3_pid"
wait "$attach3_pid"
kill -0 "$pid_at3" 2>/dev/null && pass "the restarted daemon survives the detach" || bad "the restarted daemon survives the detach"
# detaching ends the activity, so the session releases one window later
at3_id=$(id_of "$(head -n 1 "$tmp/attach3.out")")
i=0
at3_released=0
while [ "$i" -lt 40 ]; do
  at3_line=$(OPENX_RUNTIME_DIR="$tmp/rt-attach" "$cli_bin" ls 2>/dev/null | awk -F '\t' -v want="$at3_id" '$1 == want')
  if [ "$(printf '%s' "$at3_line" | awk -F '\t' '{print $4}')" = "released" ]; then at3_released=1; break; fi
  sleep 0.25
  i=$((i + 1))
done
[ "$at3_released" = "1" ] \
  && pass "the idle window resumes after a detach" \
  || bad "the idle window resumes after a detach" "$at3_line"
kill -0 "$pid_at3" 2>/dev/null \
  && pass "the daemon survives a release after a detach" \
  || bad "the daemon survives a release after a detach"
OPENX_RUNTIME_DIR="$tmp/rt-attach" "$cli_bin" stop >/dev/null 2>&1

# --attach with no paths and no daemon
OPENX_RUNTIME_DIR="$tmp/rt-none" "$cli_bin" --attach >/dev/null 2>"$tmp/attachnd.err"
rc=$?
[ "$rc" -eq 1 ] && pass "attach with no daemon exits 1" || bad "attach with no daemon exits 1" "rc=$rc"
grep -q "no daemon is running" "$tmp/attachnd.err" && pass "attach with no daemon says so" || bad "attach with no daemon says so" "$(cat "$tmp/attachnd.err")"

fi
if want stalled; then
# --- a stalled daemon is reported, never killed ---------------------------
# ping answers at once and every other op stalls 12 s, so both timeout
# wordings are reachable without a genuinely slow render.
mkdir -p "$tmp/rt-slow"
chmod 700 "$tmp/rt-slow"
slow_port=$(free_port)
SLOW_RUNTIME_DIR="$tmp/rt-slow" SLOW_PORT="$slow_port" SLOW_MS=12000 "$bun_bin" "$repo/tests/fixtures/slow-daemon.ts" >/dev/null 2>&1 &
slow_pid=$!
extra_pids="$extra_pids $slow_pid"
i=0
while [ "$i" -lt 50 ] && [ ! -f "$tmp/rt-slow/server.json" ]; do sleep 0.1; i=$((i + 1)); done

slow_started=$(date +%s)
OPENX_RUNTIME_DIR="$tmp/rt-slow" "$cli_bin" status >"$tmp/slowst.out" 2>"$tmp/slowst.err"
rc=$?
slow_elapsed=$(( $(date +%s) - slow_started ))
[ "$rc" -eq 1 ] && pass "a stalled status exits 1" || bad "a stalled status exits 1" "rc=$rc"
grep -q "busy or not responding" "$tmp/slowst.err" && pass "a stalled status is reported as busy" || bad "a stalled status is reported as busy" "$(cat "$tmp/slowst.err")"
[ "$slow_elapsed" -ge 1 ] && [ "$slow_elapsed" -le 10 ] && pass "a status gives up after its short timeout" || bad "a status gives up after its short timeout" "elapsed=$slow_elapsed"
kill -0 "$slow_pid" 2>/dev/null && pass "a timed-out status does not kill the daemon" || bad "a timed-out status does not kill the daemon"
[ -s "$tmp/slowst.out" ] && bad "a stalled status prints no header" || pass "a stalled status prints no header"

slow_reg_started=$(date +%s)
OPENX_RUNTIME_DIR="$tmp/rt-slow" "$cli_bin" --no-open notes.txt >"$tmp/slowreg.out" 2>"$tmp/slowreg.err"
rc=$?
slow_reg_elapsed=$(( $(date +%s) - slow_reg_started ))
[ "$rc" -eq 1 ] && pass "a stalled register exits 1" || bad "a stalled register exits 1" "rc=$rc"
grep -q "may exist" "$tmp/slowreg.err" && pass "a stalled register says the entry may exist" || bad "a stalled register says the entry may exist" "$(cat "$tmp/slowreg.err")"
grep -q "busy" "$tmp/slowreg.err" && bad "a stalled register is never called busy" || pass "a stalled register is never called busy"
[ "$slow_reg_elapsed" -ge 6 ] && [ "$slow_reg_elapsed" -le 18 ] && pass "a register gets its own ten seconds" || bad "a register gets its own ten seconds" "elapsed=$slow_reg_elapsed"
[ -s "$tmp/slowreg.out" ] && bad "a stalled register prints no URL" || pass "a stalled register prints no URL"
kill -0 "$slow_pid" 2>/dev/null && pass "a timed-out register does not kill the daemon" || bad "a timed-out register does not kill the daemon"
kill "$slow_pid" 2>/dev/null

fi
if want cli; then
# --- a register that lost its daemon is retried once ----------------------
# The fixture answers ping and then goes away instead of answering register,
# which is what a daemon reaching its idle window between the probe and the
# request looks like from here. The CLI must probe, start once more and register
# again inside the same deadline.
mkdir -p "$tmp/rt-vanish"
chmod 700 "$tmp/rt-vanish"
vanish_port=$(free_port)
: >"$tmp/vanish.log"
VANISH_RUNTIME_DIR="$tmp/rt-vanish" VANISH_PORT="$vanish_port" VANISH_LOG="$tmp/vanish.log" \
  "$bun_bin" "$repo/tests/fixtures/vanishing-daemon.ts" >/dev/null 2>&1 &
vanish_pid=$!
extra_pids="$extra_pids $vanish_pid"
i=0
while [ "$i" -lt 50 ] && [ ! -f "$tmp/rt-vanish/server.json" ]; do sleep 0.1; i=$((i + 1)); done
vanish_started=$(date +%s)
vanish_url=$(OPENX_RUNTIME_DIR="$tmp/rt-vanish" "$cli_bin" --no-open --port "$vanish_port" notes.txt 2>"$tmp/vanish.err")
vanish_rc=$?
vanish_elapsed=$(( $(date +%s) - vanish_started ))
[ "$vanish_rc" -eq 0 ] && pass "a register that lost its daemon is retried instead of failing" \
  || bad "a register that lost its daemon is retried instead of failing" "rc=$vanish_rc $(cat "$tmp/vanish.err")"
case $vanish_url in
  "http://127.0.0.1:$vanish_port"/*/notes.txt\?token=*) pass "the retry prints the new daemon's URL" ;;
  *) bad "the retry prints the new daemon's URL" "$vanish_url" ;;
esac
[ "$vanish_elapsed" -le 15 ] && pass "the retry stays inside the start budget" || bad "the retry stays inside the start budget" "elapsed=$vanish_elapsed"
[ "$(code "$vanish_url")" = "200" ] && pass "the retried registration is served" || bad "the retried registration is served"
[ "$(wc -l <"$tmp/vanish.log" | tr -d ' ')" = "1" ] \
  && pass "the dying daemon saw exactly one register" || bad "the dying daemon saw exactly one register" "$(cat "$tmp/vanish.log")"
vanish_daemon=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$tmp/rt-vanish/server.json")
[ -n "$vanish_daemon" ] && [ "$vanish_daemon" != "$vanish_pid" ] \
  && pass "the retry started a real daemon" || bad "the retry started a real daemon" "pid=$vanish_daemon"
OPENX_RUNTIME_DIR="$tmp/rt-vanish" "$cli_bin" stop >/dev/null 2>&1
kill "$vanish_pid" 2>/dev/null

fi
if want core; then
# --- browser handoff ------------------------------------------------------
cat >"$tmp/bin/open" <<'SH'
#!/bin/sh
printf '%s\n' "$1" >>"$OPENX_TEST_OPENED"
SH
chmod 755 "$tmp/bin/open"
# Stub the other platform's opener too: open on macOS, xdg-open elsewhere.
cp "$tmp/bin/open" "$tmp/bin/xdg-open"
chmod 755 "$tmp/bin/xdg-open"
OPENX_TEST_OPENED="$tmp/opened" PATH="$tmp/bin:$PATH" OPENX_RUNTIME_DIR="$tmp/rt" \
  "$cli_bin" --port "$port" notes.txt >"$tmp/open.out" 2>"$tmp/open.err"
rc=$?
[ "$rc" -eq 0 ] && pass "handoff exits 0" || bad "handoff exits 0" "rc=$rc $(cat "$tmp/open.err")"
sleep 0.5
opened=$(cat "$tmp/opened" 2>/dev/null)
[ "$opened" = "$url" ] && pass "the opener receives the printed URL" || bad "the opener receives the printed URL" "got=$opened want=$url tmp=$tmp"

# Several paths: every printed URL is opened, in argument order.
mkdir -p "$tmp/work/handoff"
printf 'a\n' >"$tmp/work/handoff/a.md"
printf 'b\n' >"$tmp/work/handoff/b.txt"
rm -f "$tmp/opened"
out=$(OPENX_TEST_OPENED="$tmp/opened" PATH="$tmp/bin:$PATH" OPENX_RUNTIME_DIR="$tmp/rt" \
  "$cli_bin" --port "$port" handoff/a.md handoff/b.txt 2>"$tmp/handoff.err")
rc=$?
sleep 0.5
[ "$rc" -eq 0 ] && pass "multiple paths hand off cleanly" || bad "multiple paths hand off cleanly" "rc=$rc $(cat "$tmp/handoff.err")"
# The opens are launched in argument order, but each detached opener writes
# when it is scheduled; the set of URLs is the contract, not the write order.
[ "$(sort "$tmp/opened" 2>/dev/null)" = "$(printf '%s\n' "$out" | sort)" ] \
  && pass "the opener receives every printed URL" \
  || bad "the opener receives every printed URL" "opened=$(cat "$tmp/opened" 2>/dev/null) out=$out"

# A URL argument goes straight to the browser: printed as given, opened as is,
# and no daemon or runtime directory is started for it.
rm -f "$tmp/opened"
url_target="https://example.com/a?b=1"
out=$(OPENX_TEST_OPENED="$tmp/opened" PATH="$tmp/bin:$PATH" OPENX_RUNTIME_DIR="$tmp/rt-url" \
  "$cli_bin" "$url_target" 2>"$tmp/url.err")
rc=$?
sleep 0.5
[ "$rc" -eq 0 ] && pass "a URL argument exits 0" || bad "a URL argument exits 0" "rc=$rc $(cat "$tmp/url.err")"
[ "$out" = "$url_target" ] && pass "a URL argument prints itself" || bad "a URL argument prints itself" "got=$out"
[ "$(cat "$tmp/opened" 2>/dev/null)" = "$url_target" ] && pass "the opener receives the URL argument" || bad "the opener receives the URL argument" "got=$(cat "$tmp/opened" 2>/dev/null)"
[ ! -e "$tmp/rt-url/server.json" ] && pass "a URL argument starts no daemon" || bad "a URL argument starts no daemon" "$(ls "$tmp/rt-url" 2>/dev/null)"
rm -f "$tmp/opened"
out=$(OPENX_TEST_OPENED="$tmp/opened" PATH="$tmp/bin:$PATH" OPENX_RUNTIME_DIR="$tmp/rt-url" \
  "$cli_bin" --no-open "file://$tmp/notes.txt" 2>"$tmp/url-file.err")
rc=$?
sleep 0.5
[ "$rc" -eq 0 ] && [ "$out" = "file://$tmp/notes.txt" ] && [ ! -f "$tmp/opened" ] \
  && pass "a --no-open file URL prints without opening" || bad "a --no-open file URL prints without opening" "rc=$rc out=$out opened=$(cat "$tmp/opened" 2>/dev/null)"

# A bad local path aborts before any URL is printed or handed off.
rm -f "$tmp/opened"
out=$(OPENX_TEST_OPENED="$tmp/opened" PATH="$tmp/bin:$PATH" OPENX_RUNTIME_DIR="$tmp/rt-url" \
  "$cli_bin" "https://example.com/mixed" "$tmp/does-not-exist" 2>"$tmp/url-mixed.err")
rc=$?
sleep 0.5
[ "$rc" -eq 1 ] && [ -z "$out" ] && [ ! -f "$tmp/opened" ] \
  && pass "an invalid local path stops URL handoff" || bad "an invalid local path stops URL handoff" "rc=$rc out=$out opened=$(cat "$tmp/opened" 2>/dev/null)"
# A scheme outside http/https/file is still a path, not something to open.
out=$(OPENX_RUNTIME_DIR="$tmp/rt-ftp" "$cli_bin" --no-open "ftp://example.com/x" 2>"$tmp/url-ftp.err")
rc=$?
[ "$rc" -eq 1 ] && [ -z "$out" ] && grep -q "no such file or directory: ftp://example.com/x" "$tmp/url-ftp.err" \
  && pass "an unsupported scheme stays a path" || bad "an unsupported scheme stays a path" "rc=$rc out=$out err=$(cat "$tmp/url-ftp.err")"
# Daemon flags have no path to register when every argument is a URL.
out=$(OPENX_RUNTIME_DIR="$tmp/rt-url" "$cli_bin" --port 9 "https://example.com/x" 2>"$tmp/url-flag.err")
rc=$?
[ "$rc" -eq 2 ] && grep -q -- "--lan, --host and --port need at least one path to register" "$tmp/url-flag.err" \
  && pass "a URL-only --port is a usage error" || bad "a URL-only --port is a usage error" "rc=$rc err=$(cat "$tmp/url-flag.err")"

cat >"$tmp/bin/open" <<'SH'
#!/bin/sh
echo "no display available" >&2
exit 1
SH
chmod 755 "$tmp/bin/open"
cp "$tmp/bin/open" "$tmp/bin/xdg-open"
chmod 755 "$tmp/bin/xdg-open"
OPENX_RUNTIME_DIR="$tmp/rt" PATH="$tmp/bin:$PATH" \
  "$cli_bin" --port "$port" notes.txt >"$tmp/fail.out" 2>"$tmp/fail.err"
rc=$?
[ "$rc" -eq 0 ] && pass "a failing opener is not an error" || bad "a failing opener is not an error" "rc=$rc"
[ "$(cat "$tmp/fail.out")" = "$url" ] && pass "the URL is printed even when the opener fails" || bad "the URL is printed even when the opener fails" "$(cat "$tmp/fail.out")"
[ "$(wc -l <"$tmp/fail.err" | tr -d ' ')" = "1" ] && grep -q "could not open the browser.*no display available" "$tmp/fail.err" \
  && pass "a failing opener prints one reason line" \
  || bad "a failing opener prints one reason line" "$(cat "$tmp/fail.err")"

# a missing opener is not an error either. The PATH holds Bun and the two tools
# the npm shim needs to resolve its own symlink, and no open or xdg-open.
mkdir -p "$tmp/nobin"
ln -sf "$bun_bin" "$tmp/nobin/bun"
ln -sf "$(command -v readlink)" "$tmp/nobin/readlink"
ln -sf "$(command -v dirname)" "$tmp/nobin/dirname"
OPENX_RUNTIME_DIR="$tmp/rt" PATH="$tmp/nobin" \
  "$cli_bin" --port "$port" notes.txt >"$tmp/missing.out" 2>"$tmp/missing.err"
rc=$?
[ "$rc" -eq 0 ] && pass "a missing opener is not an error" || bad "a missing opener is not an error" "rc=$rc"
[ "$(cat "$tmp/missing.out")" = "$url" ] && pass "the URL is printed without an opener" || bad "the URL is printed without an opener" "$(cat "$tmp/missing.out")"
[ "$(wc -l <"$tmp/missing.err" | tr -d ' ')" = "1" ] && grep -q "could not open the browser.*not found" "$tmp/missing.err" \
  && pass "a missing opener prints one reason line" \
  || bad "a missing opener prints one reason line" "$(cat "$tmp/missing.err")"

rm -f "$tmp/opened"
OPENX_TEST_OPENED="$tmp/opened" PATH="$tmp/bin:$PATH" OPENX_RUNTIME_DIR="$tmp/rt" \
  "$cli_bin" --no-open --port "$port" notes.txt >/dev/null 2>&1
sleep 0.5
[ -f "$tmp/opened" ] && bad "--no-open does not launch the opener" || pass "--no-open does not launch the opener"

fi
if want idle; then
# --- idle releases the session, not the daemon ----------------------------
port2=$(free_port)
old_url=$(OPENX_RUNTIME_DIR="$tmp/rt-idle" "$cli_bin" --no-open --port "$port2" --idle 2 notes.txt 2>/dev/null | head -n 1)
old_id=$(id_of "$old_url")
old_tok=$(printf '%s' "$old_url" | sed 's/.*token=//')
old_path=$(url_path "$old_url")
pid2=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$tmp/rt-idle/server.json")
ijar="$tmp/idle.jar"
req -c "$ijar" -b "$ijar" -L -o /dev/null -H 'Sec-Fetch-Dest: document' "$old_url"

idle_released=0
i=0
while [ "$i" -lt 80 ]; do
  line=$(OPENX_RUNTIME_DIR="$tmp/rt-idle" "$cli_bin" ls 2>/dev/null | awk -F '\t' -v want="$old_id" '$1 == want')
  if [ -n "$line" ] && [ "$(printf '%s' "$line" | awk -F '\t' '{print $4}')" = "released" ]; then
    idle_released=1
    break
  fi
  sleep 0.25
  i=$((i + 1))
done
[ "$idle_released" = "1" ] && pass "idle release" || bad "idle release" "entry never marked released"
kill -0 "$pid2" 2>/dev/null && pass "an idle release keeps the daemon alive" || bad "an idle release keeps the daemon alive"
[ -f "$tmp/rt-idle/server.json" ] && pass "an idle release keeps server.json" || bad "an idle release keeps server.json"

got=$(code -b "$ijar" "$old_path")
[ "$got" = "410" ] && pass "a non-navigation request to a released link is 410" || bad "a non-navigation request to a released link is 410" "got $got"
got=$(req -o "$tmp/idle-released.html" -w '%{http_code} %{content_type}' -b "$ijar" -H 'Sec-Fetch-Dest: document' "$old_path")
case $got in
  "200 text/html"*) grep -q hello "$tmp/idle-released.html" \
    && pass "a navigation to a released link restores it and serves its content" \
    || bad "a navigation to a released link restores it and serves its content" "$(head -c 200 "$tmp/idle-released.html")" ;;
  *) bad "a navigation to a released link restores it and serves its content" "$got" ;;
esac
line=$(OPENX_RUNTIME_DIR="$tmp/rt-idle" "$cli_bin" ls 2>/dev/null | awk -F '\t' -v want="$old_id" '$1 == want')
case $(printf '%s' "$line" | awk -F '\t' '{print $4}') in
  watching|polling|off) pass "an auto-restored entry reports a watcher again" ;;
  *) bad "an auto-restored entry reports a watcher again" "$line" ;;
esac
restore_out=$(req -X POST -b "$ijar" "http://127.0.0.1:$port2/__sessions/$old_id/restore")
printf '%s' "$restore_out" | grep -q '"ok":true' && pass "restore accepts a POST" || bad "restore accepts a POST" "$restore_out"

# restoring a vanished path fails on the release page and stays retryable
printf 'gone\n' >"$tmp/work/gone.txt"
gone_url=$(OPENX_RUNTIME_DIR="$tmp/rt-idle" "$cli_bin" --no-open --port "$port2" --idle 2 gone.txt 2>/dev/null | head -n 1)
gone_id=$(id_of "$gone_url")
gone_tok=$(printf '%s' "$gone_url" | sed 's/.*token=//')
gone_released=0
i=0
while [ "$i" -lt 80 ]; do
  line=$(OPENX_RUNTIME_DIR="$tmp/rt-idle" "$cli_bin" ls 2>/dev/null | awk -F '\t' -v want="$gone_id" '$1 == want')
  if [ -n "$line" ] && [ "$(printf '%s' "$line" | awk -F '\t' '{print $4}')" = "released" ]; then gone_released=1; break; fi
  sleep 0.25
  i=$((i + 1))
done
[ "$gone_released" = "1" ] && pass "a second entry releases on its own" || bad "a second entry releases on its own"
rm -f "$tmp/work/gone.txt"
gone_path=${gone_url%%\?*}
got=$(req -o "$tmp/gone-release.html" -w '%{http_code} %{content_type}' -b "$ijar" -H 'Sec-Fetch-Dest: document' "$gone_path")
case $got in
  "200 text/html"*) grep -q "data-released-restore=\"$gone_id\"" "$tmp/gone-release.html" \
    && grep -q 'class="released-error" role="alert" data-released-error>' "$tmp/gone-release.html" \
    && pass "a navigation that cannot restore lands on the release page with the error" \
    || bad "a navigation that cannot restore lands on the release page with the error" "$(head -c 300 "$tmp/gone-release.html")" ;;
  *) bad "a navigation that cannot restore lands on the release page with the error" "$got" ;;
esac
grep -q 'data-session-restore' "$tmp/gone-release.html" \
  && bad "the sessions switcher has no restore button on a released row" \
  || grep -q 'data-session-close-released' "$tmp/gone-release.html" \
    && pass "the sessions switcher has no restore button on a released row" \
    || bad "the sessions switcher has no restore button on a released row"
gone_restore=$(req -o "$tmp/gone-restore.json" -w '%{http_code}' -X POST "http://127.0.0.1:$port2/__sessions/$gone_id/restore?token=$gone_tok")
[ "$gone_restore" = "409" ] && grep -q 'cannot be restored' "$tmp/gone-restore.json" \
  && pass "restoring a vanished path refuses with a message" \
  || bad "restoring a vanished path refuses with a message" "got $gone_restore $(cat "$tmp/gone-restore.json")"
line=$(OPENX_RUNTIME_DIR="$tmp/rt-idle" "$cli_bin" ls 2>/dev/null | awk -F '\t' -v want="$gone_id" '$1 == want')
[ "$(printf '%s' "$line" | awk -F '\t' '{print $4}')" = "released" ] \
  && pass "a failed restore keeps the entry released" \
  || bad "a failed restore keeps the entry released" "$line"
printf 'back\n' >"$tmp/work/gone.txt"
rereg_url=$(OPENX_RUNTIME_DIR="$tmp/rt-idle" "$cli_bin" --no-open --port "$port2" gone.txt 2>/dev/null | head -n 1)
rereg_line=$(OPENX_RUNTIME_DIR="$tmp/rt-idle" "$cli_bin" ls 2>/dev/null | awk -F '\t' -v want="$gone_id" '$1 == want')
gone_path=${gone_url%%\?*}
got=$(req -o "$tmp/gone-rereg.out" -w '%{http_code}' -b "$ijar" "$gone_path")
[ "$(id_of "$rereg_url")" = "$gone_id" ] \
  && [ "$(printf '%s' "$rereg_line" | awk -F '\t' '{print $4}')" != "released" ] \
  && [ "$got" = "200" ] \
  && pass "re-registering a released path restores it" \
  || bad "re-registering a released path restores it" "url=$rereg_url line=$rereg_line got=$got"

# per-entry clocks: touching one session does not hold another
printf 'one\n' >"$tmp/work/idle-one.txt"
printf 'two\n' >"$tmp/work/idle-two.txt"
mkdir -p "$tmp/rt-idle2"
chmod 700 "$tmp/rt-idle2"
port2b=$(free_port)
one_url=$(OPENX_RUNTIME_DIR="$tmp/rt-idle2" "$cli_bin" --no-open --port "$port2b" --idle 5 idle-one.txt 2>/dev/null | head -n 1)
two_url=$(OPENX_RUNTIME_DIR="$tmp/rt-idle2" "$cli_bin" --no-open --port "$port2b" --idle 5 idle-two.txt 2>/dev/null | head -n 1)
one_id=$(id_of "$one_url")
two_id=$(id_of "$two_url")
sleep 2
[ "$(code "$two_url")" = "200" ] && pass "the second entry answers before release" || bad "the second entry answers before release"
one_released=0
i=0
while [ "$i" -lt 100 ]; do
  line=$(OPENX_RUNTIME_DIR="$tmp/rt-idle2" "$cli_bin" ls 2>/dev/null | awk -F '\t' -v want="$one_id" '$1 == want')
  if [ -n "$line" ] && [ "$(printf '%s' "$line" | awk -F '\t' '{print $4}')" = "released" ]; then one_released=1; break; fi
  sleep 0.2
  i=$((i + 1))
done
two_line=$(OPENX_RUNTIME_DIR="$tmp/rt-idle2" "$cli_bin" ls 2>/dev/null | awk -F '\t' -v want="$two_id" '$1 == want')
[ "$one_released" = "1" ] && [ "$(printf '%s' "$two_line" | awk -F '\t' '{print $4}')" != "released" ] \
  && pass "touching one entry keeps only that entry active" \
  || bad "touching one entry keeps only that entry active" "one=$line two=$two_line"

# sessions actions: release, close all released, and permanent close needs release first
printf 'third\n' >"$tmp/work/third.txt"
third_url=$(OPENX_RUNTIME_DIR="$tmp/rt-idle2" "$cli_bin" --no-open --port "$port2b" third.txt 2>/dev/null | head -n 1)
third_id=$(id_of "$third_url")
got=$(code -X POST "http://127.0.0.1:$port2b/__sessions/$third_id/release")
[ "$got" = "403" ] && pass "a session action needs authorisation" || bad "a session action needs authorisation" "got $got"
one_tok=$(printf '%s' "$one_url" | sed 's/.*token=//')
release_out=$(req -X POST "http://127.0.0.1:$port2b/__sessions/$two_id/release?token=$one_tok")
printf '%s' "$release_out" | grep -q '"ok":true' && pass "the release action drops an active session" || bad "the release action drops an active session" "$release_out"
got=$(code "$two_url")
[ "$got" = "410" ] && pass "a released session stops serving raw bytes" || bad "a released session stops serving raw bytes" "got $got"
close_out=$(req -X POST "http://127.0.0.1:$port2b/__sessions/close-released?token=$one_tok")
printf '%s' "$close_out" | grep -q "\"id\":\"$one_id\"" && printf '%s' "$close_out" | grep -q "\"id\":\"$two_id\"" \
  && pass "close-released closes every released session" \
  || bad "close-released closes every released session" "$close_out"
got=$(code "$third_url")
[ "$got" = "200" ] && pass "close-released leaves active sessions alone" || bad "close-released leaves active sessions alone" "got $got"
got=$(code "$one_url")
[ "$got" = "404" ] && pass "close-released revokes the released link" || bad "close-released revokes the released link" "got $got"
OPENX_RUNTIME_DIR="$tmp/rt-idle2" "$cli_bin" stop >/dev/null 2>&1
OPENX_RUNTIME_DIR="$tmp/rt-idle" "$cli_bin" stop >/dev/null 2>&1

# an explicit stop revokes the saved links, so a fresh start's token rejects the old URL
OPENX_RUNTIME_DIR="$tmp/rt-idle" "$cli_bin" --no-open --port "$port2" notes.txt >/dev/null 2>&1
got=$(req -o /dev/null -w '%{http_code}' "$old_url")
[ "$got" = "403" ] && pass "an old URL is 403 after a restart" || bad "an old URL is 403 after a restart" "got $got"
OPENX_RUNTIME_DIR="$tmp/rt-idle" "$cli_bin" stop >/dev/null 2>&1

# --- idle 0 never releases ------------------------------------------------
mkdir -p "$tmp/rt-keep"
chmod 700 "$tmp/rt-keep"
port3=$(free_port)
keep_url=$(OPENX_RUNTIME_DIR="$tmp/rt-keep" "$cli_bin" --no-open --port "$port3" --idle 0 notes.txt 2>/dev/null | head -n 1)
pid3=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$tmp/rt-keep/server.json")
keep_id=$(id_of "$keep_url")
sleep 2
kill -0 "$pid3" 2>/dev/null && pass "--idle 0 keeps the daemon alive" || bad "--idle 0 keeps the daemon alive"
keep_line=$(OPENX_RUNTIME_DIR="$tmp/rt-keep" "$cli_bin" ls 2>/dev/null | awk -F '\t' -v want="$keep_id" '$1 == want')
[ "$(printf '%s' "$keep_line" | awk -F '\t' '{print $4}')" != "released" ] \
  && pass "--idle 0 never releases a session" \
  || bad "--idle 0 never releases a session" "$keep_line"
OPENX_RUNTIME_DIR="$tmp/rt-keep" "$cli_bin" stop >/dev/null 2>&1

fi
if want core; then
# --- stop -----------------------------------------------------------------
OPENX_RUNTIME_DIR="$tmp/rt" "$cli_bin" stop >/dev/null 2>&1
rc=$?
[ "$rc" -eq 0 ] && pass "stop exits 0" || bad "stop exits 0" "rc=$rc"
sleep 0.3
kill -0 "$daemon_pid" 2>/dev/null && bad "stop ends the daemon" || pass "stop ends the daemon"


fi
if want cli; then
# --- two cold starts race into one daemon ---------------------------------
mkdir -p "$tmp/rt-race"
chmod 700 "$tmp/rt-race"
port4=$(free_port)
OPENX_RUNTIME_DIR="$tmp/rt-race" "$cli_bin" --no-open --port "$port4" notes.txt >"$tmp/race1.out" 2>"$tmp/race1.err" &
race1=$!
OPENX_RUNTIME_DIR="$tmp/rt-race" "$cli_bin" --no-open --port "$port4" page.html >"$tmp/race2.out" 2>"$tmp/race2.err" &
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
race_code=$(req -L -c "$tmp/race.jar" -b "$tmp/race.jar" -o /dev/null -w '%{http_code}' -H 'Sec-Fetch-Dest: document' "$race_url1")
[ "$race_code" = "200" ] && pass "the racing daemon serves" || bad "the racing daemon serves" "got $race_code"
race_pid=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$tmp/rt-race/server.json")
kill -0 "$race_pid" 2>/dev/null && pass "exactly one daemon survived the race" || bad "exactly one daemon survived the race"
if grep -q "another openx is starting" "$tmp/race1.err" "$tmp/race2.err" 2>/dev/null; then
  bad "the loser waited instead of erroring"
else
  pass "the loser waited instead of erroring"
fi
OPENX_RUNTIME_DIR="$tmp/rt-race" "$cli_bin" stop >/dev/null 2>&1

# --- SIGKILL leftovers do not block the next start ------------------------
mkdir -p "$tmp/rt-kill"
chmod 700 "$tmp/rt-kill"
port5=$(free_port)
kill_url=$(OPENX_RUNTIME_DIR="$tmp/rt-kill" "$cli_bin" --no-open --port "$port5" notes.txt 2>/dev/null | head -n 1)
kill_pid=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$tmp/rt-kill/server.json")
kill -9 "$kill_pid" 2>/dev/null
sleep 0.3
[ -e "$tmp/rt-kill/openx.sock" ] && [ -f "$tmp/rt-kill/server.json" ] && [ -d "$tmp/rt-kill/lock" ]   && pass "a SIGKILL leaves socket, record and lock behind"   || bad "a SIGKILL leaves socket, record and lock behind"
kill_url2=$(OPENX_RUNTIME_DIR="$tmp/rt-kill" "$cli_bin" --no-open --port "$port5" notes.txt 2>"$tmp/kill.err")
kill_rc=$?
[ "$kill_rc" -eq 0 ] && pass "a start after SIGKILL exits 0" || bad "a start after SIGKILL exits 0" "rc=$kill_rc $(cat "$tmp/kill.err")"
kill_pid2=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$tmp/rt-kill/server.json")
[ "$kill_pid2" != "$kill_pid" ] && pass "the restart is a new daemon" || bad "the restart is a new daemon"
kill_code=$(req -L -c "$tmp/kill.jar" -b "$tmp/kill.jar" -o /dev/null -w '%{http_code}' -H 'Sec-Fetch-Dest: document' "$kill_url2")
[ "$kill_code" = "200" ] && pass "the restarted daemon serves" || bad "the restarted daemon serves" "got $kill_code"
kill_old=$(req -o /dev/null -w '%{http_code}' "$kill_url")
[ "$kill_old" = "403" ] && pass "the pre-SIGKILL URL is 403 after the restart" || bad "the pre-SIGKILL URL is 403 after the restart" "got $kill_old"
OPENX_RUNTIME_DIR="$tmp/rt-kill" "$cli_bin" stop >/dev/null 2>&1

fi
if want locks; then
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
OPENX_RUNTIME_DIR="$tmp/rt-lock-live" "$cli_bin" --no-open --port "$port6" notes.txt \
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
OPENX_RUNTIME_DIR="$tmp/rt-take" "$cli_bin" --no-open --port "$port7" notes.txt \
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
OPENX_RUNTIME_DIR="$tmp/rt-take" "$cli_bin" stop >/dev/null 2>&1

fi
if want cli; then
# --- a runtime directory another account can read is a hard failure ------
# The token lives in that directory, so a wrong mode is refused by name and by
# found mode, and refused at once instead of hanging — the successor to the
# old "crash exits without hang".
mkdir -p "$tmp/rt-open"
chmod 755 "$tmp/rt-open"
rtopen_start=$(date +%s)
OPENX_RUNTIME_DIR="$tmp/rt-open" "$cli_bin" --no-open notes.txt >"$tmp/rtopen.out" 2>"$tmp/rtopen.err"
rtopen_rc=$?
rtopen_elapsed=$(( $(date +%s) - rtopen_start ))
[ "$rtopen_rc" -eq 1 ] && [ "$rtopen_elapsed" -le 15 ] \
  && pass "crash exits without hang" || bad "crash exits without hang" "rc=$rtopen_rc elapsed=${rtopen_elapsed}s"
grep -qF "$tmp/rt-open" "$tmp/rtopen.err" && grep -q 'mode 0700' "$tmp/rtopen.err" \
  && pass "the ownership failure names the path" || bad "the ownership failure names the path" "$(cat "$tmp/rtopen.err")"
[ -s "$tmp/rtopen.out" ] && bad "a refused runtime directory prints no URL" || pass "a refused runtime directory prints no URL"
chmod 700 "$tmp/rt-open"

# A relative variable is ignored, so the failure must name the directory that is
# actually in use rather than sending the reader to fix a setting not in effect.
mkdir -p "$tmp/xdg/openx"
chmod 755 "$tmp/xdg/openx"
OPENX_RUNTIME_DIR="relative/path" XDG_RUNTIME_DIR="$tmp/xdg" "$cli_bin" --no-open notes.txt \
  >"$tmp/rtignored.out" 2>"$tmp/rtignored.err"
rtignored_rc=$?
[ "$rtignored_rc" -eq 1 ] && pass "an ignored runtime variable still fails on the directory in use" \
  || bad "an ignored runtime variable still fails on the directory in use" "rc=$rtignored_rc"
grep -qF "using the runtime directory $tmp/xdg/openx" "$tmp/rtignored.err" \
  && pass "the failure names the directory actually in use" \
  || bad "the failure names the directory actually in use" "$(cat "$tmp/rtignored.err")"
grep -q 'point OPENX_RUNTIME_DIR' "$tmp/rtignored.err" \
  && bad "an ignored variable is not blamed for the directory" \
  || pass "an ignored variable is not blamed for the directory"
chmod 700 "$tmp/xdg/openx"

fi
if want cli; then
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
OPENX_RUNTIME_DIR="$tmp/rt-foreign" "$cli_bin" --no-open --port "$foreign_port" notes.txt \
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
OPENX_RUNTIME_DIR="$tmp/rt-orphan" "$cli_bin" --no-open --port "$orphan_port" notes.txt >/dev/null 2>&1
orphan_pid=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$tmp/rt-orphan/server.json")
rm -f "$tmp/rt-orphan/server.json" "$tmp/rt-orphan/openx.sock"
rm -rf "$tmp/rt-orphan/lock"
OPENX_RUNTIME_DIR="$tmp/rt-orphan" "$cli_bin" --no-open --port "$orphan_port" notes.txt \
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
OPENX_RUNTIME_DIR="$tmp/rt-own" "$cli_bin" --no-open --port "$own_port" notes.txt >/dev/null 2>&1
own_pid=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$tmp/rt-own/server.json")
rm -f "$tmp/rt-own/openx.sock"
rm -rf "$tmp/rt-own/lock"
OPENX_RUNTIME_DIR="$tmp/rt-own" "$cli_bin" --no-open --port "$own_port" notes.txt \
  >"$tmp/own.out" 2>"$tmp/own.err"
own_rc=$?
[ "$own_rc" -eq 1 ] && pass "an unreachable own daemon fails the start" || bad "an unreachable own daemon fails the start" "rc=$own_rc"
grep -q "own daemon" "$tmp/own.err" && grep -q "openx stop" "$tmp/own.err" \
  && pass "our own daemon is recognised and openx stop is advised" \
  || bad "our own daemon is recognised and openx stop is advised" "$(cat "$tmp/own.err")"
OPENX_RUNTIME_DIR="$tmp/rt-own" "$cli_bin" stop >/dev/null 2>&1
sleep 0.3
kill -0 "$own_pid" 2>/dev/null && bad "stop reached a daemon with no socket" || pass "stop reached a daemon with no socket"

# 4. a live pid in this directory that is not the daemon on the port
mkdir -p "$tmp/rt-other" "$tmp/rt-elsewhere"
chmod 700 "$tmp/rt-other" "$tmp/rt-elsewhere"
other_port=$(free_port)
OPENX_RUNTIME_DIR="$tmp/rt-elsewhere" "$cli_bin" --no-open --port "$other_port" notes.txt >/dev/null 2>&1
sleep 30 &
other_pid=$!
extra_pids="$extra_pids $other_pid"
printf '{"app":"openx","version":"0.1.0","protocol":1,"pid":%s,"startedAt":"","bind":"127.0.0.1","origin":"http://127.0.0.1:9999","port":9999,"token":"t","nonce":"n"}\n' \
  "$other_pid" >"$tmp/rt-other/server.json"
chmod 600 "$tmp/rt-other/server.json"
OPENX_RUNTIME_DIR="$tmp/rt-other" "$cli_bin" --no-open --port "$other_port" notes.txt \
  >"$tmp/other.out" 2>"$tmp/other.err"
other_rc=$?
[ "$other_rc" -eq 1 ] && pass "a mismatched runtime directory fails the start" || bad "a mismatched runtime directory fails the start" "rc=$other_rc"
grep -q "different runtime directory" "$tmp/other.err" && grep -q "OPENX_RUNTIME_DIR" "$tmp/other.err" \
  && pass "a different context is answered with align or --port, never kill" \
  || bad "a different context is answered with align or --port, never kill" "$(cat "$tmp/other.err")"
kill "$other_pid" 2>/dev/null
OPENX_RUNTIME_DIR="$tmp/rt-elsewhere" "$cli_bin" stop >/dev/null 2>&1

fi
if want cli; then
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
OPENX_RUNTIME_DIR="$tmp/rt-old" "$cli_bin" --no-open --port "$old_port" notes.txt \
  >"$tmp/mismatch.out" 2>"$tmp/mismatch.err"
mismatch_rc=$?
[ "$mismatch_rc" -eq 1 ] && pass "a protocol mismatch is fatal" || bad "a protocol mismatch is fatal" "rc=$mismatch_rc $(cat "$tmp/mismatch.err")"
grep -q "another version" "$tmp/mismatch.err" && grep -q "openx stop" "$tmp/mismatch.err" \
  && pass "the mismatch message says to run openx stop" \
  || bad "the mismatch message says to run openx stop" "$(cat "$tmp/mismatch.err")"
OPENX_RUNTIME_DIR="$tmp/rt-old" "$cli_bin" stop >/dev/null 2>&1
stop_rc=$?
[ "$stop_rc" -eq 0 ] && pass "stop exits 0 on a mismatched daemon" || bad "stop exits 0 on a mismatched daemon" "rc=$stop_rc"
sleep 0.3
kill -0 "$fake_pid" 2>/dev/null && bad "stop ended the mismatched daemon" || pass "stop ended the mismatched daemon"

# --- the daemon's own gate: everything but ping and stop needs our version --
mkdir -p "$tmp/rt-gate"
chmod 700 "$tmp/rt-gate"
gate_port=$(free_port)
OPENX_RUNTIME_DIR="$tmp/rt-gate" "$cli_bin" --no-open --port "$gate_port" notes.txt >/dev/null 2>&1
gate_pid=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$tmp/rt-gate/server.json")
[ -n "$gate_pid" ] && pass "the gate daemon is up" || bad "the gate daemon is up" "$(tail -3 "$tmp/rt-gate/openx.log" 2>/dev/null)"
gate_status=$(IPC_SOCKET="$tmp/rt-gate/openx.sock" IPC_OP=status IPC_VERSION=99 \
  "$bun_bin" "$repo/tests/fixtures/ipc-call.ts" 2>/dev/null)
printf '%s' "$gate_status" | grep -q '"ok":false' \
  && pass "a foreign protocol version is refused for status" || bad "a foreign protocol version is refused for status" "$gate_status"
printf '%s' "$gate_status" | grep -q 'another version' \
  && pass "the refusal says the daemon is from another version" || bad "the refusal says the daemon is from another version" "$gate_status"
gate_stop=$(IPC_SOCKET="$tmp/rt-gate/openx.sock" IPC_OP=stop IPC_VERSION=99 \
  "$bun_bin" "$repo/tests/fixtures/ipc-call.ts" 2>/dev/null)
printf '%s' "$gate_stop" | grep -q '"ok":true' \
  && pass "stop is exempt from the protocol version check" || bad "stop is exempt from the protocol version check" "$gate_stop"
i=0
while [ "$i" -lt 50 ] && kill -0 "$gate_pid" 2>/dev/null; do sleep 0.1; i=$((i + 1)); done
kill -0 "$gate_pid" 2>/dev/null && bad "an exempt stop still ends the daemon" || pass "an exempt stop still ends the daemon"

fi
if want serving; then
# --- live reload ----------------------------------------------------------
# A tree of its own, so these registrations start cold and the watcher is the
# only thing under test.
mkdir -p "$tmp/live/sub" "$tmp/rt-live"
chmod 700 "$tmp/rt-live"
printf '# live\n' >"$tmp/live/doc.md"
printf 'one\n' >"$tmp/live/sub/b.txt"
portL=$(free_port)
live_url=$(OPENX_RUNTIME_DIR="$tmp/rt-live" "$cli_bin" --no-open --port "$portL" "$tmp/live" 2>"$tmp/live.err" | head -n 1)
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

scoped() {  # watch scope
  curl -sS --noproxy '*' --max-time 3 "$live_origin/__events/$live_id?token=$live_tok&last=2&watch=$1&scope=$2"
}
body=$(scoped doc.md file)
if printf '%s' "$body" | grep -q '^event: sync' && ! printf '%s' "$body" | grep -q '^event: replay'; then
  pass "a scoped reconnect ignores missed changes to other files"
else
  bad "a scoped reconnect ignores missed changes to other files" "$body"
fi
body=$(scoped sub%2Fb.txt file)
printf '%s' "$body" | grep -q '^event: replay' && pass "a scoped reconnect replays a missed change to its own file" || bad "a scoped reconnect replays a missed change to its own file" "$body"
body=$(scoped sub index)
printf '%s' "$body" | grep -q '^event: replay' && pass "a directory index replay hears a missed direct child change" || bad "a directory index replay hears a missed direct child change" "$body"
body=$(scoped "" index)
if printf '%s' "$body" | grep -q '^event: sync' && ! printf '%s' "$body" | grep -q '^event: replay'; then
  pass "a directory index replay ignores a missed nested change"
else
  bad "a directory index replay ignores a missed nested change" "$body"
fi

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
other_url=$(OPENX_RUNTIME_DIR="$tmp/rt-live" "$cli_bin" --no-open --port "$portL" "$tmp/live/other.txt" 2>/dev/null | head -n 1)
got=$(code "$other_url")
[ "$got" = "200" ] && pass "another page still opens while four streams are held" || bad "another page still opens while four streams are held" "got $got"
# The prefix is part of the entry's identity, not decoration: the other one is
# a 404 rather than a second way in.
printf 'standalone\n' >"$tmp/live-solo.txt"
solo_url=$(OPENX_RUNTIME_DIR="$tmp/rt-live" "$cli_bin" --no-open --port "$portL" "$tmp/live-solo.txt" 2>/dev/null | head -n 1)
solo_id=$(id_of "$solo_url")
case $solo_url in
  "$live_origin"/"$solo_id"/*) pass "a file outside the directory entry gets its own file entry" ;;
  *) bad "a file outside the directory entry gets its own file entry" "$solo_url" ;;
esac
got=$(code "$live_origin/$solo_id/?token=$live_tok")
[ "$got" = "302" ] && pass "a file entry's root redirects to the file" || bad "a file entry's root redirects to the file" "got $got"
got=$(code "$live_origin/$solo_id/live-solo.txt?token=$live_tok")
[ "$got" = "200" ] && pass "a file entry serves its file under the shared prefix" \
  || bad "a file entry serves its file under the shared prefix" "got $got"
got=$(code "$live_origin/$live_id/?token=$live_tok")
[ "$got" = "200" ] && pass "a directory entry serves its root under the shared prefix" || bad "a directory entry serves its root under the shared prefix" "got $got"

live_status=$(OPENX_RUNTIME_DIR="$tmp/rt-live" "$cli_bin" status 2>/dev/null)
printf '%s' "$live_status" | grep -q "	watching	0	" \
  && pass "status reports a watching entry" \
  || bad "status reports a watching entry" "$live_status"

OPENX_RUNTIME_DIR="$tmp/rt-live" "$cli_bin" close "$live_id" >/dev/null 2>&1
i=0
while [ "$i" -lt 30 ] && ! grep -q '^event: closed' "$sse" 2>/dev/null; do sleep 0.1; i=$((i + 1)); done
grep -q '^event: closed' "$sse" && pass "closing an entry ends its stream with closed" || bad "closing an entry ends its stream with closed" "$(cat "$sse")"
got=$(code "$live_origin/$live_id/?token=$live_tok")
[ "$got" = "404" ] && pass "a closed entry is 404" || bad "a closed entry is 404" "got $got"

fi
if want gitignore; then
# --- .gitignore filtering --------------------------------------------------
# A directory's .gitignore silences change events for the paths it ignores;
# hiding ignored entries in the tree and listing is opt-in.
mkdir -p "$tmp/gi/proj/sub" "$tmp/gi/proj/src" "$tmp/gi/proj/.git" "$tmp/gi/other" "$tmp/rt-gi"
chmod 700 "$tmp/rt-gi"
cat >"$tmp/gi/proj/.gitignore" <<'GI'
dist/
*.log
!keep.log
*.tmp
secret.md
GI
printf '!keep.tmp\n' >"$tmp/gi/proj/sub/.gitignore"
printf 'app\n' >"$tmp/gi/proj/src/app.ts"
printf 'hello\n' >"$tmp/gi/proj/keep.log"
printf 'cfg\n' >"$tmp/gi/proj/.git/config"
printf 'secret.md\n' >"$tmp/gi/other/.gitignore"
printf 's\n' >"$tmp/gi/other/secret.md"
printf 'n\n' >"$tmp/gi/other/note.md"
portG=$(free_port)
gi_cli() {
  OPENX_RUNTIME_DIR="$tmp/rt-gi" "$cli_bin" "$@"
}
gi_url=$(gi_cli --no-open --port "$portG" "$tmp/gi/proj" 2>/dev/null | head -n 1)
gi_id=$(id_of "$gi_url")
gi_tok=$(printf '%s' "$gi_url" | sed 's/.*token=//')
gi_origin="http://127.0.0.1:$portG"
[ -n "$gi_id" ] && pass "gitignore: a directory entry registers" || bad "gitignore: a directory entry registers" "$gi_url"

sse_gi="$tmp/sse-gi"
: >"$sse_gi"
curl -sS --noproxy '*' -N --max-time 40 -H 'Accept: text/event-stream' \
  "$gi_origin/__events/$gi_id?token=$gi_tok" >"$sse_gi" &
extra_pids="$extra_pids $!"
i=0
while [ "$i" -lt 30 ] && ! grep -q '^event: sync' "$sse_gi" 2>/dev/null; do sleep 0.1; i=$((i + 1)); done
sleep 1.2
gi_mark=$(changes_in "$sse_gi")

mkdir -p "$tmp/gi/proj/dist/nested"
printf 'a\n' >"$tmp/gi/proj/dist/a.js"
printf 'b\n' >"$tmp/gi/proj/dist/nested/b.js"
printf 'l\n' >"$tmp/gi/proj/app.log"
printf 'g\n' >"$tmp/gi/proj/.git/index"
sleep 0.8
[ "$(changes_in "$sse_gi")" -eq "$gi_mark" ] \
  && pass "gitignore: ignored directory, log and .git writes raise no change" \
  || bad "gitignore: ignored directory, log and .git writes raise no change" "$(cat "$sse_gi")"

printf 'x\n' >"$tmp/gi/proj/keep.log"
printf 'y\n' >>"$tmp/gi/proj/src/app.ts"
wait_changes "$sse_gi" $((gi_mark + 2)) 30 \
  && pass "gitignore: a negated file and a normal file still raise changes" \
  || bad "gitignore: a negated file and a normal file still raise changes" "$(cat "$sse_gi")"
grep -q '"path":"keep.log"' "$sse_gi" && grep -q '"path":"src/app.ts"' "$sse_gi" \
  && pass "gitignore: those changes name their paths" \
  || bad "gitignore: those changes name their paths" "$(cat "$sse_gi")"

gi_mark=$(changes_in "$sse_gi")
printf 'k\n' >"$tmp/gi/proj/sub/keep.tmp"
printf 'd\n' >"$tmp/gi/proj/sub/drop.tmp"
wait_changes "$sse_gi" $((gi_mark + 1)) 30
sleep 0.5
[ "$(changes_in "$sse_gi")" -eq "$((gi_mark + 1))" ] && grep -q '"path":"sub/keep.tmp"' "$sse_gi" \
  && pass "gitignore: a nested .gitignore unignores its own file only" \
  || bad "gitignore: a nested .gitignore unignores its own file only" "$(cat "$sse_gi")"

gi_mark=$(changes_in "$sse_gi")
printf '\nbuild/\n' >>"$tmp/gi/proj/.gitignore"
wait_changes "$sse_gi" $((gi_mark + 1)) 30 && grep -q '"path":".gitignore"' "$sse_gi" \
  && pass "gitignore: editing .gitignore raises a change naming it" \
  || bad "gitignore: editing .gitignore raises a change naming it" "$(cat "$sse_gi")"
gi_mark=$(changes_in "$sse_gi")
mkdir -p "$tmp/gi/proj/build"
printf 'out\n' >"$tmp/gi/proj/build/out.js"
sleep 0.8
[ "$(changes_in "$sse_gi")" -eq "$gi_mark" ] \
  && pass "gitignore: an edited rule applies to later writes" \
  || bad "gitignore: an edited rule applies to later writes" "$(cat "$sse_gi")"

gi_mark=$(changes_in "$sse_gi")
printf '!dist/\n' >>"$tmp/gi/proj/.gitignore"
wait_changes "$sse_gi" $((gi_mark + 1)) 30
gi_mark=$(changes_in "$sse_gi")
printf 'z\n' >"$tmp/gi/proj/dist/a.js"
wait_changes "$sse_gi" $((gi_mark + 1)) 30 && grep -q '"path":"dist/a.js"' "$sse_gi" \
  && pass "gitignore: unignoring a directory reports its writes again" \
  || bad "gitignore: unignoring a directory reports its writes again" "$(cat "$sse_gi")"

gi_page=$(req -L -c "$tmp/gi.jar" -b "$tmp/gi.jar" -H 'Sec-Fetch-Dest: document' "$gi_url")
printf '%s' "$gi_page" | grep -q '"dist/"' && printf '%s' "$gi_page" | grep -q '"app.log"' \
  && pass "gitignore: the tree shows ignored entries by default" \
  || bad "gitignore: the tree shows ignored entries by default"
printf '%s' "$gi_page" | grep -o 'data-item-path="app.log"[^>]*' | grep -q 'data-ignored="true"' \
  && ! printf '%s' "$gi_page" | grep -o 'data-item-path="keep.log"[^>]*' | grep -q 'data-ignored="true"' \
  && pass "gitignore: ignored tree rows carry the muted marker" \
  || bad "gitignore: ignored tree rows carry the muted marker"
printf '%s' "$gi_page" | grep -q 'data-pinned=""' && ! printf '%s' "$gi_page" | grep -q 'data-collapsed=""' \
  && pass "a directory entry opens its tree pinned" \
  || bad "a directory entry opens its tree pinned"
printf '%s' "$gi_page" | grep -q '<body class="browser tree-pinned">' \
  && pass "a directory entry renders its first paint pinned" \
  || bad "a directory entry renders its first paint pinned"
printf '%s' "$gi_page" | grep -q 'class="tree-settings-button"' \
  && pass "the tree footer carries the settings entry" \
  || bad "the tree footer carries the settings entry"
gi_tree_show=$(req -H 'Sec-Fetch-Dest: json' -b "$tmp/gi.jar" "$gi_origin/__tree/$gi_id/?gitignore=0")
printf '%s' "$gi_tree_show" | grep -q '"app.log"' \
  && printf '%s' "$gi_tree_show" | grep -q '"ignored":\[.*"app.log"' \
  && pass "gitignore: the tree API shows ignored entries by default and marks them" \
  || bad "gitignore: the tree API shows ignored entries by default and marks them" "$(printf '%s' "$gi_tree_show" | head -c 200)"
gi_tree_hide=$(req -H 'Sec-Fetch-Dest: json' -b "$tmp/gi.jar" "$gi_origin/__tree/$gi_id/?gitignore=1&hidden=0")
printf '%s' "$gi_tree_hide" | grep -q '"dist/"' && ! printf '%s' "$gi_tree_hide" | grep -q '"app.log"' \
  && printf '%s' "$gi_tree_hide" | grep -q '"hidden":2' \
  && printf '%s' "$gi_tree_hide" | grep -q '"ignored":\[\]' \
  && pass "gitignore: the tree API honors hiding and counts hidden entries" \
  || bad "gitignore: the tree API honors hiding and counts hidden entries" "$(printf '%s' "$gi_tree_hide" | head -c 200)"
printf '%s' "$gi_page" | grep -q "<a href=\"/$gi_id/dist/\">dist/</a>" \
  && printf '%s' "$gi_page" | grep -q "<a href=\"/$gi_id/app.log\">app.log</a>" \
  && printf '%s' "$gi_page" | grep -q '<tr data-ignored="true"><td class="name"><a href="/'$gi_id'/app.log">' \
  && pass "gitignore: the opening listing shows ignored entries by default" \
  || bad "gitignore: the opening listing shows ignored entries by default"
gi_hidden_cookie="openx_$portG=$gi_tok; openx-tree-gitignore=1; openx-tree-hide-hidden=0"
gi_page_hidden=$(req -H "Cookie: $gi_hidden_cookie" "$gi_origin/$gi_id/")
printf '%s' "$gi_page_hidden" | grep -q '"dist/"' && ! printf '%s' "$gi_page_hidden" | grep -q '"app.log"' \
  && printf '%s' "$gi_page_hidden" | grep -q 'pane-hidden-note' \
  && ! printf '%s' "$gi_page_hidden" | grep -q "<a href=\"/$gi_id/app.log\">app.log</a>" \
  && pass "gitignore: hiding applies to both the tree and listing from the cookie" \
  || bad "gitignore: hiding applies to both the tree and listing from the cookie" "$(printf '%s' "$gi_page_hidden" | grep -o 'pane-hidden-note\|app.log\|dist/' | head -5)"
printf '%s' "$gi_page_hidden" | grep -q "pane-settings-link" \
  && pass "gitignore: the hidden-entries notice links to settings" \
  || bad "gitignore: the hidden-entries notice links to settings"
gi_page_dot=$(req -H "Cookie: openx_$portG=$gi_tok; openx-tree-gitignore=0; openx-tree-hide-hidden=1" "$gi_origin/$gi_id/")
printf '%s' "$gi_page_dot" | grep -q '"app.log"' \
  && ! printf '%s' "$gi_page_dot" | grep -Fq 'data-item-path=".gitignore"' \
  && ! printf '%s' "$gi_page_dot" | grep -Fq "href=\"/$gi_id/.gitignore\"" \
  && printf '%s' "$gi_page_dot" | grep -q 'pane-hidden-note' \
  && pass "hide_hidden: dotfiles are hidden without hiding ignored files" \
  || bad "hide_hidden: dotfiles are hidden without hiding ignored files" "$(printf '%s' "$gi_page_dot" | grep -o 'gitignore\|app.log\|pane-hidden-note' | head -5)"
gi_code=$(code -b "$tmp/gi.jar" -H 'Sec-Fetch-Dest: document' -H 'Accept: text/html' "$gi_origin/$gi_id/app.log")
[ "$gi_code" = "200" ] && pass "gitignore: an ignored file still opens directly" || bad "gitignore: an ignored file still opens directly" "got $gi_code"

gi_secret_url=$(gi_cli --no-open --port "$portG" "$tmp/gi/other/secret.md" 2>/dev/null | head -n 1)
gi_note_url=$(gi_cli --no-open --port "$portG" "$tmp/gi/other/note.md" 2>/dev/null | head -n 1)
gi_secret_id=$(id_of "$gi_secret_url")
gi_note_id=$(id_of "$gi_note_url")
sse_secret="$tmp/sse-gi-secret"
sse_note="$tmp/sse-gi-note"
: >"$sse_secret"
: >"$sse_note"
curl -sS --noproxy '*' -N --max-time 40 -H 'Accept: text/event-stream' \
  "$gi_origin/__events/$gi_secret_id?token=$gi_tok" >"$sse_secret" &
extra_pids="$extra_pids $!"
curl -sS --noproxy '*' -N --max-time 40 -H 'Accept: text/event-stream' \
  "$gi_origin/__events/$gi_note_id?token=$gi_tok" >"$sse_note" &
extra_pids="$extra_pids $!"
i=0
while [ "$i" -lt 30 ] && { ! grep -q '^event: sync' "$sse_secret" 2>/dev/null || ! grep -q '^event: sync' "$sse_note" 2>/dev/null; }; do
  sleep 0.1
  i=$((i + 1))
done
secret_mark=$(changes_in "$sse_secret")
note_mark=$(changes_in "$sse_note")
printf 's2\n' >"$tmp/gi/other/secret.md"
printf 'n2\n' >"$tmp/gi/other/note.md"
wait_changes "$sse_note" $((note_mark + 1)) 30
sleep 0.5
[ "$(changes_in "$sse_secret")" -eq "$secret_mark" ] \
  && pass "gitignore: an ignored file entry raises no change" \
  || bad "gitignore: an ignored file entry raises no change" "$(cat "$sse_secret")"
[ "$(changes_in "$sse_note")" -eq "$((note_mark + 1))" ] && grep -q '"path":"note.md"' "$sse_note" \
  && pass "gitignore: a normal file entry still raises a change" \
  || bad "gitignore: a normal file entry still raises a change" "$(cat "$sse_note")"
gi_cli stop >/dev/null 2>&1

fi
if want streams; then
# --- idle with streams ----------------------------------------------------
mkdir -p "$tmp/live" "$tmp/rt-live-idle"
printf '# live\n' >"$tmp/live/doc.md"
chmod 700 "$tmp/rt-live-idle"
portI=$(free_port)
idle_url=$(OPENX_RUNTIME_DIR="$tmp/rt-live-idle" "$cli_bin" --no-open --port "$portI" --idle 2 "$tmp/live/doc.md" 2>/dev/null | head -n 1)
idle_id=$(id_of "$idle_url")
idle_pid=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$tmp/rt-live-idle/server.json")
idle_released=0
i=0
while [ "$i" -lt 80 ]; do
  curl -sS --noproxy '*' --max-time 1 "http://127.0.0.1:$portI/00000000/x?token=wrong" >/dev/null 2>&1
  line=$(OPENX_RUNTIME_DIR="$tmp/rt-live-idle" "$cli_bin" ls 2>/dev/null | awk -F '\t' -v want="$idle_id" '$1 == want')
  if [ -n "$line" ] && [ "$(printf '%s' "$line" | awk -F '\t' '{print $4}')" = "released" ]; then
    idle_released=1
    break
  fi
  sleep 0.3
  i=$((i + 1))
done
[ "$idle_released" = "1" ] && pass "an unauthorised request does not reset the idle budget" || bad "an unauthorised request does not reset the idle budget"
kill -0 "$idle_pid" 2>/dev/null && pass "an unauthorised request does not stop the daemon" || bad "an unauthorised request does not stop the daemon"

mkdir -p "$tmp/rt-live-hold"
chmod 700 "$tmp/rt-live-hold"
printf '# other\n' >"$tmp/live/other.md"
portH=$(free_port)
hold_urls=$(OPENX_RUNTIME_DIR="$tmp/rt-live-hold" "$cli_bin" --no-open --port "$portH" --idle 3 "$tmp/live/doc.md" "$tmp/live/other.md" 2>/dev/null)
hold_url=$(printf '%s\n' "$hold_urls" | sed -n '1p')
other_url=$(printf '%s\n' "$hold_urls" | sed -n '2p')
other_id=$(id_of "$other_url")
hold_pid=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$tmp/rt-live-hold/server.json")
hold_id=$(id_of "$hold_url")
hold_tok=$(printf '%s' "$hold_url" | sed 's/.*token=//')
hold_sse="$tmp/sse-hold"
curl -sS --noproxy '*' -N --max-time 30 -H 'Accept: text/event-stream' \
  "http://127.0.0.1:$portH/__events/$hold_id?token=$hold_tok" >"$hold_sse" &
hold_curl=$!
extra_pids="$extra_pids $hold_curl"
sleep 4.2
hold_entry=$(OPENX_RUNTIME_DIR="$tmp/rt-live-hold" "$cli_bin" ls 2>/dev/null | awk -F '\t' -v want="$hold_id" '$1 == want')
[ "$(printf '%s' "$hold_entry" | awk -F '\t' '{print $4}')" != "released" ] \
  && pass "a held stream keeps its session past the idle window" \
  || bad "a held stream keeps its session past the idle window" "$hold_entry"
# A held stream protects only its own entry; the sibling releases on schedule.
other_released=0
i=0
while [ "$i" -lt 40 ]; do
  other_entry=$(OPENX_RUNTIME_DIR="$tmp/rt-live-hold" "$cli_bin" ls 2>/dev/null | awk -F '\t' -v want="$other_id" '$1 == want')
  if [ "$(printf '%s' "$other_entry" | awk -F '\t' '{print $4}')" = "released" ]; then other_released=1; break; fi
  sleep 0.25
  i=$((i + 1))
done
hold_entry=$(OPENX_RUNTIME_DIR="$tmp/rt-live-hold" "$cli_bin" ls 2>/dev/null | awk -F '\t' -v want="$hold_id" '$1 == want')
[ "$other_released" = "1" ] \
  && [ "$(printf '%s' "$hold_entry" | awk -F '\t' '{print $4}')" != "released" ] \
  && pass "a held stream does not hold another session" \
  || bad "a held stream does not hold another session" "hold=$hold_entry other=$other_entry"
# No window is running under a stream, so the budget is not elapsing: status
# must not count it down.
hold_line=$(OPENX_RUNTIME_DIR="$tmp/rt-live-hold" "$cli_bin" status 2>/dev/null | grep -E '^origin ')
case $hold_line in
  *"remaining -") pass "a held stream reports no remaining budget" ;;
  *) bad "a held stream reports no remaining budget" "$hold_line" ;;
esac
kill "$hold_curl" 2>/dev/null
sleep 0.8
hold_entry=$(OPENX_RUNTIME_DIR="$tmp/rt-live-hold" "$cli_bin" ls 2>/dev/null | awk -F '\t' -v want="$hold_id" '$1 == want')
[ "$(printf '%s' "$hold_entry" | awk -F '\t' '{print $4}')" != "released" ] \
  && pass "closing the last stream leaves a full idle window" \
  || bad "closing the last stream leaves a full idle window" "$hold_entry"
hold_released=0
i=0
while [ "$i" -lt 80 ]; do
  hold_entry=$(OPENX_RUNTIME_DIR="$tmp/rt-live-hold" "$cli_bin" ls 2>/dev/null | awk -F '\t' -v want="$hold_id" '$1 == want')
  if [ "$(printf '%s' "$hold_entry" | awk -F '\t' '{print $4}')" = "released" ]; then hold_released=1; break; fi
  sleep 0.25
  i=$((i + 1))
done
[ "$hold_released" = "1" ] && pass "the session releases one window after the stream closes" || bad "the session releases one window after the stream closes" "$hold_entry"
kill -0 "$hold_pid" 2>/dev/null && pass "the daemon stays up after a stream-held release" || bad "the daemon stays up after a stream-held release"
OPENX_RUNTIME_DIR="$tmp/rt-live-hold" "$cli_bin" stop >/dev/null 2>&1
fi
if want serving; then
# close --all revokes every entry the daemon still holds, and only those
close_all_out=$(OPENX_RUNTIME_DIR="$tmp/rt-live" "$cli_bin" close --all 2>"$tmp/close-all.err")
rc=$?
[ "$rc" -eq 0 ] && pass "close --all exits 0" || bad "close --all exits 0" "rc=$rc $(cat "$tmp/close-all.err")"
printf '%s' "$close_all_out" | grep -Fq "closed $solo_id" && pass "close --all names the entry it closed" || bad "close --all names the entry it closed" "$close_all_out"
[ "$(code "$solo_url")" = "404" ] && pass "close --all revokes the served entry" || bad "close --all revokes the served entry" "got $(code "$solo_url")"

OPENX_RUNTIME_DIR="$tmp/rt-live" "$cli_bin" stop >/dev/null 2>&1

fi
if want serving; then
# --- network scope --------------------------------------------------------
# The default is loopback-only; a LAN listener is announced where it is used,
# and every explicit start-up flag a running daemon cannot honour fails with
# its real bind and port instead of silently reusing it.
mkdir -p "$tmp/rt-loop" "$tmp/rt-net" "$tmp/rt-net2"
chmod 700 "$tmp/rt-loop" "$tmp/rt-net" "$tmp/rt-net2"

local_ips=$("$bun_bin" -e 'const os = require("node:os"); const out = []; for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) if (a.family === "IPv4" && !a.internal) out.push(a.address); console.log(out.join(" "))')

loop_port=$(free_port)
loop_prefix="http://127.0.0.1:$loop_port/"
host_url=$(OPENX_RUNTIME_DIR="$tmp/rt-loop" "$cli_bin" --no-open --host 127.0.0.1 --port "$loop_port" notes.txt 2>"$tmp/host.err")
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
env_url=$(OPENX_RUNTIME_DIR="$tmp/rt-loop" env OPENX_PORT=1 OPENX_HOST=10.99.99.99 "$cli_bin" --no-open notes.txt 2>"$tmp/env.err")
env_rc=$?
[ "$env_rc" -eq 0 ] && pass "exported OPENX_PORT and OPENX_HOST do not break a running daemon" \
  || bad "exported OPENX_PORT and OPENX_HOST do not break a running daemon" "rc=$env_rc $(cat "$tmp/env.err")"
case $env_url in
  "$loop_prefix"*/notes.txt\?token=*) pass "an exported default is ignored in favour of the listening daemon" ;;
  *) bad "an exported default is ignored in favour of the listening daemon" "$env_url" ;;
esac

# An explicit flag the loopback daemon cannot honour fails and names it.
OPENX_RUNTIME_DIR="$tmp/rt-loop" "$cli_bin" --no-open --lan --port "$loop_port" notes.txt \
  >"$tmp/lanloop.out" 2>"$tmp/lanloop.err"
lanloop_rc=$?
[ "$lanloop_rc" -eq 1 ] && pass "an explicit --lan against a loopback daemon fails" \
  || bad "an explicit --lan against a loopback daemon fails" "rc=$lanloop_rc $(cat "$tmp/lanloop.err")"
grep -q "127.0.0.1:$loop_port" "$tmp/lanloop.err" && grep -q "openx stop" "$tmp/lanloop.err" \
  && pass "the --lan conflict reports the actual bind and openx stop" \
  || bad "the --lan conflict reports the actual bind and openx stop" "$(cat "$tmp/lanloop.err")"
[ -s "$tmp/lanloop.out" ] && bad "a refused registration prints no URL" || pass "a refused registration prints no URL"

other_port=$(free_port)
OPENX_RUNTIME_DIR="$tmp/rt-loop" "$cli_bin" --no-open --port "$other_port" notes.txt \
  >"$tmp/portloop.out" 2>"$tmp/portloop.err"
portloop_rc=$?
[ "$portloop_rc" -eq 1 ] && pass "an explicit --port the daemon does not hold fails" \
  || bad "an explicit --port the daemon does not hold fails" "rc=$portloop_rc $(cat "$tmp/portloop.err")"
grep -q "127.0.0.1:$loop_port" "$tmp/portloop.err" && grep -q "openx stop" "$tmp/portloop.err" \
  && pass "the --port conflict reports the actual bind and openx stop" \
  || bad "the --port conflict reports the actual bind and openx stop" "$(cat "$tmp/portloop.err")"

# --host wins over --lan, and the overridden --lan takes no part in the check.
both_url=$(OPENX_RUNTIME_DIR="$tmp/rt-loop" "$cli_bin" --no-open --host 127.0.0.1 --lan notes.txt 2>"$tmp/both.err")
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
  lan_out=$(OPENX_RUNTIME_DIR="$tmp/rt-net" "$cli_bin" --no-open --lan --port "$lan_port" notes.txt 2>"$tmp/lan.err")
  lan_rc=$?
  [ "$lan_rc" -eq 0 ] && pass "--lan starts a daemon" || bad "--lan starts a daemon" "rc=$lan_rc $(cat "$tmp/lan.err")"
  lan_url=$(printf '%s\n' "$lan_out" | head -n 1)
  lan_host=${lan_url#http://}
  lan_host=${lan_host%%:*}
  lan_prefix="http://$lan_host:$lan_port/"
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
  lan_code=$(req -L -c "$tmp/lan.jar" -b "$tmp/lan.jar" -o "$tmp/lan.body" -w '%{http_code}' -H 'Sec-Fetch-Dest: document' "$lan_url")
  [ "$lan_code" = "200" ] && pass "the LAN URL serves through the interface" || bad "the LAN URL serves through the interface" "got $lan_code"
  grep -q 'hello' "$tmp/lan.body" && grep -q 'world' "$tmp/lan.body" \
    && pass "the LAN URL serves the rendered page" || bad "the LAN URL serves the rendered page"
  req -b "$tmp/lan.jar" -o "$tmp/lan.raw" "${lan_url%%\?*}"
  [ "$(cat "$tmp/lan.raw")" = "hello
world" ] && pass "the LAN URL serves the file bytes without a navigation" \
    || bad "the LAN URL serves the file bytes without a navigation" "$(cat "$tmp/lan.raw")"

  # A later registration inherits the listener and is told so.
  lan2_out=$(OPENX_RUNTIME_DIR="$tmp/rt-net" "$cli_bin" --no-open page.html 2>"$tmp/lan2.err")
  case $lan2_out in
    "http://$lan_host:$lan_port/"*) pass "a later registration inherits the LAN origin" ;;
    *) bad "a later registration inherits the LAN origin" "$lan2_out" ;;
  esac
  grep -q "serving over LAN at http://$lan_host:$lan_port" "$tmp/lan2.err" \
    && pass "a later registration is told it lands on the LAN" \
    || bad "a later registration is told it lands on the LAN" "$(cat "$tmp/lan2.err")"

  # A wildcard daemon still refuses a loopback-only request, per the rule that
  # an explicit bind address must match the one in force.
  OPENX_RUNTIME_DIR="$tmp/rt-net" "$cli_bin" --no-open --host 127.0.0.1 --port "$lan_port" page.html \
    >"$tmp/lanrefuse.out" 2>"$tmp/lanrefuse.err"
  lanrefuse_rc=$?
  [ "$lanrefuse_rc" -eq 1 ] && pass "a bind the wildcard daemon does not hold fails" \
    || bad "a bind the wildcard daemon does not hold fails" "rc=$lanrefuse_rc $(cat "$tmp/lanrefuse.err")"
  grep -q "0.0.0.0:$lan_port" "$tmp/lanrefuse.err" && grep -q "openx stop" "$tmp/lanrefuse.err" \
    && pass "the bind conflict names the wildcard bind and openx stop" \
    || bad "the bind conflict names the wildcard bind and openx stop" "$(cat "$tmp/lanrefuse.err")"

  # An explicit non-wildcard LAN bind is advertised as written.
  spec_port=$(free_port)
  spec_prefix="http://$lan_host:$spec_port/"
  spec_out=$(OPENX_RUNTIME_DIR="$tmp/rt-net2" "$cli_bin" --no-open --host "$lan_host" --port "$spec_port" notes.txt 2>"$tmp/spec.err")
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
  OPENX_RUNTIME_DIR="$tmp/rt-net2" "$cli_bin" stop >/dev/null 2>&1
fi

# IPv6 is a usage error in this version.
OPENX_RUNTIME_DIR="$tmp/rt-loop" "$cli_bin" --no-open --host ::1 notes.txt \
  >"$tmp/v6.out" 2>"$tmp/v6.err"
v6_rc=$?
[ "$v6_rc" -eq 2 ] && pass "--host ::1 is a usage error" || bad "--host ::1 is a usage error" "rc=$v6_rc"
grep -q "invalid --host" "$tmp/v6.err" && pass "the IPv6 refusal names --host" || bad "the IPv6 refusal names --host" "$(cat "$tmp/v6.err")"
[ -s "$tmp/v6.out" ] && bad "a usage error prints nothing on stdout" || pass "a usage error prints nothing on stdout"

OPENX_RUNTIME_DIR="$tmp/rt-net" "$cli_bin" stop >/dev/null 2>&1
OPENX_RUNTIME_DIR="$tmp/rt-loop" "$cli_bin" stop >/dev/null 2>&1

# --- ported assertion parity ----------------------------------------------
# The fixtures yazi-serve's regression suite used, so its labels keep their
# meaning: the Markdown trim, a stylesheet on both request paths, the type table
# (pdf, png, svg, mp4, zip), text sniffing on an extension no MIME table knows,
# and a listing with modes, an empty directory and a non-ASCII name. One daemon
# of its own, so nothing above can register these paths first.
mkdir -p "$tmp/parity/sub" "$tmp/parity/empty" "$tmp/rt-parity"
chmod 700 "$tmp/rt-parity"
printf '# Parity\n\n- alpha\n- beta\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n~~~js\nlet x = 1;\n~~~\n\n~~~mermaid\ngraph TD; A-->B;\n~~~\n' >"$tmp/parity/notes.md"
printf '# Markdown Long\n' >"$tmp/parity/notes.markdown"
printf 'body{color:red}\n' >"$tmp/parity/style.css"
printf 'var x = 1\n' >"$tmp/parity/app.js"
printf '<!doctype html><html><body><h1>static</h1></body></html>' >"$tmp/parity/index.html"
printf '%%PDF-1.4\n%%fake\n' >"$tmp/parity/doc.pdf"
printf '\211PNG\r\n\032\n' >"$tmp/parity/pic.png"
printf '<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>\n' >"$tmp/parity/icon.svg"
# An svg may carry script; the wrapper must keep it out of the page.
printf '<svg xmlns="http://www.w3.org/2000/svg"><rect width="2" height="2"/><script>alert("svg-run")</script></svg>\n' >"$tmp/parity/scripted.svg"
printf 'RIFF0000' >"$tmp/parity/clip.mp4"
printf 'RIFF0000WAVE' >"$tmp/parity/tone.wav"
printf 'PK\003\004' >"$tmp/parity/pack.zip"
printf 'text under an extension no MIME table names\n' >"$tmp/parity/sample.zzz"
printf 'inner\n' >"$tmp/parity/sub/inner.txt"
printf 'h\303\251llo\n' >"$tmp/parity/报告 最终.pdf"

p_port=$(free_port)
p_origin="http://127.0.0.1:$p_port"
p_dir_url=$(OPENX_RUNTIME_DIR="$tmp/rt-parity" "$cli_bin" --no-open --port "$p_port" "$tmp/parity" 2>/dev/null | head -n 1)
p_dir_path=${p_dir_url%%\?*}
p_tok=${p_dir_url##*token=}
p_jar=$tmp/parity.jar
req -L -c "$p_jar" -b "$p_jar" -H 'Sec-Fetch-Dest: document' -o "$tmp/p-index.html" "$p_dir_url"

# the cookie the first navigation issues
p_nav_headers=$(req -D - -o /dev/null -H 'Sec-Fetch-Dest: document' "$p_dir_url" | tr -d '\r')
case $p_nav_headers in
  *"set-cookie: openx_$p_port="*"Path=/"*"HttpOnly"*"SameSite=Lax"*)
    pass "cookie attributes" ;;
  *) bad "cookie attributes" "$(printf '%s' "$p_nav_headers" | grep -i '^set-cookie:')" ;;
esac

# markdown: the trim, the token styles and the two head bits the page owns
p_md_headers=$(req -D - -o "$tmp/p-md.html" -H 'Sec-Fetch-Dest: document' -b "$p_jar" "${p_dir_path}notes.md" | tr -d '\r')
grep -q -- '--token-keyword: #b31d28' "$tmp/p-md.html" && pass "light and dark token variables" || bad "light and dark token variables"
grep -q 'prefers-color-scheme: dark' "$tmp/p-md.html" && pass "implicit dark mode follows the system" || bad "implicit dark mode follows the system"
grep -q 'data-theme=' "$tmp/p-md.html" && pass "generated pages carry the configured theme" || bad "generated pages carry the configured theme"
grep -q 'pre > code.language-mermaid' "$tmp/p-md.html" && pass "md mermaid mount selector" || bad "md mermaid mount selector"
printf '%s' "$p_md_headers" | grep -qi "img-src 'self' data: https: http:" && pass "md diagram icon csp" || bad "md diagram icon csp" "$(printf '%s' "$p_md_headers" | grep -i content-security-policy)"
printf '%s' "$p_md_headers" | grep -qi '^content-disposition: inline' && pass "md inline" || bad "md inline"
p_md2=$(req -H 'Sec-Fetch-Dest: document' -b "$p_jar" "${p_dir_path}notes.markdown")
printf '%s' "$p_md2" | grep -q '<h1>Markdown Long</h1>' && pass ".markdown renders" || bad ".markdown renders"

# html: the served-file policy is one exact string
p_html_headers=$(req -D - -o /dev/null -H 'Sec-Fetch-Dest: iframe' -b "$p_jar" "${p_dir_path}index.html" | tr -d '\r')
p_want_csp="script-src 'self' 'unsafe-inline' https:; object-src 'none'; base-uri 'self'; form-action 'self'"
printf '%s' "$p_html_headers" | grep -qiF "content-security-policy: $p_want_csp" && pass "inline html csp" || bad "inline html csp" "$(printf '%s' "$p_html_headers" | grep -i content-security-policy)"

# a stylesheet: a subresource keeps its type, a navigation is a text page
[ "$(code -b "$p_jar" "${p_dir_path}style.css")" = "200" ] && pass "subresource via cookie" || bad "subresource via cookie"
req -D - -o /dev/null -H 'Sec-Fetch-Dest: style' -b "$p_jar" "${p_dir_path}style.css" | grep -i '^content-type: text/css' >/dev/null \
  && pass "css subresource untouched" || bad "css subresource untouched"
req -D - -o /dev/null -H 'Sec-Fetch-Dest: document' -b "$p_jar" "${p_dir_path}style.css" | grep -i '^content-type: text/html' >/dev/null \
  && pass "css top-level is a text page" || bad "css top-level is a text page"
req -D - -o /dev/null -H 'Accept: text/css,*/*;q=0.1' -b "$p_jar" "${p_dir_path}style.css" | grep -i '^content-type: text/css' >/dev/null \
  && pass "headerless css keeps type" || bad "headerless css keeps type"
req -D - -o /dev/null -H 'Accept: */*' -b "$p_jar" "${p_dir_path}app.js" | grep -i '^content-type: text/javascript' >/dev/null \
  && pass "headerless js keeps type" || bad "headerless js keeps type"
req -D - -o /dev/null -H 'Accept: text/html,application/xhtml+xml,*/*;q=0.8' -b "$p_jar" "${p_dir_path}style.css" | grep -i '^content-type: text/html' >/dev/null \
  && pass "html accept is a navigation" || bad "html accept is a navigation"

# the type table, navigation by navigation
p_pdf_page=$(req -D - -o "$tmp/p-pdf.html" -H 'Sec-Fetch-Dest: document' -b "$p_jar" "${p_dir_path}doc.pdf" | tr -d '\r')
printf '%s' "$p_pdf_page" | grep -qi '^content-type: text/html' \
  && grep -q '<iframe class="native-frame" src="doc.pdf"' "$tmp/p-pdf.html" \
  && pass "pdf gets the native frame page" || bad "pdf gets the native frame page"
grep -q 'class="sessions-drawer"' "$tmp/p-pdf.html" && grep -q 'data-drawer=""' "$tmp/p-pdf.html" \
  && pass "native pages carry the sessions entry and tree drawer" \
  || bad "native pages carry the sessions entry and tree drawer"
p_pdf_headers=$(req -D - -o /dev/null -H 'Sec-Fetch-Dest: iframe' -b "$p_jar" "${p_dir_path}doc.pdf" | tr -d '\r')
printf '%s' "$p_pdf_headers" | grep -qi '^content-type: application/pdf' && pass "pdf content-type" || bad "pdf content-type"
printf '%s' "$p_pdf_headers" | grep -qi '^content-disposition: inline' && pass "pdf inline" || bad "pdf inline"
req -I -b "$p_jar" "${p_dir_path}doc.pdf" | tr -d '\r' | grep -i '^content-type: application/pdf' >/dev/null \
  && pass "pdf HEAD content-type" || bad "pdf HEAD content-type"
p_png_page=$(req -D - -o "$tmp/p-png.html" -H 'Sec-Fetch-Dest: document' -b "$p_jar" "${p_dir_path}pic.png" | tr -d '\r')
printf '%s' "$p_png_page" | grep -qi '^content-type: text/html' \
  && grep -q '<img src="pic.png"' "$tmp/p-png.html" \
  && pass "png gets the native image page" || bad "png gets the native image page"
grep -q 'class="image-nav"' "$tmp/p-png.html" \
  && grep -q 'class="image-counter">2 / 3<' "$tmp/p-png.html" \
  && grep -q 'href="/[^"]*icon\.svg"' "$tmp/p-png.html" \
  && grep -q 'href="/[^"]*scripted\.svg"' "$tmp/p-png.html" \
  && grep -q '<button type="button" class="image-zoom"' "$tmp/p-png.html" \
  && pass "an image page links the other images in its folder" \
  || bad "an image page links the other images in its folder"
grep -q 'class="image-nav"' "$tmp/p-md.html" \
  && bad "markdown pages carry no image navigation" \
  || pass "markdown pages carry no image navigation"
p_pdf_bare=$(req -D - -o "$tmp/p-pdf-bare.out" -H 'Sec-Fetch-Dest: document' -b "$p_jar" "${p_dir_path}doc.pdf?shell=0" | tr -d '\r')
printf '%s' "$p_pdf_bare" | grep -qi '^content-type: application/pdf' && printf '%s' "$p_pdf_bare" | grep -qi '^content-disposition: inline' \
  && cmp -s "$tmp/parity/doc.pdf" "$tmp/p-pdf-bare.out" \
  && pass "shell=0 on pdf serves the raw inline bytes" \
  || bad "shell=0 on pdf serves the raw inline bytes" "$(printf '%s' "$p_pdf_bare" | grep -iE '^(content-type|content-disposition):')"
p_png_headers=$(req -D - -o /dev/null -H 'Sec-Fetch-Dest: image' -b "$p_jar" "${p_dir_path}pic.png" | tr -d '\r')
printf '%s' "$p_png_headers" | grep -qi '^content-type: image/png' && pass "png content-type" || bad "png content-type"
printf '%s' "$p_png_headers" | grep -qi '^content-disposition: inline' && pass "png inline" || bad "png inline"
req -D - -o /dev/null -b "$p_jar" "${p_dir_path}icon.svg" | grep -i '^content-type: image/svg+xml' >/dev/null \
  && pass "svg content-type" || bad "svg content-type"
# an svg navigation gets a wrapper page; the file is referenced as an image, so
# its scripts do not run and its bytes never reach the document
p_svg_headers=$(req -D - -o "$tmp/p-svg.html" -H 'Sec-Fetch-Dest: document' -b "$p_jar" "${p_dir_path}icon.svg" | tr -d '\r')
printf '%s' "$p_svg_headers" | grep -qi '^content-type: text/html' \
  && printf '%s' "$p_svg_headers" | grep -qi '^content-disposition: inline' \
  && pass "svg is a page" || bad "svg is a page" "$(printf '%s' "$p_svg_headers" | grep -iE '^(content-type|content-disposition):')"
grep -q '<img src="icon.svg"' "$tmp/p-svg.html" \
  && pass "svg page references the file as an image" || bad "svg page references the file as an image" "$(grep -o '<img[^>]*>' "$tmp/p-svg.html")"
grep -q 'class="image-nav"' "$tmp/p-svg.html" && grep -q 'class="image-counter">1 / 3<' "$tmp/p-svg.html" \
  && pass "svg pages carry the image navigation" || bad "svg pages carry the image navigation"
p_svg_bare=$(req -D - -o "$tmp/p-svg-bare.html" -H 'Sec-Fetch-Dest: document' -b "$p_jar" "${p_dir_path}icon.svg?shell=0" | tr -d '\r')
printf '%s' "$p_svg_bare" | grep -qi '^content-type: text/html' \
  && grep -q '<img src="icon.svg"' "$tmp/p-svg-bare.html" \
  && pass "shell=0 on svg keeps the wrapper image" \
  || bad "shell=0 on svg keeps the wrapper image" "$(printf '%s' "$p_svg_bare" | grep -iE '^(content-type|content-disposition):')"
if grep -q '<header class="browser-bar"\|<aside class="tree"\|<file-tree-container\|class="sessions-drawer"' "$tmp/p-svg-bare.html"; then
  bad "shell=0 svg carries no viewer shell"
else
  pass "shell=0 svg carries no viewer shell"
fi
grep -q 'class="image-nav"' "$tmp/p-svg-bare.html" \
  && bad "shell=0 svg carries no image navigation" \
  || pass "shell=0 svg carries no image navigation"
req -D - -o /dev/null -H 'Sec-Fetch-Dest: image' -b "$p_jar" "${p_dir_path}icon.svg" | grep -i '^content-type: image/svg+xml' >/dev/null \
  && pass "the svg image request keeps its type" || bad "the svg image request keeps its type"
# the wrapper's own banner is the page's only script; the file's is left in the file
req -o "$tmp/p-svg-scripted.html" -H 'Sec-Fetch-Dest: document' -b "$p_jar" "${p_dir_path}scripted.svg"
p_svg_scripts=$(grep -o '<script' "$tmp/p-svg-scripted.html" | wc -l | tr -d ' ')
p_svg_owned=$(grep -o '<script[^>]*>' "$tmp/p-svg-scripted.html" | grep -vc 'nonce=\|src="/__assets/' || true)
if [ "$p_svg_owned" = "0" ] && grep -q '<script nonce="' "$tmp/p-svg-scripted.html" \
  && ! grep -q 'svg-run' "$tmp/p-svg-scripted.html"; then
  pass "a scripted svg runs nothing"
else
  bad "a scripted svg runs nothing" "scripts=$p_svg_scripts owned=$p_svg_owned"
fi
p_svg_head=$(req -I -D - -o /dev/null -H 'Sec-Fetch-Dest: document' -b "$p_jar" "${p_dir_path}icon.svg" | tr -d '\r')
if printf '%s' "$p_svg_head" | grep -qi '^content-type: text/html' && ! printf '%s' "$p_svg_head" | grep -qi '^content-length: '; then
  pass "svg HEAD answers the page headers without a length"
else
  bad "svg HEAD answers the page headers without a length" "$p_svg_head"
fi
req -D - -o "$tmp/p-mp4.html" -H 'Sec-Fetch-Dest: document' -b "$p_jar" "${p_dir_path}clip.mp4" | grep -i '^content-type: text/html' >/dev/null \
  && grep -q '<video controls src="clip.mp4"' "$tmp/p-mp4.html" \
  && pass "mp4 gets the native player page" || bad "mp4 gets the native player page"
req -D - -o /dev/null -H 'Sec-Fetch-Dest: video' -b "$p_jar" "${p_dir_path}clip.mp4" | grep -i '^content-type: video/mp4' >/dev/null \
  && pass "mp4 content-type" || bad "mp4 content-type"
p_wav_page=$(req -D - -o "$tmp/p-wav.html" -H 'Sec-Fetch-Dest: document' -b "$p_jar" "${p_dir_path}tone.wav" | tr -d '\r')
printf '%s' "$p_wav_page" | grep -qi '^content-type: text/html' \
  && grep -q '<audio controls src="tone.wav"' "$tmp/p-wav.html" \
  && pass "audio gets the native player page" || bad "audio gets the native player page"
p_wav_raw=$(req -D - -o /dev/null -H 'Sec-Fetch-Dest: audio' -b "$p_jar" "${p_dir_path}tone.wav" | tr -d '\r')
printf '%s' "$p_wav_raw" | grep -qi '^content-type: audio/' \
  && pass "audio subresource keeps its type" || bad "audio subresource keeps its type" "$(printf '%s' "$p_wav_raw" | grep -i '^content-type:')"
req -D - -o "$tmp/p-zip.html" -H 'Sec-Fetch-Dest: document' -b "$p_jar" "${p_dir_path}pack.zip" \
  | grep -i '^content-type: text/html' >/dev/null \
  && grep -q 'class="download-button" href="pack.zip?download=1"' "$tmp/p-zip.html" \
  && pass "zip shows the download page" || bad "zip shows the download page"
req -D - -o /dev/null -H 'Sec-Fetch-Dest: document' -b "$p_jar" "${p_dir_path}pack.zip?download=1" | grep -i '^content-disposition: attachment' >/dev/null \
  && pass "zip downloads" || bad "zip downloads"
req -o "$tmp/p-zip-pane.html" -H 'Sec-Fetch-Dest: document' -b "$p_jar" "${p_dir_path}pack.zip"
grep -q 'class="download-button" href="pack.zip?download=1"' "$tmp/p-zip-pane.html" \
  && pass "zip pane shows the download page" || bad "zip pane shows the download page"
# text sniffing: a navigation lands on the text viewer, and the same URL
# without one keeps the octet-stream the file reports
p_sniff=$(req -D - -o /dev/null -H 'Sec-Fetch-Dest: document' -b "$p_jar" "${p_dir_path}sample.zzz" | tr -d '\r')
printf '%s' "$p_sniff" | grep -qi '^content-type: text/html' && printf '%s' "$p_sniff" | grep -qi '^content-disposition: inline' \
  && pass "unknown ext text rendered" || bad "unknown ext text rendered" "$(printf '%s' "$p_sniff" | grep -iE '^(content-type|content-disposition):')"
req -D - -o /dev/null -b "$p_jar" "${p_dir_path}sample.zzz" | grep -i '^content-type: application/octet-stream' >/dev/null \
  && pass "unknown ext text keeps its type without a navigation" || bad "unknown ext text keeps its type without a navigation"

# the index is a tree of the directory, not a listing: names, row types, an
# empty directory, and one non-ASCII name on its way into a URL
p_list=$(req -H 'Sec-Fetch-Dest: document' -b "$p_jar" "$p_dir_path")
for p_name in notes.md index.html doc.pdf; do
  printf '%s' "$p_list" | grep -qF "data-item-path=\"$p_name\"" && pass "listing has $p_name" || bad "listing has $p_name"
done
printf '%s' "$p_list" | grep -qF 'data-item-path="sub/"' && pass "listing has sub/" || bad "listing has sub/"
printf '%s' "$p_list" | grep -q '<table class="listing">' && pass "the opening listing is an ls-style table" || bad "the opening listing is an ls-style table"
printf '%s' "$p_list" | grep -q '<th>Modified</th>' && pass "the opening listing has name, type, size and modified columns" || bad "the opening listing has name, type, size and modified columns"
p_id=$(id_of "$p_dir_path")
printf '%s' "$p_list" | grep -q "<a href=\"/$p_id/sub/\">sub/</a>" && pass "folders in the opening listing link into their directory" || bad "folders in the opening listing link into their directory" "$(printf '%s' "$p_list" | grep -o '<a href="[^"]*sub[^"]*"[^>]*>[^<]*' | head -n 1)"
p_bare=$(req -H 'Sec-Fetch-Dest: document' -b "$p_jar" "${p_dir_path}?shell=0")
printf '%s' "$p_bare" | grep -q '<table class="listing">' && pass "shell=0 keeps the directory listing" || bad "shell=0 keeps the directory listing"
if printf '%s' "$p_bare" | grep -q '<header class="browser-bar"\|<aside class="tree"\|<file-tree-container\|class="sessions-drawer"'; then
  bad "shell=0 drops the directory shell"
else
  pass "shell=0 drops the directory shell"
fi
p_pane=$(req -H 'Sec-Fetch-Dest: document' -b "$p_jar" "${p_dir_path}%E6%8A%A5%E5%91%8A%20%E6%9C%80%E7%BB%88.pdf")
printf '%s' "$p_pane" | grep -q 'class="native-frame" src="%E6%8A%A5%E5%91%8A%20%E6%9C%80%E7%BB%88.pdf"' && pass "non-ascii href encoded" || bad "non-ascii href encoded" "$(printf '%s' "$p_pane" | grep -o '<iframe[^>]*>' | head -c 300)"
p_empty=$(req -H 'Sec-Fetch-Dest: document' -b "$p_jar" "${p_dir_path}empty/")
printf '%s' "$p_empty" | grep -q 'class="pane-empty"' && pass "empty dir notice" || bad "empty dir notice"

# the chosen file: rendered beside the tree, its ancestors opened, its type
# deciding the element; and the lazy listing the tree expands with
p_chosen=$(req -H 'Sec-Fetch-Dest: document' -b "$p_jar" "${p_dir_path}notes.md")
printf '%s' "$p_chosen" | grep -q 'class="pane-title" id="pane-title" title="notes.md"' && pass "the pane shows the chosen file" || bad "the pane shows the chosen file"
printf '%s' "$p_chosen" | grep -q 'class="browser-bar"' && pass "a file page uses the fixed top bar" || bad "a file page uses the fixed top bar"
printf '%s' "$p_chosen" | grep -q '<h1>Parity</h1>' && pass "the pane renders the chosen markdown" || bad "the pane renders the chosen markdown"
if printf '%s' "$p_chosen" | grep -q 'theme-switch'; then
  bad "no in-page theme switch remains" "theme-switch still present"
else
  pass "no in-page theme switch remains"
fi
printf '%s' "$p_chosen" | grep -q 'class="tree-note"' && pass "the tree footer keeps the shortcut note" || bad "the tree footer keeps the shortcut note"
p_nested=$(req -H 'Sec-Fetch-Dest: document' -b "$p_jar" "${p_dir_path}sub/inner.txt")
printf '%s' "$p_nested" | grep -qF 'data-item-path="sub/inner.txt"' && pass "a chosen file inside a directory is in the tree" || bad "a chosen file inside a directory is in the tree"
printf '%s' "$p_nested" | grep -q 'aria-expanded="true"' && pass "the chosen file directory is open" || bad "the chosen file directory is open"
p_frame=$(req -H 'Sec-Fetch-Dest: document' -b "$p_jar" "${p_dir_path}doc.pdf" | tr -d '\r')
printf '%s' "$p_frame" | grep -q '<iframe class="native-frame" src="doc.pdf"' && pass "a pdf is framed" || bad "a pdf is framed"
p_tree_json=$(req -H 'Sec-Fetch-Dest: json' -b "$p_jar" "${p_origin}/__tree/$p_id/")
printf '%s' "$p_tree_json" | grep -q '"sub/"' && pass "the tree expansion lists a directory" || bad "the tree expansion lists a directory" "$(printf '%s' "$p_tree_json" | head -c 200)"
[ "$(code -b "$p_jar" -H 'Sec-Fetch-Dest: document' "${p_origin}/__tree/$p_id/notes.md")" = "404" ] && pass "the tree expansion refuses a file" || bad "the tree expansion refuses a file"
p_sub_tree=$(req -H 'Sec-Fetch-Dest: json' -b "$p_jar" "${p_origin}/__tree/$p_id/sub/")
printf '%s' "$p_sub_tree" | grep -q '"inner.txt"' && pass "a directory's subtree expands through the tree API" || bad "a directory's subtree expands through the tree API" "$(printf '%s' "$p_sub_tree" | head -c 200)"
# A direct file URL under a directory entry keeps the directory entry's tree as
# its root: the selected file is nested, not a bare basename.
p_direct=$(req -H 'Sec-Fetch-Dest: document' -b "$p_jar" "${p_origin}/$p_id/sub/inner.txt")
printf '%s' "$p_direct" | grep -q '"selected":"sub/inner.txt"' \
  && pass "a direct file URL under a directory entry selects the nested path" \
  || bad "a direct file URL under a directory entry selects the nested path"
printf '%s' "$p_direct" | grep -q 'data-item-path="sub/inner.txt"' \
  && printf '%s' "$p_direct" | grep -q 'class="sessions-drawer"' \
  && pass "a direct file URL under a directory entry carries the full tree and sessions entry" \
  || bad "a direct file URL under a directory entry carries the full tree and sessions entry"
grep -q 'class="sessions-drawer"' "$tmp/p-index.html" && grep -q 'class="session-link"[^>]*aria-current="page"' "$tmp/p-index.html" \
  && pass "the directory page sessions list marks the current entry" \
  || bad "the directory page sessions list marks the current entry"

# the registry has no origin-wide root, so a bare path is 404 — the successor
# to the old "a foreign prefix still 404"
[ "$(code "${p_origin}/notes.md?token=$p_tok")" = "404" ] && pass "foreign prefix still 404" || bad "foreign prefix still 404"

# --- README opens by default ---------------------------------------------
mkdir -p "$tmp/readme-root" "$tmp/rt-readme"
chmod 700 "$tmp/rt-readme"
printf '# Read me first\n' >"$tmp/readme-root/README.md"
printf '# Other notes\n' >"$tmp/readme-root/notes.md"
r_port=$(free_port)
r_url=$(OPENX_RUNTIME_DIR="$tmp/rt-readme" "$cli_bin" --no-open --port "$r_port" "$tmp/readme-root" 2>/dev/null | head -n 1)
r_path=${r_url%%\?*}
r_jar=$tmp/readme.jar
r_page=$(req -L -c "$r_jar" -b "$r_jar" -H 'Sec-Fetch-Dest: document' "$r_url")
printf '%s' "$r_page" | grep -q 'class="pane-title" id="pane-title" title="README.md"' && pass "the directory page opens README by default" || bad "the directory page opens README by default" "$(printf '%s' "$r_page" | grep -o 'class="pane-[^"]*"' | head -1)"
printf '%s' "$r_page" | grep -q '<h1>Read me first</h1>' && pass "the default README is rendered" || bad "the default README is rendered"
printf '%s' "$r_page" | grep -q 'DOC = "README.md"' && pass "the directory README watches the README file itself" || bad "the directory README watches the README file itself"
r_filtered=$(req -H 'Sec-Fetch-Dest: document' -b "$r_jar" "${r_path}?q=notes")
printf '%s' "$r_filtered" | grep -q 'class="pane-title" id="pane-title" title="README.md"' && pass "a filter does not suppress the default README" || bad "a filter does not suppress the default README"
r_bare=$(req -H 'Sec-Fetch-Dest: document' -b "$r_jar" "${r_path}?shell=0")
printf '%s' "$r_bare" | grep -q '<h1>Read me first</h1>' && pass "shell=0 renders the default README" || bad "shell=0 renders the default README"
if printf '%s' "$r_bare" | grep -q '<header class="browser-bar"\|<aside class="tree"\|<file-tree-container\|class="sessions-drawer"'; then
  bad "shell=0 drops the README page shell"
else
  pass "shell=0 drops the README page shell"
fi
r_headers=$(req -D - -o /dev/null -b "$r_jar" -H 'Sec-Fetch-Dest: document' "$r_path" | tr -d '\r')
printf '%s' "$r_headers" | grep -qi '^location:' && bad "the default README keeps the directory URL" "$(printf '%s' "$r_headers" | grep -i '^location:')" || pass "the default README keeps the directory URL"
r_chosen=$(req -H 'Sec-Fetch-Dest: document' -b "$r_jar" "${r_path}notes.md")
printf '%s' "$r_chosen" | grep -q '<h1>Other notes</h1>' && ! printf '%s' "$r_chosen" | grep -q 'Read me first' && pass "a direct file URL under a directory entry wins over README" || bad "a direct file URL under a directory entry wins over README"
got=$(code -b "$r_jar" -H 'Sec-Fetch-Dest: document' "${r_path}missing.md")
[ "$got" = "404" ] && pass "a missing file path under a directory entry is 404" || bad "a missing file path under a directory entry is 404" "got $got"
r_ignored=$(req -H 'Sec-Fetch-Dest: document' -b "$r_jar" "${r_path}?file=notes.md")
printf '%s' "$r_ignored" | grep -q '<h1>Read me first</h1>' && ! printf '%s' "$r_ignored" | grep -q 'Other notes' && pass "a stale ?file= query is ignored" || bad "a stale ?file= query is ignored"
OPENX_RUNTIME_DIR="$tmp/rt-readme" "$cli_bin" stop >/dev/null 2>&1

OPENX_RUNTIME_DIR="$tmp/rt-parity" "$cli_bin" stop >/dev/null 2>&1


fi
if want restart; then
# --- restart keeps the links; persistence keeps them across daemons ---------
mkdir -p "$tmp/work/state" "$tmp/rt-state" "$tmp/state"
chmod 700 "$tmp/rt-state" "$tmp/state"
state_port=$(free_port)
state_origin="http://127.0.0.1:$state_port"
p_cli() {
  OPENX_RUNTIME_DIR="$tmp/rt-state" OPENX_STATE_DIR="$tmp/state" "$cli_bin" "$@"
}
p_reg() {
  OPENX_RUNTIME_DIR="$tmp/rt-state" OPENX_STATE_DIR="$tmp/state" "$cli_bin" --no-open --port "$state_port" "$@"
}
state_version=$("$cli_bin" --version | head -n 1)
printf 'persist one\n' >"$tmp/work/state/one.txt"
printf 'persist two\n' >"$tmp/work/state/two.txt"
printf 'persist three\n' >"$tmp/work/state/three.txt"

p_url=$(p_reg state/one.txt 2>"$tmp/p-start.err")
rc=$?
[ "$rc" -eq 0 ] && pass "state: a persistent start exits 0" || bad "state: a persistent start exits 0" "rc=$rc $(cat "$tmp/p-start.err")"
p_id=$(id_of "$p_url")
[ -f "$tmp/state/state.json" ] && pass "state: the state file is written" || bad "state: the state file is written"
[ "$(ls -l "$tmp/state/state.json" | cut -c1-10)" = "-rw-------" ] && pass "state: the state file is 0600" || bad "state: the state file is 0600"
p_status=$(p_cli status 2>/dev/null)
printf '%s\n' "$p_status" | grep -Fxq "state $tmp/state/state.json" && pass "status names the state file" || bad "status names the state file" "$(printf '%s' "$p_status" | head -n 2)"

# --version: the first line stays the bare version, the second names the daemon
p_version=$(p_cli --version 2>/dev/null)
[ "$(printf '%s\n' "$p_version" | head -n 1)" = "$state_version" ] && pass "version: line one is the CLI version" || bad "version: line one is the CLI version" "$p_version"
[ "$(printf '%s\n' "$p_version" | sed -n '2p')" = "daemon $state_version" ] && pass "version: line two names the daemon" || bad "version: line two names the daemon" "$p_version"

# restart keeps id, token and therefore the URL
p_restart=$(p_cli restart 2>"$tmp/p-restart.err")
rc=$?
[ "$rc" -eq 0 ] && pass "restart exits 0" || bad "restart exits 0" "rc=$rc $(cat "$tmp/p-restart.err")"
case $p_restart in
  "openx $state_version · restarted 1 entry on $state_origin") pass "restart reports one restored entry" ;;
  *) bad "restart reports one restored entry" "$p_restart" ;;
esac
[ "$(code "$p_url")" = "200" ] && pass "the old URL still answers after restart" || bad "the old URL still answers after restart" "got $(code "$p_url")"
[ "$(p_cli url "$p_id" 2>/dev/null)" = "$p_url" ] && pass "restart keeps the entry id" || bad "restart keeps the entry id"
grep -Fq "$p_id" "$tmp/state/state.json" && pass "restart keeps the state entry" || bad "restart keeps the state entry"

# close revokes one entry and rewrites the state
p_cli close "$p_id" >/dev/null 2>&1
[ "$(code "$p_url")" = "404" ] && pass "close revokes the old URL" || bad "close revokes the old URL" "got $(code "$p_url")"
grep -Fq "$p_id" "$tmp/state/state.json" && bad "close drops the entry from the state" || pass "close drops the entry from the state"

# an idle release keeps the state and stays released across restart
p_url2=$(p_reg state/one.txt 2>/dev/null)
p_id2=$(id_of "$p_url2")
p_tok2=$(printf '%s' "$p_url2" | sed 's/.*token=//')
p_cli --idle 1 >/dev/null 2>&1
p_released=0
i=0
while [ "$i" -lt 40 ]; do
  p_line=$(p_cli ls 2>/dev/null | awk -F '\t' -v want="$p_id2" '$1 == want')
  if [ "$(printf '%s' "$p_line" | awk -F '\t' '{print $4}')" = "released" ]; then p_released=1; break; fi
  sleep 0.25
  i=$((i + 1))
done
[ "$p_released" = "1" ] && pass "an idle window releases the session" || bad "an idle window releases the session" "$p_line"
[ -f "$tmp/state/state.json" ] && pass "an idle release keeps the state" || bad "an idle release keeps the state"
p_cli restart >/dev/null 2>&1
p_line=$(p_cli ls 2>/dev/null | awk -F '\t' -v want="$p_id2" '$1 == want')
[ "$(printf '%s' "$p_line" | awk -F '\t' '{print $4}')" = "released" ] \
  && pass "restart keeps the session released" \
  || bad "restart keeps the session released" "$p_line"
p_restore=$(req -X POST "$state_origin/__sessions/$p_id2/restore?token=$p_tok2")
case $p_restore in
  *'"ok":true'*) pass "a released session restores after a restart" ;;
  *) bad "a released session restores after a restart" "$p_restore" ;;
esac
p_url3=$(p_reg state/two.txt 2>/dev/null)
p_id3=$(id_of "$p_url3")
p_count=$(p_cli ls 2>/dev/null | awk -F '\t' 'NF == 7' | wc -l | tr -d ' ')
[ "$p_count" = "2" ] && pass "a new start resumes the saved entry and adds one" || bad "a new start resumes the saved entry and adds one" "$p_cli status 2>/dev/null | head -n 5"
[ "$(code "$p_url2")" = "200" ] && pass "the resumed entry keeps its URL" || bad "the resumed entry keeps its URL" "got $(code "$p_url2")"

# close works without a daemon: the saved entry is the registry
p_pid=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$tmp/rt-state/server.json")
kill -TERM "$p_pid" 2>/dev/null
sleep 1
p_cli close "$p_id3" >/dev/null 2>"$tmp/p-close.err"
[ $? -eq 0 ] && pass "close works without a daemon" || bad "close works without a daemon" "$(cat "$tmp/p-close.err")"
grep -Fq "$p_id3" "$tmp/state/state.json" && bad "close drops the entry from the saved state" || pass "close drops the entry from the saved state"
p_cli close "$p_id3" >/dev/null 2>"$tmp/p-close2.err"
[ $? -eq 1 ] && grep -q 'no such entry' "$tmp/p-close2.err"   && pass "the closed id is gone from the saved state" || bad "the closed id is gone from the saved state" "$(cat "$tmp/p-close2.err")"
p_id2=$(id_of "$p_url2")
p_cli close --all >"$tmp/p-close-all.out" 2>"$tmp/p-close-all.err"
rc=$?
[ "$rc" -eq 0 ] && pass "close --all works without a daemon" || bad "close --all works without a daemon" "rc=$rc $(cat "$tmp/p-close-all.err")"
grep -Fq "closed $p_id2" "$tmp/p-close-all.out" && pass "close --all names the saved entry" || bad "close --all names the saved entry" "$(cat "$tmp/p-close-all.out")"
grep -Fq "$p_id2" "$tmp/state/state.json" && bad "close --all empties the saved state" || pass "close --all empties the saved state"

# stop with no daemon still revokes the saved links
p_cli stop >/dev/null 2>&1
[ -f "$tmp/state/state.json" ] && bad "stop revokes the state even with no daemon" || pass "stop revokes the state even with no daemon"

# a state saved for one port is not restored onto another, and is left alone
m_url=$(p_reg state/one.txt 2>/dev/null)
m_id=$(id_of "$m_url")
p_pid=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$tmp/rt-state/server.json")
kill -TERM "$p_pid" 2>/dev/null
sleep 1
other_state_port=$(free_port)
OPENX_RUNTIME_DIR="$tmp/rt-state" OPENX_STATE_DIR="$tmp/state" "$cli_bin" --no-open --port "$other_state_port" state/two.txt >/dev/null 2>"$tmp/p-mismatch.err"
rc=$?
[ "$rc" -eq 0 ] && pass "a mismatched port still starts" || bad "a mismatched port still starts" "rc=$rc"
grep -q "saved links belong to" "$tmp/p-mismatch.err" && pass "a mismatched port says the saved links stay behind" || bad "a mismatched port says the saved links stay behind" "$(cat "$tmp/p-mismatch.err")"
p_count=$(OPENX_RUNTIME_DIR="$tmp/rt-state" OPENX_STATE_DIR="$tmp/state" "$cli_bin" ls 2>/dev/null | awk -F '\t' 'NF == 7' | wc -l | tr -d ' ')
[ "$p_count" = "1" ] && pass "a mismatched port restores nothing" || bad "a mismatched port restores nothing" "count=$p_count"
grep -Fq "$m_id" "$tmp/state/state.json" && pass "a mismatched port leaves the saved state alone" || bad "a mismatched port leaves the saved state alone"
OPENX_RUNTIME_DIR="$tmp/rt-state" OPENX_STATE_DIR="$tmp/state" "$cli_bin" status 2>/dev/null | grep -Fxq "state runtime only"   && pass "a daemon that ignored the state owns no state file" || bad "a daemon that ignored the state owns no state file"
OPENX_RUNTIME_DIR="$tmp/rt-state" OPENX_STATE_DIR="$tmp/state" "$cli_bin" stop >/dev/null 2>&1

# the original port still owns the state; a live stop deletes it
p_reg state/three.txt >/dev/null 2>&1
[ "$(code "$m_url")" = "200" ] && pass "the original port resumes what the other port left alone" \
  || bad "the original port resumes what the other port left alone" "got $(code "$m_url")"
p_cli stop >/dev/null 2>&1
[ -f "$tmp/state/state.json" ] && bad "a live stop deletes the state" || pass "a live stop deletes the state"

# without OPENX_STATE_DIR, a custom runtime directory owns no persistent state;
# restart still works through a transient file that the daemon removes
mkdir -p "$tmp/home" "$tmp/rt-transient"
chmod 700 "$tmp/home" "$tmp/rt-transient"
t_port=$(free_port)
t_url=$(HOME="$tmp/home" OPENX_RUNTIME_DIR="$tmp/rt-transient" "$cli_bin" --no-open --port "$t_port" state/one.txt 2>/dev/null)
HOME="$tmp/home" OPENX_RUNTIME_DIR="$tmp/rt-transient" "$cli_bin" restart >/dev/null 2>&1
[ -n "$t_url" ] && [ "$(code "$t_url")" = "200" ] && pass "restart keeps the URL without persistence" || bad "restart keeps the URL without persistence" "url=$t_url code=$(code "$t_url" 2>/dev/null)"
[ -f "$tmp/rt-transient/restore.json" ] && bad "the transient restart file is consumed" || pass "the transient restart file is consumed"
[ -f "$tmp/home/.openx/state.json" ] && bad "no state file is written without ~/.openx" || pass "no state file is written without ~/.openx"
HOME="$tmp/home" OPENX_RUNTIME_DIR="$tmp/rt-transient" "$cli_bin" stop >/dev/null 2>&1

# a version without a daemon says so on the second line
p_version=$(OPENX_RUNTIME_DIR="$tmp/rt-none" "$cli_bin" --version 2>/dev/null)
[ "$(printf '%s\n' "$p_version" | sed -n '2p')" = "daemon not running" ] && pass "version says when no daemon runs" || bad "version says when no daemon runs" "$p_version"

fi
if want serving; then
# --- configuration file ---------------------------------------------------
mkdir -p "$tmp/cfg-home/.openx" "$tmp/rt-cfg"
chmod 700 "$tmp/rt-cfg"
cfg_port=$(free_port)
printf 'idle = 37\ntheme = "dark"\n' >"$tmp/cfg-home/.openx/config.toml"
cfg_cli() {
  HOME="$tmp/cfg-home" OPENX_RUNTIME_DIR="$tmp/rt-cfg" "$cli_bin" "$@"
}
cfg_url=$(cfg_cli --no-open --port "$cfg_port" notes.txt 2>"$tmp/cfg-start.err")
rc=$?
[ "$rc" -eq 0 ] && [ -n "$cfg_url" ] && pass "config: a configured start exits 0" || bad "config: a configured start exits 0" "rc=$rc $(cat "$tmp/cfg-start.err")"
cfg_status=$(cfg_cli status 2>/dev/null)
printf '%s' "$cfg_status" | grep -Eq 'idle 37s' && pass "config: idle is read from config.toml" || bad "config: idle is read from config.toml" "$cfg_status"
cfg_page=$(req -L -c "$tmp/cfg.jar" -b "$tmp/cfg.jar" -H 'Sec-Fetch-Dest: document' "$cfg_url")
printf '%s' "$cfg_page" | grep -q 'data-theme="dark"' && pass "config: theme is read from config.toml" || bad "config: theme is read from config.toml"
cfg_cli --idle 41 >/dev/null 2>&1
cfg_status=$(cfg_cli status 2>/dev/null)
printf '%s' "$cfg_status" | grep -Eq 'idle 41s' && pass "config: --idle overrides the configured idle" || bad "config: --idle overrides the configured idle" "$cfg_status"
printf 'idle = 19\ntheme = "light"\n' >"$tmp/cfg-home/.openx/config.toml"
cfg_cli restart >/dev/null 2>"$tmp/cfg-restart.err"
rc=$?
[ "$rc" -eq 0 ] && pass "config: restart exits 0" || bad "config: restart exits 0" "rc=$rc $(cat "$tmp/cfg-restart.err")"
cfg_status=$(cfg_cli status 2>/dev/null)
printf '%s' "$cfg_status" | grep -Eq 'idle 19s' && pass "config: restart picks up the changed idle" || bad "config: restart picks up the changed idle" "$cfg_status"
cfg_page=$(req -L -b "$tmp/cfg.jar" -H 'Sec-Fetch-Dest: document' "$cfg_url")
printf '%s' "$cfg_page" | grep -q 'data-theme="light"' && pass "config: restart picks up the changed theme" || bad "config: restart picks up the changed theme"
printf 'idle = 19\ntheme = "light"\nlanguage = "zh-CN"\n' >"$tmp/cfg-home/.openx/config.toml"
cfg_cli restart >/dev/null 2>"$tmp/cfg-lang.err"
cfg_page=$(req -L -b "$tmp/cfg.jar" -H 'Sec-Fetch-Dest: document' "$cfg_url")
printf '%s' "$cfg_page" | grep -q '<html lang="zh-CN"' && pass "config: language is read from config.toml" || bad "config: language is read from config.toml"
printf '%s' "$cfg_page" | grep -q '重新加载' && pass "config: language localizes generated page scripts" || bad "config: language localizes generated page scripts"
(export OPENX_IDLE=29; cfg_cli restart >/dev/null 2>&1)
cfg_status=$(cfg_cli status 2>/dev/null)
printf '%s' "$cfg_status" | grep -Eq 'idle 29s' && pass "config: OPENX_IDLE overrides configured idle on restart" || bad "config: OPENX_IDLE overrides configured idle on restart" "$cfg_status"
printf 'theme = "blue"\n' >"$tmp/cfg-home/.openx/config.toml"
cfg_cli stop >/dev/null 2>&1
cfg_warn=$(cfg_cli --no-open --port "$cfg_port" notes.txt 2>"$tmp/cfg-warn.err" >/dev/null; cat "$tmp/cfg-warn.err")
case "$cfg_warn" in
  *"ignoring theme"*) pass "config: a bad value warns and falls back" ;;
  *) bad "config: a bad value warns and falls back" "$cfg_warn" ;;
esac
cfg_cli stop >/dev/null 2>&1

fi
if want write; then
# --- write mode and per-entry read-only -----------------------------------
help_out=$("$cli_bin" --help 2>/dev/null)
printf '%s' "$help_out" | grep -Fq -- '--disable-write' && pass "help: documents --disable-write" || bad "help: documents --disable-write"
printf '%s' "$help_out" | grep -Fq 'write = false' && pass "help: documents the write config key" || bad "help: documents the write config key"
printf '%s' "$help_out" | grep -Fq 'gitignore = false' && pass "help: documents the gitignore config key" || bad "help: documents the gitignore config key"
printf '%s' "$help_out" | grep -Fq 'hide_hidden = false' && pass "help: documents the hide_hidden config key" || bad "help: documents the hide_hidden config key"
printf '%s' "$help_out" | grep -Fq 'Write mode is off by default' && pass "help: documents the write boundary" || bad "help: documents the write boundary"

mkdir -p "$tmp/w-ro-home" "$tmp/rt-w-ro" "$tmp/rt-w" "$tmp/w-home/.openx" "$tmp/rt-w-lan" "$tmp/wlan-home/.openx"
mkdir -p "$tmp/work/wdir" "$tmp/work/wro"
chmod 700 "$tmp/rt-w-ro" "$tmp/rt-w" "$tmp/rt-w-lan"
printf 'inside\n' >"$tmp/work/wdir/file.txt"
printf 'readonly one\n' >"$tmp/work/wro/one.txt"

# Default: no config means write mode is off.
w_ro_port=$(free_port)
w_ro_url=$(HOME="$tmp/w-ro-home" OPENX_RUNTIME_DIR="$tmp/rt-w-ro" "$cli_bin" --no-open --port "$w_ro_port" wdir 2>"$tmp/w-ro-start.err")
rc=$?
[ "$rc" -eq 0 ] && [ -n "$w_ro_url" ] && pass "write: default start exits 0" || bad "write: default start exits 0" "rc=$rc $(cat "$tmp/w-ro-start.err")"
w_ro_status=$(HOME="$tmp/w-ro-home" OPENX_RUNTIME_DIR="$tmp/rt-w-ro" "$cli_bin" status 2>/dev/null)
printf '%s\n' "$w_ro_status" | grep -Fxq "write off" && pass "write: default config is read-only" || bad "write: default config is read-only" "$(printf '%s' "$w_ro_status" | head -n 4)"
w_ro_id=$(id_of "$w_ro_url")
w_ro_col=$(printf '%s\n' "$w_ro_status" | awk -F '\t' -v want="$w_ro_id" '$1 == want {print $7}')
[ "$w_ro_col" = "0" ] && pass "write: an unmarked directory entry reports no read-only marker" || bad "write: an unmarked directory entry reports no read-only marker" "col=$w_ro_col"
req -L -c "$tmp/w-ro.jar" -b "$tmp/w-ro.jar" -H 'Sec-Fetch-Dest: document' "$w_ro_url" >"$tmp/w-ro-page.html"
grep -q 'data-action="new-file"' "$tmp/w-ro-page.html" && bad "write: read-only page renders no New file control" || pass "write: read-only page renders no New file control"
grep -q 'data-action="new-folder"' "$tmp/w-ro-page.html" && bad "write: read-only page renders no New folder control" || pass "write: read-only page renders no New folder control"
grep -q '__openxOwnChanges' "$tmp/w-ro-page.html" && bad "write: read-only page carries no write script hook" || pass "write: read-only page carries no write script hook"
w_ro_api="http://127.0.0.1:$w_ro_port/__write/$w_ro_id"
w_ro_code=$(req -o "$tmp/w-ro-post.out" -w '%{http_code}' -b "$tmp/w-ro.jar" -H 'Content-Type: application/json' -d '{"op":"create","kind":"file"}' "$w_ro_api")
[ "$w_ro_code" = "403" ] && pass "write: read-only mode refuses write requests with 403" || bad "write: read-only mode refuses write requests with 403" "got $w_ro_code"
[ ! -e "$tmp/work/wdir/untitled" ] && pass "write: read-only refusal creates nothing" || bad "write: read-only refusal creates nothing"
w_ro_code=$(req -o /dev/null -w '%{http_code}' -b "$tmp/w-ro.jar" -H 'Content-Type: application/json' -d '{"op":"rename","path":"file.txt","name":"renamed.txt"}' "$w_ro_api")
[ "$w_ro_code" = "403" ] && pass "write: read-only mode refuses rename with 403" || bad "write: read-only mode refuses rename with 403" "got $w_ro_code"
[ -f "$tmp/work/wdir/file.txt" ] && [ ! -e "$tmp/work/wdir/renamed.txt" ] && pass "write: read-only rename changes nothing" || bad "write: read-only rename changes nothing"
printf 'stay\n' >"$tmp/work/wdir/stay.txt"
w_ro_code=$(req -o /dev/null -w '%{http_code}' -b "$tmp/w-ro.jar" -H 'Content-Type: application/json' -d '{"op":"move","path":"stay.txt","to":""}' "$w_ro_api")
[ "$w_ro_code" = "403" ] && pass "write: read-only mode refuses move with 403" || bad "write: read-only mode refuses move with 403" "got $w_ro_code"
[ -f "$tmp/work/wdir/stay.txt" ] && pass "write: read-only move changes nothing" || bad "write: read-only move changes nothing"
w_ro_code=$(req -o /dev/null -w '%{http_code}' -b "$tmp/w-ro.jar" "http://127.0.0.1:$w_ro_port/__dirs/$w_ro_id?q=")
[ "$w_ro_code" = "403" ] && pass "write: read-only mode refuses directory completion with 403" || bad "write: read-only mode refuses directory completion with 403" "got $w_ro_code"
rm -f "$tmp/work/wdir/stay.txt"
w_ro_code=$(req -o /dev/null -w '%{http_code}' -b "$tmp/w-ro.jar" -H 'Content-Type: application/json' -d '{"op":"duplicate","path":"file.txt"}' "$w_ro_api")
[ "$w_ro_code" = "403" ] && pass "write: read-only mode refuses duplicate with 403" || bad "write: read-only mode refuses duplicate with 403" "got $w_ro_code"
[ ! -e "$tmp/work/wdir/file copy.txt" ] && pass "write: read-only duplicate writes nothing" || bad "write: read-only duplicate writes nothing"
w_ro_code=$(req -o /dev/null -w '%{http_code}' -b "$tmp/w-ro.jar" -H 'Content-Type: application/json' -d '{"op":"delete","path":"file.txt"}' "$w_ro_api")
[ "$w_ro_code" = "403" ] && [ -f "$tmp/work/wdir/file.txt" ] && pass "write: read-only mode refuses delete with 403" || bad "write: read-only mode refuses delete with 403" "got $w_ro_code"
w_ro_code=$(code -b "$tmp/w-ro.jar" -H 'Content-Type: application/json' -d '{"op":"edit-load","path":"file.txt"}' "$w_ro_api")
[ "$w_ro_code" = "403" ] && pass "edit api: read-only mode refuses edit-load with 403" || bad "edit api: read-only mode refuses edit-load with 403" "got $w_ro_code"
HOME="$tmp/w-ro-home" OPENX_RUNTIME_DIR="$tmp/rt-w-ro" "$cli_bin" stop >/dev/null 2>&1

# Default + --lan must not print the writable-listener warning.
w_ro_lan_port=$(free_port)
HOME="$tmp/w-ro-home" OPENX_RUNTIME_DIR="$tmp/rt-w-lan" "$cli_bin" --no-open --lan --port "$w_ro_lan_port" wdir >/dev/null 2>"$tmp/w-ro-lan.err"
if grep -q "write mode is on" "$tmp/w-ro-lan.err"; then
  bad "write: read-only LAN start stays silent about writes" "$(cat "$tmp/w-ro-lan.err")"
else
  pass "write: read-only LAN start stays silent about writes"
fi
HOME="$tmp/w-ro-home" OPENX_RUNTIME_DIR="$tmp/rt-w-lan" "$cli_bin" stop >/dev/null 2>&1

# write = true turns the daemon writable. Trash is redirected under $tmp so
# tests never touch the real ~/.Trash.
printf 'write = true\n' >"$tmp/w-home/.openx/config.toml"
export OPENX_TRASH_DIR="$tmp/w-trash"
trash_path() {
  if [ "$(uname -s)" = "Darwin" ]; then
    printf '%s/%s' "$tmp/w-trash" "$1"
  else
    printf '%s/files/%s' "$tmp/w-trash" "$1"
  fi
}
w_port=$(free_port)
w_cli() {
  HOME="$tmp/w-home" OPENX_RUNTIME_DIR="$tmp/rt-w" "$cli_bin" "$@"
}
w_reg() {
  HOME="$tmp/w-home" OPENX_RUNTIME_DIR="$tmp/rt-w" "$cli_bin" --no-open --port "$w_port" "$@"
}
w_dir_url=$(w_reg wdir 2>"$tmp/w-start.err")
rc=$?
[ "$rc" -eq 0 ] && [ -n "$w_dir_url" ] && pass "write: a write-enabled start exits 0" || bad "write: a write-enabled start exits 0" "rc=$rc $(cat "$tmp/w-start.err")"
w_status=$(w_cli status 2>/dev/null)
printf '%s\n' "$w_status" | grep -Fxq "write on" && pass "write: config enables write mode" || bad "write: config enables write mode" "$(printf '%s' "$w_status" | head -n 4)"
w_dir_id=$(id_of "$w_dir_url")
w_dir_col=$(printf '%s\n' "$w_status" | awk -F '\t' -v want="$w_dir_id" '$1 == want {print $7}')
[ "$w_dir_col" = "0" ] && pass "write: ls/status show a writable directory entry" || bad "write: ls/status show a writable directory entry" "col=$w_dir_col"

# A write-enabled page offers New file / New folder; the write API is gated the
# same way as every other route and only accepts relative paths under the root.
w_jar="$tmp/w.jar"
req -L -c "$w_jar" -b "$w_jar" -H 'Sec-Fetch-Dest: document' "$w_dir_url" >"$tmp/w-page.html"
grep -q 'data-action="new-file"' "$tmp/w-page.html" && pass "write: writable page renders New file" || bad "write: writable page renders New file"
grep -q 'data-action="new-folder"' "$tmp/w-page.html" && pass "write: writable page renders New folder" || bad "write: writable page renders New folder"
grep -q '"writable":true' "$tmp/w-page.html" && pass "write: writable page carries the write hook" || bad "write: writable page carries the write hook"
grep -q 'data-slot="toolbar"' "$tmp/w-page.html" && grep -q 'data-slot="toolbar-button"' "$tmp/w-page.html" && pass "write: writable page renders the toolbar through ui-sdk" || bad "write: writable page renders the toolbar through ui-sdk"
w_api="http://127.0.0.1:$w_port/__write/$w_dir_id"

w_code=$(req -o /dev/null -w '%{http_code}' -H 'Content-Type: application/json' -d '{"op":"create","kind":"file"}' "$w_api")
[ "$w_code" = "403" ] && pass "write api: no token is 403" || bad "write api: no token is 403" "got $w_code"
w_code=$(code -b "$w_jar" "$w_api")
[ "$w_code" = "405" ] && pass "write api: GET is 405" || bad "write api: GET is 405" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: text/plain' -d '{}' "$w_api")
[ "$w_code" = "400" ] && pass "write api: a non-JSON content type is 400" || bad "write api: a non-JSON content type is 400" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{' "$w_api")
[ "$w_code" = "400" ] && pass "write api: malformed JSON is 400" || bad "write api: malformed JSON is 400" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"bogus"}' "$w_api")
[ "$w_code" = "400" ] && pass "write api: an unknown op is 400" || bad "write api: an unknown op is 400" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"rename"}' "$w_api")
[ "$w_code" = "400" ] && pass "write api: rename without a path is 400" || bad "write api: rename without a path is 400" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"create","kind":"symlink"}' "$w_api")
[ "$w_code" = "400" ] && pass "write api: an invalid kind is 400" || bad "write api: an invalid kind is 400" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"create","kind":"file","parent":"/etc"}' "$w_api")
[ "$w_code" = "400" ] && pass "write api: an absolute parent is 400" || bad "write api: an absolute parent is 400" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"create","kind":"file","parent":"../outside"}' "$w_api")
[ "$w_code" = "400" ] && pass "write api: parent traversal is 400" || bad "write api: parent traversal is 400" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"create","kind":"file","parent":"missing"}' "$w_api")
[ "$w_code" = "404" ] && pass "write api: a missing parent is 404" || bad "write api: a missing parent is 404" "got $w_code"

mkdir -p "$tmp/work/outside-w"
ln -s "$tmp/work/outside-w" "$tmp/work/wdir/escape"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"create","kind":"file","parent":"escape"}' "$w_api")
[ "$w_code" = "400" ] && pass "write api: a symlink parent is refused" || bad "write api: a symlink parent is refused" "got $w_code"
[ -z "$(ls -A "$tmp/work/outside-w")" ] && pass "write api: a symlink escape writes nothing outside" || bad "write api: a symlink escape writes nothing outside" "$(ls -A "$tmp/work/outside-w")"

w_code=$(req -o "$tmp/w-create-file.out" -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"create","kind":"file"}' "$w_api")
[ "$w_code" = "201" ] && grep -q '"path":"untitled"' "$tmp/w-create-file.out" && pass "write api: creates an untitled file" || bad "write api: creates an untitled file" "$w_code $(cat "$tmp/w-create-file.out")"
[ -f "$tmp/work/wdir/untitled" ] && [ ! -s "$tmp/work/wdir/untitled" ] && pass "write api: the new file is empty" || bad "write api: the new file is empty"
w_code=$(req -o "$tmp/w-create-dir.out" -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"create","kind":"dir"}' "$w_api")
[ "$w_code" = "201" ] && grep -q '"path":"untitled folder"' "$tmp/w-create-dir.out" && pass "write api: creates an untitled folder" || bad "write api: creates an untitled folder" "$w_code $(cat "$tmp/w-create-dir.out")"
[ -d "$tmp/work/wdir/untitled folder" ] && pass "write api: the new folder is a directory" || bad "write api: the new folder is a directory"
w_code=$(req -o "$tmp/w-create-nested.out" -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"create","kind":"file","parent":"untitled folder"}' "$w_api")
[ "$w_code" = "201" ] && grep -q '"path":"untitled folder/untitled"' "$tmp/w-create-nested.out" && pass "write api: creates inside a folder" || bad "write api: creates inside a folder" "$w_code $(cat "$tmp/w-create-nested.out")"
[ -f "$tmp/work/wdir/untitled folder/untitled" ] && pass "write api: the nested file exists" || bad "write api: the nested file exists"
w_code=$(req -o "$tmp/w-conflict.out" -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"create","kind":"file","name":"file.txt"}' "$w_api")
[ "$w_code" = "409" ] && pass "write api: an existing name is 409" || bad "write api: an existing name is 409" "got $w_code"
[ "$(cat "$tmp/work/wdir/file.txt")" = "inside" ] && pass "write api: a conflict leaves the existing file untouched" || bad "write api: a conflict leaves the existing file untouched"

# rename: relative paths only, conflicts refused, single-file replace explicit.
printf 'rename me\n' >"$tmp/work/wdir/rename-me.txt"
mkdir -p "$tmp/work/wdir/olddir"
printf 'child\n' >"$tmp/work/wdir/olddir/child.txt"

w_code=$(req -o "$tmp/w-rename.out" -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"rename","path":"rename-me.txt","name":"renamed.md"}' "$w_api")
[ "$w_code" = "200" ] && grep -q '"path":"renamed.md"' "$tmp/w-rename.out" && pass "write api: rename moves a file" || bad "write api: rename moves a file" "$w_code $(cat "$tmp/w-rename.out")"
[ "$(cat "$tmp/work/wdir/renamed.md" 2>/dev/null)" = "rename me" ] && [ ! -e "$tmp/work/wdir/rename-me.txt" ] && pass "write api: rename preserves the file and removes the old name" || bad "write api: rename preserves the file and removes the old name"

w_code=$(req -o "$tmp/w-rename-dir.out" -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"rename","path":"olddir","name":"newdir"}' "$w_api")
[ "$w_code" = "200" ] && grep -q '"path":"newdir"' "$tmp/w-rename-dir.out" && pass "write api: rename moves a folder" || bad "write api: rename moves a folder" "$w_code $(cat "$tmp/w-rename-dir.out")"
[ "$(cat "$tmp/work/wdir/newdir/child.txt" 2>/dev/null)" = "child" ] && [ ! -e "$tmp/work/wdir/olddir" ] && pass "write api: folder rename keeps its contents" || bad "write api: folder rename keeps its contents"
w_code=$(req -o "$tmp/w-rename-nested.out" -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"rename","path":"newdir/child.txt","name":"renamed-child.txt"}' "$w_api")
[ "$w_code" = "200" ] && grep -q '"path":"newdir/renamed-child.txt"' "$tmp/w-rename-nested.out" && pass "write api: rename works inside a nested folder" || bad "write api: rename works inside a nested folder" "$w_code $(cat "$tmp/w-rename-nested.out")"

w_code=$(req -o "$tmp/w-rename-bad.out" -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"rename","path":"renamed.md","name":".."}' "$w_api")
[ "$w_code" = "400" ] && grep -q '"message":"' "$tmp/w-rename-bad.out" && pass "write api: a dotdot rename name is 400 with a message" || bad "write api: a dotdot rename name is 400 with a message" "$w_code $(cat "$tmp/w-rename-bad.out")"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"rename","path":"renamed.md","name":"a/b"}' "$w_api")
[ "$w_code" = "400" ] && pass "write api: a rename name with a slash is 400" || bad "write api: a rename name with a slash is 400" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"rename","path":"renamed.md","name":"bad\u0000name"}' "$w_api")
[ "$w_code" = "400" ] && pass "write api: a rename name with NUL is 400" || bad "write api: a rename name with NUL is 400" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"rename","path":"/etc/passwd","name":"x"}' "$w_api")
[ "$w_code" = "400" ] && pass "write api: an absolute rename path is 400" || bad "write api: an absolute rename path is 400" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"rename","path":"../outside/secret","name":"x"}' "$w_api")
[ "$w_code" = "400" ] && pass "write api: a rename path traversal is 400" || bad "write api: a rename path traversal is 400" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"rename","path":"absent.txt","name":"x.txt"}' "$w_api")
[ "$w_code" = "404" ] && pass "write api: a missing rename source is 404" || bad "write api: a missing rename source is 404" "got $w_code"

printf 'alpha\n' >"$tmp/work/wdir/a.txt"
printf 'beta\n' >"$tmp/work/wdir/b.txt"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"rename","path":"a.txt","name":"b.txt"}' "$w_api")
[ "$w_code" = "409" ] && pass "write api: a rename conflict is 409 by default" || bad "write api: a rename conflict is 409 by default" "got $w_code"
[ "$(cat "$tmp/work/wdir/a.txt")" = "alpha" ] && [ "$(cat "$tmp/work/wdir/b.txt")" = "beta" ] && pass "write api: a rename conflict changes nothing" || bad "write api: a rename conflict changes nothing"
w_code=$(req -o "$tmp/w-replace.out" -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"rename","path":"a.txt","name":"b.txt","replace":true}' "$w_api")
[ "$w_code" = "200" ] && pass "write api: a single file rename replaces with replace=true" || bad "write api: a single file rename replaces with replace=true" "$w_code $(cat "$tmp/w-replace.out")"
[ "$(cat "$tmp/work/wdir/b.txt")" = "alpha" ] && [ ! -e "$tmp/work/wdir/a.txt" ] && pass "write api: replace overwrites the target with the source" || bad "write api: replace overwrites the target with the source"

mkdir -p "$tmp/work/wdir/left" "$tmp/work/wdir/right"
printf 'L\n' >"$tmp/work/wdir/left/l.txt"
printf 'R\n' >"$tmp/work/wdir/right/r.txt"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"rename","path":"left","name":"right","replace":true}' "$w_api")
[ "$w_code" = "409" ] && pass "write api: a folder conflict stays 409 even with replace" || bad "write api: a folder conflict stays 409 even with replace" "got $w_code"
[ "$(cat "$tmp/work/wdir/left/l.txt")" = "L" ] && [ "$(cat "$tmp/work/wdir/right/r.txt")" = "R" ] && pass "write api: a folder conflict changes nothing" || bad "write api: a folder conflict changes nothing"
printf 'plain\n' >"$tmp/work/wdir/plain.txt"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"rename","path":"plain.txt","name":"right","replace":true}' "$w_api")
[ "$w_code" = "409" ] && [ -f "$tmp/work/wdir/plain.txt" ] && [ -f "$tmp/work/wdir/right/r.txt" ] && pass "write api: a file cannot replace a folder" || bad "write api: a file cannot replace a folder" "got $w_code"

# delete: previews scope, refuses a non-empty folder without recursive,
# moves entries into the injected trash and cleans up garbage properly.
printf 'delete me\n' >"$tmp/work/wdir/delete-me.txt"
mkdir -p "$tmp/work/wdir/empty-dir" "$tmp/work/wdir/del-dir/deep"
printf 'inside delete\n' >"$tmp/work/wdir/del-dir/deep/child.txt"

w_code=$(req -o "$tmp/w-delete-preview-file.out" -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"delete","path":"delete-me.txt","dryRun":true}' "$w_api")
[ "$w_code" = "200" ] && grep -q '"kind":"file"' "$tmp/w-delete-preview-file.out" && grep -q '"files":1' "$tmp/w-delete-preview-file.out" && pass "delete api: dry run describes a file" || bad "delete api: dry run describes a file" "$w_code $(cat "$tmp/w-delete-preview-file.out")"
[ -f "$tmp/work/wdir/delete-me.txt" ] && pass "delete api: dry run changes nothing" || bad "delete api: dry run changes nothing"
w_code=$(req -o "$tmp/w-delete-preview-dir.out" -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"delete","path":"del-dir","dryRun":true}' "$w_api")
[ "$w_code" = "200" ] && grep -q '"kind":"dir"' "$tmp/w-delete-preview-dir.out" && grep -q '"files":1' "$tmp/w-delete-preview-dir.out" && grep -q '"folders":1' "$tmp/w-delete-preview-dir.out" && pass "delete api: dry run counts a folder's contents" || bad "delete api: dry run counts a folder's contents" "$w_code $(cat "$tmp/w-delete-preview-dir.out")"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"delete","path":""}' "$w_api")
[ "$w_code" = "400" ] && pass "delete api: the root path is 400" || bad "delete api: the root path is 400" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"delete","path":"/etc/passwd"}' "$w_api")
[ "$w_code" = "400" ] && pass "delete api: an absolute path is 400" || bad "delete api: an absolute path is 400" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"delete","path":"../outside-w/secret"}' "$w_api")
[ "$w_code" = "400" ] && pass "delete api: a traversal path is 400" || bad "delete api: a traversal path is 400" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"delete","path":"missing.txt"}' "$w_api")
[ "$w_code" = "404" ] && pass "delete api: a missing path is 404" || bad "delete api: a missing path is 404" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"delete","path":"delete-me.txt","recursive":"yes"}' "$w_api")
[ "$w_code" = "400" ] && pass "delete api: a non-boolean recursive flag is 400" || bad "delete api: a non-boolean recursive flag is 400" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"delete","path":"delete-me.txt","dryRun":"yes"}' "$w_api")
[ "$w_code" = "400" ] && pass "delete api: a non-boolean dryRun flag is 400" || bad "delete api: a non-boolean dryRun flag is 400" "got $w_code"

w_code=$(req -o "$tmp/w-delete-nonempty.out" -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"delete","path":"del-dir"}' "$w_api")
[ "$w_code" = "409" ] && grep -q '"reason":"not-empty"' "$tmp/w-delete-nonempty.out" && grep -q '"files":1' "$tmp/w-delete-nonempty.out" && grep -q '"folders":1' "$tmp/w-delete-nonempty.out" && pass "delete api: a non-empty folder without recursive is 409" || bad "delete api: a non-empty folder without recursive is 409" "$w_code $(cat "$tmp/w-delete-nonempty.out")"
[ -f "$tmp/work/wdir/del-dir/deep/child.txt" ] && pass "delete api: a refused non-empty folder stays untouched" || bad "delete api: a refused non-empty folder stays untouched"
[ ! -e "$tmp/w-trash" ] && pass "delete api: a refused delete prepares no trash" || bad "delete api: a refused delete prepares no trash" "$(ls -A "$tmp/w-trash" 2>/dev/null)"

w_code=$(req -o "$tmp/w-delete-file.out" -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"delete","path":"delete-me.txt"}' "$w_api")
[ "$w_code" = "200" ] && grep -q '"path":"delete-me.txt"' "$tmp/w-delete-file.out" && pass "delete api: deletes a file" || bad "delete api: deletes a file" "$w_code $(cat "$tmp/w-delete-file.out")"
[ ! -e "$tmp/work/wdir/delete-me.txt" ] && [ "$(cat "$(trash_path delete-me.txt)")" = "delete me" ] && pass "delete api: the file moved into the injected trash" || bad "delete api: the file moved into the injected trash" "$(ls -A "$tmp/w-trash" 2>/dev/null)"
if [ "$(uname -s)" != "Darwin" ]; then
  grep -q '^\[Trash Info\]$' "$tmp/w-trash/info/delete-me.txt.trashinfo" && grep -q '^Path=/' "$tmp/w-trash/info/delete-me.txt.trashinfo" && grep -q '^DeletionDate=' "$tmp/w-trash/info/delete-me.txt.trashinfo" && pass "delete api: Linux writes a .trashinfo" || bad "delete api: Linux writes a .trashinfo" "$(cat "$tmp/w-trash/info/delete-me.txt.trashinfo" 2>/dev/null)"
fi

printf 'delete me too\n' >"$tmp/work/wdir/delete-me.txt"
w_code=$(req -o /dev/null -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"delete","path":"delete-me.txt"}' "$w_api")
w_dup_trash=$(trash_path "delete-me 2.txt")
[ "$w_code" = "200" ] && [ "$(cat "$w_dup_trash")" = "delete me too" ] && pass "delete api: a trash name collision avoids the existing name" || bad "delete api: a trash name collision avoids the existing name" "$w_code $(ls -A "$tmp/w-trash" 2>/dev/null)"

w_code=$(req -o /dev/null -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"delete","path":"empty-dir"}' "$w_api")
[ "$w_code" = "200" ] && [ ! -e "$tmp/work/wdir/empty-dir" ] && [ -d "$(trash_path empty-dir)" ] && pass "delete api: deletes an empty folder without recursive" || bad "delete api: deletes an empty folder without recursive" "got $w_code"

w_code=$(req -o /dev/null -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"delete","path":"del-dir","recursive":true}' "$w_api")
[ "$w_code" = "200" ] && [ ! -e "$tmp/work/wdir/del-dir" ] && [ "$(cat "$(trash_path del-dir)/deep/child.txt")" = "inside delete" ] && pass "delete api: moves a non-empty folder with recursive=true" || bad "delete api: moves a non-empty folder with recursive=true" "got $w_code $(ls -A "$tmp/w-trash" 2>/dev/null)"

printf 'target stays\n' >"$tmp/work/outside-w/delete-target.txt"
ln -s "$tmp/work/outside-w/delete-target.txt" "$tmp/work/wdir/delete-link.txt"
w_code=$(req -o /dev/null -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"delete","path":"delete-link.txt"}' "$w_api")
[ "$w_code" = "200" ] && [ "$(cat "$tmp/work/outside-w/delete-target.txt")" = "target stays" ] && [ -L "$(trash_path delete-link.txt)" ] && pass "delete api: deleting a symlink moves the link and keeps its target" || bad "delete api: deleting a symlink moves the link and keeps its target" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"delete","path":"escape/delete-target.txt"}' "$w_api")
[ "$w_code" = "400" ] && [ -f "$tmp/work/outside-w/delete-target.txt" ] && pass "delete api: a symlinked parent is refused for delete" || bad "delete api: a symlinked parent is refused for delete" "got $w_code"

# A delete raises a change frame for the removed path, for other tabs to notice.
printf 'sse delete\n' >"$tmp/work/wdir/sse-delete.txt"
sleep 0.4
w_sse_del="$tmp/w-delete-sse"
: >"$w_sse_del"
curl -sS --noproxy '*' -N --max-time 4 -H 'Accept: text/event-stream' \
  "http://127.0.0.1:$w_port/__events/$w_dir_id?token=${w_dir_url##*token=}" >"$w_sse_del" &
w_sse_del_pid=$!
extra_pids="$extra_pids $w_sse_del_pid"
i=0
while [ "$i" -lt 30 ] && ! grep -q '^event: sync' "$w_sse_del" 2>/dev/null; do sleep 0.1; i=$((i + 1)); done
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"delete","path":"sse-delete.txt"}' "$w_api")
[ "$w_code" = "200" ] && pass "delete api: delete before the SSE check succeeds" || bad "delete api: delete before the SSE check succeeds" "got $w_code"
i=0
while [ "$i" -lt 30 ] && ! grep -q '"path":"sse-delete.txt"' "$w_sse_del" 2>/dev/null; do sleep 0.1; i=$((i + 1)); done
grep -q '"path":"sse-delete.txt"' "$w_sse_del" && pass "delete api: a delete raises a change for the removed path" || bad "delete api: a delete raises a change for the removed path" "$(cat "$w_sse_del")"
kill "$w_sse_del_pid" 2>/dev/null || true

printf 'outside target\n' >"$tmp/work/outside-w/target.txt"
ln -s "$tmp/work/outside-w/target.txt" "$tmp/work/wdir/link-file.txt"
w_code=$(req -o /dev/null -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"rename","path":"link-file.txt","name":"moved-link.txt"}' "$w_api")
[ "$w_code" = "200" ] && [ -L "$tmp/work/wdir/moved-link.txt" ] && [ ! -e "$tmp/work/wdir/link-file.txt" ] && pass "write api: a symlink entry itself can be renamed" || bad "write api: a symlink entry itself can be renamed" "got $w_code"
[ "$(cat "$tmp/work/outside-w/target.txt")" = "outside target" ] && pass "write api: renaming a symlink leaves its target alone" || bad "write api: renaming a symlink leaves its target alone"
printf 'outside file\n' >"$tmp/work/outside-w/inside-escape.txt"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"rename","path":"escape/inside-escape.txt","name":"moved.txt"}' "$w_api")
[ "$w_code" = "400" ] && [ -f "$tmp/work/outside-w/inside-escape.txt" ] && [ ! -e "$tmp/work/outside-w/moved.txt" ] && pass "write api: a symlinked parent is refused for rename" || bad "write api: a symlinked parent is refused for rename" "got $w_code"

# move: relative paths only, existing real folders only, conflicts follow rename.
mkdir -p "$tmp/work/wdir/move-dest/deep" "$tmp/work/wdir/move-folder/inner"
printf 'move me\n' >"$tmp/work/wdir/move-src.txt"
printf 'nested\n' >"$tmp/work/wdir/move-folder/inner/x.txt"
ln -s "$tmp/work/outside-w" "$tmp/work/wdir/move-link-dir"
ln -s "$tmp/work/outside-w/target.txt" "$tmp/work/wdir/move-link-entry"
w_code=$(req -o "$tmp/w-move-file.out" -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"move","path":"move-src.txt","to":"move-dest/deep"}' "$w_api")
[ "$w_code" = "200" ] && grep -q '"path":"move-dest/deep/move-src.txt"' "$tmp/w-move-file.out" && pass "write api: move moves a file into a folder" || bad "write api: move moves a file into a folder" "$w_code $(cat "$tmp/w-move-file.out")"
[ "$(cat "$tmp/work/wdir/move-dest/deep/move-src.txt" 2>/dev/null)" = "move me" ] && [ ! -e "$tmp/work/wdir/move-src.txt" ] && pass "write api: move preserves the file and removes the old path" || bad "write api: move preserves the file and removes the old path"
w_code=$(req -o "$tmp/w-move-dir.out" -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"move","path":"move-folder","to":"move-dest"}' "$w_api")
[ "$w_code" = "200" ] && grep -q '"path":"move-dest/move-folder"' "$tmp/w-move-dir.out" && pass "write api: move moves a folder with its subtree" || bad "write api: move moves a folder with its subtree" "$w_code $(cat "$tmp/w-move-dir.out")"
[ "$(cat "$tmp/work/wdir/move-dest/move-folder/inner/x.txt" 2>/dev/null)" = "nested" ] && [ ! -e "$tmp/work/wdir/move-folder" ] && pass "write api: folder move keeps its contents" || bad "write api: folder move keeps its contents"
w_code=$(req -o "$tmp/w-move-back.out" -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"move","path":"move-dest/move-folder","to":""}' "$w_api")
[ "$w_code" = "200" ] && grep -q '"path":"move-folder"' "$tmp/w-move-back.out" && pass "write api: move back to the root" || bad "write api: move back to the root" "$w_code $(cat "$tmp/w-move-back.out")"
[ -f "$tmp/work/wdir/move-folder/inner/x.txt" ] && [ ! -e "$tmp/work/wdir/move-dest/move-folder" ] && pass "write api: moving to the root keeps the folder" || bad "write api: moving to the root keeps the folder"

w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"move","path":"absent-move.txt","to":"move-dest"}' "$w_api")
[ "$w_code" = "404" ] && pass "write api: a missing move source is 404" || bad "write api: a missing move source is 404" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"move","path":"move-dest/deep/move-src.txt","to":"missing-dest"}' "$w_api")
[ "$w_code" = "404" ] && pass "write api: a missing move target is 404" || bad "write api: a missing move target is 404" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"move","path":"move-dest/deep/move-src.txt","to":"file.txt"}' "$w_api")
[ "$w_code" = "400" ] && pass "write api: a file move target is 400" || bad "write api: a file move target is 400" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"move","path":"move-dest/deep/move-src.txt","to":"move-link-dir"}' "$w_api")
[ "$w_code" = "400" ] && pass "write api: a symlink move target is refused" || bad "write api: a symlink move target is refused" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"move","path":"move-dest/deep/move-src.txt","to":"../outside"}' "$w_api")
[ "$w_code" = "400" ] && pass "write api: a move target traversal is 400" || bad "write api: a move target traversal is 400" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"move","path":"../outside/target.txt","to":"move-dest"}' "$w_api")
[ "$w_code" = "400" ] && pass "write api: an absolute or traversing move source is 400" || bad "write api: an absolute or traversing move source is 400" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"move","path":"move-folder","to":"move-folder/inner"}' "$w_api")
[ "$w_code" = "400" ] && [ -f "$tmp/work/wdir/move-folder/inner/x.txt" ] && pass "write api: a folder cannot move into its own subtree" || bad "write api: a folder cannot move into its own subtree" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"move","path":"escape/inside-escape.txt","to":"move-dest"}' "$w_api")
[ "$w_code" = "400" ] && [ -f "$tmp/work/outside-w/inside-escape.txt" ] && pass "write api: a symlinked parent is refused for move" || bad "write api: a symlinked parent is refused for move" "got $w_code"

mkdir -p "$tmp/work/wdir/mc-dest"
printf 'source\n' >"$tmp/work/wdir/mc-src.txt"
printf 'existing\n' >"$tmp/work/wdir/mc-dest/mc-src.txt"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"move","path":"mc-src.txt","to":"mc-dest"}' "$w_api")
[ "$w_code" = "409" ] && [ "$(cat "$tmp/work/wdir/mc-src.txt")" = "source" ] && [ "$(cat "$tmp/work/wdir/mc-dest/mc-src.txt")" = "existing" ] && pass "write api: a move conflict is 409 and changes nothing" || bad "write api: a move conflict is 409 and changes nothing" "got $w_code"
w_code=$(req -o "$tmp/w-move-replace.out" -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"move","path":"mc-src.txt","to":"mc-dest","replace":true}' "$w_api")
[ "$w_code" = "200" ] && [ "$(cat "$tmp/work/wdir/mc-dest/mc-src.txt")" = "source" ] && [ ! -e "$tmp/work/wdir/mc-src.txt" ] && pass "write api: a single file move replaces with replace=true" || bad "write api: a single file move replaces with replace=true" "$w_code"
mkdir -p "$tmp/work/wdir/md-src" "$tmp/work/wdir/md-dest/md-src"
printf 'L\n' >"$tmp/work/wdir/md-src/l.txt"
printf 'R\n' >"$tmp/work/wdir/md-dest/md-src/r.txt"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"move","path":"md-src","to":"md-dest","replace":true}' "$w_api")
[ "$w_code" = "409" ] && [ "$(cat "$tmp/work/wdir/md-src/l.txt")" = "L" ] && [ "$(cat "$tmp/work/wdir/md-dest/md-src/r.txt")" = "R" ] && pass "write api: a folder move conflict stays 409 even with replace" || bad "write api: a folder move conflict stays 409 even with replace" "got $w_code"
w_code=$(req -o /dev/null -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"move","path":"move-link-entry","to":"mc-dest"}' "$w_api")
[ "$w_code" = "200" ] && [ -L "$tmp/work/wdir/mc-dest/move-link-entry" ] && [ ! -e "$tmp/work/wdir/move-link-entry" ] && [ "$(cat "$tmp/work/outside-w/target.txt")" = "outside target" ] && pass "write api: a symlink entry itself can be moved" || bad "write api: a symlink entry itself can be moved" "got $w_code"

# Directory completion: only existing real folders under a writable entry.
w_dirs="http://127.0.0.1:$w_port/__dirs/$w_dir_id"
w_code=$(code "$w_dirs?q=move")
[ "$w_code" = "403" ] && pass "write api: directory completion needs auth" || bad "write api: directory completion needs auth" "got $w_code"
w_code=$(req -o "$tmp/w-dirs.out" -w '%{http_code}' -b "$w_jar" "$w_dirs?q=move-de")
[ "$w_code" = "200" ] && grep -q '"directories":\["move-dest","move-dest/deep"\]' "$tmp/w-dirs.out" && grep -q '"valid":false' "$tmp/w-dirs.out" && pass "write api: directory completion lists matching real folders" || bad "write api: directory completion lists matching real folders" "$w_code $(cat "$tmp/w-dirs.out")"
w_code=$(req -o "$tmp/w-dirs-valid.out" -w '%{http_code}' -b "$w_jar" "$w_dirs?q=move-dest")
[ "$w_code" = "200" ] && grep -q '"valid":true' "$tmp/w-dirs-valid.out" && pass "write api: directory completion marks an existing folder valid" || bad "write api: directory completion marks an existing folder valid" "$w_code $(cat "$tmp/w-dirs-valid.out")"
w_code=$(req -o "$tmp/w-dirs-link.out" -w '%{http_code}' -b "$w_jar" "$w_dirs?q=move-link")
[ "$w_code" = "200" ] && grep -q '"directories":\[\]' "$tmp/w-dirs-link.out" && grep -q '"valid":false' "$tmp/w-dirs-link.out" && pass "write api: directory completion never offers symlinks" || bad "write api: directory completion never offers symlinks" "$w_code $(cat "$tmp/w-dirs-link.out")"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"move","path":"move-dest/deep/move-src.txt","to":"move-dest"}' "$w_api")
[ "$w_code" = "200" ] && pass "write api: move before the SSE check succeeds" || bad "write api: move before the SSE check succeeds" "got $w_code"
req -L -c "$w_jar" -b "$w_jar" -H 'Sec-Fetch-Dest: document' "http://127.0.0.1:$w_port/$w_dir_id/move-dest/move-src.txt" >"$tmp/w-moved-url.html"
grep -q '"selected":"move-dest/move-src.txt"' "$tmp/w-moved-url.html" && grep -q 'id="pane-title" title="move-dest/move-src.txt"' "$tmp/w-moved-url.html" && pass "write api: the moved path opens directly on the page" || bad "write api: the moved path opens directly on the page" "$(grep -o '"selected":"[^"]*"' "$tmp/w-moved-url.html" | head -1)"

# A rename raises one change frame for the new path, for other tabs to notice.
printf 'sse\n' >"$tmp/work/wdir/sse-old.txt"
sleep 0.4
w_tok=${w_dir_url##*token=}
w_sse="$tmp/w-rename-sse"
: >"$w_sse"
curl -sS --noproxy '*' -N --max-time 4 -H 'Accept: text/event-stream' \
  "http://127.0.0.1:$w_port/__events/$w_dir_id?token=$w_tok" >"$w_sse" &
w_sse_pid=$!
extra_pids="$extra_pids $w_sse_pid"
i=0
while [ "$i" -lt 30 ] && ! grep -q '^event: sync' "$w_sse" 2>/dev/null; do sleep 0.1; i=$((i + 1)); done
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"rename","path":"sse-old.txt","name":"sse-new.txt"}' "$w_api")
[ "$w_code" = "200" ] && pass "write api: rename before the SSE check succeeds" || bad "write api: rename before the SSE check succeeds" "got $w_code"
i=0
while [ "$i" -lt 30 ] && ! grep -q '"path":"sse-new.txt"' "$w_sse" 2>/dev/null; do sleep 0.1; i=$((i + 1)); done
grep -q '"path":"sse-new.txt"' "$w_sse" && pass "write api: a rename raises a change for the new path" || bad "write api: a rename raises a change for the new path" "$(cat "$w_sse")"
printf 'sse move\n' >"$tmp/work/wdir/sse-move.txt"
mkdir -p "$tmp/work/wdir/sse-move-dest"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"move","path":"sse-move.txt","to":"sse-move-dest"}' "$w_api")
[ "$w_code" = "200" ] && pass "write api: move raises a change frame" || bad "write api: move raises a change frame" "got $w_code"
i=0
while [ "$i" -lt 30 ] && ! grep -q '"path":"sse-move-dest/sse-move.txt"' "$w_sse" 2>/dev/null; do sleep 0.1; i=$((i + 1)); done
grep -q '"path":"sse-move-dest/sse-move.txt"' "$w_sse" && pass "write api: a move raises a change for the new path" || bad "write api: a move raises a change for the new path" "$(cat "$w_sse")"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"duplicate","path":"sse-new.txt"}' "$w_api")
[ "$w_code" = "200" ] && pass "write api: duplicate before the SSE check succeeds" || bad "write api: duplicate before the SSE check succeeds" "got $w_code"
i=0
while [ "$i" -lt 30 ] && ! grep -q '"path":"sse-new%20copy.txt"' "$w_sse" 2>/dev/null; do sleep 0.1; i=$((i + 1)); done
grep -q '"path":"sse-new%20copy.txt"' "$w_sse" && pass "write api: a duplicate raises a change for the new path" || bad "write api: a duplicate raises a change for the new path" "$(cat "$w_sse")"
kill "$w_sse_pid" 2>/dev/null || true

# duplicate: files and folders get copy names, recursively, never overwriting.
printf 'duplicate me\n' >"$tmp/work/wdir/dup.txt"
w_code=$(req -o "$tmp/w-dup.out" -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"duplicate","path":"dup.txt"}' "$w_api")
[ "$w_code" = "200" ] && grep -q '"path":"dup copy.txt"' "$tmp/w-dup.out" && grep -q '"kind":"file"' "$tmp/w-dup.out" && pass "write api: duplicates a file with copy in its name" || bad "write api: duplicates a file with copy in its name" "$w_code $(cat "$tmp/w-dup.out")"
[ "$(cat "$tmp/work/wdir/dup copy.txt" 2>/dev/null)" = "duplicate me" ] && [ "$(cat "$tmp/work/wdir/dup.txt")" = "duplicate me" ] && pass "write api: duplicate preserves the file and leaves the original" || bad "write api: duplicate preserves the file and leaves the original"
w_code=$(req -o "$tmp/w-dup2.out" -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"duplicate","path":"dup.txt"}' "$w_api")
[ "$w_code" = "200" ] && grep -q '"path":"dup copy 2.txt"' "$tmp/w-dup2.out" && pass "write api: duplicate increments the copy name on collision" || bad "write api: duplicate increments the copy name on collision" "$w_code $(cat "$tmp/w-dup2.out")"
mkdir -p "$tmp/work/wdir/dupdir/nested"
printf 'child\n' >"$tmp/work/wdir/dupdir/nested/child.txt"
w_code=$(req -o "$tmp/w-dupdir.out" -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"duplicate","path":"dupdir"}' "$w_api")
[ "$w_code" = "200" ] && grep -q '"path":"dupdir copy"' "$tmp/w-dupdir.out" && grep -q '"kind":"dir"' "$tmp/w-dupdir.out" && pass "write api: duplicates a folder with copy in its name" || bad "write api: duplicates a folder with copy in its name" "$w_code $(cat "$tmp/w-dupdir.out")"
[ -f "$tmp/work/wdir/dupdir copy/nested/child.txt" ] && [ "$(cat "$tmp/work/wdir/dupdir copy/nested/child.txt")" = "child" ] && pass "write api: duplicate copies a folder subtree recursively" || bad "write api: duplicate copies a folder subtree recursively"
w_code=$(req -o "$tmp/w-dupdir2.out" -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"duplicate","path":"dupdir"}' "$w_api")
[ "$w_code" = "200" ] && grep -q '"path":"dupdir copy 2"' "$tmp/w-dupdir2.out" && pass "write api: duplicate increments a folder copy name" || bad "write api: duplicate increments a folder copy name" "$w_code $(cat "$tmp/w-dupdir2.out")"
w_code=$(req -o /dev/null -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"duplicate","path":"../outside/secret"}' "$w_api")
[ "$w_code" = "400" ] && pass "write api: duplicate path traversal is 400" || bad "write api: duplicate path traversal is 400" "got $w_code"
w_code=$(req -o /dev/null -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"duplicate","path":"/etc/passwd"}' "$w_api")
[ "$w_code" = "400" ] && pass "write api: an absolute duplicate path is 400" || bad "write api: an absolute duplicate path is 400" "got $w_code"
w_code=$(req -o /dev/null -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"duplicate","path":"absent.txt"}' "$w_api")
[ "$w_code" = "404" ] && pass "write api: a missing duplicate source is 404" || bad "write api: a missing duplicate source is 404" "got $w_code"
w_code=$(req -o /dev/null -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"duplicate"}' "$w_api")
[ "$w_code" = "400" ] && pass "write api: duplicate without a path is 400" || bad "write api: duplicate without a path is 400" "got $w_code"
w_code=$(req -o /dev/null -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"duplicate","path":"escape/inside-escape.txt"}' "$w_api")
[ "$w_code" = "400" ] && [ ! -e "$tmp/work/outside-w/inside-escape copy.txt" ] && pass "write api: a symlinked parent is refused for duplicate" || bad "write api: a symlinked parent is refused for duplicate" "got $w_code"

# A file entry is always read-only, even in write mode.
w_file_url=$(w_reg notes.txt 2>/dev/null)
w_file_id=$(id_of "$w_file_url")
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"create","kind":"file"}' "http://127.0.0.1:$w_port/__write/$w_file_id")
[ "$w_code" = "403" ] && pass "write api: a file entry is 403 even in write mode" || bad "write api: a file entry is 403 even in write mode" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"rename","path":"notes.txt","name":"renamed.txt"}' "http://127.0.0.1:$w_port/__write/$w_file_id")
[ "$w_code" = "403" ] && [ -f "$tmp/work/notes.txt" ] && pass "write api: a file entry refuses rename with 403" || bad "write api: a file entry refuses rename with 403" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"move","path":"notes.txt","to":""}' "http://127.0.0.1:$w_port/__write/$w_file_id")
[ "$w_code" = "403" ] && [ -f "$tmp/work/notes.txt" ] && pass "write api: a file entry refuses move with 403" || bad "write api: a file entry refuses move with 403" "got $w_code"
w_code=$(code -b "$w_jar" "http://127.0.0.1:$w_port/__dirs/$w_file_id?q=")
[ "$w_code" = "403" ] && pass "write api: a file entry refuses directory completion with 403" || bad "write api: a file entry refuses directory completion with 403" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"duplicate","path":"notes.txt"}' "http://127.0.0.1:$w_port/__write/$w_file_id")
[ "$w_code" = "403" ] && [ ! -e "$tmp/work/notes copy.txt" ] && pass "write api: a file entry refuses duplicate with 403" || bad "write api: a file entry refuses duplicate with 403" "got $w_code"
req -L -b "$w_jar" -H 'Sec-Fetch-Dest: document' "$w_file_url" >"$tmp/w-file-page.html"
grep -q 'data-action="new-file"' "$tmp/w-file-page.html" && bad "write: a file entry page renders no write controls" || pass "write: a file entry page renders no write controls"
w_ls=$(w_cli ls 2>/dev/null)
w_file_col=$(printf '%s\n' "$w_ls" | awk -F '\t' -v want="$w_file_id" '$1 == want {print $7}')
[ "$w_file_col" = "1" ] && pass "write: a file entry is always read-only" || bad "write: a file entry is always read-only" "col=$w_file_col"
w_status=$(w_cli status 2>/dev/null)
w_file_status_col=$(printf '%s\n' "$w_status" | awk -F '\t' -v want="$w_file_id" '$1 == want {print $7}')
[ "$w_file_status_col" = "1" ] && pass "write: status marks a file entry read-only" || bad "write: status marks a file entry read-only" "col=$w_file_status_col"

# --- in-page text editing ------------------------------------------------
printf 'line one\nline two\n' >"$tmp/work/wdir/edit-target.txt"
chmod 640 "$tmp/work/wdir/edit-target.txt"
printf '\000\001\002BINARY' >"$tmp/work/wdir/edit-binary.bin"
printf '\211PNG\r\n\032\n' >"$tmp/work/wdir/edit-image.png"
w_edit_page=$(req -b "$w_jar" -H 'Sec-Fetch-Dest: document' "http://127.0.0.1:$w_port/$w_dir_id/edit-target.txt")
printf '%s' "$w_edit_page" | grep -q 'class="edit"' && pass "edit: an editable file's pane shows Edit" || bad "edit: an editable file's pane shows Edit"
printf '%s' "$w_edit_page" | grep -q '"editable":.*"edit-target.txt"' && pass "edit: the tree payload marks editable files" || bad "edit: the tree payload marks editable files"
printf '%s' "$w_edit_page" | grep -q '__openxEditor' && pass "edit: a writable page carries the editor SSE hook" || bad "edit: a writable page carries the editor SSE hook"
w_bin_page=$(req -b "$w_jar" -H 'Sec-Fetch-Dest: document' "http://127.0.0.1:$w_port/$w_dir_id/edit-binary.bin")
printf '%s' "$w_bin_page" | grep -q 'class="edit"' && bad "edit: a binary file shows no Edit" || pass "edit: a binary file shows no Edit"
printf '%s' "$w_bin_page" | grep -q 'Binary files cannot be edited.' && pass "edit: an ineligible file explains why" || bad "edit: an ineligible file explains why"
w_img_page=$(req -b "$w_jar" -H 'Sec-Fetch-Dest: document' "http://127.0.0.1:$w_port/$w_dir_id/edit-image.png")
printf '%s' "$w_img_page" | grep -q 'class="image-viewer"' && pass "image: the viewer wraps the image stage" || bad "image: the viewer wraps the image stage"
if printf '%s' "$w_img_page" | grep -q 'class="pane-edit-note"'; then
  bad "image: an image page carries no edit note"
else
  pass "image: an image page carries no edit note"
fi

w_code=$(req -o "$tmp/w-edit-load.out" -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"edit-load","path":"edit-target.txt"}' "$w_api")
[ "$w_code" = "200" ] && grep -Fq '"content":"line one\nline two\n"' "$tmp/w-edit-load.out" && grep -q '"baseline":{"mtimeMs":' "$tmp/w-edit-load.out" && pass "edit api: loads text with its mtime+size baseline" || bad "edit api: loads text with its mtime+size baseline" "$w_code $(cat "$tmp/w-edit-load.out")"
w_baseline=$(sed -n 's/.*"baseline":\({[^}]*}\).*/\1/p' "$tmp/w-edit-load.out")
w_payload=$(printf '%s' '{"op":"edit-save","path":"edit-target.txt","content":"updated text","baseline":'; printf '%s' "$w_baseline"; printf '%s' '}')
w_code=$(req -o "$tmp/w-edit-save.out" -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d "$w_payload" "$w_api")
[ "$w_code" = "200" ] && grep -q '"baseline":{"mtimeMs":' "$tmp/w-edit-save.out" && pass "edit api: saves and returns a new baseline" || bad "edit api: saves and returns a new baseline" "$w_code $(cat "$tmp/w-edit-save.out")"
[ "$(cat "$tmp/work/wdir/edit-target.txt")" = "updated text" ] && [ "$(stat -c %a "$tmp/work/wdir/edit-target.txt" 2>/dev/null || stat -f %Lp "$tmp/work/wdir/edit-target.txt")" = "640" ] && pass "edit api: save preserves content and permissions" || bad "edit api: save preserves content and permissions" "$(cat "$tmp/work/wdir/edit-target.txt" 2>/dev/null)"

printf 'external change' >"$tmp/work/wdir/edit-target.txt"
w_stale_payload=$(printf '%s' '{"op":"edit-save","path":"edit-target.txt","content":"clobber","baseline":'; printf '%s' "$w_baseline"; printf '%s' '}')
w_code=$(req -o "$tmp/w-edit-conflict.out" -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d "$w_stale_payload" "$w_api")
[ "$w_code" = "409" ] && grep -q '"error":"save-conflict"' "$tmp/w-edit-conflict.out" && [ "$(cat "$tmp/work/wdir/edit-target.txt")" = "external change" ] && pass "edit api: a stale baseline conflicts without writing" || bad "edit api: a stale baseline conflicts without writing" "$w_code $(cat "$tmp/w-edit-conflict.out")"
w_code=$(req -o "$tmp/w-edit-latest.out" -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"edit-load","path":"edit-target.txt"}' "$w_api")
w_latest_baseline=$(sed -n 's/.*"baseline":\({[^}]*}\).*/\1/p' "$tmp/w-edit-latest.out")
w_retry_payload=$(printf '%s' '{"op":"edit-save","path":"edit-target.txt","content":"forced","baseline":'; printf '%s' "$w_latest_baseline"; printf '%s' '}')
w_code=$(req -o "$tmp/w-edit-retry.out" -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d "$w_retry_payload" "$w_api")
[ "$w_code" = "200" ] && [ "$(cat "$tmp/work/wdir/edit-target.txt")" = "forced" ] && pass "edit api: retries with a fresh baseline" || bad "edit api: retries with a fresh baseline" "$w_code $(cat "$tmp/w-edit-retry.out")"

w_code=$(req -o "$tmp/w-edit-binary.out" -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"edit-load","path":"edit-binary.bin"}' "$w_api")
[ "$w_code" = "415" ] && grep -q '"error":"not-editable"' "$tmp/w-edit-binary.out" && pass "edit api: binary files are refused as not editable" || bad "edit api: binary files are refused as not editable" "$w_code $(cat "$tmp/w-edit-binary.out")"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"edit-load","path":"../outside-w/target.txt"}' "$w_api")
[ "$w_code" = "400" ] && pass "edit api: path traversal is 400" || bad "edit api: path traversal is 400" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"edit-save","path":"edit-target.txt","content":"x"}' "$w_api")
[ "$w_code" = "400" ] && pass "edit api: a save without a baseline is 400" || bad "edit api: a save without a baseline is 400" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"edit-load","path":"moved-link.txt"}' "$w_api")
[ "$w_code" = "400" ] && pass "edit api: a symlink is refused" || bad "edit api: a symlink is refused" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"edit-load","path":"edit-target.txt"}' "http://127.0.0.1:$w_port/__write/$w_file_id")
[ "$w_code" = "403" ] && pass "edit api: a file entry refuses edit-load with 403" || bad "edit api: a file entry refuses edit-load with 403" "got $w_code"

# A save raises a change frame on the stream for other tabs; the editing tab
# carries its own-change suppression in the shared stream script.
printf 'sse edit\n' >"$tmp/work/wdir/edit-sse.txt"
sleep 0.4
w_sse2="$tmp/w-edit-sse"
: >"$w_sse2"
curl -sS --noproxy '*' -N --max-time 4 -H 'Accept: text/event-stream' \
  "http://127.0.0.1:$w_port/__events/$w_dir_id?token=$w_tok" >"$w_sse2" &
w_sse2_pid=$!
extra_pids="$extra_pids $w_sse2_pid"
i=0
while [ "$i" -lt 30 ] && ! grep -q '^event: sync' "$w_sse2" 2>/dev/null; do sleep 0.1; i=$((i + 1)); done
w_code=$(req -o "$tmp/w-edit-sse-load.out" -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"edit-load","path":"edit-sse.txt"}' "$w_api")
w_sse_baseline=$(sed -n 's/.*"baseline":\({[^}]*}\).*/\1/p' "$tmp/w-edit-sse-load.out")
w_sse_payload=$(printf '%s' '{"op":"edit-save","path":"edit-sse.txt","content":"saved sse edit","baseline":'; printf '%s' "$w_sse_baseline"; printf '%s' '}')
w_code=$(req -o /dev/null -w '%{http_code}' -b "$w_jar" -H 'Content-Type: application/json' -d "$w_sse_payload" "$w_api")
[ "$w_code" = "200" ] && pass "edit api: save before the SSE check succeeds" || bad "edit api: save before the SSE check succeeds" "got $w_code"
i=0
while [ "$i" -lt 30 ] && ! grep -q '"path":"edit-sse.txt"' "$w_sse2" 2>/dev/null; do sleep 0.1; i=$((i + 1)); done
grep -q '"path":"edit-sse.txt"' "$w_sse2" && pass "edit api: a save raises a change frame for the file" || bad "edit api: a save raises a change frame for the file" "$(cat "$w_sse2")"
kill "$w_sse2_pid" 2>/dev/null || true

# --disable-write marks the entry read-only and survives reuse and restart.
w_dis_url=$(w_reg --disable-write wro 2>"$tmp/w-dis.err")
rc=$?
[ "$rc" -eq 0 ] && [ -n "$w_dis_url" ] && pass "write: --disable-write registers the path" || bad "write: --disable-write registers the path" "rc=$rc $(cat "$tmp/w-dis.err")"
w_dis_id=$(id_of "$w_dis_url")
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"create","kind":"file"}' "http://127.0.0.1:$w_port/__write/$w_dis_id")
[ "$w_code" = "403" ] && pass "write api: a --disable-write entry is 403" || bad "write api: a --disable-write entry is 403" "got $w_code"
[ ! -e "$tmp/work/wro/untitled" ] && pass "write api: a read-only entry creates nothing" || bad "write api: a read-only entry creates nothing"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"rename","path":"one.txt","name":"two.txt"}' "http://127.0.0.1:$w_port/__write/$w_dis_id")
[ "$w_code" = "403" ] && [ -f "$tmp/work/wro/one.txt" ] && [ ! -e "$tmp/work/wro/two.txt" ] && pass "write api: a --disable-write entry refuses rename with 403" || bad "write api: a --disable-write entry refuses rename with 403" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"move","path":"one.txt","to":""}' "http://127.0.0.1:$w_port/__write/$w_dis_id")
[ "$w_code" = "403" ] && [ -f "$tmp/work/wro/one.txt" ] && pass "write api: a --disable-write entry refuses move with 403" || bad "write api: a --disable-write entry refuses move with 403" "got $w_code"
w_code=$(code -b "$w_jar" "http://127.0.0.1:$w_port/__dirs/$w_dis_id?q=")
[ "$w_code" = "403" ] && pass "write api: a --disable-write entry refuses directory completion with 403" || bad "write api: a --disable-write entry refuses directory completion with 403" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"duplicate","path":"one.txt"}' "http://127.0.0.1:$w_port/__write/$w_dis_id")
[ "$w_code" = "403" ] && [ ! -e "$tmp/work/wro/one copy.txt" ] && pass "write api: a --disable-write entry refuses duplicate with 403" || bad "write api: a --disable-write entry refuses duplicate with 403" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"delete","path":"one.txt"}' "http://127.0.0.1:$w_port/__write/$w_dis_id")
[ "$w_code" = "403" ] && [ -f "$tmp/work/wro/one.txt" ] && pass "write api: a --disable-write entry refuses delete with 403" || bad "write api: a --disable-write entry refuses delete with 403" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"delete","path":"notes.txt"}' "http://127.0.0.1:$w_port/__write/$w_file_id")
[ "$w_code" = "403" ] && [ -f "$tmp/work/notes.txt" ] && pass "write api: a file entry refuses delete with 403" || bad "write api: a file entry refuses delete with 403" "got $w_code"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"edit-load","path":"one.txt"}' "http://127.0.0.1:$w_port/__write/$w_dis_id")
[ "$w_code" = "403" ] && pass "edit api: a --disable-write entry refuses edit-load with 403" || bad "edit api: a --disable-write entry refuses edit-load with 403" "got $w_code"
w_dis_col=$(w_cli ls 2>/dev/null | awk -F '\t' -v want="$w_dis_id" '$1 == want {print $7}')
[ "$w_dis_col" = "1" ] && pass "write: ls marks a --disable-write entry read-only" || bad "write: ls marks a --disable-write entry read-only" "col=$w_dis_col"
w_status=$(w_cli status 2>/dev/null)
w_dis_status_col=$(printf '%s\n' "$w_status" | awk -F '\t' -v want="$w_dis_id" '$1 == want {print $7}')
[ "$w_dis_status_col" = "1" ] && pass "write: status marks a --disable-write entry read-only" || bad "write: status marks a --disable-write entry read-only" "col=$w_dis_status_col"

wx_rerun=$(w_reg wro 2>/dev/null)
[ "$(id_of "$wx_rerun")" = "$w_dis_id" ] && pass "write: plain re-registration reuses the read-only entry" || bad "write: plain re-registration reuses the read-only entry" "$wx_rerun"
w_dis_col=$(w_cli ls 2>/dev/null | awk -F '\t' -v want="$w_dis_id" '$1 == want {print $7}')
[ "$w_dis_col" = "1" ] && pass "write: plain re-registration keeps the read-only marker" || bad "write: plain re-registration keeps the read-only marker" "col=$w_dis_col"

w_cli restart >/dev/null 2>"$tmp/w-restart.err"
rc=$?
[ "$rc" -eq 0 ] && pass "write: restart exits 0" || bad "write: restart exits 0" "rc=$rc $(cat "$tmp/w-restart.err")"
w_status=$(w_cli status 2>/dev/null)
printf '%s\n' "$w_status" | grep -Fxq "write on" && pass "write: restart keeps write mode from config" || bad "write: restart keeps write mode from config" "$(printf '%s' "$w_status" | head -n 4)"
w_dis_col=$(printf '%s\n' "$w_status" | awk -F '\t' -v want="$w_dis_id" '$1 == want {print $7}')
[ "$w_dis_col" = "1" ] && pass "write: restart keeps the read-only marker" || bad "write: restart keeps the read-only marker" "col=$w_dis_col"

# close then re-register restores writability.
w_cli close "$w_dis_id" >/dev/null 2>&1
w_rw_url=$(w_reg wro 2>/dev/null)
w_rw_id=$(id_of "$w_rw_url")
w_rw_col=$(w_cli ls 2>/dev/null | awk -F '\t' -v want="$w_rw_id" '$1 == want {print $7}')
[ "$w_rw_col" = "0" ] && pass "write: close and re-register restores writability" || bad "write: close and re-register restores writability" "col=$w_rw_col"

# --disable-write on a subpath inside an existing directory entry folds into
# that container and marks the whole entry read-only (entry-level semantics).
mkdir -p "$tmp/work/wdir/cont-inner"
w_cont_url=$(w_reg --disable-write wdir/cont-inner 2>"$tmp/w-cont.err")
w_cont_id=$(id_of "$w_cont_url")
[ "$w_cont_id" = "$w_dir_id" ] && pass "write: --disable-write subpath folds into the container entry" || bad "write: --disable-write subpath folds into the container entry" "id=$w_cont_id want=$w_dir_id $(cat "$tmp/w-cont.err")"
w_cont_col=$(w_cli ls 2>/dev/null | awk -F '\t' -v want="$w_dir_id" '$1 == want {print $7}')
[ "$w_cont_col" = "1" ] && pass "write: --disable-write subpath marks the container read-only" || bad "write: --disable-write subpath marks the container read-only" "col=$w_cont_col"
w_code=$(code -b "$w_jar" -H 'Content-Type: application/json' -d '{"op":"create","kind":"file"}' "$w_api")
[ "$w_code" = "403" ] && pass "write api: --disable-write subpath refuses writes on the container" || bad "write api: --disable-write subpath refuses writes on the container" "got $w_code"

# --disable-write outside the registration command is a usage error.
w_cli status --disable-write >/dev/null 2>"$tmp/w-usage-flag.err"
rc=$?
[ "$rc" -eq 2 ] && grep -q -- "--disable-write" "$tmp/w-usage-flag.err" && pass "write: --disable-write with a subcommand is a usage error" || bad "write: --disable-write with a subcommand is a usage error" "rc=$rc"
w_cli --disable-write >/dev/null 2>"$tmp/w-usage-nopath.err"
rc=$?
[ "$rc" -eq 2 ] && grep -q -- "--disable-write" "$tmp/w-usage-nopath.err" && pass "write: --disable-write without paths is a usage error" || bad "write: --disable-write without paths is a usage error" "rc=$rc"

# An invalid write value warns and falls back to read-only.
mkdir -p "$tmp/bad-write-home/.openx" "$tmp/rt-bad-write"
chmod 700 "$tmp/rt-bad-write"
printf 'write = "yes"\n' >"$tmp/bad-write-home/.openx/config.toml"
bw_port=$(free_port)
HOME="$tmp/bad-write-home" OPENX_RUNTIME_DIR="$tmp/rt-bad-write" "$cli_bin" --no-open --port "$bw_port" wdir >/dev/null 2>"$tmp/bw.err"
grep -q "ignoring write" "$tmp/bw.err" && pass "write: an invalid config value warns" || bad "write: an invalid config value warns" "$(cat "$tmp/bw.err")"
bw_status=$(HOME="$tmp/bad-write-home" OPENX_RUNTIME_DIR="$tmp/rt-bad-write" "$cli_bin" status 2>/dev/null)
printf '%s\n' "$bw_status" | grep -Fxq "write off" && pass "write: an invalid config value falls back to read-only" || bad "write: an invalid config value falls back to read-only" "$(printf '%s' "$bw_status" | head -n 4)"
HOME="$tmp/bad-write-home" OPENX_RUNTIME_DIR="$tmp/rt-bad-write" "$cli_bin" stop >/dev/null 2>&1

# write = true on a non-loopback bind warns clearly at start-up.
printf 'write = true\n' >"$tmp/wlan-home/.openx/config.toml"
wlan_port=$(free_port)
HOME="$tmp/wlan-home" OPENX_RUNTIME_DIR="$tmp/rt-w-lan" "$cli_bin" --no-open --lan --port "$wlan_port" wdir >/dev/null 2>"$tmp/wlan.err"
rc=$?
if [ "$rc" -eq 0 ] && grep -q "write mode is on" "$tmp/wlan.err" && grep -qi "plaintext" "$tmp/wlan.err"; then
  pass "write: a non-loopback writable start warns on stderr"
else
  bad "write: a non-loopback writable start warns on stderr" "rc=$rc $(cat "$tmp/wlan.err")"
fi
HOME="$tmp/wlan-home" OPENX_RUNTIME_DIR="$tmp/rt-w-lan" "$cli_bin" stop >/dev/null 2>&1
w_cli stop >/dev/null 2>&1

fi
if [ -z "${E2E_CHILD:-}" ]; then
  printf '\n%s failure(s)\n' "$fail"
fi
[ "$fail" -eq 0 ]