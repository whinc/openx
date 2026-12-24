# ADR 0004: The directory page is a tree beside the file

Status: accepted · 2026-12-13 (updated 2026-12-18: a directory with no `?file=` opens its README by default; an explicit `?file=` still wins)

## Context

A directory entry used to render as one page per directory: an `ls -al` listing with mode,
link count, owner, size and mtime, and every row an absolute link. Reading a file two levels
down meant clicking through each level, a full reload each time, and no view of the directory
as a whole.

The owner asked for a file browser instead: a tree of the directory on the left, the chosen
file on the right, built on `@pierre/trees`. That library is a client component with its own
renderer (preact, 11.0.0-beta) and a React 19 peer, 1.87 MB unpacked, and it is the first
runtime UI dependency in a project whose assets so far were two vendored bundles. Two standing
rules were in play: prefer server rendering, admit client JavaScript only where the page has to
be interactive; and keep dependencies few, small and single-purpose. A tree is interactive by
nature, so the first rule admits it, and the owner accepted the cost of the second for this
feature.

## Decision

The directory page becomes a React 19 component rendered to HTML on the server, with a client
bundle that hydrates only the tree.

- `src/ui/directory.tsx` renders the split layout with `renderToStaticMarkup`: a breadcrumb
  and the tree in `<aside>`, the chosen file in `<section class="pane">`. The tree's own
  markup comes from `preloadFileTree()` and is inserted as declarative shadow DOM, so the
  first paint has the rows before any script runs.
- The chosen file is the page's query, not a fragment: `?file=<tree path>`. Clicking a file
  navigates to the same URL with the parameter set, so a link to a file beside its tree is
  bookmarkable and the server rendering stays the only renderer. Clicking a folder's name
  opens that folder's own directory page (its README by default); its icon or the rest of
  the row expands it in place.
- One page lists one level plus the levels leading to the chosen file; every other directory
  is marked unloaded and expands through `GET /__tree/<id>/<dir>`, which answers with that
  directory's direct children. A tree of a large repository never walks the whole repository.
- The pane reuses the renderers the standalone pages already use (`markdownView`,
  `codeView`, `csvView`, `svgView`, `notebookView`); an image, a video or a pdf is
  referenced by URL, and a pdf or a served html is framed from the same origin.
- `src/client/directory.ts` is the only client code: it hydrates the model into the
  preloaded markup, loads a folder's children on expand, and turns a file selection into the
  page's URL. It builds to `assets/directory.js` (about 280 KB minified; the exact
  bytes are in `src/assets.generated.ts`), produced by
  `scripts/vendor-assets.ts` from the working tree and checked by rebuilding it.
- The tree read policy (`treePath`, now in `src/path-containment.ts`) resolves a decoded
  tree path under the page's directory without decoding it again: segments `.` and `..` are
  refused, then the result is realpath'd and required to stay inside that directory. The
  `?file=` query it once validated was retired when directory pages unified on `/<id>/<path>`.

## Consequences

- The first paint is still server HTML: the split layout, the tree rows and the file's
  rendered content are in the response, and a reader with JavaScript off still sees them.
- The directory page now ships a 280 KB script (82 KB gzipped) and its markup carries the
  tree's icon sprite, about 90 KB of inline SVG, on every directory page. The
  `pierre-trees-minimal` resolution condition would omit the artwork; it is left for a pass
  that needs the bytes back.
- `@pierre/trees`, `react` and `react-dom` are runtime dependencies now, so the npm package
  and the compiled binary both carry them. `react-dom/server` is only ever used on the server.
- The listing's metadata (mode, link count, owner, size, mtime) is gone; the file's own page
  and the filesystem still have it. The parity ledger retires the two mode assertions.
- Live reload keeps working: the page carries the change stream with the directory as its
  scope, so a change anywhere under it raises the banner.

## Alternatives considered

- **Keep the `ls -al` listing and add a tree beside it.** Two views of one directory, each
  with its own idea of what a row is; the listing's columns have no counterpart in the tree.
- **Server-render the tree on every click.** A tree that only moves when the page reloads
  cannot open a folder without a round trip per folder, and the whole directory would have to
  be listed up front.
- **Write the tree by hand with native elements.** A virtualized, keyboard-navigable tree with
  drag targets and an accessible row model is the part the owner chose to buy rather than
  write; a hand-rolled version would be the largest module in the project.
- **List every level up front (no lazy endpoint).** Correct for small directories and fatal
  for a repository root, where it turns one page request into tens of thousands of rows.
