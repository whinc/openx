# Spec: openx — a standalone local-file web viewer CLI

Status: ready-for-agent · written 2026-12-05

Contents: Problem Statement · Goals & Non-Goals · Solution · Proposed Architecture · User Stories · Alternatives Considered · Implementation Decisions · Porting · Compatibility · Risks & Mitigations · Testing Decisions · Out of Scope · Further Notes.

## Problem Statement

Opening a local file in a browser is a thing developers do constantly, and the only good implementation on this machine lives inside a dotfiles script: `yazi-serve` serves one directory per invocation from its own process, has no registry, no subcommands and no distribution story, and is written and tested as a companion to yazi's opener rather than as a tool in its own right. It already handles the headless case (copy the link, notify), so the gap is not "no browser" — it is "not available outside the file manager, and one process per file is not a workflow".

Handing the file to the system opener is only a partial answer: Markdown arrives as plain text, a directory arrives as a Finder window, any text file arrives as source. What is wanted is a terminal command that turns a path into a temporary HTTP address where the browser renders it properly.

## Goals & Non-Goals

### Goals

1. A warm invocation — daemon already running, `--no-open` — prints a URL and exits in under 100 ms on the compiled binary channel, measured as the median of ten runs by `tests/bench.sh` on the development machine. This is a benchmark, not a CI assertion. The npm channel is not gated on a number, because its start-up cost is dominated by Bun's own interpreter start-up, which this project does not control.
2. A cold invocation — daemon not running, binary already un-quarantined and page cache warm — reaches a usable URL within 1 s on the same channel and machine — a target, not a promise: the start path's hard budget is 15 s, measured from process start to the first successful request against that URL.
3. Many files share one daemon, one port and one token: a second registration leaves the daemon pid in `server.json` unchanged, and only one process is listening.
4. The ported behaviour is auditable rather than impressionistic: every assertion in the existing regression suite is carried, reworded (with the mapping in the assertion map) or retired (with its reason in the assertion map, cross-referenced from the deviations table), and every behaviour in the parity list survives.
5. Rendering works with no network access for the pages this tool generates: no generated page references an external script or stylesheet, and both embedded assets are served by the daemon itself. Images a document references — including the ones a diagram carries — are the only outbound request such a page may make. A served `.html` is exempt by design — it runs whatever its author wrote.
6. The daemon exits by itself after an idle window (default 600 s) and does not exit while a visible generated page is attached.

### Non-Goals

- Not a file manager, an editor, or a sync tool; no uploads, no writes to the served files.
- Not a publishing service: LAN viewing exists behind an explicit flag and is protected only by a bearer token — no TLS, no accounts, and no promise that a routable host stays private.
- Not a general static-site server: no directory configuration, no rewrites, no cache layer for files or pages.

These are the headlines; Out of Scope carries the full list.

## Solution

The renderer and the server are extracted from `yazi-serve` into a standalone project, `openx`, built with Bun and TypeScript and shipped as `@whinc/openx` (bin name `openx`) plus `bun build --compile` binaries.

Its two structural changes are that a single daemon serves every file instead of one process per invocation, and that entries are a registry instead of one served root. The mechanics of that — registration over a socket, the entry registry, the idle rule — are in Implementation Decisions (IPC contract, Addressing, Idle, liveness and change events), together with the decisions that follow from them.

## Proposed Architecture

The CLI and the daemon are the same executable, distinguished by how it was started, and the work is split into five modules with one seam each: a CLI front end (argument parsing, subcommands, daemon bootstrap, IPC client), a daemon (HTTP surface, entry registry, watchers, SSE, idle timer), a rendering-policy function (pure type decision), a page module (Markdown page, directory index, CSP, URL sanitising), and a shared module that owns `server.json`, the socket protocol and URL composition for both sides. The page module takes a resource (a file or a directory), its path relative to the served root, an entry id, the event URL and a nonce, and returns bytes plus headers; it does not know about the daemon, but the page script it emits does know the entry id, because the event stream is addressed by it. What follows is how a registration flows through them; the seams themselves are in Implementation Decisions.

A registration flows: CLI parses arguments → probes the socket (the lock is only taken when there is no daemon to reuse) → reuses or spawns a detached daemon → sends `register` over the socket → the daemon allocates an entry (one registered path plus its served root), arms a watcher and returns the URL → the CLI prints it and hands it to the browser → the browser requests the URL with a token → the daemon issues a cookie and redirects the navigation to the token-free URL → the page opens an SSE stream → change events flow back over it → when no authorised request and no stream remain for the idle window, the daemon exits, and every URL it minted dies with it.

## User Stories

1. As a terminal user, I want to run `openx README.md` and get it rendered in my browser, so that I can read formatted Markdown without leaving the shell.
2. As a terminal user, I want the command to return my prompt immediately, so that the daemon serves the page in the background while I keep working.
3. As a terminal user, I want the URL printed to stdout every time, so that I still have a usable link when no browser can be opened (SSH, headless).
4. As a terminal user, I want a directory path to render as an `ls -al`-style index, so that I can browse a folder tree over HTTP instead of opening Finder.
5. As a terminal user, I want relative links and sibling subresources inside a rendered Markdown file to resolve, so that embedded images and cross-document links work the way they do in an editor preview.
6. As a terminal user, I want raster images, audio, video and PDFs to open inline, so that I do not have to download them first; an SVG opens in a wrapper page that shows it as an image, so it renders without running whatever script it carries.
7. As a terminal user, I want HTML files to be served as HTML with their own scripts, so that single-file documents (generated diagrams, reports) render the way they were built.
8. As a terminal user, I want source code and config files shown as plain text, so that a `.toml` or `LICENSE` file is readable instead of downloading.
9. As a terminal user, I want unknown binary types served as attachments, so that the browser never tries to render garbage.
10. As a terminal user, I want Markdown diagrams (mermaid fences) to render without network access, so that documents stay complete on a plane or an isolated host.
11. As a terminal user, I want code blocks highlighted for every language Prism ships a grammar for, so that I do not hit "no highlighting" on a less common language.
12. As a terminal user, I want a refresh notice when the file on disk changes, so that I decide when to reload instead of losing my scroll position.
13. As a terminal user, I want that notice to be a fixed bar that does not move the text I am reading and that I can dismiss, so that it never interrupts the paragraph in progress.
14. As a terminal user, I want several files to share one daemon and one port, so that my machine does not accumulate processes and listeners.
15. As a terminal user, I want the second and later invocations to be fast, so that opening a file feels instant after the first one.
16. As a terminal user, I want `openx status` to show the port, pid, uptime and every registered entry, so that I can see what is currently being served.
17. As a terminal user, I want `openx ls` to list only the entries, so that I can pick an id to act on.
18. As a terminal user, I want `openx url <id>` to print a complete token-bearing URL, so that I can hand it to another device when the daemon was started with `--lan`.
19. As a terminal user, I want `openx close <id…>` to revoke one or more entries, so that the link I shared stops serving that path even for someone who already holds the origin cookie — and so that the command tells me when the file is still reachable through another entry.
20. As a terminal user, I want `openx stop` to shut the daemon down, so that I do not have to hunt for a pid.
21. As a terminal user, I want the daemon to exit on its own after a period of inactivity, so that an idle machine does not keep a listener forever.
22. As a terminal user, I want a visible generated page to keep the daemon alive regardless of the idle window, so that a document I am reading does not suddenly 404.
23. As a terminal user, I want a hidden or background tab to stop keeping the daemon alive, so that forgotten tabs do not defeat the idle exit.
24. As a terminal user, I want `--idle 0` to disable idle exit, so that a long-running session (a demo, a shared screen) does not lose the server.
25. As a terminal user on a headless host, I want to bind to the LAN explicitly, so that I can read the file from my laptop or phone.
26. As a terminal user, I want the listener to be localhost-only by default, so that a stray file is not exposed to the network without my choosing.
27. As a terminal user, I want every URL printed for a file entry to carry a token, so that another local user cannot read what I serve by guessing the port.
28. As a terminal user, I want the token to be stored in a cookie after first load, so that links inside a page work without me editing query strings.
29. As a terminal user, I want a clear warning when the configured port cannot be used, so that I know to pass a different `--port` instead of debugging a silent failure.
30. As a terminal user, I want `--attach` to stream the daemon log, so that I can watch requests while debugging.
31. As a terminal user, I want Ctrl-C during `--attach` to only detach, so that stopping my view does not kill a server other files depend on.
32. As a terminal user, I want paths with spaces, quotes and non-ASCII characters to work, so that ordinary filenames do not break the URL.
33. As a terminal user, I want to pass several paths in one invocation, so that one command hands me a URL for each of them.
34. As a terminal user, I want `--no-open` to skip the browser, so that scripting against openx is possible.
35. As a security-conscious user, I want path traversal outside an entry's served root to be impossible, so that a crafted URL cannot read the rest of the filesystem through the daemon.
36. As a security-conscious user, I want raw HTML in untrusted Markdown to stay escaped, so that a downloaded document cannot run script on the daemon origin.
37. As a security-conscious user, I want URL attributes in rendered Markdown restricted to safe schemes, so that `javascript:` links cannot be smuggled through.
38. As a security-conscious user, I want a served SVG shown as an image rather than as a document, so that a script inside it cannot execute on the daemon origin.
39. As a security-conscious user, I want the daemon's runtime directory private to my user, so that the token is not readable by other accounts or planted by one.
40. As a security-conscious user, I want generated pages to carry `no-store`, so that pressing refresh always shows the current file rather than a cached copy.
41. As a maintainer, I want the daemon to be a single process with one registry, so that adding a feature means touching one place rather than a spawn path per file.
42. As a maintainer, I want the type-decision logic to be a pure function of a MIME type, a navigation flag and a sniffed sample, so that the table is testable without touching the disk.
43. As a maintainer, I want the CLI to depend on the daemon only through a versioned IPC contract, so that a stale daemon is detected instead of misinterpreted.
44. As a maintainer, I want the daemon's HTTP surface to be the only other external contract, so that end-to-end tests need no internal hooks.
45. As a maintainer, I want the same source to produce an npm bin and a compiled binary, so that no behaviour forks between distribution channels.

## Alternatives Considered

### Build versus buy: extracting openx (chosen) vs six alternatives

**Extend the existing `yazi-serve` script (rejected).** It would be far less work, but the script's shape is the problem: a POSIX wrapper with an embedded server that spawns one process per invocation and dies with yazi. Adding a shared daemon, multi-file registration and a versioned protocol to it produces the same code inside a file that also does yazi-specific process detection, which is exactly the coupling being removed.

**A stock static server (`python -m http.server`, `caddy file-server`) (rejected).** None of them renders Markdown, applies the type table (the SVG wrapper, text sniffing), issues a token, indexes with metadata, or exit on idle; the ones that add a watcher still leave the rendering gap.

**Terminal renderers (`glow`, `bat`) (rejected).** They solve a different problem: no images, no PDF, no mermaid, no long-document scrolling in a browser, and nothing to hand to another device.

**An existing preview server (markserv, mdopen) (rejected).** They render Markdown and stop there: no directory index, no type table, no token, no per-file registry, and no way to open a PDF or an image. The gap this tool closes is the non-Markdown half, so a Markdown previewer would still need everything else.

**Render only Markdown and hand everything else to the system opener (rejected).** That is precisely the split that makes Markdown the painful case today: the files that already open well are the ones a browser handles, and the ones that do not are PDFs at a wrong page, images behind a download prompt and directories in Finder. Splitting the two would preserve the annoying half.

**A browser or editor Markdown extension (rejected).** It requires the editor window or a browser navigation to the file system, cannot serve a directory, and cannot be scripted from a terminal.

### Runtime: Bun + TypeScript (chosen) vs Node + dependencies vs Go/Rust rewrite

