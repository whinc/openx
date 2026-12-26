# Parity map — yazi-serve's regression suite, assertion by assertion

The port's credibility is a count, not an impression. `tests/e2e.sh` is checked
against this file by `tests/parity.test.ts`, which fails when a row is missing,
duplicated, miscounted, or names an assertion the script no longer prints.

Baseline: `.chezmoiscripts/.lib/tests/yazi-serve_test.sh` in the dotfiles repo
at the commit this port was written against. It prints **93 labels**: 92 through
`ok` and `port holder starts` only through `bad`. One of them,
`listing has $needle`, is a loop over four filenames, so the suite prints 96
names for 93 labels.

Accounting: **59 carried, 14 reworded, 20 retired** — 93 in total.

Every carried and reworded row names the `tests/e2e.sh` assertion that now holds
it. A row that names two assertions is one behaviour split across two cases
(code and body, start and serve). Retired rows carry the reason, and where a
neighbouring assertion still pins the surviving part of the behaviour, they name
it.

## Carried unchanged (59)

| Baseline assertion | Held by `tests/e2e.sh` | Notes |
| --- | --- | --- |
| `no args fails` | `no arguments exits 2` | no path is a usage error; the exit code is the contract |
| `missing file fails` | `a batch with a missing path exits 1` | one bad path in a batch |
| `starts and prints url` | `prints the canonical file URL with a token` | one bare line on stdout |
| `no token 403` | `no token is 403` | authenticated at the route, not at the socket |
| `referrer-policy` | `Referrer-Policy on a file` |  |
| `inline html csp` | `inline html csp` | the served-.html policy is asserted as one exact string |
| `subresource via cookie` | `subresource via cookie` | the cookie issued by the first navigation authorises a sibling stylesheet |
| `traversal blocked` | `404 for $raw` | the loop covers `../`, `%2e%2e%2f`, `%2E%2E%2F`, `%00`, overlong UTF-8 and an unknown id |
| `symlink escape blocked` | `a symlink that leaves the tree is 404` | a symlink that stays inside still serves |
| `POST 405` | `$method without a token is 405` | method check precedes authorisation; POST/PUT/DELETE |
| `HEAD 200` | `HEAD on a file is 200` | a file response carries `Content-Length` equal to the GET length; generated pages are chunked and omit it |
| `range request` | `a range request returns the slice` | 206 plus `Content-Range` |
| `md 200` | `markdown is rendered as html` |  |
| `md content-type html` | `markdown is rendered as html` | same case statement reads code and type |
| `md heading` | `markdown heading is rendered` |  |
| `md list` | `lists keep their structure` |  |
| `md table` | `tables keep their structure` |  |
| `md code class` | `fenced code carries a language class` |  |
| `md javascript link neutralised` | `a javascript: link is neutralised` | the allowlist rewrites to `#` |
| `md csp` | `the page carries a locking csp` | `default-src 'none'` |
| `md mermaid class` | `both mermaid fences reach the page` | two fences, so the count matters |
| `md mermaid mount selector` | `md mermaid mount selector` | `pre > code.language-mermaid` |
| `md nonce matches csp` | `the csp nonce matches the inline script` |  |
| `md diagram icon csp` | `md diagram icon csp` | `img-src 'self' data: https: http:` — the only outbound request a page may make |
| `uppercase .MD 200` | `the extension match ignores case` | extension-first, case-insensitive |
| `uppercase .MD renders` | `the extension match ignores case` | same case statement reads code and heading |
| `.markdown renders` | `.markdown renders` | the second markdown extension |
| `md HEAD 200` | `head on markdown answers the page headers` | and reports its length |
| `css subresource untouched` | `css subresource untouched` | a stylesheet fetched with `Sec-Fetch-Dest: style` keeps `text/css` |
| `directory arg starts` | `a directory prints a slashed index URL` |  |
| `listing has no pele` | `the directory index ships no diagram renderer` | no `pele.js` on the index; the tree's own bundle is there |
| `listing has $needle` | `listing has $p_name` | the loop prints one `data-item-path` per filename: notes.md, sub/, index.html, doc.pdf; the sub/ name keeps its trailing slash |
| `dir redirects to slash` | `an un-slashed directory is served directly` | both GET and HEAD answer 200; no redirect |
| `subdir listing` | `the subdirectory lists its own children` |  |
| `empty dir notice` | `empty dir notice` | `class="empty"` |
| `pdf content-type` | `pdf content-type` |  |
| `pdf inline` | `pdf inline` | `Content-Disposition: inline` |
| `pdf HEAD content-type` | `pdf HEAD content-type` |  |
| `png content-type` | `png content-type` |  |
| `png inline` | `png inline` |  |
| `svg content-type` | `svg content-type` | as a subresource the type is kept |
| `svg downloads` | `svg is a page` | a navigation now renders a wrapper page whose only reference to the file is an `<img>`; the download wording is gone |
| `mp4 content-type` | `mp4 content-type` |  |
| `mp4 range 206` | `a video range is 206 with the slice length` |  |
| `md inline` | `md inline` | the generated page also downloads never |
| `txt as plain text` | `plain text is rendered as a page` | the text viewer, not raw text, is now what a navigation returns |
| `txt inline` | `plain text is inline` |  |
| `txt body raw` | `the same text URL serves the raw bytes without a navigation` | the bytes are the non-navigation answer now; a navigation gets the page |
| `unknown ext text sniffed` | `unknown ext text rendered` | `.zzz` has no MIME entry, so the 8 KiB sample decides; the page escapes it |
| `binary sniff falls back` | `unknown binary is octet-stream` |  |
| `non-ascii href encoded` | `non-ascii href encoded` | the pane's href for the chosen file, not only the response header |
| `non-ascii filename header` | `a non-ascii name is percent-encoded in filename*` |  |
| `css top-level is text` | `css top-level is a text page` | a navigation on a stylesheet gets the text viewer |
| `foreign prefix still 404` | `foreign prefix still 404` | a bare path is outside every entry; the origin-wide root is gone |
| `headerless css keeps type` | `headerless css keeps type` | no `Sec-Fetch-Dest`, `Accept: text/css` |
| `headerless js keeps type` | `headerless js keeps type` | no `Sec-Fetch-Dest`, `Accept: */*` |
| `html accept is a navigation` | `html accept is a navigation` | no `Sec-Fetch-Dest`, `Accept: text/html` |
| `new link works` | `the restarted daemon serves` | after `stop` and a restart |
| `opens http url` | `the opener receives the printed URL` | the fake opener records its argv |

