# openx

Turn a local file or directory into a temporary local URL the browser renders properly.

`openx README.md` prints a link, and the browser shows formatted Markdown instead of
source. A directory becomes an `ls -al`-style index; an image, a video, a PDF or an HTML
file opens the way it was built; a config file shows as plain text; anything else
downloads. One background daemon per user serves every path, so the second file costs a
registration rather than a server.

## Install

**curl** — no runtime and nothing to pick: the installer resolves the asset for this
machine from `uname`, takes the compressed copy when the release has one, proves the
binary runs, and writes `~/.local/bin/openx`.

```sh
curl -fsSL -o /tmp/openx-install.sh https://github.com/whinc/openx/releases/latest/download/install.sh
sh /tmp/openx-install.sh
~/.local/bin/openx --version
```

Two steps rather than `curl … | sh`, so a failed download exits non-zero; the path is
spelled out because `~/.local/bin` is not always on `PATH` and another `openx` can come
first — the installer says when that happens. `OPENX_INSTALL_DIR` moves the target,
`OPENX_VERSION=0.2.0` pins a release. The download must match the release's
`SHA256SUMS`, or nothing is installed. curl does not set the macOS quarantine flag, so
no `xattr` step is needed.

**npm or bun** — not published yet: the release workflow skips `npm publish` until a
registry token exists, so both commands return 404 for now. Once it is published this
needs Bun 1.4 or newer on `PATH`; the bin shim checks, and says what to do when Bun is
missing or too old:

```sh
npm install -g @whinc/openx   # or: bun install -g @whinc/openx
openx --version
```

**Release binary** — no runtime required. Take the `openx-<os>-<arch>` asset for your
machine (darwin and linux, arm64 and x64) from the Releases page, then:

```sh
chmod +x openx-darwin-arm64
./openx-darwin-arm64 --version
```

Every channel comes from the same source and behaves the same. A binary saved through a
browser is quarantined: if the first run is blocked, clear the attribute once with
`xattr -d com.apple.quarantine openx-darwin-arm64`. The binary is large (about 90 MB) and
its first launch can take a few seconds.

## Use

```sh
openx README.md            # render Markdown in the browser and print the URL
openx docs/ GLOSSARY.md    # one URL per path, in argument order
openx --lan docs/          # print a LAN address you can open from a phone
openx --no-open docs/      # print the URL and skip the browser
openx --idle 0 docs/       # keep the daemon up until `openx stop`
```

Every registration prints exactly one bare URL per path on stdout, in argument order, so
stdout is a list a script can use as it is. Warnings and `reused:` notes go to stderr.
The browser opens for the first path only.

Day to day:

```sh
openx status          # daemon state and one line per entry
openx ls              # just the entry lines
openx url <id>        # the entry's token-bearing URL again (id from `openx ls`)
openx close <id>      # revoke one entry; the rest keep serving
openx stop            # shut the daemon down
```

`openx --help` lists every flag. `-f`/`--attach` follows the daemon log instead of opening
a browser, and Ctrl-C there only detaches. The environment supplies defaults:
`OPENX_PORT`, `OPENX_HOST`, `OPENX_IDLE`, `OPENX_NO_OPEN`, and `OPENX_RUNTIME_DIR` to move
the runtime directory (and with it the daemon).

## What gets rendered

- **Markdown** (`.md`, `.markdown`, any case) becomes a GitHub-light page with tables,
  lists, fenced code highlighted by Prism, and mermaid fences drawn in the browser. A
  title comes from the first heading, or from the file name when there is none. Raw HTML
  in the source is escaped, links are restricted to safe schemes, and each page is
  self-contained: no external script or stylesheet, so it renders without network access.
- **A directory** becomes a pre-formatted listing with mode string, link count, owner,
  size and mtime, directories first, hidden entries dimmed. Every level below the
  directory gets a parent link.
- **A `.html` file** is served as HTML and runs its own scripts.
- **Raster images, audio, video and PDF** open inline. **SVG** downloads on a navigation
  (see the limits below).
- **Text** — by MIME type, or by sniffing the first 8 KiB — is shown as plain text, so a
  `.toml` or `LICENSE` file is readable rather than downloaded.
- **Everything else** is served as an attachment, so the browser never tries to render
  bytes it does not understand.

Relative links and sibling images inside a rendered page resolve, because a file is served
through its parent directory. The page shows a "file changed" bar when the file changes
on disk; it never reloads by itself, so your scroll position survives.

