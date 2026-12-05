# ADR 0002: Registry addressing instead of one served root

Status: accepted · 2026-12-05

## Context

A shared daemon has no natural root. The implementation this project extracts,
`yazi-serve`, serves exactly one directory per process and addresses everything relative to
it, which is coherent only because the process belongs to one invocation.

Once several files share one listener and one token, a single root has two failure modes.
Pointing it at `$HOME` (or `/`) makes every file under that root reachable through the
token, whether or not the user asked for it. Re-rooting it on each invocation makes the
daemon's meaning change under URLs that are already open: a link printed a minute ago
would address a different file, or nothing.

The obvious variant — one root plus a query parameter, `/?f=<relative-path>` — was
considered and rejected for the same reasons. Its root still has to be chosen once
(`$HOME` exposes the home tree; anything narrower cannot serve a file outside it), and a
`<rel>` under a root says nothing about which invocation asked for it, so revocation is
path surgery on a global namespace rather than removing one thing.

## Decision

Every invocation registers absolute real paths, and the daemon keeps a registry of entries.
An entry is a registered path plus the root it is served through, an id, a watcher and a
canonical URL.

- A **directory entry** is rooted at the directory itself and serves at `/d/<id>/<rel>`;
  its canonical URL is `/d/<id>/`.
- A **file entry** is rooted at its parent directory and serves at `/f/<id>/<name>`; its
  canonical URL is `/f/<id>/<name>`. Parent rooting is what makes a Markdown document's
  sibling images and relative links resolve as they do in an editor preview.
- An id is eight base-36 characters drawn from 41 bits of randomness, redrawn on a
  collision. It is not a sequence: a predictable prefix would let anyone holding the
  cookie enumerate neighbouring entries.
- Resolution is by `realpath`, never by string prefix: the joined path must equal the served
  root or start with root-plus-separator, so a symlink pointing out is a 404.
- Registration applies six ordered rules, first match wins: an already-registered entry
  path returns that entry; a path inside a *directory* entry's tree creates no entry and
  returns that entry's id with a deeper URL (a reused path); a second file beside a file
  entry gets its own entry; a directory inside a file entry's tree gets its own entry; a
  file under a file entry's root, and anything else, gets its own entry; a directory
  registered outside every directory entry's tree gets its own entry alongside any entries
  it contains, and absorbs none of them.
- `close` removes one id: the entry, its watcher and its streams. Closing a directory entry
  revokes every reused path under it. A path another entry also covers stays reachable, and
  `close` says so.

## Consequences

- URLs are stable for the daemon's lifetime, and revocation is a registry operation rather
  than a restart.
- A file entry makes every sibling under its parent readable by name at any depth, though
  nothing is listable: a request that resolves to a directory under a file entry is 404,
  never an index. Registering `~/.ssh/id_rsa` therefore exposes `~/.ssh` to a token holder,
  which `--help` states and the risk list records.
- An HTML file built for an absolute mount path (`/app/x.css`) no longer resolves its own
  assets: the registry has no origin-wide root to strip a prefix against, and looking up a
  root by basename is ambiguous as soon as two entries share one.
- The same file can be reachable under two ids, which is intended: `close` affects only the
  id it names, and the token is not rotated.
- Credentials stay origin-wide rather than per entry. A Markdown page loads sibling images,
  an index loads its children and a served HTML file loads its bundle — each is a separate
  request, and only a cookie scoped to the origin authorises them without rewriting every
  URL. The cost is that a token holder can reach every entry, and `close` cannot evict
  someone who already holds the cookie.
- `openx url <id>` reprints the canonical URL only. A deeper URL minted by a reused
  registration exists in the output of the invocation that minted it.

## Alternatives considered

- **One served root plus `?f=<rel>`.** Rejected: the root is either `$HOME`, which exposes
  the home tree, or something narrower, which cannot serve a file outside it; and re-rooting
  per invocation invalidates open links. It also makes every URL depend on a global
  namespace, so revoking one file means editing a path rather than dropping an entry.
- **Path-addressed URLs** (`/serve?path=/abs/file`). Exposes the filesystem layout in the
  URL, and makes revocation and containment string problems instead of registry ones.
- **Sequential entry ids.** Short and typeable, but enumerable by anyone who holds one id
  and the cookie.
- **A token or cookie per entry.** Would let a shared link grant exactly one file, but
  breaks the property the design rests on — subresources would each need their own
  credential or a signature in every URL.
- **An alias route restoring absolute-mount-path HTML.** Would need a lookup by root
  basename, which is ambiguous as soon as two entries share one, and would reintroduce the
  origin-wide root this decision removes.