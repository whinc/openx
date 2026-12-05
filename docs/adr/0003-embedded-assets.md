# ADR 0003: Embed the highlighter and the diagram renderer

Status: accepted · 2026-12-05

## Context

A generated page needs two pieces of JavaScript beyond its own script: a syntax highlighter
for fenced code and a renderer for mermaid fences. The implementation this project extracts
loads both from jsDelivr, pinned by version. That works while the machine is online, and it
puts a third party in the render path: a document opened on a plane, on an isolated host or
behind a proxy loses its diagrams and its colours, and every page load tells the CDN what
the reader is viewing.

The goal for generated pages is the opposite: no external script and no external
stylesheet, so the page is complete when the daemon is the only thing serving it. Rendering
mermaid on the server was already rejected for other reasons — it needs a DOM in the request
path and loses the per-diagram id prefixes, font measurement against the page's own stacks,
and the in-page "Mermaid render failed (line N)" notice that tells a reader which diagram
broke.

Two assets cover the need: Prism (MIT) with its full language set, and the mermaid renderer
`pele` (MIT). Neither is small, and neither changes often.

## Decision

Vendor both bundles into the repository and serve them from the daemon.

- `assets/prism.js` is prismjs 1.30.0 core plus all 297 language components, concatenated in
  dependency order: 574,826 bytes. `assets/pele.js` is pele 1.13.0's prebuilt browser bundle,
  byte-identical to upstream: 733,670 bytes. Both upstream licences ship beside the bytes.
- `scripts/vendor-assets.ts` fetches the pinned tarballs, composes the Prism bundle, and
  writes `src/assets.generated.ts` — the pinned versions, a 16-hex build segment and each
  asset's size and SHA-256. `--check` re-verifies the committed tree without network access,
  and CI runs it, so drift between the record and the bytes fails the build by name.
- The daemon imports the files with Bun's file-import mechanism. One code path covers both
  channels: the compiled binary embeds the bytes at build time, the npm package reads them
  from disk, and a package published without them fails at module load on every command —
  `--version` included — rather than serving an unstyled page.
- Assets are served at `/__assets/<build>/<name>` behind the token, with
  `Cache-Control: public, max-age=31536000, immutable`. The build segment changes when the
  bytes do, so a browser caches them once and a new build is a new URL. The page's CSP
  therefore names `'self'` instead of a CDN host.

## Consequences

- A generated page renders completely offline: the only outbound request it may make is an
  image the document itself references, such as a diagram icon.
- The language set is complete rather than Prism's core default. With no CDN there is no
  autoloader to fetch a grammar on demand, so all of them are pre-bundled and a less common
  language still highlights. That is where most of the Prism bundle's bytes go.
- The npm package carries about 1.3 MB of assets (1,308,496 bytes), and the compiled binary
  is about 90 MB (90,563,586 bytes at 0.1.0; the design budgeted 85 MB). The binary channel
  is a convenience, not the primary install, so the download was accepted rather than
  traded for a fetch-on-demand design.
- Upgrading either library means re-vendoring, rebuilding both channels and publishing a new
  build segment — which also invalidates every cached copy, as intended.
- A served `.html` file is exempt by design: it runs whatever its author wrote, including
  its own external scripts.

## Alternatives considered

- **CDN at page load (the extracted implementation).** Rejected: contradicts the offline
  goal, adds a third party to every page view, and needs a CSP exception for a remote host.
- **Fetch once and cache locally.** Requires integrity checking and cache invalidation for
  two assets, and still leaves the first view of a page broken without network access.
- **Server-side mermaid rendering.** Rejected: moves a large renderer into the synchronous
  request path, requires a DOM implementation in the daemon, and loses the per-diagram
  prefixes, the page's font stacks and the in-page failure notice.
- **Prism core languages with a runtime autoloader.** Rejected with the CDN: the autoloader
  is a network fetch, so a less common language would silently lose its highlighting when
  offline.
