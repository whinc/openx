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

cleanup() {
  for rt in "$tmp/rt" "$tmp/rt-idle" "$tmp/rt-keep"; do
    pid=$(sed -n 's/.*"pid": *\([0-9]*\).*/\1/p' "$rt/server.json" 2>/dev/null)
    [ -n "$pid" ] && kill "$pid" 2>/dev/null
  done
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
grep -q '<script src=' "$tmp/md.out" && bad "no external script is referenced" || pass "no external script is referenced"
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

printf '\n%s failure(s)\n' "$fail"
[ "$fail" -eq 0 ]