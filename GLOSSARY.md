# Glossary

The words this project uses in its code, its output and its documents, with the meaning
they carry here. Where a term also has a looser everyday sense, the entry says what it
does *not* mean.

**Advertised origin** — The base URL that printed links and `openx url` are composed from:
`http://<host>:<port>` with no trailing slash. For a loopback bind it is the loopback
address; for a wildcard bind it is the default-route interface's IPv4 address, resolved
once at start-up. It is a field of `server.json`, distinct from the bind address, and it
goes stale when the machine changes networks (a restart refreshes it).

**Attach** — The `-f`/`--attach` mode. It holds an `attach` connection on the IPC socket
while it follows the daemon log on stderr. A held attach connection keeps every session
from releasing; Ctrl-C ends the follower and leaves the daemon and its links running.
"Attach" never means attaching to a page or a browser.

**Banner** — The fixed bar a generated page shows at the top. For a file change it offers
Reload and Dismiss and is deliberately not an automatic reload: the page stays where it is,
scroll position included, until the reader acts. On a directory page whose open target is
ignored by `.gitignore` while hiding is on, the same slot explains the notice and its
Settings action opens the tree's Settings dialog; a file-change prompt wins the slot when
both apply, and Dismiss keeps the notice down for the rest of the page.

**Bind address** — What the HTTP listener bound to, such as `127.0.0.1` or `0.0.0.0`. It
belongs to the daemon, not to an invocation: whoever starts the daemon decides it, and
later invocations inherit it. See also advertised origin.

**Canonical URL** — The one URL an entry is known by: `/<id>/` for a directory entry and
`/<id>/<name>` for a file entry, on the advertised origin, with the token appended.
Registration prints it and `openx url <id>` reprints it. A deeper URL produced by folding
a path into a directory entry is a registration-time artefact, not that entry's canonical
URL.

**Daemon** — The single background process that owns the listener, the token, the entry
registry, the watchers and each entry's release clock. It stays up across idle windows;
only `stop`, a restart/upgrade or SIGTERM ends it. One runtime directory has at most one
daemon. It is started detached by the first invocation and never blocks a terminal.

**Drift** — Committed vendored asset bytes that no longer match the build record in
`src/assets.generated.ts` (or the pinned upstream versions). `bun scripts/vendor-assets.ts
--check` reports drift by asset name; a CI run fails on it. Drift is about the repository,
not about a running daemon.

**Entry** — One registered absolute path plus the served root requests for it resolve
against, an id, a watcher and a canonical URL. An entry is the unit that `status` lists,
`url` addresses and `close` revokes. It is not a file: a directory entry covers a tree,
and a file entry covers one file inside a root it does not own. An idle entry becomes
**released**: its watcher and streams are gone, and opening its URL restores it (or
shows a release page if its path is gone).

**Edit baseline** — The `{mtimeMs,size}` pair `edit-load` returns for an editable file and `edit-save` requires. A save compares the baseline with the file on disk and refuses with a `save-conflict` (409) when it changed; the overwrite action reloads the latest baseline and retries, so the comparison is never bypassed. It is a per-file snapshot, not a document version.

**Editable file** — A regular file inside the served root whose bytes the server judges to be valid UTF-8, non-binary and at most 2 MiB. The byte check is authoritative and cached per path by `mtimeMs` + `size`; symlinked targets and symlinked parent components are never editable.

**Entry id** — Eight base-36 characters, drawn from 41 bits of randomness (redrawn on a
collision). It is the address of an entry in a URL. It is not a sequence number: a
predictable prefix would let anyone holding the cookie enumerate neighbouring entries.

**Entry path** — The absolute real path that was registered, as opposed to where it is
served. For a directory entry the two are the same directory; for a file entry the entry
path is the file and the served root is its parent. `status` prints it percent-encoded so
a tab, space or newline in a filename cannot break the line.

**Generated page** — A page openx builds itself: a rendered Markdown page, a directory
page, a code/text viewer page, a csv or tsv table page, an svg wrapper page or a
notebook page. Generated pages carry the event stream, the change
banner and the keepalive, which
is why only they can hold their entry's session from releasing. A PDF, an image, a video or a served `.html`
is not a generated page — it is bytes passed through unchanged, so a visible one cannot keep
its session from releasing.

**Directory page** — The generated page a directory entry serves: a tree of the directory
in `<aside>`, the file named by `?file=` rendered in the pane beside it; with no `?file=`
the page opens the directory's README (looked up in `.github/`, the directory itself, then
`docs/`) without changing the URL. The tree lists the page's own level plus the levels
leading to that file, and follows a chain of folders that each hold only one folder so it
reads as one `a/b/c` row; any other folder is fetched from `/__tree/<id>/<dir>` when it is
opened. Clicking a folder's name follows its link to that folder's own directory page
(which opens on its README); its icon or the rest of the row expands it in place. Directory
entries open the tree pinned beside the pane and file entries start with it collapsed;
only an explicit pin or close is remembered, in a cookie so the server paints the same
first frame the client hydrates. Version-control and OS metadata (such as `.git`, `.svn`,
`.hg`, `.DS_Store` and `Thumbs.db`) is always hidden. The footer Settings dialog has two
independent switches, seeded by the config values and saved to localStorage with a cookie
mirror so the server paints the same first frame: `gitignore` hides entries matched by
the root directory's `.gitignore` files in both the tree and folder listing, and
`hide_hidden` hides dotfiles and dotfolders. A selected filtered target stays visible with
the Banner explaining it, and both views show how many entries the filters hid. It replaced
the `ls -al` index (ADR 0004).