The existing renderer is about 458 lines of server code built on `Bun.serve`, `Bun.file`'s MIME mapping and `Bun.markdown`; a rewrite discards behaviour already debugged against real files (the CSS-MIME and markdown-sanitising traps in particular). Node would require assembling a markdown parser, a MIME table and a highlighter, adding dependencies to a project whose value is that it has none. The trade-off is size: a compiled Bun binary is about 85 MB where a Go build would be a few MB. The rewrite cost outweighs the download, and the binary channel is a convenience rather than the primary install.

### Process model: one shared daemon (chosen) vs one server per invocation vs a foreground `serve`-style process

A per-invocation server means N listening ports, N tokens, N idle timers and a cold start per file. A purely foreground server cannot be used by an opener that must not block its caller. The shared daemon also matches what the existing script approximates — one instance per user, with the previous one killed on the next invocation.

### Lifetime: idle-exit (chosen) vs exiting with the process that started it vs supervision

The existing script exits when its yazi parent dies, which is exactly the coupling this project removes: an invocation from a terminal, a script or another tool has no meaningful parent to outlive. Supervising the daemon under launchd or systemd would make startup a privileged, platform-specific install step for a tool that should run from a checkout. Idle-exit plus a visible-page keepalive gives the same "no stale listener" property without binding the daemon to whoever happened to start it.

### Registering over a unix socket (chosen) vs POSTing over the already-listening HTTP port

The daemon already has an HTTP listener, so a local POST with the token would avoid a second transport and the platform's socket-path limit that Risks has to mitigate. It would also make the registration path reachable by anything that can reach the port, including over `--lan`, and it would make "is the daemon there" indistinguishable from "the port answers", which is the check that has to be trustworthy during start-up. A unix socket is filesystem-permissioned and cannot be reached from the network.

### Addressing: an entry registry (chosen) vs one served root addressed by a query parameter

A shared daemon has no natural root. Pointing it at `$HOME` would expose the whole home directory to anyone holding the token, and re-rooting it on every invocation would invalidate links that are already open — the two failure modes the existing single-root script would inherit the moment it stopped being one-process-per-invocation. The registry gives every entry its own root, keeps URLs stable for the daemon's lifetime, and makes revocation a registry operation instead of a process restart. The cost is that an HTML file built for an absolute mount path can no longer resolve its own assets, which is recorded as a deviation.

### Auth mechanism: a query token plus a cookie (chosen) vs Basic auth vs a header-only token vs per-request signing

Basic auth would put a password prompt in front of every page and a credential in the URL bar's autofill. A header-only token cannot work for a page the browser opens by navigation. Per-request signing cannot work for subresources the browser builds itself. The query token exists solely to seed a cookie on first load and then disappears from the address bar; the cookie then carries every subresource. The cost is a credential that a browser will attach to other services on the same host, which is written down as a risk rather than engineered away.

### Credential scope: one origin-wide token (chosen) vs a token per entry

Per-entry tokens would let a shared link grant exactly one file and make `close` revoke a single reader. They would also break the property the whole design rests on: a Markdown page loads sibling images, a directory index loads its children, and a served HTML file loads its bundle — each of those is a separate request that would need its own credential or a signature in every URL. Origin scope is what lets the cookie do that work. The cost is accepted and written down: a token holder can reach every entry, and `close` cannot evict someone who already holds the cookie.

### Liveness: SSE held only while the page is visible (chosen) vs a plain request timeout vs a beacon on page unload vs never exiting

A plain request timeout kills a page nobody is scrolling — the failure the existing script was written to avoid. A beacon misses crash-closed tabs and background tabs that never unload. Never exiting leaves a listener forever. The visibility-gated stream is the only option that matches "a tab I am looking at stays alive, a forgotten one does not", at the cost of instrumenting only the pages this tool generates and of trusting `visibilityState`, which reports an occluded window as visible — a limit recorded as a risk.

### Mermaid rendering: in the browser (chosen) vs on the server

Server-side rendering would remove the nonce, the client boot loop and the browser-side re-sanitising step. It would also move a large renderer into the request path, require a DOM implementation in the daemon, and change three parity behaviours at once: per-diagram id prefixes, font measurement against the page's own stacks, and the in-page "Mermaid render failed (line N)" notice that today tells the reader which diagram broke. Keeping it client-side preserves those and keeps the server a byte-copier.

### Change detection: `fs.watch` (chosen) vs polling mtimes

Polling every entry on a timer costs a syscall per interval per entry and reacts at the polling interval; watching the containing directory costs one handle per entry, reacts immediately where recursive watching exists, and survives the atomic save that replaces the file's inode — which watching the file itself would not. A directory entry on a platform without recursive watching falls back to polling its whole subtree every 2 s; that is the option this entry rejects, kept as a fallback because the alternative is no change events at all, and its cost is stated in the entry-count risk.

### Change presentation: banner (chosen) vs automatic reload

Automatic reload throws away scroll position and interrupts reading mid-paragraph. The banner keeps the page static until the reader decides.

### Render scope: full port (chosen) vs Markdown only

Markdown-only would be a fifth of the work, but the value of the tool is "anything you would open in a browser", and the type table, directory index and inline media already exist. A narrower first version would force a later decision about whether the missing types are a regression or a non-goal.

### Assets: embedded in the package (chosen) vs CDN at page load vs fetch-once-and-cache

A CDN contradicts the offline goal and puts a third party in the render path. Fetch-once-and-cache requires cache invalidation and integrity checking for two assets. Embedding costs about 1.3 MB and removes both problems.

### Ports: fixed default with backoff (chosen) vs incrementing to the next free port vs random port per daemon

Incrementing silently moves the URL and breaks links already handed to a phone; a random port makes that worse and makes the port unpredictable. A fixed port that fails loudly, with `--port` as the escape hatch, keeps the common case stable and the failure legible. On a shared machine the second user pays `--port` once per daemon lifetime, not once per invocation, because the chosen port is persisted in `server.json`.

### Distribution: npm bin plus compiled binaries (chosen) vs npm only vs binaries only

npm-only would require Bun on every machine, including the headless hosts where the printed-URL path matters most. Binaries-only adds a manual step for users who already have a Bun toolchain.

## Implementation Decisions

### Modules

The five modules named in Proposed Architecture, one seam each: the CLI parses arguments and prints results, the daemon owns the HTTP surface and the registry, the rendering policy is a pure function, the page module turns a file into bytes and headers, and the shared module owns `server.json` and the protocol. No test reaches past a seam.

### Runtime and distribution

Bun + TypeScript, no runtime dependencies. The minimum Bun version is 1.4, pinned in `package.json` engines and checked by the bin shim, because the implementation relies on `Bun.markdown`; recursive watching is preferred but degrades to polling, so it does not set the floor.

Three channels from one source: an npm package `@whinc/openx` whose bin is a POSIX shell shim — it checks for Bun, prints an actionable message and exits 1 when Bun is missing or older than 1.4, and otherwise `exec`s the Bun entry point; `bun install -g github:whinc/openx` (optionally pinned with `#v<version>`), which installs that same shim from the repository and needs no publish step, so it is the channel available before an npm token exists; and `bun build --compile` binaries attached to GitHub Releases (darwin/linux × arm64/x64, asset names `openx-<os>-<arch>`, the same binaries under `gzip`, plus a `SHA256SUMS` file and an `install.sh` that maps `uname` to the right asset, prefers the compressed copy, refuses it unless it matches `SHA256SUMS`, and installs it as `~/.local/bin/openx`). No postinstall download. A tag matching `v*` runs one workflow that builds the four binaries with `bun build --compile` against a pinned Bun, attaches them to the release, and publishes the npm package with the same tag's version; the npm package's `files` list includes the asset directory, and a release build that omits it fails at module load rather than at request time. Version starts at 0.1.0. `--version` prints the CLI version on the first line and `daemon <version>` or `daemon not running` on the second, exits 0, and adds `openx restart` on stderr when the two differ; the first line stays the bare version scripts and installers compare against. `--help` prints usage and exits 0.

### Daemon lifecycle

One runtime directory is one daemon, and the directory is chosen deterministically:

1. `$OPENX_RUNTIME_DIR` when set;
2. otherwise `$XDG_RUNTIME_DIR/openx` when `XDG_RUNTIME_DIR` is set;
3. otherwise `~/Library/Caches/openx` on macOS — a cache directory is the conventional home for sockets and logs, and the orphan-detection path exists precisely because this location can be cleaned;
4. otherwise `/tmp/openx-<uid>`.

If the resulting socket path would exceed the platform limit, the directory falls back to `/tmp/openx-<uid>` — one fixed fallback, never a per-context choice — and that fallback goes through the same create-and-validate step as the chosen directory, on the real path, since `/tmp` is itself a symlink on macOS. Different environment variables still produce different directories, which is what makes the port-collision message described below necessary.

If the chosen directory does not exist, the CLI creates it with mode 0700 and then validates it the same way; an `EEXIST` caused by a concurrent start is re-validated rather than treated as an error. Before use, the directory must be a real directory (not a symlink) owned by the current uid with mode 0700 — anything else is a hard failure (exit 1), because the token lives inside it, and the message says which path failed and, when the failure came from `OPENX_RUNTIME_DIR`, tells the user to remove or fix that directory rather than setting the variable to itself. The daemon runs with umask 077; the socket is 0600, the lock directory is 0700 with 0600 files inside it, the log is 0600, and `server.json` is 0600, written atomically via temp file + rename. The directory holds `server.json` (pid, start timestamp, bind address, advertised origin, port, token, application version and protocol version), the IPC socket, the daemon log and the start-up lock. On SIGTERM the daemon unlinks its socket, clears `server.json` and releases the lock before exiting, so a clean stop leaves nothing to clean up; a SIGKILL leaves all three behind, and the next start's stale-socket and dead-pid handling is what recovers from it. The log is truncated on each start with the previous kept as `.1`, rotated again inside the process at 5 MB, and its request lines record the path without the query string, so a `?token=` request cannot write the token to disk — an assertion in the end-to-end suite greps the log for the token after a tokenised request. Bind host and advertised origin are separate fields: the first is what the listener bound to, the second is what URLs are built from — for a wildcard bind that is the default-route address resolved once at start-up. `register`, `url` and `status` all use the advertised origin; `status` prints both. A network change makes the stored origin stale, which `status` reveals; a restart keeps the saved origin, because the links that were handed out are the thing being preserved.

**Persistent state.** The starter resolves where saved links may live: an absolute `OPENX_STATE_DIR`, else `~/.openx` when that directory exists, else nothing; a custom `OPENX_RUNTIME_DIR` means nothing is saved unless `OPENX_STATE_DIR` says otherwise, and the resolved file is passed to the daemon as `OPENX_STATE_FILE`. The daemon writes `{format, version, protocol, runtimeDir, token, origin, bind, port, idle, entries}` atomically at 0600 after every register, close and set-idle, and resumes token, origin and entries at start when the recorded runtime directory, bind and port match the ones it was started with; an entry whose path vanished keeps its entry without a watcher. An idle exit and SIGKILL leave the file; `openx stop` deletes it, which is what revokes the links. `restart` snapshots status and the token, writes the state, stops the daemon and starts a new one from that file — a transient file in the runtime directory when nothing persists — so ids, token, origin and therefore every URL survive; when the new daemon cannot start, a persistent state is kept for the next start while a transient one is removed. `upgrade` reads the latest release tag, installs it through the detected channel, and restarts a running daemon that is older.

The daemon is spawned detached — its own session, standard streams redirected to the log — so it survives the terminal, a closed SSH session and the caller's process group; it must never inherit the caller's terminal.