## How it works

Every invocation registers absolute real paths with one daemon. The first invocation
starts that daemon detached — one process, one listener, one token — and later ones send
it a path over a unix socket in a private runtime directory. Files serve at
`/f/<id>/<name>` and directories at `/d/<id>/<rel>`, where `<id>` is eight random base-36
characters.

The printed URL carries the token. The first navigation trades it for an `HttpOnly`
cookie and redirects to the token-free path, so the address bar, history and a bookmark
stay clean and every subresource is authorised. A registration into a listener that is
not loopback says `serving over LAN at <origin>` on stderr.

The daemon exits when its idle window (600 s by default) elapses without activity: no
authorised request, no open stream, no attached follower. A visible Markdown page or
directory index holds a stream and keeps it alive; a hidden tab does not. Printed
URLs live exactly as long as the daemon, so a link sent to a phone stops working after
that window. Pass `--idle 0` to disable the exit, and `openx status` to see the remaining
budget.

The port is 8087 and does not drift. When it cannot be bound, openx retries briefly,
diagnoses what holds it, and asks for `--port` instead of silently moving to a port that
would invalidate links already handed out.

## Known limitations

- **Four live pages, then polling.** A visible generated page holds one event stream; the
  daemon caps those at four, and a fifth page is answered with `event: poll` and refreshes
  over a short request every 5 s instead. The cap keeps page streams from starving the
  browser's per-origin connection pool, which is about six connections on HTTP/1.1.
- **A PDF, image, audio or video does not keep the daemon alive.** Only a generated page
  can carry the keepalive stream without altering the bytes served. Use `--idle 0` for a
  long reading or demo session.
- **A LAN listener is inherited by every later registration.** Binding belongs to the
  daemon: once it was started with `--lan`, every path registered afterwards — from any
  shell using the same runtime directory — is reachable on the network too. Each such
  registration says so on stderr, and `openx stop` returns the machine to loopback.
- **SVG downloads on a navigation.** An SVG served as a document is an attachment so it
  cannot run script on the daemon origin. As a subresource it keeps `image/svg+xml`, so
  `<img src="x.svg">` inside a page still works.
- **A file entry exposes its parent directory.** `openx ~/notes/x.md` serves through
  `~/notes`, so siblings are readable by name at any depth — nothing under it is listable,
  but `openx ~/.ssh/id_rsa` exposes `~/.ssh` to anyone holding the token.
- **A served `.html` runs its own scripts with the token cookie.** That is what makes
  single-file reports and diagrams work; it also means the page can read every registered
  entry and send it anywhere. Only serve files you would open yourself.
- **The token is briefly visible in the process table.** The platform opener receives the
  token-bearing URL as an argument, so a local account can read it while the opener runs.
  The runtime directory is 0700 and the token moves into a cookie on first load, so this
  is the one local channel left open.

## Docs

- [GLOSSARY.md](GLOSSARY.md) — the words this project uses, and what they mean here.
- [docs/adr/0001-one-daemon-one-port.md](docs/adr/0001-one-daemon-one-port.md) — why one
  shared daemon and one fixed port.
- [docs/adr/0002-registry-addressing.md](docs/adr/0002-registry-addressing.md) — why
  entries are addressed by id instead of one served root.
- [docs/adr/0003-embedded-assets.md](docs/adr/0003-embedded-assets.md) — why the highlighter
  and the diagram renderer are in the binary.
- [docs/manual-checklist.md](docs/manual-checklist.md) — the ten browser checks that no
  automated test covers.

## Development

```sh
bun test                      # pure functions, the parity ledger and the shim
sh tests/e2e.sh               # the CLI and HTTP surface, black box
sh tests/package.sh           # npm tarball install and a compiled binary
sh tests/channels.sh          # the whole suite once per distribution channel
sh tests/bench.sh --all       # warm and cold medians, per channel
bun scripts/vendor-assets.ts --check   # vendored assets match their build record
```

The end-to-end and packaging suites start their own daemons in a temporary runtime
directory on an OS-assigned port, so they neither disturb a daemon you are using nor
depend on the default port. `tests/parity-map.md` records where every assertion of the
old `yazi-serve` suite went, and `tests/parity.test.ts` checks that ledger against the
suite; `docs/performance.md` records the benchmark numbers per release. Running openx itself needs Bun 1.4 or newer.