## Reworded (14)

The behaviour survives; the wording of what is asserted no longer does.

| Baseline assertion | What is asserted now | Held by `tests/e2e.sh` | Why |
| --- | --- | --- | --- |
| `no token message` | the 403 body is the fixed line `openx: token missing or expired — re-run the command that printed this URL` | `the 403 body is the fixed line` | the line names the next action and is identical for every client |
| `token 200` | a navigation with `?token=` answers 302 and leaves the token out of the address bar | `first navigation redirects to the token-free path` | the cookie replaces the query token |
| `serves body` | following that one redirect yields the body | `following one redirect yields the body` | the original assertion read the body from the token URL |
| `directory url targets root` | the printed directory URL is `/d/<id>/` | `a directory prints a slashed index URL` | the registry has no root to be relative to |
| `pele pinned with sri` | the asset route answers under the build hash with immutable caching | `the page names a 16-hex build hash`, `an asset is immutable-cached` | the CDN and its `integrity` attribute are gone; the hash in the path is the identity |
| `cookie attributes` | the cookie is `openx_<port>` with `Path=/`, `HttpOnly` and `SameSite=Lax` | `cookie attributes` | `Lax` is required: a cross-site navigation would otherwise land on a 403; the port in the name keeps two daemons apart |
| `old link invalid after restart` | after `stop` and a restart the old URL is 403 | `an old URL is 403 after a restart` | the token is minted at each start |
| `root listing 200` | `/d/<id>/?token=` returns the entry's root index | `the root index is html` | the root is now an entry, not the origin |
| `watched server starts` | a daemon started on an explicit port serves its root | `cold start exits 0`, `the same text URL serves the raw bytes without a navigation` | there is no watched pid any more; the start budget replaced it |
| `crash exits without hang` | a runtime directory that fails the ownership check makes start-up exit 1 inside the budget | `crash exits without hang`, `the ownership failure names the path` | the failure moved from a crashing helper to a rejected runtime directory |
| `idle exit` | the idle window releases the session while the daemon, its token and a restorable link stay | `idle release`, `an idle release keeps the daemon alive`, `a navigation to a released link restores it and serves its content` | links outlive the idle window; opening a released link restores the session instead of revoking every URL |