**Hook** — An optional command declared under `[hooks]` in `~/.openx/config.toml` and run
by the CLI when a local path is opened: `pre_open` synchronously after validation and
before registration, with the path in `$OPENX_PATH`, failing open on a non-zero exit, a
missing command or a timeout; `post_open` detached in the background after the URL is
printed and the browser handoff, with its streams discarded. A `match` glob filters by file
name (or full path when it contains `/`). Hooks never run for subcommands or URL
arguments, never change the exit code, and never write to stdout (ADR 0005).

**Idle window** — The period with no activity after which an entry is released, 600 s by
default, tracked per entry. Activity is an open event stream on that entry, a held attach
connection, or an authorised response still being written; read-only subcommands do not
reset it. A released entry keeps its id, path, root and URL: navigating to the URL
restores it, rebuilding its watcher and streams (a release page with a retry button appears
only if the path is gone). Closing a link is the
separate permanent action (`openx close`, or releasing it and using the sessions list's
close-all-released button). `--idle 0` disables release, and `status` shows the shortest
remaining budget (`-` when every active entry is held or there are none).

**Opening listing** — The table the directory page shows in its pane when no file is chosen and the directory has no README: the folder's own entries with name, type, size and modification time, folders first. It is not the retired `ls -al` index ADR 0004 removed; that was the whole page for every directory URL and carried permissions and ownership.

**Poll** — The fallback for a page that cannot hold a stream, either because four streams
are already open or because the daemon declined the fifth. The page receives `event:
poll`, closes its stream and asks `/__events/<id>?last=<n>` every 5 s instead. A poll is a
short request, not a held connection, so it never occupies one of the four stream slots.

**Read-only entry** — An entry carrying the persisted `readOnly` marker (registered with `--disable-write`), or any file entry, which is always read-only. Write requests against it answer 403 and its page renders no write controls or hooks. Only directory entries carry the persisted marker; a file entry's read-only state is derived from its kind and is never written to state. The marker is entry-level: `--disable-write` on a subpath that folds into an existing directory entry marks that container entry read-only as a whole.

**Registration** — The IPC `register` operation: one invocation hands the daemon a list of
paths, the daemon validates and arms them all before publishing any, and answers with one
URL per path. Registration is the only way an entry comes into existence.

**Reuse** (and **reused path**) — Registering a path inside an existing *directory* entry's
tree creates no new entry: the path folds into that entry and gets a deeper URL. The CLI
notes it as `reused: <path>` on stderr, and `status` lists it as a `+` line under the entry
that owns it. Reuse never applies to file entries, and a directory is never absorbed by a
file entry.

**Runtime directory** — The private directory holding `server.json`, the IPC socket, the
log and the start-up lock. It is chosen from `OPENX_RUNTIME_DIR`, `$XDG_RUNTIME_DIR/openx`,
`~/Library/Caches/openx` or `/tmp/openx-<uid>`, must be a real directory owned by the
current uid with mode 0700, and identifies the daemon: one directory, one daemon.

**Served root** — The directory a request path is resolved against, by `realpath` rather
than by string prefix. A directory entry's served root is the directory itself; a file
entry's served root is its parent directory, which is what makes sibling subresources in
a Markdown document resolve — and what makes those siblings readable by name, though not
listable.

**`server.json`** (the **server record**) — The daemon's published identity: pid, start
timestamp, bind address, advertised origin, port, token, application version and protocol
version, plus the lock-generation nonce. It is written atomically, mode 0600, and
cleared on a clean stop. The CLI reads it to compose URLs and to find the daemon; the
socket is the transport, not this file.

**Stream** — The server-sent-events connection at `/__events/<id>` that a visible generated
page holds. Frames are `sync`, `change`, `replay`, `closed` and `poll`, each carrying a
per-entry change counter. The daemon holds at most four at once.

**Token** — 128 bits of OS randomness minted at daemon start, stored in `server.json` and
appended to every printed URL. It authorises the whole origin, not one entry, and is
traded for a cookie on the first navigation. Stopping the daemon rotates it; `close` does
not.

**Trash** — The system trash a delete moves an entry into: `~/.Trash` on macOS, or `$XDG_DATA_HOME/Trash` (or `~/.local/share/Trash`) on Linux with a freedesktop `.trashinfo` sidecar. A colliding name gets a numeric suffix; across devices the move copies then removes; any failure is reported as `trash-failure` and never falls back to a permanent delete.

**Watcher state** — The `status` column saying how change detection is running for an
entry: `watching` (`fs.watch`), `polling` (a 2 s pass over the subtree where recursive
watching is unavailable), `off` (no change events; the page relies on manual refresh) or
`released` (the idle window dropped the watcher; opening the link restores the session, or
shows a release page with a retry button if the path is gone). It is separate from the `missing` flag, which says the path has
disappeared while the entry stays active.

**Write mode** — The daemon-wide mode enabled by `write = true` in `~/.openx/config.toml`,
off by default. Only when it is on may directory entries without a read-only marker use
the write endpoints and render write controls; file entries and read-only entries stay
unwritable either way. Atomic-save temporary files named `.openx-tmp-*` are ignored by
watchers and own-change suppression.