The lock is a **directory**, created with `mkdir`, which is the atomic primitive that decides the race: exactly one caller creates it and therefore exactly one becomes the starter. Inside it are the pid that created it, that process's start timestamp (from `ps -o lstart= -p <pid>`) and a nonce the daemon echoes into `server.json` once it owns the socket. The daemon rewrites the recorded pid and start timestamp to its own at that moment, so from then until it exits the lock names a live process; the starter itself never deletes the lock. A caller that loses the `mkdir` race does not exit — it waits on the socket like any other invocation, because the winner is about to become the daemon it wants to talk to, and a read-only subcommand that finds a live lock waits the same way, up to the same 5 s, before it reports that no daemon is running. A second invocation takes the lock over when the lock directory or its pid file is unreadable, when the recorded pid is gone, or when the start timestamp does not match — all three mean the starter is dead. Taking over is a `rename`: the stale lock moves to `lock.stale.<pid>-<nonce>`, is checked against the pid and timestamp it was judged on, and is replaced by a fresh `mkdir` before the old directory is deleted. A waiter that loses the rename finds the directory gone and goes back to waiting, so two invocations that judge the same lock dead cannot both become the starter. Otherwise it waits, up to 5 s, for the socket to answer; if the wait runs out it re-reads the lock once: when the starter's pid has gone or its timestamp no longer matches, it takes the lock and becomes the starter itself; only a lock still naming a live starter makes it exit 1 with "another openx is starting, retry in a moment", and it never spawns a competitor. The nonce is what lets a waiter distinguish "the daemon that took my lock" from "some other process on that port" without leaning on `ps` alone.

Before binding, the daemon removes a leftover socket file that nothing answers on. Readiness is a `ping` over the socket with a 10 s timeout, capped so that 2 s of the 15 s budget survive for the registration that follows, and aborted early when the spawned process exits; on either failure the CLI prints the tail of the daemon log and exits 1. The whole start path is one 15 s deadline: lock wait at most 5 s, readiness `min(10 s, 15 s − elapsed − 2 s)`, and registration whatever remains after that reserve. The 5 + 8 + 2 split is that formula at its worst, not three separate timeouts, and nothing inside the deadline — a retry included — extends it.

When binding fails for good, the CLI asks `GET /__openx` on that port before advising anything. An openx daemon answers with `{app:"openx", uid, pid, version}` — `version` being the application version, since the protocol version exists only in the IPC envelope's `v` — reporting its own uid: a TCP peer's uid is not observable, so the comparison happens in the CLI and a reported uid other than the caller's is named in the message. The decision uses facts the caller actually has. If `server.json` exists and its pid equals the pid `/__openx` reports, the caller is talking to its own daemon and something is wrong elsewhere. If `server.json` is missing or names a dead pid while the port still answers as openx, that daemon is an orphan of a cleaned runtime directory, and the message names its pid. If `server.json` names a different live pid, another context started it — a second `OPENX_RUNTIME_DIR`, another shell, another user — and the message says to align the variable or pass `--port`, never to kill. With no answer at all, the ordinary `--port` advice applies.

The daemon binds the HTTP listener before it listens on the IPC socket, so even the readiness `ping` cannot answer before the URL does, and a URL handed to the user is always already answering. `--attach` follows the daemon's log by name from its end (from the beginning when this invocation started the daemon), reopening it when the in-process rotation renames it, and writes to stderr, returns when the daemon exits, and detaches on Ctrl-C without touching the daemon; it holds an `attach` connection on the socket for as long as it follows the log, and that connection is what keeps the daemon from idling out under it. With paths it registers them first and still prints their URLs to stdout.

### IPC contract

Newline-delimited JSON over the unix socket, request/response. Envelope: `{v, id, op, ok, error?, data?}`; `v` is the protocol version, currently 1, and a peer accepts only an equal value. Ops: `ping`, `register` (payload `{paths: string[]}`; data `{entries: [{id, path, url, reused?}]}`), `status` (data `{app, version, pid, origin, bind, port, uptime, idle, remaining, entries: [...]}`), `close` (payload `{ids: string[]}`), `stop` (no payload), `set-idle` (payload `{seconds: number}`), `attach` (no payload; the ordinary envelope comes back and the connection is then held open until the client closes it — it carries nothing, it exists so the daemon can see a follower). In `register`'s reply, `reused` is true only when the path was folded into an existing **directory** entry, which is what makes the CLI add a `reused:` note on stderr; registering the exact same path again returns the same entry without it. `ping` is the readiness probe and is not subject to the version rule, because it is exactly what has to work against a daemon of unknown vintage.

A protocol-version mismatch is fatal for every op except `ping` and `stop`: `register`, `status`, `close`, `set-idle` and `attach` exit 1 with "daemon is from another version, run `openx stop`". `stop` falls back to terminating the recorded pid (SIGTERM, then SIGKILL after 5 s) after checking the pid and start timestamp still agree, so the recovery instruction is never self-defeating.

A connect failure is the only signal that means "no daemon" — including one caused by the daemon hitting its idle window between the probe and the request, which is why a failed `register` probes and spawns once more, inside whatever remains of the same 15 s deadline; when the deadline has passed, the original failure is reported instead of a retry. A timed-out `status` or `close` reports "daemon is busy or not responding", because a synchronous render blocks the event loop and `ping` with it. `register` gets 10 s rather than 2 s since arming a recursive watcher is not instant, capped by the deadline when it is also the start-up, and one that still times out is reported as "entry may exist, check `openx status`" — never as "busy". Every phase gets `min(its own timeout, whatever the deadline leaves)`; with less than 2 s left nothing further is attempted and the command exits 1 with "start budget exhausted". A timed-out `stop` — 2 s, like the other short ops — is the single case that escalates: it terminates the recorded pid under the same pid-and-timestamp check, because otherwise a stalled daemon could not be stopped at all. `stop` therefore takes at most about 7 s (2 s + SIGTERM + 5 s before SIGKILL), exits 0 when the pid is gone by then and 1 when it survives.

### Addressing

Every invocation registers absolute real paths. Every path segment of an entry URL — the name and each segment of `<rel>` — percent-encodes everything outside the unreserved set, and parsing splits on `/` before decoding, so the split has fixed where each segment begins before anything is decoded; a segment that then decodes to `.`, `..`, or to a string containing `/` is a 404, decided before the join, because no file name may contain a slash. A file called `report #3 (final).md` therefore produces a link that survives the browser and the server. An entry id is eight base-36 characters: a per-daemon sequence is not used, because a predictable prefix would let anyone holding the cookie enumerate neighbours; 41 bits of randomness keeps that impractical while staying short enough to type, and the allocator draws again if an id is already live.

Six registration rules, applied in this order so that the first match wins:

- Registering a path whose entry path is already registered returns that entry.
- Registering a path inside an existing **directory** entry's tree creates no entry: it returns that entry's id with a deeper URL, and `status` lists the path as a reused path under that entry. Closing that id revokes the whole tree, and the registration output plus `status` show the reused path under the entry it belongs to. `register` validates every path and arms every watcher before it publishes any entry, so a failure anywhere in the batch disarms what it had armed and publishes nothing: a half-registered batch cannot be observed by a caller or by `status`.
- Registering a second file beside an existing **file** entry creates its own entry. Reuse never applies to file entries, because their roots (the parent directory) overlap by construction and every sibling would otherwise vanish into the first one.
- Registering a **directory** inside a **file** entry's tree creates its own entry: a file entry never absorbs a directory, because its children would sit at a path the file does not own.
- Anything that matches none of the above — a file in a subdirectory of a file entry's root, for instance — creates its own entry. A file entry absorbs nothing, so the first match is never a reuse.
- Outside an existing directory entry's tree, registering a directory that contains existing entries creates its own entry alongside them. Nothing is absorbed, the same file is reachable under two ids, and `close` affects only the id it names.

An entry has three locations, and `status` and `url` use them differently: a **served root** (the directory requests resolve against), an **entry path** (the absolute real path that was registered) and a **canonical URL**. A directory entry's root is the directory itself, its entry path is the same directory, and its canonical URL is `/d/<id>/`. A file entry's root is its parent directory, its entry path is the file, and its canonical URL is `/f/<id>/<name>`, so a file link or a sibling subresource in rendered Markdown resolves exactly as it does today — which also means a file entry makes everything under its parent directory readable by name, at any depth, though nothing is listable: a request that resolves to a directory under a file entry is 404, never an index. Registering `~/.ssh/id_rsa` therefore exposes `~/.ssh` to anyone holding the token, which `--help` states and the risks record — and a Markdown link to a sibling directory is one of the regressions the switch records.

Redirects are `GET`-only and apply in this order: a prefix without a trailing slash is redirected first (keeping the query) — `/d/<id>` to its slashed form and `/f/<id>` to the file's canonical URL — and then a `?token=` navigation is redirected to the token-free path; a `HEAD` is answered with the resolved resource's headers and no redirect. The URL printed for a directory entry is already the slashed form, so a first load takes one hop; a hand-edited URL without the slash takes two. The prefix follows the entry, not the resource: a file inside a directory entry is served at `/d/<id>/<rel>` and still rendered by its type, so an index's relative links never cross prefixes. Files registered on their own serve under `/f/<id>/<rel>`, directory entries under `/d/<id>/<rel>`, and which prefix is used is decided by whether the entry path equals the served root — `/d/` when it does, `/f/` otherwise, carrying the original query string on the redirect so a token is not lost. The id's entropy is what keeps one entry from being guessed from another; it is not a substitute for the token.

**Landing page.** `/` is answered before the auth gate with a page that says what the daemon is, links the repository, and carries the install and usage lines; it is 200, because a local tool has no crawler to answer and a bare 403 is a dead end for a person who opened the port. A navigation that misses renders the same page with a reason that fits the case — an unknown path, a missing or wrong token, an id that is no longer registered — and keeps the status the miss deserves (404, or 403 for a bad token). A request that does not navigate, and the asset and event routes, keep the short plain line.

Resolution is realpath-based, never a string prefix: the request path is joined to the served root and realpath'd, and the result must equal the root or start with root-plus-separator, which is what makes a symlink pointing outside the root a 404. NUL bytes are rejected. The result is then stat'ed: only a regular file or a directory is served, and a FIFO, a device or a socket — which a served directory can contain even though registration rejects one — is answered 404 without being opened, because a single blocking read would stall every other request and every stream. Unregistered paths are 404.

Directory listings reproduce the current index — an absolute path heading, then mode string, link count, uid/gid, size, mtime, directories first then name order, hidden entries dimmed, an "empty" notice for an empty directory — plus one thing the current index does not have: a parent link at every level below the served root, never at it. Every link an index emits is absolute — `/d/<id>/<percent-encoded-rel>`, with a trailing slash on every directory — so a page at any depth resolves its children and its parent without relying on relative resolution, and the root index has no parent link. They carry the same small script as a Markdown page — the stream and the banner — which is a deliberate change from today's zero-JavaScript index.

### HTTP surface

Authorisation precedes routing, so a request with neither cookie nor token is answered 403 whatever path it names; the Success column describes an authorised request, and `/__openx` is the single route that skips the check. Every route, so that a test writer never has to reconstruct the contract from prose:

| Route | Methods | Auth | Success | Failure |
| --- | --- | --- | --- | --- |
| `/` | GET, HEAD | token | 404 for both methods — the origin itself serves nothing, and a `?token=` here is ignored and sets no cookie | 403 without a token, 405 for other methods |
| `/__openx` | GET | none | 200 `{"app":"openx","uid":N,"pid":N,"version":"x.y.z"}` — identity only, never an entry, a path or a token | 405 for other methods |
| `/__assets/<build>/<name>` | GET, HEAD | token | 200, immutable cache | 403, 404 for an unknown name, 405 for other methods |
| `/f/<id>`, `/d/<id>` | GET, HEAD | token | `GET` answers 302 with the query kept: `/d/<id>` to `/d/<id>/`, which serves the root index, and `/f/<id>` to the file's canonical `/f/<id>/<name>`; `HEAD` answers 200 with the resolved resource's headers and no redirect, since it never sets a cookie | 403, 404 for an unknown id, 405 |
| `/f/<id>/<rel>`, `/d/<id>/<rel>` | GET, HEAD | token | 200, 206 for a range; `GET` alone answers 302 for the slashed form or the token-free form | 403, 404, 405, 500 |
| `/__events/<id>?last=<n>` | GET | token | 200 with `text/event-stream`; a `sync` is sent on every connection, a `replay` follows when `last` is present and the entry's counter exceeds it, and a fifth concurrent stream is answered with `poll` instead; without `last` the current counter is the baseline and nothing is replayed | 403, 404 for an unknown id, 405 for other methods, 500 on a server-side throw |