| `md raw html escaped` | allowed raw HTML renders while GFM-disallowed tags are escaped and active content is sanitized | `disallowed raw html is escaped`, `allowed raw html renders`, `raw html does not execute` | GFM renders raw HTML; the page shares the daemon origin and token cookie, so tagfilter and sanitizeHtml keep scripts and handlers from executing |
| `binary downloads` | a navigation shows the download page with an attachment link; `?download=1` returns the raw bytes as an attachment | `unknown binary shows the download page`, `the download page links the attachment`, `unknown binary downloads` | files with no preview get a landing page with icon, size and download button instead of an immediate download |
| `zip downloads` | a navigation shows the download page; `?download=1` returns the attachment | `zip shows the download page`, `zip downloads` | same landing-page behaviour for archives |

## Retired (20)

| Baseline assertion | Why it is retired |
| --- | --- |
| `health needs token` | `/__health` is gone; readiness is the socket `ping` |
| `health with token` | same endpoint; the CLI cannot reach it by design |
| `prism core cdn` | assets are embedded and served from `/__assets/<hash>/prism.js`, and the Markdown page no longer loads it — see `the page ships no highlighter` |
| `prism autoloader cdn` | the autoloader cannot run offline; the full language set ships in the bundle — see `Prism is served byte for byte` |
| `link copied with token` | the handoff moved to the yazi adapter; the CLI prints the token-bearing URL — see `prints the canonical file URL with a token` |
| `clipboard via ya` | yazi-specific; the adapter calls `ya.clipboard` with stdout |
| `notify via ya` | yazi-specific; the adapter notifies |
| `no clipboard when browser works` | no clipboard path exists in the CLI at all |
| `fallback to xdg-open` | a missing Bun is an install error now — see `tests/packaging.test.ts` |
| `site-absolute path resolves` | the registry has no origin-wide root to strip; the 404 is pinned by `foreign prefix still 404` |
| `site-absolute css type` | same reason; there is no prefix to resolve |
| `stripped prefix stays in root` | same reason; traversal is covered by `404 for $raw` |
| `exits when watched pid dies` | lifetime is idle-based now — see `idle release` |
| `no watch without yazi parent` | there is no watching relationship to opt out of |
| `port increments by one` | a busy port is retried with backoff and then reported — see `a foreign port fails the start` |
| `port holder starts` | the fake holder is harness set-up, not an assertion; the failure it drives is `a foreign port fails the start` |
| `listing shows dir mode` | the tree view drops the `ls -al` columns; a directory is a row of its own — see `a directory row says it is one` |
| `listing shows file mode` | same reason; the row type is what survives — see `the index lists files` |
| `github light token css` | the palette now carries light and dark variables — see `light and dark token variables` |
| `light only, no dark mode` | generated pages follow `prefers-color-scheme` unless `config.toml` pins light or dark — see `implicit dark mode follows the system` |

## Port-level rules the suite now follows

These are not baseline assertions; they are the conditions the ticket puts on
every HTTP assertion in the file, so a green run means the same thing here as on
a machine behind a proxy.

1. **No proxy on any request.** Every HTTP call goes through `req`/`code`, or
   passes `--noproxy '*'` itself. A loopback request through a corporate proxy
   answers 502 for a dead port and hides the real status.
2. **Navigations declare themselves.** Every request that is meant to be a
   document navigation sends `Sec-Fetch-Dest: document`. The daemon distinguishes
   a navigation from a subresource; a bare curl would be classified as the
   latter and the type table would go untested.
3. **The port is the OS's.** `free_port` asks the OS for a port and claims it
   in `OPENX_E2E_PORT_CLAIMS` so no other shard or channel suite is handed the
   same one; each daemon is started with `--port`, and the bound port is read
   back from `server.json` where the test needs it (the cookie name, for one).
   No assertion depends on 8087, so a developer's own daemon neither breaks the
   suite nor gets hit by it.
4. **The channel is a parameter.** `OPENX_E2E_CLI` points the same file at the
   compiled binary or at an npm-tarball install (`tests/channels.sh`); nothing in
   the suite may call `src/main.ts` directly.
