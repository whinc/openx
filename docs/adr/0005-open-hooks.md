# ADR 0005: Open hooks declared in config.toml

Status: accepted · 2026-12-27

## Context

Users want to adjust a file just before opening it (render Markdown, format HTML, inject
data) or run something after the browser gets the URL. That needs a user extension point
without turning openx into a plugin host: the core renders and serves paths, and anything
beyond that belongs to the user's own scripts.

## Decision

Hooks are commands declared under `[hooks]` in `~/.openx/config.toml`, in `pre_open` and
`post_open` lists. Each entry is a command string or a table with `command`, optional
`match` glob and optional `timeout` (seconds, default 10).

- The **CLI** triggers hooks per opened local path: `pre_open` synchronously after path
  validation and before registration, URL printing and the browser handoff; `post_open`
  detached and fire-and-forget after the handoff. Hooks do not run for subcommands or
  bare URL arguments, and never on each HTTP render, so a reload does not re-run them.
- The protocol is one environment variable: the target path arrives as `$OPENX_PATH`, and
  the command runs through `/bin/sh -c`. No extra argv, JSON payload or callback surface.
- Hooks **fail open**: a non-zero exit, a missing command or a timeout writes one stderr
  note and the open continues. `pre_open` is bounded by its timeout; `post_open` is not
  awaited and its streams are discarded.
- `match` without `/` matches the file name (`*.md`); with `/` it matches the full path
  (`**/docs/*.md`). No match means the hook does not run for that path.
- Stdout stays reserved for URLs: `pre_open` output goes to stderr, `post_open` output is
  discarded. A missing `[hooks]` table leaves behaviour unchanged.
- The CLI reads the hook table on every invocation, so hook edits need no `openx restart`;
  a bad entry is reported on stderr and skipped (or its timeout falls back to the default)
  while valid entries stay in force.

## Alternatives considered

- **A convention directory of scripts** (`~/.openx/hooks/pre_open.d/*`). Implicit order
  and discovery, no per-hook match or timeout without sidecar files, and extra filesystem
  scanning on every open.
- **A plugin or callback API in the daemon.** The daemon renders pages on every request;
  running user code there adds latency to every reload, a privileged surface inside the
  server process, and lifecycle questions around watchers and streams.
- **Triggering hooks on every HTTP render.** Re-running a formatting or rewrite hook on
  each reload mutates the file while the page watches it and can loop the watcher; hooks
  belong to the open action, not the request.
- **Passing arguments instead of an environment variable.** Quoting the path into argv or
  a payload format adds an interface to document and break; `$OPENX_PATH` is one variable
  and works for every shell command.
- **Failing the open when a hook fails.** A preview tool must not be held hostage by a
  user script; reporting on stderr and continuing keeps the core contract intact.
