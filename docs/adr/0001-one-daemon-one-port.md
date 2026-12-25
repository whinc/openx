# ADR 0001: One shared daemon on one port

Status: accepted · 2026-12-05

## Context

The renderer came out of `yazi-serve`, which spawns one server per invocation and exits
when the yazi process that started it disappears. That shape costs one listener, one
token, one idle timer and one cold start per file, and it binds the server's lifetime to
its caller — the exact coupling a terminal command cannot have. An opener must return the
prompt immediately, so a foreground `serve`-style process is not an option either.

A user opens several files in a row: a README, then a directory, then a PDF. Each of those
wants to be a URL, none of them wants a process of its own, and a URL handed to a phone
has to keep working while the next file is opened.

## Decision

One daemon per runtime directory serves every entry.

- The first invocation starts the daemon detached: its own session, standard streams
  redirected to a log, so it survives the terminal, a closed SSH session and the caller's
  process group. Concurrent cold starts are serialised by a lock directory; exactly one
  caller creates it and exactly one becomes the starter, and the others wait on the socket
  the winner is about to expose.
- Later invocations only send `register` over a unix socket in the same runtime
  directory. A unix socket rather than a POST to the listening port: it is
  filesystem-permissioned, it is unreachable from the network under `--lan`, and "the
  socket answers" stays distinguishable from "some process holds the port".
- One port, 8087 by default, and one 128-bit token minted at start. The port is persisted
  in `server.json`, so a daemon never moves and a later invocation finds it without a
  search. When the port cannot be bound, the daemon retries three times (100, 200, 400 ms),
  then diagnoses what holds it and exits 1 rather than drifting to another port that would
  invalidate links already printed.
- Each entry is released after an idle window (600 s by default): its watchers and streams
  close while the daemon, token and link identity stay, and opening the link restores
  the session (a release page appears only if its path is gone). A visible generated page holds an event stream and counts as
  activity; a hidden tab closes it and does not. `--idle 0` disables release for a session
  that must keep its watchers.
- The runtime directory is the daemon's identity: `OPENX_RUNTIME_DIR`, else
  `$XDG_RUNTIME_DIR/openx`, else `~/Library/Caches/openx`, else `/tmp/openx-<uid>`, with one
  fixed fallback when the socket path would exceed the platform limit.

## Consequences

- Many files, one process, one listener, one token. A warm invocation registers a path and
  prints a URL; it does not start anything.
- A crash, an upgrade or `stop` breaks every open page at once, and starting again mints a
  new token, so every URL already handed out answers 403. There is deliberately no
  automatic respawn: a respawn would silently orphan those URLs instead of showing the
  page that the server is gone.
- Binding is decided once, by whoever started the daemon. A later registration inherits
  the listener, including a LAN one, which is why every registration into a non-loopback
  listener says so on stderr.
- On a shared machine the second user pays `--port` once per daemon lifetime, not once per
  invocation.
- A deleted runtime directory orphans a live daemon that still holds the port. The
  start-up collision path asks `GET /__openx` and names that pid instead of suggesting a
  second port.
- One slow synchronous request — a huge directory or document — stalls every entry and
  every stream keepalive until it finishes.

## Alternatives considered

- **One server per invocation.** N listeners, N tokens, N idle timers, a cold start per
  file, and no way to revoke a URL without killing the process that owns it.
- **A foreground `serve` command.** Cannot be used by an opener that must not block, and
  needs a second terminal for every file.
- **Incrementing to the next free port.** Silently moves the URL and breaks a link already
  sent to a phone.
- **A random port per daemon.** Worse for the same reason, and makes the port
  unpredictable for a human.
- **Supervision under launchd or systemd.** Turns start-up into a privileged,
  platform-specific install step for a tool that should run from a checkout.
- **Registering over HTTP on the already-listening port.** Saves a transport, but makes
  registration reachable by anything that can reach the port — including over `--lan` —
  and makes "is the daemon there" indistinguishable from "the port answers", which is the
  check that has to be trustworthy during start-up.