In the table, `token` means a session cookie or a `?token=` query parameter — either authorises, and once set the cookie is what carries subresources and cross-entry requests.

### Auth

Token and cookie are always on; there is no unauthenticated mode. The token is 128 bits of OS randomness and start-up fails closed when it cannot be read, because a guessable token on a wildcard listener is worse than no service. The cookie is named `openx_<port>` and set as `Path=/; HttpOnly; SameSite=Lax`, session-scoped, without `Secure` (the transport is plain http). `Path=/` is load-bearing: without it the cookie would be scoped to `/f/<id>/` and every asset and cross-entry request would be unauthorised.

Lax rather than Strict, because the printed URL is meant to be opened from another device or a chat client: a cross-site top-level GET carries no Strict cookie, so the redirect that strips the token would land on a 403. Lax is sent on exactly those navigations and still withholds the cookie from cross-site subresources and non-GET requests.

The first **navigation** request carrying `?token=` on an entry path sets the cookie and answers 302 to the same path without the query string, so the token does not linger in the address bar, history or a bookmark. This replaces today's 200-with-body for that request, and is listed as a deviation: a consumer of the printed URL must follow one redirect (a browser does). Subresource requests carrying `?token=` are served directly; they set the cookie but never redirect, because redirecting an asset would break a page that is still loading.

Every request except `/__openx` — pages, subresources, SSE — is authorised by cookie or query token. Cookie scope is the origin, so subresources of a served HTML file work without rewriting their URLs, and so a shared token grants the origin rather than a single entry.

The method check precedes authorisation, as it does today: a `POST` without a token gets 405, not 403, and an unauthorised request is answered 403 with the fixed line `openx: token missing or expired — re-run the command that printed this URL`.

### Bind and address

Binding belongs to the daemon, not to the invocation: whoever starts it decides, and every later invocation that only registers inherits that listener. An invocation that registers into a listener which is not loopback therefore says so on stderr — `serving over LAN at <origin>` — so a file never reaches the network silently, and an explicit `--lan` or `--host` that a reachable daemon cannot honour fails, as the start-up flag rule in Command surface says.

Bind address defaults to 127.0.0.1. `--host <ip>` sets it explicitly; `--lan` is shorthand for `--host 0.0.0.0`. For a wildcard bind the printed URL uses the default-route interface's IPv4 address (on macOS the default route's interface from `route -n get default` followed by `ipconfig getifaddr <if>`, elsewhere the source address from `ip route get 1.1.1.1`); when there is no default route, the first non-loopback IPv4 address is printed as the URL and the remaining candidates go to stderr as a note, so the one-URL-per-path contract on stdout is never broken. When the bound address is neither loopback nor a private or link-local address, start-up prints one warning naming it, because a plaintext token on a routable interface is a decision the caller should make knowingly. `--host` is IPv4 only in this version: an IPv6 literal is a usage error (exit 2), and the LAN address discovery is IPv4 as well. An invalid host, an unparsable or out-of-range port, and a negative idle value are usage errors (exit 2) — flags are usage errors (exit 2); a bad `OPENX_PORT`, `OPENX_HOST` or `OPENX_IDLE` is ignored with a warning, while `OPENX_RUNTIME_DIR` and `OPENX_NO_OPEN` follow their own rows. `--host` given together with `--lan` wins, since it is the more specific request, and the `--lan` it overrides takes no part in the conflict check below. `openx url <id>` on a loopback-bound daemon prints the URL to stdout and the reachability note to stderr, so a script reading stdout still gets a bare URL.

### Ports

Default 8087. A daemon never moves to another port: if the bind fails it makes four attempts in total — three retries — with 100, 200 and 400 ms between them — enough to cover a predecessor still releasing the socket — and then records the failure and exits 1 — a warning that exited 0 would let a script treat a missing URL as success. The CLI's readiness loop notices the exited process immediately and prints that log line plus the port-collision diagnosis in Daemon lifecycle above, rather than waiting out the timeout. Because the port does not drift, a daemon listens on exactly the port it was started with and never on any other, which is what makes the start-up flag rule in the command surface work at all: an explicitly supplied `--port` that differs from a running daemon's means the caller asked for something else, so it fails. That comparison only applies to a daemon this invocation can reach; when the port is held by another context's daemon, the start never gets that far, and the collision message in Daemon lifecycle is where `--port` is the answer.

### Idle, liveness and change events

The page closes its stream when `visibilitychange` reports the tab hidden and reopens it when visible again, carrying the last counter it saw as `?last=<n>` — a freshly constructed `EventSource` does not send `Last-Event-ID`, so the counter has to travel in the URL, and the daemon accepts that header too when the query is absent, with the query taking precedence, so a client that only follows the SSE specification still reconnects correctly; that close is what lets a forgotten tab stop keeping the daemon alive. The daemon is active while it has an open SSE stream or a held `attach` connection, and an **authorised** HTTP request also makes it active, as does a response that is still being written — a long download must not be cut off by the idle timer — an unauthorised request must not be able to pin the process, which matters once `--lan` is on. A `register` does count, because the URL it just printed must outlive the registration by at least one window — otherwise a registration made at the end of an idle period would hand over a URL that dies before the browser asks for it. The read-only IPC ops (`ping`, `status`) and the subcommands built on them (`status`, `ls`, `url`) do not count, so `openx status` does not reset the budget it is reporting; `close` is not activity either, though closing the last stream does end activity, which the anchor rule covers; `set-idle` restarts the window by definition; and `stop` ends the process before the question arises. When the last stream closes, the idle window starts from that moment — not from the last byte served — so a page read for an hour and then hidden still leaves a full window behind. Activity is an open stream, a held `attach` connection, or an authorised response still being written; the anchor is the moment the last of those stops, whatever stopped it — a page hiding itself, a `close`, a dropped entry, or a finished download. Keepalive comments on the stream stop the listener closing an idle connection (Bun's default is 10 s, so they go every 5 s) and double as liveness detection: a write that fails means the peer is gone, and the stream is closed and its flag cleared immediately, which bounds how long a crashed tab can hold the daemon open. They neither count as requests nor restart the window.

Only generated pages carry that stream: Markdown pages, directory indexes, code/text viewer pages, csv table pages, svg wrapper pages and notebook pages. A PDF, an image, a video or a served `.html` is a snapshot — it cannot be instrumented without altering the bytes — so it does not keep the daemon alive, and its URL lives exactly as long as the idle window allows. This is documented in `--help`, and a user who needs a media file to stay up passes `--idle 0`.

The idle window defaults to 600 s, or whatever `idle` is set to in the user config file. The daemon exits when it elapses with no active request and no stream, so `--idle` never fights a generated page that is on screen and a low value such as `--idle 10` still behaves as the visible-page keepalive story describes. `--idle 0` disables exit. Without persistent state a printed URL lives exactly as long as the daemon; with `~/.openx` it lives until `openx stop`, a `close` of its entry, or the state file is deleted. `status` shows the remaining idle budget so this is visible before it happens.

Streams live at `/__events/<id>` and carry `change` (with the changed path, debounced 250 ms per entry) and `closed` (the entry was removed). Each event's id is a per-entry monotonically increasing change counter, not an mtime — directory entries have many files and a restore can move an mtime backwards — so a reconnect can supply that counter. Every connection opens with a `sync` event carrying the current counter, so a tab that has seen no change still holds a number to come back with. Frames are `event: sync|change|replay|closed|poll` with `id: <counter>` and `data: {"path": "<entry-relative to the served root, already percent-encoded>"}`; `sync`, `replay` and `poll` carry no path. The daemon holds at most four streams at once. A page that asks for a fifth is answered with `event: poll` and switches to a short request every 5 s — `GET /__events/<id>?last=<n>`, answered with `sync` and, when it is behind, `replay`, then closed — so a poll never occupies one of the four slots and the browser's per-origin pool is never fully pinned. Those polls are ordinary authorised requests and keep the daemon alive exactly as a stream does, and the loop uses the same `visibilitychange` handler: hidden stops it, visible restarts it carrying the last counter it saw. A page that receives `poll` closes its `EventSource` and ignores the resulting error — that handler is for a stream which failed, not for one the daemon declined — and it tries the stream again only when the tab next becomes visible, so a full daemon never produces a reconnect storm. When a reconnect's `last` is behind, the server sends a `replay` event: it knows that the entry moved on, not which paths moved while the tab was down, so the event carries no path and the page raises the banner whatever document it is showing — that is what keeps a hidden tab from coming back to stale content. The page ignores events whose path is neither an ancestor of nor equal to the document it is showing — except that a directory index accepts an event anywhere under the directory it is listing, which for the entry's root index is the whole entry — so a write elsewhere in the tree does not raise a banner while an index still hears about its own children. On a `change` that does concern it, the page shows a fixed top bar reading "File changed · Reload" with a dismiss control and `role="status"`; it never moves the content and never reloads by itself. On `closed` the page shows "Entry closed". If the stream errors, the page closes it — `EventSource`'s own retry would reconnect without the `last` counter and silently skip every change made while it was down — and probes the current URL with a 3 s timeout: a 2xx or a redirect means the daemon is alive, so it reopens the stream itself with `?last=<the counter it had seen>`; a probe that fails or times out produces the "server stopped" state, and the page then closes the stream explicitly instead of letting it retry forever. The state distinguishes `expired` (a 403, which means a restart and a new URL) from `gone` (a 404 on a path the page still knows — the entry was closed, or the file was removed — shown as "no longer served") and `unreachable` (no answer or a timeout), because the three call for different actions.

Watchers watch a directory, never a file inode: a directory entry watches its subtree recursively, a file entry watches its parent directory and filters events to the entry path. Watching the directory is what makes an editor's atomic save (write temp, rename over) produce an event at all. Change detection follows the `.gitignore` files in the watched tree (nested files included, with negation and deeper-file precedence; `.git` is always ignored): ignored paths neither raise a banner nor enter polling scans, for directory and file entries alike. Editing a `.gitignore` is itself reported and reloads the rules. Where recursive watching is unavailable, the entry degrades to polling — one `readdir` and `stat` pass over the whole subtree every 2 s — and `status` says `polling`; where even that fails, `status` says `off` and the page relies on manual refresh. A path that disappears — a file, or a directory entry's own root — makes later requests 404 and sets an entry-level `missing` flag, which `status` shows beside the watcher state rather than replacing it. A directory entry also watches its own parent, so a deleted root can be noticed when it is recreated; without that, inotify on Linux loses the watch along with the directory.

### Rendering policy

Markdown is recognised by extension (`.md`, `.markdown`, case-insensitive) before the type table, because the MIME type a platform reports for it is not dependable.

The pure decision function takes a bare MIME type, a navigation flag, the path (whose extension chooses the renderer) and, only when that type is empty or `application/octet-stream`, an 8 KiB sample; the caller performs the read and the navigation test. A decision also carries the renderer a navigation should be handed to, and none otherwise, so a subresource or a `curl` keeps the file's own bytes and type. Decisions: `text/html` inline with its own scripts, keeping the reported type and its charset; `image/svg+xml` **on a navigation** as a wrapper page whose only reference to the file is an `<img>` — the file is never read or rewritten, so a script it carries cannot run — while as a subresource it keeps its real type, or an `<img src="x.svg">` would break; other images, audio, video and PDF inline; a code extension from the highlight table is text whatever type the platform reports for it — Bun calls a `.sql` `application/x-sql`, a `.rs` `application/rls-services+xml`, a `.php` `application/x-httpd-php` and a `.json5` `application/json5`, and none of those names is stable across systems; `text/*` plus `application/json`, `application/xml`, `application/toml`, `application/yaml`, `application/x-yaml`, `application/x-sh`, `application/javascript`, `application/ecmascript`, `application/sql` and `application/x-ndjson` rewritten to `text/plain; charset=utf-8`; a sniffed text sample inline as `text/plain; charset=utf-8`; everything else as an attachment. `Decision.type` is the type of the **file** being served: when a renderer is chosen the response is `text/html`, so a caller must not read `decision.type` as the response's content type. Every text answer on a navigation carries the text viewer's renderer: a claimed extension keeps its grammar, an unclaimed one gets line numbers and escaped text.

The extension-to-renderer table is one line per renderer, so a later page claims its extensions there and the daemon's routing table grows by one case; an extension nothing claims is not a renderer, because the text viewer is the default for anything the type table calls text.

A `.csv` or `.tsv` navigation is a table page rather than the text viewer: the separator follows the extension, the first row is the header, RFC 4180 quoting (a quoted delimiter, a doubled quote, a newline inside quotes) is honoured, short rows are padded to the widest row seen so far, and every row streams out with no row cap — a short earlier row cannot be retroactively padded when a later row turns out wider.

Sniffing boundaries, which are part of the contract: an empty file counts as text; a NUL byte anywhere in the sample disqualifies it; a multibyte character cut at the 8 KiB edge is retried after dropping up to three trailing bytes, so a valid UTF-8 prefix is not mistaken for binary.

Navigation detection has two branches, matching the existing implementation: when `Sec-Fetch-Dest` is present, only `document` is a navigation; when it is absent, a request whose `Accept` contains `text/html` is treated as one. Non-navigation requests keep their real MIME type so a served HTML page still loads its CSS and JS.

Only regular files and directories are ever served: registration rejects a FIFO, a device or a socket, so no read can block the daemon. Byte-range requests are honoured on file responses, so video seeking and PDF paging keep working; the current suite asserts 206 and the port must not regress it.

### Page generation

Markdown renders server-side with raw HTML blocks and spans escaped; the title comes from the first ATX heading found within the first 256 KiB or the filename. A fenced block is coloured in the daemon by the same vendored Prism bundle the code page uses, so the page loads only the diagram renderer and never a highlighter of its own; a fence with no known grammar stays escaped text, and a mermaid fence is left as source for the page's script to draw.

A code or text page puts the file in a scrolling block whose left column carries the numbers; both columns are `white-space: pre`, so a long line scrolls or the reader's window narrows without moving a number away from its line. Highlighting runs in the daemon through the vendored Prism bundle, the grammar comes from the extension, and an unclaimed extension comes out as escaped text. The page ships no highlighter, so its only script is the change stream. An empty file gets one line saying it is empty. Pages are not refused or truncated by size: the body streams from disk in bounded chunks (code highlighted in 2 KiB pieces, Markdown blocks and overlong lines bounded at 256 KiB with open fences closed and reopened, notebook cells parsed incrementally), so a large file still renders completely while the daemon holds only one bounded chunk at a time.

URL attributes in the output pass an allowlist applied to `href`, `src`, `action` and `formaction`; `action` and `formaction` are already neutralised by `form-action 'none'` in the generated CSP, and the allowlist stays as the layer that does not depend on the browser honouring that directive. The value is normalised first (HTML entities for `&`, `:`, tab and newline decoded; control characters and whitespace stripped). A value with no scheme — a relative path, a fragment, a query, or a protocol-relative `//host/…` — passes unchanged, which is what keeps relative image and document links working. A value with a scheme is allowed only if it is http, https, mailto or tel for links, or http, https or data for sources; anything else becomes `#` rather than being deleted. The mermaid output is injected as DOM by the page's own script, so the same allowlist runs again over every `href` and `src` in the rendered SVG; this is the one place where file content becomes live DOM.

Generated pages carry `default-src 'none'`, `style-src 'unsafe-inline'`, `img-src 'self' data:` (plus `http:`/`https:` on Markdown pages so diagram icons load), `media-src 'self' data:`, `script-src 'self'` with a nonce for the inline mermaid boot, `connect-src 'self'` for SSE, `base-uri 'none'` and `form-action 'none'`. Directory pages carry the same policy with their own nonce, since they now carry the same stream script. The Prism palette and the page's own rules are inlined as `<style>`, which is why `style-src` needs `'unsafe-inline'` and does not list `'self'`. Served HTML files get exactly `script-src 'self' 'unsafe-inline' https:; object-src 'none'; base-uri 'self'; form-action 'self'`: single-file documents carry their bundle inline, and a generated report that pulls its charting library from a CDN must be able to run it, so `https:` is an admitted script source. That scheme source is the whole of the widening — `object-src` stays `'none'` and `base-uri`/`form-action` stay `'self'`, and generated pages (which use `pageCsp()`, not this string) still admit no remote script. The accepted cost: a third-party script in a served page runs with the entry's origin, so a compromised or hostile CDN can read every file that entry serves.

The directory page puts the tree in `<aside>` and the chosen file in the pane. The pane header names the file as the page's single visible `h1` in Geist Sans (24/32) with its parent folder as a mono caption and the file's type and size beside it; a rendered Markdown document's first heading steps down to `h2`. With no file chosen, the opening screen lists the page's own level like `ls -l` — Name, Type, Size, Modified — folders first and unlinked, files linked, capped at 100 rows with `Showing 100 of N entries` beyond that. The tree's filter is kept in `?q=`; Escape anywhere outside a dialog clears the filter and removes `?q=`, a filter whose deep search failed says so and offers Retry instead of claiming no match, and a failed folder expansion shows an inline line with Retry rather than the library's `Load failed`. Coarse pointers get 44px rows and at least 44×44 px controls; a mouse keeps the dense 34px rows. Generated pages define light and dark CSS custom properties and put the configured `theme` (`auto` by default) on the root element's `data-theme` attribute: `auto` follows `prefers-color-scheme`, while `light` and `dark` pin the palette. The theme comes from the user config file read when the daemon starts; there is no in-page theme switch or browser storage, so DESIGN.md's implicit-themes rule holds.

Every response carries `Cache-Control: no-store`, `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`; the asset route is the single exception, and it is an exception to `Cache-Control` only — an asset response still carries `nosniff` and `Referrer-Policy`. Every file response carries `Content-Disposition` with an RFC 5987 `filename*` (inline or attachment as decided above), so non-ASCII names survive. `HEAD` answers with the headers the equivalent `GET` would produce — the same type decision on the same navigation branch, so an SVG is the wrapper page either way. File responses carry `Content-Length`; generated pages are chunked and stream without a precomputed length, so their `HEAD` also omits it, except where the route table marks the redirect as `GET`-only: there `HEAD` answers the resolved resource, which is also why it never follows a 302 that would set a cookie. The redirect and the cookie belong to `GET` alone: a `HEAD` carrying `?token=` is answered 200 with the resource's headers and sets no cookie. Markdown is chosen by extension before the navigation test, so a `HEAD` on a `.md` still returns the generated page. Other methods get 405; an unexpected server-side throw becomes a 500 rather than a dropped connection.

### Assets

Prism (core plus the full language set) and the mermaid renderer are vendored by a generator script from pinned releases — `prismjs@1.30.0`, `pele@1.13.0` — recording exact versions in the lockfile together with each upstream LICENSE file. The generated files and the content-hash constant are committed, and the generator has a `--check` mode that CI runs to catch drift. They are imported through Bun's file-import mechanism, so the compiled binary embeds them and the npm bin reads them from disk: one code path, two physical forms.

They are served at `/__assets/<build>/<name>`, where `<build>` is that hash, with immutable caching. The build segment is what makes `immutable` safe across upgrades; the asset route is the single deliberate exception to `no-store`, and it is what lets the page CSP drop every external script source. Measured payload: mermaid renderer 733 KB, Prism full set roughly 550 KB, both measured with `curl -o /dev/null -w '%{size_download}'` against the pinned versions.

### Browser handoff

The URL is handed to `open` on macOS and `xdg-open` elsewhere, started detached so a blocking opener cannot hold the command. A failing opener is not an error: the URL is already on stdout, so the command still exits 0. The printed URL is the fallback contract, which is why it is emitted before the handoff is attempted.

### Command surface

```sh
openx README.md                  # register, open the browser, print the URL
openx docs/ notes/todo.md        # two entries — one, if the second path is under the first
openx --lan design.pdf           # hand a LAN URL to a phone
openx --no-open src/main.rs      # scripted use
openx status                     # daemon state plus every entry
openx ls                         # just the entries
openx url 3x7kq9ab               # the full token-bearing URL
openx close 3x7kq9ab             # revoke one entry
openx close --all                # revoke every entry, daemon stays up
openx stop                       # shut the daemon down and revoke saved links
openx restart                    # restart, keeping ids, token and URLs
openx upgrade                    # install the latest release, then restart
curl -L -c /tmp/openx-jar -b /tmp/openx-jar -H 'Sec-Fetch-Dest: document' "$(openx --no-open x.md)"   # the jar carries the cookie past the redirect
```

Default command takes one or more paths, registered in argument order — which matters when one path contains another, since the first registration decides whether the second becomes an entry of its own — and `--` terminates option parsing, so a file named `-x.md` can still be opened. Each registered path prints exactly one line, in argument order: its URL and nothing else, so stdout is a list of links a script can use as-is. A path folded into an existing directory entry's URL also gets a `reused: <path>` note on stderr, in orange when stderr is a terminal (`NO_COLOR`, `TERM=dumb` or a redirected stderr keeps it plain). The browser is opened for the first one only, since opening ten tabs is noise. If any given path does not exist, is unreadable, or is neither a regular file nor a directory — a FIFO, a device, a socket — nothing is registered and the command exits 1, because a single synchronous read of one of those would block the whole daemon; a syntactically invalid argument is a usage error and exits 2. Called with no arguments it prints usage on stdout and exits 2.

User preferences live in the optional TOML file `~/.openx/config.toml`; when it is absent every setting uses its built-in default. Supported keys: `idle` — seconds without activity before the daemon exits and retires its links, `0` disables idle exit (default `600`); `theme` — `light`, `dark` or `auto` to follow the system (default `auto`). A malformed file or invalid key is ignored with a warning and keeps the default, and the daemon reads the file at start-up, so `openx restart` picks up edits. Precedence for `idle` is CLI flag, then `OPENX_IDLE`, then the config file, then the built-in default.

Flags: `-f`/`--attach`, `--host`, `--lan`, `--port`, `--idle`, `--no-open`, `--open`, `--version`, `--help`. `--open` exists only to override an exported `OPENX_NO_OPEN` for one invocation. Environment variables:

| Variable | Meaning | Invalid value |
| --- | --- | --- |
| `OPENX_PORT` | default port, overridden by `--port` | ignored, with a warning |
| `OPENX_HOST` | default bind address, overridden by `--host` | ignored, with a warning |
| `OPENX_IDLE` | default idle seconds, overridden by `--idle` | ignored, with a warning |
| `OPENX_RUNTIME_DIR` | runtime directory, no flag equivalent | empty or relative → ignored with a warning; existing but not a real directory owned by this uid with mode 0700 → exit 1 |
| `OPENX_STATE_DIR` | where saved links live when `~/.openx` is not the answer, no flag equivalent | relative → ignored with a warning; with a custom `OPENX_RUNTIME_DIR` and no value, nothing is saved |
| `OPENX_NO_OPEN` | `1` or `true` skips the browser; `0`, `false` or empty does not; `--open` overrides it | treated as false |

`--host`, `--lan` and `--port` are start-up flags, and the environment variables only supply their defaults. A value is compared against a running daemon only when the invocation has paths to register, and only an explicit flag can conflict: an explicit `--port`, `--host` or `--lan` that the reachable daemon cannot honour — a different port, a different bind address, or `--lan` asked of a loopback listener — fails with the daemon's actual bind address and port and the hint to run `openx stop`; an exported `OPENX_PORT` or `OPENX_HOST` that disagrees is ignored in favour of the daemon already listening, because an exported default is a preference rather than an instruction. The binding and usage-error rules themselves are in Bind and address. Defaults never conflict: an invocation that names no port reuses whatever port the running daemon already holds, because `server.json` is the only record of it. Read-only subcommands ignore them, so an exported `OPENX_PORT` never breaks `openx status`. `--idle` is applied to the running daemon through the IPC op and lasts for that daemon's lifetime; on a cold start it sets the new daemon's window before the URL is printed — the last invocation to set it wins, `status` shows the current value, and `--idle 0` is undone only by a later `--idle` or a restart. `set-idle` restarts the window from the moment it is applied, so `--idle 10` always buys ten seconds rather than whatever was left of the old one. `OPENX_IDLE` fills the default for a daemon that is being started and is never pushed to a running one, and overrides the config file's `idle`. A restart starts the new daemon with the config file's current `idle` and `theme`.

`status` prints a header — the protocol version the envelope carries and the application version, pid, bind address and advertised origin with the port, uptime, current idle window with the remaining budget — then one tab-separated line per entry: `<id>\t<percent-encoded-entry-path>\t<percent-encoded-served-root>\t<watcher-state>\t<missing>\t<registered RFC 3339 UTC>`, followed by one line beginning with `+\t<percent-encoded-path>` per reused path. The header is human-readable and not a parsing contract, except for two fields the suite reads: the advertised origin and the remaining idle budget — which reads `-` while no window is running, since a page's stream alone does not start one. `ls` prints the same entries as `status`: a terminal renders both as an aligned table, a pipe gets the tab lines. `<entry-path>` is the absolute registered path and `<served-root>` the directory it is served through; neither is a URL. Percent-encoding the paths is what keeps a filename with a tab, a space run or a newline from breaking the shape. `<watcher-state>` is exactly one of `watching`, `polling` or `off`, and `<missing>` is `0` or `1` — a vanished path sets the flag without changing the watcher state, because the watcher is still armed. That tab shape is a contract and is what a pipe receives: scripts and the yazi adapter parse the id from it, and the tests assert it. On a terminal the same entries become an aligned table — `ID`, a `●`/`!` state marker, `PATH`, `WATCHER`, `AGE` (in `s`/`m`/`h`/`d`, then the date once a week has passed) — with the root column dropped because it is always either the path itself or its parent, the path percent-decoded and `$HOME` shortened to `~`, control bytes in a filename escaped as `\n`/`\t`, and the path cut in the middle when the table would pass the terminal width. There is no `--no-color` flag: `NO_COLOR` or `TERM=dumb` turns the color off, and a redirected stdout keeps the tab shape instead of the table. `ls` prints the entry lines and their `+` reused lines, without the `status` header. A note — a `reused:` line, a LAN address, the loopback reachability remark, an ignored environment variable — is not a failure and is dimmed on a terminal, while a real warning stays orange.

Subcommands: `status`, `ls`, `url <id>`, `close <id…>`, `close --all`, `stop`, `restart`, `upgrade`. `restart` and `upgrade` take no paths and ignore start-up flags; `upgrade` only recognises a bun global install or a release binary and otherwise prints the command to run by hand. `url` reads the entry's line from `status` — the call that confirms the id still exists — and composes the canonical URL from the origin in `server.json`, the id, and the entry path relative to the served root, then appends the token from `server.json`. It prints the entry's canonical URL only; a deeper URL minted by a reused registration is printed at registration time and is not offered by `url`, which deliberately offers only the canonical URL in this version; a deeper URL is a registration-time artefact.

| Situation | Behaviour |
| --- | --- |
| no arguments | usage on stderr, exit 2 |
| `--idle` with no paths and a running daemon | applies the idle window, exit 0 |
| `--idle` with no paths and no daemon | exit 1 — an empty daemon would be a listener with no purpose |
| `--lan`, `--host` or `--port` with no paths and no subcommand | usage on stderr, exit 2 — a start-up flag with nothing to register has no meaning |
| `status`, `ls`, `url`, `close` or `stop` with a start-up flag | the flag is ignored and the subcommand runs, exit 0 |
| `--idle <n> <paths>` | applies the window, then registers and prints the URLs, exit 0 |
| `--attach <paths>` | registers and prints the URLs, then follows the log until Ctrl-C, exit 0 |
| `--attach` with no paths and a running daemon | follows the log until Ctrl-C, exit 0 |
| `--attach` with no paths and no daemon | exit 1 — a follower needs a daemon, and starting an empty one is the case `--idle` already refuses |
| `--open` or `--no-open` with no paths | usage on stderr, exit 2 — the default command needs at least one path, and these two only modify it |
| `--version`, `--help` | their text on stdout, exit 0 |
| usage error — unknown flag, invalid `--host`, a flag missing its value | usage on stderr, exit 2 |
| `status`, `ls`, `url`, `close` with no daemon | exit 1, one line on stderr |
| `stop` with no daemon | exit 0, "not running" |
| `stop` against a daemon that does not answer | escalates to the pid: exit 0 if it is gone within 5 s, exit 1 if it survives |
| `url <id>` with an unknown id | exit 1 |
| `close` with a mix of known and unknown ids | known entries are closed, exit 1, no rollback |
| `close --all` | every entry is closed, one `closed` line each, exit 0; the daemon, its token and the port stay |
| `close --all` together with an id | usage on stderr, exit 2 |
| registration succeeded | exit 0, one bare URL per path on stdout, warnings and `reused:` notes on stderr |
| `status`, `ls`, `stop` succeeded | exit 0, their own output on stdout, no URL |
| `url` succeeded | exit 0, the canonical URL on stdout |
| `--attach` | exit 0 when the daemon exits — it cannot idle out while the follower is attached; exit 0 on Ctrl-C, which only detaches |

`close` drops the entry, stops its watcher and closes its SSE streams, sending `closed` to the page. Closing a directory entry also revokes every reused path under it; `status` shows the relationship before it happens. A path that another entry also covers stays reachable through that entry — closing a file entry does not revoke a directory entry registered over it — and `close` says so in its output rather than implying the path is gone. `close --all` is the same revoke over every entry the daemon or the saved state holds, so the ids are the ones `ls` just listed; it stops short of `stop` because the token, the port and the daemon survive. The token is not rotated, so a holder of the origin cookie keeps access to the remaining entries; rotating means `openx stop` and starting again.

## Porting

### Parity and deviations

Parity items, all of which must survive the port besides anything the deviations table excuses: the extension-first Markdown branch (case-insensitive), the two-branch navigation test, method check before authorisation, cookie issuance with `HttpOnly` and `Path=/`, the directory index columns, sort, empty notice and absolute-path heading, hidden-entry dimming, Markdown escaping of raw HTML, the title-from-first-heading rule, the URL allowlist with its normalisation and no-scheme pass-through, byte-range responses with 206, the `GET` redirect to a trailing slash, `HEAD` on files with `Content-Length`, the three security headers on every response except the one `Cache-Control` exemption on the immutable asset route, the served-HTML policy string, the nonce in the CSP matching the one on the inline script, the SVG wrapper on a navigation, the token palette (light values with a dark counterpart, following `prefers-color-scheme` unless pinned by the configured theme), the pre-formatted listing layout, the per-diagram `idPrefix`, the renderer receiving the same font stacks as the page CSS, and the `Mermaid render failed (line N): …` notice. The deviations table's assertion column names every assertion a deviation touches; the assertion map then says whether each was retired or reworded.

| Deviation | Affected assertion(s) | Why |
| --- | --- | --- |
| The default listener is loopback instead of `0.0.0.0`, and the printed URL is a loopback address instead of always the LAN one; under `--lan` it is the default-route address, never the wildcard address | none — the suite never asserted the bind address or the LAN URL | Exposing every served file to the network by default is not defensible for a general-purpose tool; `--lan` restores the old behaviour, and the yazi adapter will pass it |
| The default port is 8087 instead of 8787 | none (never asserted) | The two implementations coexist during the transition, and sharing a default would make them fight over the port |
| A first navigation carrying `?token=` answers 302 with no body instead of 200 with the body | `token 200`, `serves body` | The token has to leave the address bar; replacing them is `navigation redirects to the token-free path` and `follows one redirect to the body` |
| No-browser handling prints the URL instead of calling `ya.clipboard` and `ya notify` | `clipboard via ya`, `notify via ya`, `link copied with token`, `no clipboard when browser works` | The CLI cannot assume yazi; the adapter captures stdout and does the yazi-specific part |
| A missing Bun exits 1 instead of falling back to the system opener | `fallback to xdg-open` | The npm channel is defined by "run the Bun program"; silently opening the raw file would hide the broken install |
| The daemon outlives its caller until idle exit instead of dying with the starting process | `exits when watched pid dies`, `no watch without yazi parent` | That coupling is the thing being removed; the opener accepts that a served page survives yazi, and the idle window bounds it |
| The token is minted at each start, so a URL from a previous daemon is 403 | `old link invalid after restart` | The token is start-up state; rotating it is `openx stop` and a new start |
| A `HEAD` on an un-slashed directory answers 200 instead of 302 | none — the suite never issued that request | `HEAD` does not redirect; it answers the resolved resource's headers |
| Directory index gains a parent link below the served root | none (never asserted) | Entries now have depth; without it a reader cannot walk back up |
| CSP drops the CDN, uses `'self'` plus a nonce | `prism core cdn`, `prism autoloader cdn` | Assets are embedded, so the page must have no external source |
| The 403 body is one fixed line instead of `Forbidden: invalid or missing token` | `no token message` (reworded — see Assertion map) | The line names the next action instead of a phrase, and every client sees the same text |
| The cookie is `SameSite=Lax` instead of `Strict` | `cookie attributes` (reworded — see Assertion map) | A navigation started from another site carries no Strict cookie, so the 302 that strips the token would land on a 403 — the exact case the printed URL exists for |
| The cookie is renamed from `yazi_serve` to `openx_<port>` | `cookie attributes` (reworded — see Assertion map) | Two daemons on one host must not overwrite each other's cookie |
| Entries are addressed by an id rather than by a path under one root | `directory url targets root`, `root listing 200` | A shared daemon has no root to be relative to |
| Assets are served from a hashed path out of the package | `pele pinned with sri` | The CDN is gone, so integrity comes from the build hash |
| Start-up is daemon-based instead of process-per-invocation | `watched server starts`, `crash exits without hang`, `old link invalid after restart` | The parent-death model is the coupling being removed; failures now surface through the start budget and the pid fallback |
| A directory index now carries the stream script, and therefore a nonce in its CSP | none — the index's CSP was never asserted by name | Directory contents change too, and the banner is the only way to say so |
| A busy port is retried with backoff instead of incrementing | `port increments by one`, `port holder starts` | A moving port breaks links already handed out; failure is explicit |
| `/__health` is removed | `health needs token`, `health with token` | Socket `ping` readiness replaces it |
| An HTML file built for an absolute mount path (`/app/x.css`) no longer resolves its assets | `site-absolute path resolves`, `site-absolute css type`, `stripped prefix stays in root` | Resolving it would need a lookup by root basename, which is ambiguous as soon as two entries share one; the fallback existed only for a server that owned the whole origin, and the 404 is pinned by a test |
| A file entry's parent directory is readable though not listable | none — a file entry's root was never asserted | Relative subresources in Markdown must resolve; today that directory is also listable, so this narrows what is reachable |
| A PDF or media page does not keep the daemon alive | none (never asserted) | Only generated pages can be instrumented without altering the bytes served |

### Assertion map

The counts, written so that they can be checked without recounting:

- 93 assertion names in the suite: 67 carried, 10 reworded, 16 retired.
- 92 of them are printed by `ok`; `port holder starts` is printed only by `bad`.
- the `ok` path runs 95 times: 92 labels, plus three extra runs of `listing has $needle`, which loops over four filenames — notes.md, sub/, index.html, doc.pdf.
- the carried list below therefore prints 70 names for 67 labels: the four `listing has …` loop names are one label, and `listing has no pele` is a separate one.

The e2e list in Testing Decisions is the behavioural coverage of the carried and reworded labels, together with the behaviours the port adds: the carried list is the authoritative enumeration, and a label whose detail is finer than the group's sentence is asserted as part of that group. Every label in the deviations table's assertion column no longer holds as written, and the assertion map says in each case whether it was replaced or dropped.

**Parity ledger — 67 carried, 10 reworded, 16 retired.** The names, their printed forms and the reason for every rename live in `tests/parity-map.md`, which `tests/parity.test.ts` checks against the baseline and against the labels `tests/e2e.sh` prints; that file is the authority for the ledger, not this paragraph.

**Reworded (10).** `no token message` becomes "the 403 body is the fixed line `openx: token missing or expired — re-run the command that printed this URL`"; `token 200` becomes "a navigation redirects to the token-free path"; `serves body` becomes "follows one redirect to the body"; `directory url targets root` becomes "`/d/<id>` redirects to `/d/<id>/`"; `pele pinned with sri` becomes "the asset route answers with the hashed path and immutable caching"; `cookie attributes` becomes "the cookie is `openx_<port>` with `Path=/`, `HttpOnly` and `SameSite=Lax`"; `old link invalid after restart` becomes "after `stop` and a restart, the old URL is 403"; `root listing 200` becomes "`/d/<id>/?token=` returns the directory entry's root index"; `watched server starts` becomes "a daemon started on an explicit port serves its root"; `crash exits without hang` becomes "a runtime directory that fails the ownership check makes start-up exit 1 inside the budget instead of hanging".

**Retired (16), each with its reason.** `health needs token` and `health with token` — the endpoint is gone, replaced by the socket `ping`. `prism core cdn` and `prism autoloader cdn` — assets are embedded. `link copied with token`, `clipboard via ya`, `notify via ya` and `no clipboard when browser works` — the yazi-specific handoff moves to the adapter. `fallback to xdg-open` — a missing Bun is an install error now. `site-absolute path resolves`, `site-absolute css type` and `stripped prefix stays in root` — the registry has no origin-wide root to strip. `exits when watched pid dies` and `no watch without yazi parent` — lifetime is idle-based now. `port increments by one` and `port holder starts` — a busy port is retried and then reported, and the fake port holder is no longer an assertion, though the harness still occupies a port to drive the failure path.

## Compatibility

The existing yazi opener keeps its own script until openx is developed, tested and published; the switch to a thin adapter is a later, separate change. The adapter probes with a read-only `status` before it registers: with a daemon already answering it calls without `--lan` and accepts the URL the CLI prints, and with no daemon answering it passes `--lan` so the daemon it starts is reachable from another machine. It never restarts a running daemon, because that would kill every URL other invocations already handed out. Because that start binds the network, `OPENX_ADAPTER_LAN=0` keeps the adapter loopback-only for a user who does not want the old behaviour back. It must use the non-attaching invocation because the opener cannot block, and runs with `--no-open` and does the handoff itself, exactly as the script does today: try the platform opener, and when it fails push the printed URL to `ya.clipboard` plus a notification. The CLI cannot report whether an opener succeeded — a failed opener is deliberately not an error — so the adapter must not rely on it to decide. It must also know about the four user-visible regressions that come with the switch: a document built for an absolute mount path loses its assets, a media file no longer holds the daemon open, a Markdown link to a sibling directory 404s where it used to list, and a LAN link is only produced when the adapter was the one that started the daemon — against a daemon someone else started loopback-bound, the link is loopback-only.

## Risks & Mitigations

### One daemon serves every open page

A crash, an upgrade or `stop` breaks all of them at once, and a restart invalidates the token every handed-out URL carries. Mitigation: the page probes before declaring the server stopped, then shows a state with the restart command; no automatic respawn, because a respawn would silently orphan every URL.

### Non-instrumented documents die with the idle window

A PDF or a video cannot carry the keepalive stream, so the daemon may exit while it is still on screen and the next refresh fails. Mitigation: stated in `--help` and in the deviations table; `status` shows the idle budget, and `--idle 0` is the documented answer for a long reading session.

### Every open generated page wants a stream

Each generated page wants one SSE connection while it is visible, and a browser caps concurrent connections per origin — about six on HTTP/1.1. Uncapped, enough tabs would leave no connection for the next document and the tool would look hung while the daemon was healthy. Mitigation: the daemon holds at most four streams; later pages fall back to a 5 s `?last=` poll, which is a short request rather than a held one, so two of the pool's six connections stay free for documents and assets. The fallback is stated in `--help`, and its cost — one request per open page every 5 s — is bounded by the idle window like any other activity.

### An attached follower keeps the daemon alive

`--attach` holds an `attach` connection, which counts as activity, so a follower left running in a tmux pane defeats the idle exit. Mitigation: that is the point of the flag — a debug session that ends under the reader is worse — the connection dies with its terminal or a Ctrl-C, and `openx stop` from anywhere still ends the daemon.

### A hidden tab that outlives the idle window comes back stopped

Hiding a tab closes its stream, which is what lets the daemon exit, so a reader who returns after more than the idle window finds the page in its "server stopped" state and has to start again. Mitigation: that state names the command to run, and `--idle 0` is the answer for a document that must survive being hidden for hours.

### An occluded window still counts as visible

`visibilityState` is `visible` for a window another application covers, for a window on a sleeping display and for one moved off-screen; only a minimised or backgrounded tab reports `hidden`. A tab left open behind another window therefore holds its stream and defeats the idle exit. Mitigation: accepted — reacting to occlusion needs a heuristics stack (focus, pointer activity, timers) that misfires on a projector or a second display, which is worse than a stale listener; `openx stop` ends it, and `--help` names the behaviour.

### A file entry exposes its whole parent directory

Registering `~/Documents/notes/x.md` makes every sibling readable through `/f/<id>/<sibling>`, though not listable. Mitigation: stated in `--help` and in the Addressing section; the current script has the same exposure (and lists the directory as well), and `--lan` is what turns it into a network exposure, so it stays off by default.

### Served HTML runs with the token cookie

A served `.html` runs its own scripts on the daemon origin, can fetch every registered entry, and — because its policy has no `connect-src` — can send what it finds to any host. Mitigation: documented as "only serve files you would open yourself"; the loose policy is required for single-file documents, and tightening it would break the case the feature exists for.

### The directory index prints an absolute path

The heading reveals the user name and directory layout to anyone with the token, including over `--lan`. Mitigation: accepted and stated here rather than engineered away — the heading is part of parity, and hiding it would change the index the port promises to preserve.

### A cookie is scoped to the host, not the port

The `openx_<port>` cookie for `127.0.0.1` is sent to every other service the browser reaches on loopback, so another local development server receives the token in its request headers. `SameSite` compares sites, and a site ignores the port, so `127.0.0.1:8087` and `127.0.0.1:3000` are the same site: no attribute stops the browser from attaching the cookie to a request the user makes to another loopback service. Mitigation: partial — `HttpOnly` keeps it from scripts, the token is stripped from the address bar on the first navigation, the cookie is session-scoped, and the port-carrying name keeps two openx instances from overwriting each other. The residual risk cannot be removed by a cookie attribute and is accepted.

### A plaintext token crosses `--lan` in the clear

Without TLS the token and the file contents travel in clear text. Mitigation: localhost is the default, `--lan` is explicit, start-up warns when the bound address is routable rather than private, pages send `Referrer-Policy: no-referrer`, and the token moves into a cookie on first load.

### Printed URLs expire with the daemon

A link sent to a phone stops working after the idle window. Mitigation: documented as the lifetime contract; `status` shows the remaining idle budget, and `--idle 0` exists for a session that must stay up.

### A deleted runtime directory orphans a live daemon

Caches get cleaned and temp directories get wiped; the daemon keeps listening while its socket, lock and `server.json` are gone, so a new invocation cannot see it and `stop` reports "not running". Mitigation: the port-collision path asks `/__openx` on the port and names the orphaned pid, so the user is told what to kill instead of being sent to a second port; the HTTP listener is the identity that survives the directory.

### One slow request stalls every entry

Requests are served in one process, and the directory index and each rendered chunk are synchronous: a directory with tens of thousands of entries, or one expensive highlight/Markdown block, blocks every other request and every stream's keepalive until that piece finishes. Mitigation: the behaviour is documented here rather than hidden; directory listing is a single `stat` per entry, and generated pages stream in bounded chunks so the stall and memory are proportional to one chunk or one directory rather than the file, and a user who hits it stops the daemon with `openx stop` — `close` itself would queue behind the very request that is stalled — and loses the open URLs with it. There are no size caps: a huge file renders in full, though a pathological 2 KiB token can keep one Prism call busy for a while and the browser DOM still grows with the document.

### The entry count has no cap
[Truncated: PARTIAL view — .scratch/openx/spec.md: showing lines 1-432 of 517 (81408 bytes), estimated 16905 tokens (cap 20000). Call Read with offset=433 limit=432 for the next page, or Grep to find a specific section. Do NOT answer from this page alone if the answer may be further in the file.]
The registry has no entry cap, and each entry costs one watcher handle plus one SSE stream per open tab. A user who registers a whole home directory can reach the platform's watch limit, and a machine with many tabs can hold many streams. Mitigation: recursive watching degrades to a 2 s polling pass over the entry's whole subtree — cheap for one document's directory, linear in the tree for a wide root, which is why `status` says `polling` when it happens — then to no auto-reload; the page still works with manual refresh. There is no entry cap in this version, which is accepted for a single-user tool and written down rather than left implied.

### Remote images in a document are outbound beacons

Markdown pages allow `http:` and `https:` images so diagram icons load, which means opening a document that references a remote image tells that host the reader's address. Mitigation: accepted as the price of rendering such documents, and the only outbound request a generated page can make.

### Registering a wide root exposes a lot

The registry would happily accept `openx ~` or `openx /`, which is the same exposure the single-root alternative was rejected for; nothing stops it, because the tool cannot know which directory a user means to serve and a threshold would be theatre. Mitigation: the exposure is the user's own explicit argument, it is bounded by the token and by `--lan` being off by default, and `status` shows the served root of every entry so a mistake is visible.

### The unauthenticated identity endpoint

`/__openx` answers without a token so that a start-up collision can be diagnosed, which means anything that can reach the port learns that an openx is listening, under which uid and pid, and at which version. No per-caller restriction is possible: a server cannot read a TCP peer's uid, so a same-uid rule would be unimplementable and untestable. A page in any browser can also reach it through DNS rebinding, since there is no `Host` check. Mitigation: the endpoint exposes identity only, never an entry, a path or a token, the CLI does the uid comparison and names a foreign uid in its message, the tool stays bound to loopback unless `--lan` asked otherwise, and a rebound request learns a uid, a pid and a version and nothing that opens a file.

### Another caller inherits a LAN listener

Binding is decided once, by whoever starts the daemon, so one `--lan` start exposes every file later registered by anyone in that context — including a script that passed no flag and believes its file is local. Mitigation: every registration into a non-loopback listener prints `serving over LAN at <origin>` on stderr, `status` shows the bind address, `--help` states that binding belongs to the daemon, and `openx stop` returns the machine to loopback.

### The log grows and can capture secrets

A long-lived daemon with `--idle 0` writes without bound, and a request line would otherwise record `?token=`. Mitigation: the log is truncated on each start with the previous kept as `.1`, rotated again inside the process at 5 MB, and request lines record the path without the query string.

### The token is briefly visible in the process table

`open` receives the token-bearing URL as an argument, so any local account can read it from `ps` for as long as the opener runs. Mitigation: accepted — the window is milliseconds, it takes a shell on the machine to look, and the alternative (writing the URL to a 0600 file) is not something the platform opener accepts; the runtime directory's 0700 mode already keeps the token from being read at rest, so this is the one channel left open.

### The runtime directory could be hijacked

A pre-created symlink or a directory owned by another user could receive the token, and a world-readable directory would expose the control socket to other local users. Mitigation: the directory must be a real directory owned by the current uid with mode 0700, the socket and log are 0600, the lock directory is 0700 with 0600 files inside, and `server.json` is written through a temporary file plus rename.

### Killing the wrong process

The lock takeover and the `stop` fallback can signal a pid; a recycled pid would hit an unrelated process. Mitigation: a signal is only sent when `ps -o lstart=` for that pid matches the recorded start timestamp; when that check cannot be performed, the CLI refuses and prints the kill command for the user to run.

### Assets missing from a published package

An npm publication that omits the vendored asset directory fails at module load — every command, including `status`, exits with a resolution error rather than serving an unstyled page. Mitigation: the `files` list covers it, the generator's `--check` runs in CI, and the npm channel's end-to-end run installs from `npm pack` output rather than from the working tree.

### The compiled binary is large and unsigned

Gatekeeper quarantines a downloaded binary, and 85 MB is a real download; first launch can also be slow enough to look like a hang. Mitigation: README gives the `xattr` command and mentions the first-launch delay; the start budget is 15 s and then reports the log tail rather than hanging.

### The unix socket path has a platform length limit

A deep runtime directory makes `bind` fail with a length error, which would otherwise surface as an unexplained start-up failure. Mitigation: the directory falls back to one fixed path (`/tmp/openx-<uid>`) when the computed socket path is too long, so launch contexts do not diverge.

## Testing Decisions

Good tests assert externally visible behaviour: a URL either serves the right bytes with the right headers or it does not, and a CLI either prints a URL and exits with a documented code or it does not. Pure functions are unit-tested directly, but no test asserts that a module was called in a particular order or built a particular internal structure.

One behavioural seam, one unit seam, and one benchmark that is not a seam:

1. **CLI boundary (end-to-end).** The only seam for behaviour: run the real binary against an isolated runtime directory, then assert through stdout and HTTP. Every daemon the suite starts gets an explicit port — the harness asks the OS for a free one, passes `--port`, and reads the bound port back from `server.json` — so parallel runs never contend for 8087 and no assertion depends on the default. Coverage:
   - auth: 403 without a token and the fixed line `openx: token missing or expired — re-run the command that printed this URL`; a `document` navigation with a token ending, after following redirects, at the token-free path with the body and rendered content type; the cookie carries `Path=/`, `HttpOnly` and `SameSite=Lax` and is accepted on an asset and on a cross-entry request; `POST` without a token answered 405;
   - rendering: Markdown produced with its sanitised HTML and with its list, table and fenced-code markup intact and a `language-*` class and server-side token spans on a highlighted block, no `prism.js` reference and the diagram renderer still named, title from the first heading, the GitHub-light token styles inlined, a mermaid mount selector present, the CSP nonce equal to the nonce on the inline script, no external script or stylesheet referenced;
   - types: SVG answered with the wrapper page on a navigation and inlined as a subresource, a text file rendered as the text viewer's page on a navigation and served as its raw bytes without one, a csv rendered as a table with the first row as its header and served as its raw bytes without a navigation, a binary served as an attachment, a stylesheet and a script requested without `Sec-Fetch-Dest` keeping their own types, a byte-range request answered with 206, `HEAD` on a file with `Content-Length`;
   - code and text: a source file's page carrying server-side token spans, a line number per line, a `language-*` class from the extension and no client bundle; the same URL without a navigation answering the reported type and byte-identical content; `HEAD` answering the page's type without a length; an unclaimed extension escaped with numbers and no grammar; a diff marking its added line; an empty file saying it is empty; a large text file still rendered as a page; a `.sql` answering with the page although the platform calls it `application/x-sql`; a large highlighted page streaming without a cap;
   - headers: the three security headers present on a page, a file and an error response; the index's entries in the required sort order, its hidden entries dimmed and its pre-formatted layout; a document with two diagrams carrying different `idPrefix` values and a renderer whose measured font stacks match the page's, and a deliberately broken diagram answered with the `Mermaid render failed (line N)` notice; a served `.html` answered with the exact policy string; a directory page carrying no mermaid renderer;
   - addressing: directory index columns and the absolute-path heading, the listed filenames, parent link, empty-directory notice, sibling subresource resolution for a file entry, a directory request under a file entry answered 404, a file inside a directory entry served under `/d/<id>/` and rendered by its type, a second file beside an existing file entry producing its own entry, a path inside a directory entry producing no entry but a deeper URL and a reused line in `status`, closing that directory id making the reused path 404, registering the same path twice returning the same id and URL with no second entry and no reused line, registering a parent of an existing entry leaving both reachable, closing a file entry whose file a directory entry also covers and still getting 200 through the directory entry, a directory inside a file entry's tree producing its own entry, `/f/<id>` redirect preserving the token, path traversal, an escaping symlink and a site-absolute path all answered 404;
   - lifecycle: the printed URL answering 200 for a plain probe and a redirect for a navigation; second invocation leaving the daemon pid unchanged; two concurrent cold starts producing exactly one daemon; a stale lock taken over, a second daemon asked to bind the same port while the first runs exiting 1 with the port warning, a live-but-not-ours pid not being signalled; a leftover socket with nothing behind it removed; an orphaned daemon on the port named by pid instead of a `--port` suggestion; idle exit with a low `--idle`; a stream kept open past the window still leaving a full window after it closes; an unauthorised request not resetting the budget; `--idle 0` preventing exit; an attached invocation holding the daemon past a low `--idle` until it detaches; a port that cannot be bound producing the warning and exit 1 inside the start budget; a slow `register` producing the "not responding" message without killing the daemon; `stop` followed by a restart making an old URL 403; the log containing no token after a tokenised request;
   - live reload: four held streams and a fifth connection answered with `event: poll` and closed at once, a `?last=` poll answered with `sync` and then closed, one `change` after a direct write, one after an atomic rename-over, exactly one for two touches inside the debounce window, a `replay` on reconnect with a stale `last` counter, none without one, and two changes in two different files followed by a reconnect with a stale `last` answered by exactly one `replay`;
   - command surface: multi-path output order, `--no-open`, non-ASCII, spaced and `#`/`?`/`%` filenames in the printed URL, in `Content-Disposition` and in the `status` line, a FIFO rejected at registration with exit 1, a FIFO created inside a registered directory afterwards answered 404 with the daemon still answering `ping`, `close` revoking to 404 and emitting `closed`, `close` with an unknown id, `stop` twice, no arguments exiting 2, an invalid `--host` exiting 2, a failing opener still exiting 0, `--lan` disagreeing with a loopback daemon, `--attach` attaching to a running daemon and detaching without killing it, a read-only subcommand ignoring an exported `OPENX_PORT`; the four query subcommands exiting 1 with no daemon; `url` with an unknown id exiting 1; `close` with mixed ids closing the known ones and exiting 1 with no rollback; `--lan` binding on a non-loopback address, printing that address, and still rejecting a token-less request; the runtime directory and the lock directory carrying 0700, the socket, the lock's pid and nonce files and `server.json` carrying 0600, and a second uid failing to connect where one is available — the permission bits are asserted either way, and the connectivity half is skipped on a machine without a second uid; the `status` header naming the advertised origin and reporting a remaining idle budget that decreases between two calls, the `status` line shape including a `polling` or `off` watcher state forced by an unwatchable entry, and a `missing=1` entry after its file is removed; a protocol-version mismatch reported as "run `openx stop`" with `stop` then succeeding through the pid fallback; `/__openx` answering its identity object without a token;
   - assets: both bundles answered 200 with the immutable cache header, and the Prism bundle containing grammars for more than the core default languages;
   - packaging: the suite run against the compiled binary, and against an install from `npm pack` output, asserting identical asset bytes and identical page structure (compared on asset bytes and on a marker set, not on full HTML, since entry ids, URLs and nonces differ per run).

   HTTP assertions must bypass the local proxy and send `Sec-Fetch-Dest: document` for navigations — both are known traps from the existing script's test suite (`.chezmoiscripts/.lib/tests/yazi-serve_test.sh`).

2. **Pure functions (unit).** The type-decision table (MIME, navigation flag, optional sample), the extension branch, the sniff boundaries (empty file, NUL byte, truncated UTF-8), the URL allowlist — entity and control-character normalisation, no-scheme pass-through, `#` replacement — path resolution against a served root, entry-id allocation, and IPC message encoding.

   The page script — banner, visibility gating, probe-then-reopen — is deliberately left out of the automated seams: driving `visibilitychange` and a dismissed banner needs a browser, and a headless harness would cost more than the behaviour it protects. It is covered by a ten-line manual checklist in the repository: the banner appears and does not reload, dismiss works, hiding the tab closes the stream, showing it reopens with `last`, a stopped daemon shows `unreachable`, a restarted daemon shows `expired`, a closed entry shows `gone`, a probe that times out after 3 s shows the same `unreachable` state, Reload keeps the scroll position, and a seventh visible page still opens because only four streams are held. That gap is stated rather than implied.

3. **Benchmark (`tests/bench.sh`), reported not asserted.** Two series, each run registering one small Markdown file, because a single file is what the two goals describe. Both series pass `--no-open` with `OPENX_NO_OPEN` cleared, so no browser distorts the measurement, and both take an explicit free port — the harness asks the OS for one and reads it back from `server.json` — because a benchmark that fights the developer's own daemon measures the failure path. Cold runs take a fresh port each iteration. Warm runs eleven times against one long-lived daemon on a throwaway runtime directory, each iteration registering a file it has not registered before — the same path would return the existing entry from the second run on and skip the work being measured — discarding the first because the binary is cold and taking the median of the remaining ten, measured from spawn to exit. Cold runs eleven times from no daemon at all — a fresh runtime directory per iteration, with a `stop` and a directory teardown after each — same discard and median, measured from spawn to the first 200 on the printed URL, probed every 25 ms with a `HEAD`, which answers with the resource's headers and never redirects. It measures the npm channel the same way and reports both, since that is the channel most installs use. It reports medians and is run on demand; CI does not assert timings, and each release adds one row to `docs/performance.md` so a regression is visible against the previous release even though no test fails.

Prior art: the existing regression script for the yazi opener (curl-driven, isolated runtime directory, header-level assertions) is the model for the end-to-end seam; Bun's built-in test runner covers the pure functions without a framework.

## Out of Scope

- **Deferred work:** switching the yazi opener to call openx (after publication); splitting this spec into implementation tickets.
- **Rejected alternatives:** Alternatives Considered covers the top-level choices; a rejection that belongs to a single section — an automatic respawn, the root-basename lookup — states its reason where it is made.
- **Permanent non-goals:** Windows; non-unix IPC; TLS and public-internet exposure; any unauthenticated mode.
- **Deliberate v1 limits:** uploads and writes to served files; a configuration file of any kind, and no directory configuration, rewrites or cache layers; per-entry expiry or TTL; an entry cap; DOM hot-patching instead of a full reload; extracting the renderer as a library; an alias route that would restore absolute-mount-path HTML; a machine-readable `--json` output.

## Further Notes

- This spec was written before the openx repository exists; it lives in the dotfiles issue tracker for now and should move into the project at its first commit. The code it extracts is `dot_local/bin/executable_yazi-serve` (458 lines of embedded server code inside a 712-line script); its regression baseline is `.chezmoiscripts/.lib/tests/yazi-serve_test.sh`.
- Three ADRs belong in the new repo: shared daemon on a single port, registry addressing (including why the query-string root was rejected), and embedded assets (offline completeness traded against roughly 1.3 MB of assets and an 85 MB binary).
- Naming constraint worth remembering: the unscoped npm name `openx` is taken, hence `@whinc/openx` with an unscoped command name.
- The two vendored assets carry their own licences (MIT for Prism, matching upstream for the mermaid renderer); both LICENSE files ship beside the vendored bytes.
- Three external programs are involved, each optional at the edges: `ps` for process identity (the lock and the kill fallback), the platform opener (`open`/`xdg-open`), and the routing helper for the LAN address. `ps` runs on every cold start to record the starter's start time, and again when taking over a lock, naming an orphan on the port or signalling a pid; an opener that fails is not an error; a routing helper that fails degrades to printing one address and noting the rest.

