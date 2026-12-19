# openx

[简体中文](./README.md) | English

Open any file in your browser: `openx report.md` prints a link, and Markdown arrives as a
rendered page while a directory, an image, a PDF or a single-file HTML report each opens the way
it was built. No static server per file.

```console
$ openx report.md chart.png dashboard.html
http://127.0.0.1:8087/3x7kq9ab/report.md?token=…
http://127.0.0.1:8087/k2m9x1cd/chart.png?token=…
http://127.0.0.1:8087/7p4wq8ze/dashboard.html?token=…
```

Add `--lan` and the printed address is the LAN one, so a phone or tablet on the same network opens
it directly. The common case is browsing AI output: the reports, charts, screenshots, PDFs and
single-file HTML it leaves in temp directories are worth a glance, not a reader install.

## What it opens

| Kind | Formats | What you get | Example | Looks like |
| --- | --- | --- | --- | --- |
| Markdown | `.md` | A rendered page: headings, tables, code highlighted on the server, mermaid diagrams | [gfm.md](examples/gfm.md) | [![A rendered Markdown page](examples/screenshots/md.png)](examples/screenshots/md.png) |
|  | `.markdown` |  | [sample.markdown](examples/sample.markdown) | [![A rendered .markdown page](examples/screenshots/markdown-ext.png)](examples/screenshots/markdown-ext.png) |
| Directory | any directory | a tree on the left, the chosen file on the right; opens the directory's README by default: a folder's name opens that folder's own page (and its README), its icon or the rest of the row expands it in place, files swap the pane, a breadcrumb walks back up | [tree/](examples/tree/) | [![A directory page](examples/screenshots/directory.png)](examples/screenshots/directory.png) |
| Web page | `.html` | Served as HTML, its own styles and scripts run, so single-file reports and charts work | [report.html](examples/report.html) | [![A single-file HTML report](examples/screenshots/html.png)](examples/screenshots/html.png) |
| Image | `.png` | Shown in place by the browser's own image view | [chart.png](examples/chart.png) | [![An image (PNG)](examples/screenshots/png.png)](examples/screenshots/png.png) |
|  | `.jpg` |  | [sample.jpg](examples/sample.jpg) | [![An image (JPEG)](examples/screenshots/jpg.png)](examples/screenshots/jpg.png) |
|  | `.gif` |  | [sample.gif](examples/sample.gif) | [![An image (GIF)](examples/screenshots/gif.png)](examples/screenshots/gif.png) |
|  | `.webp` |  | [sample.webp](examples/sample.webp) | [![An image (WebP)](examples/screenshots/webp.png)](examples/screenshots/webp.png) |
|  | `.avif` |  | [sample.avif](examples/sample.avif) | [![An image (AVIF)](examples/screenshots/avif.png)](examples/screenshots/avif.png) |
| Vector image | `.svg` | A wrapper page that shows the file as an image, so any script it carries does not run | [icon.svg](examples/icon.svg) | [![An SVG wrapper page](examples/screenshots/svg.png)](examples/screenshots/svg.png) |
| PDF | `.pdf` | The browser's built-in viewer, with paging and zoom | [report.pdf](examples/report.pdf) | [![A PDF page](examples/screenshots/pdf.png)](examples/screenshots/pdf.png) |
| Audio, video | `.mp4` | Played in place, seekable | [clip.mp4](examples/clip.mp4) | [![A video player (MP4)](examples/screenshots/mp4.png)](examples/screenshots/mp4.png) |
|  | `.webm` |  | [sample.webm](examples/sample.webm) | [![A video player (WebM)](examples/screenshots/webm.png)](examples/screenshots/webm.png) |
|  | `.mov` |  | [sample.mov](examples/sample.mov) | [![A video player (MOV)](examples/screenshots/mov.png)](examples/screenshots/mov.png) |
|  | `.mp3` |  | [tone.mp3](examples/tone.mp3) | [![An audio player (MP3)](examples/screenshots/mp3.png)](examples/screenshots/mp3.png) |
|  | `.wav` |  | [tone.wav](examples/tone.wav) | [![An audio player (WAV)](examples/screenshots/wav.png)](examples/screenshots/wav.png) |
|  | `.m4a` |  | [sample.m4a](examples/sample.m4a) | [![An audio player (M4A)](examples/screenshots/m4a.png)](examples/screenshots/m4a.png) |
| Table | `.csv` | The first row becomes a sticky header; quotes and in-cell newlines kept intact; large tables stream in full | [data.csv](examples/data.csv) | [![A CSV table](examples/screenshots/csv.png)](examples/screenshots/csv.png) |
|  | `.tsv` |  | [sample.tsv](examples/sample.tsv) | [![A TSV table](examples/screenshots/tsv.png)](examples/screenshots/tsv.png) |
| Notebook | `.ipynb` | Cells in the order they were written: Markdown, code and stored outputs — images inline, errors in red, long output folded | [analysis.ipynb](examples/analysis.ipynb) | [![A notebook page](examples/screenshots/ipynb.png)](examples/screenshots/ipynb.png) |
| Code and text | `.ts` | Line numbers and syntax highlighting; diffs get add/remove colours; an unknown extension is plain text, never a download | [app.ts](examples/app.ts) | [![A code page (TypeScript)](examples/screenshots/ts.png)](examples/screenshots/ts.png) |
|  | `.py` |  | [sample.py](examples/sample.py) | [![A code page (Python)](examples/screenshots/py.png)](examples/screenshots/py.png) |
|  | `.json` |  | [sample.json](examples/sample.json) | [![A code page (JSON)](examples/screenshots/json.png)](examples/screenshots/json.png) |
|  | `.yaml` |  | [sample.yaml](examples/sample.yaml) | [![A code page (YAML)](examples/screenshots/yaml.png)](examples/screenshots/yaml.png) |
|  | `.toml` |  | [sample.toml](examples/sample.toml) | [![A code page (TOML)](examples/screenshots/toml.png)](examples/screenshots/toml.png) |
|  | `.sql` |  | [sample.sql](examples/sample.sql) | [![A code page (SQL)](examples/screenshots/sql.png)](examples/screenshots/sql.png) |
|  | `.sh` |  | [sample.sh](examples/sample.sh) | [![A code page (Shell)](examples/screenshots/sh.png)](examples/screenshots/sh.png) |
|  | `LICENSE` |  | [LICENSE](examples/LICENSE) | [![A plain text page (no extension)](examples/screenshots/license.png)](examples/screenshots/license.png) |
| Everything else | `.zip` | A download page with the file icon, size and a download button that fetches the original | [archive.zip](examples/archive.zip) | [![A download page (ZIP)](examples/screenshots/zip.png)](examples/screenshots/zip.png) |
|  | binary |  | [sample.bin](examples/sample.bin) | [![A download page (binary)](examples/screenshots/bin.png)](examples/screenshots/bin.png) |
|  | Office document |  | [sample.docx](examples/sample.docx) | [![A download page (Office document)](examples/screenshots/docx.png)](examples/screenshots/docx.png) |

The example links and screenshots come from `examples/`: `openx examples/` opens the directory, clicking any example shows how it renders, and the screenshots double as a visual reference after a change; click an image to open it on its own. The complete Markdown syntax fixture is [`examples/gfm.md`](examples/gfm.md) (its frontmatter names the GFM specification); each extension syntax family gets its own `.md` file and a row in this table.

## Install

With Bun 1.4 or newer, install straight from this repository: Bun fetches the source and links one
shim, nothing to download or build.

```sh
bun install -g github:whinc/openx
```

Without Bun, the install script checks `SHA256SUMS` and writes `~/.local/bin/openx`:

```sh
curl -fsSL https://github.com/whinc/openx/releases/latest/download/install.sh | sh
```

Or download `openx-<os>-<arch>` from Releases (darwin and linux, arm64 and x64) and `chmod +x` it.
The binary is about 65 MB, compiled ahead of time with unused runtime features trimmed; on macOS,
clear the quarantine attribute once with `xattr -d com.apple.quarantine <file>`.

To upgrade, run `openx upgrade` or `bun update -g @whinc/openx`. `github:whinc/openx#v0.9.0` pins a
release. npm is not published yet.

## Use

```sh
openx report.md            # render it, open the browser, print the URL
openx docs/ chart.png      # one URL per path, in argument order; only the first opens
openx --lan report.md      # print the LAN address a phone can open
openx --no-open report.md  # print the URL only
openx --idle 0 report.md   # keep sessions from releasing for a long read
openx --disable-write docs/ # register the path read-only even when write mode is on
openx examples/            # the repository's samples, one file per supported type
```

stdout carries nothing but URLs, one per line, so it feeds a script directly; warnings go to stderr.

| Command | What it does |
| --- | --- |
| `openx ls` | List the registered entries and their ids |
| `openx url <id>` | Print that entry's token URL again |
| `openx close <id>` | Revoke one entry, the rest keep serving |
| `openx close --all` | Revoke every entry, the daemon keeps running |
| `openx stop` | Stop the daemon and revoke every link |
| `openx restart` | Restart the daemon, links unchanged |
| `openx upgrade` | Install the latest release, then restart |

`openx --help` lists every flag.

## Configuration

The optional TOML config file lives at `~/.openx/config.toml`; when it is absent every setting uses its default. Run `openx restart` after editing it.

```toml
idle = 600
theme = "auto"
language = "en"
write = false
```

| Key | Description | Default |
| --- | --- | --- |
| `idle` | Seconds without activity before a session releases its watchers and streams; the link stays on a release page with a restore button; `0` never releases | `600` |
| `theme` | Default page theme: `light`, `dark`, or `auto` to follow the system | `auto` |
| `language` | Page interface language: `en` English or `zh-CN` Simplified Chinese | `en` |
| `write` | Allow file-tree writes on directory pages (rename, move, delete, create, duplicate, edit); off by default — read the write risks below before enabling | `false` |

`--idle` and `OPENX_IDLE` take precedence over the config file; an invalid value is reported on stderr and falls back to the default. The daemon reads the config file at start-up, so run `openx restart` after editing it.

## Worth knowing

One background daemon serves every path on the fixed port 8087, and a session releases its
watchers and event streams after 10 idle minutes by default while its link stays on a release
page with a restore button; adjust `idle` in `~/.openx/config.toml` or pass `--idle 0` to
never release. The sessions switcher (top right of a page) lists every session with a release
or restore action per row and a top button that permanently closes all released sessions;
`openx close` still revokes directly.
A link carries a token, so it can go to someone on the same network, not somewhere public.
`openx ~/notes/x.md` is served through `~/notes`, so do not open a directory that holds keys.

Write mode is off by default: a directory entry becomes writable only after `write = true` is in the config and the daemon has been restarted. Mark one entry read-only with `openx --disable-write <path>`; the marker survives restart, plain `openx <path>` keeps it, and restoring writes means `openx close <id>` then registering again. The marker is entry-level: using the flag on a subpath inside an existing directory entry folds into that container and marks the whole container entry read-only. File entries are always read-only. A writable directory page offers New file / New folder above the tree and in a row's menu: new entries are named `untitled` / `untitled folder`, incrementing with `-1`, `-2` on a collision, and enter inline rename selected after creation; a newly created file is immediately editable, and once inline rename ends (committed, cancelled or refused by a conflict) the file opens in edit mode so creation flows into editing while rename stays available (a new folder only renames). A row's menu also offers Duplicate for files and folders: a file copy is named `name copy.ext` (splitting the last extension segment; `name copy` without one), a folder is copied recursively as `name copy`, and collisions increment to `name copy 2.ext` / `name copy 2` without overwriting anything; copies keep contents and permissions, symlinks are copied as links rather than followed, the new copy is selected in the tree, a copy of an editable file is registered editable immediately (its row menu offers Edit right away), and only the acting tab suppresses the change banner while other tabs keep the SSE notice. Inline rename also starts from F2, the visible row menu button or the right-click menu's Rename (shortcuts stay out of the way while an input is focused); a single-file name conflict is refused by default with an explicit replace confirmation, and a folder conflict aborts with the conflicting item named. Files and folders can also be dragged onto a target folder in the tree, or moved through the row menu's Move to… dialog: typing a relative path completes existing folders on disk live, accepting only existing real folders while refusing symlink targets, paths outside the root and moving a folder into its own subtree. A busy status shows the move in progress and failures report an error and restore the tree. Move conflicts match rename: refused by default, with an explicit replace confirmation for a single file while folder conflicts abort; cross-folder moves keep contents and permissions, and the moved entry and its subtree refresh and stay selected in the tree; in-root rename or move falls back to copy-then-remove on `EXDEV`, cleaning up the partial destination on a failed copy and reporting a failed source removal. Renaming or moving the open file or its parent updates `?file=` and refreshes the pane's rendered content for the new path by fetching that page and replacing the pane section (via `history.replaceState`, never a full page reload), keeps tree order, filter and expansion sensible, and suppresses only the acting tab's change banner while other tabs keep the SSE notice. Atomic-save temporary names (`.openx-tmp-*`) are ignored by watchers and own-change suppression so a save never leaks a banner. Writes stay inside the served root: clients send relative paths only and the server realpaths the parent, source and destination, refusing `..`, absolute paths and symlink components (a symlink entry itself may be renamed); creation is exclusive and reports a conflict when the name is taken. Server errors carry structured kinds mapped to HTTP status codes: a stale edit baseline is 409 `save-conflict`, a save whose target became a directory or non-regular file is 415 `not-editable`, and a failed trash move is `trash-failure` keeping the underlying status code. Edits replace through a same-directory temp file and rename. Delete is in the row menu and on Delete/Backspace for a focused row (ignored while a field is typing): a file or empty folder asks once, a non-empty folder asks twice and names how many files and folders it will affect; the entry moves to the system trash (macOS `~/.Trash`, Linux `$XDG_DATA_HOME/Trash` with freedesktop `.trashinfo`), colliding names get a numeric suffix in the trash, cross-device moves fall back to copy-then-remove, and any failure reports an error instead of falling back to a permanent delete. The row leaves the tree; deleting the open file or its parent shows the pane's File deleted empty state, removes `?file=`, and suppresses only the acting tab's change banner while other tabs keep the SSE notice.  The server decides editability from the bytes: valid UTF-8, non-binary and at most 2 MiB (the result is cached per path by `mtimeMs` + `size` and rechecked when either changes, so listings and renders do not re-read every file while the byte check remains authoritative). A writable directory page offers Edit in the file pane's tool row and in a file row's menu; read-only mode, read-only entries, file entries and ineligible files show no Edit entry (the pane explains why a file is ineligible). Editing uses a native monospace textarea with Save/Cancel and Cmd/Ctrl+S, never autosaves, and asks before discarding unsaved changes on in-page navigation, closing or reloading. Saves carry the loaded mtime+size baseline and replace the file atomically through a same-directory temp file plus rename while preserving its permissions, never writing the original inode in place (hard links keep their old content outside the root). An externally changed file makes a save answer 409 without writing, and the editor offers Reload (discard local edits and reload) or Overwrite (confirm, load the latest baseline with `edit-load`, then retry the save so the server never bypasses the check); a successful save returns the new baseline. While editing, an external change to that file shows a dedicated "changed on disk" notice instead of the ordinary refresh banner; the acting tab's own save raises no banner, while other tabs keep the existing SSE notice. Deletes move to the system trash. Read-only pages, read-only entries and file entries render no write controls or write script hooks, and write requests answer 403. A writable daemon bound to a non-loopback address prints a start-up warning on stderr: anyone on the network can modify files over plaintext HTTP, and a same-origin served HTML page shares the origin token and can call the write endpoints — the reason write mode must be opted into.

To host a real site, or to get HTTPS or cache headers, use `caddy` or `nginx`. openx only turns
one local file into a link you can open.

Design notes live in [docs/adr](docs/adr) and the vocabulary in [GLOSSARY.md](GLOSSARY.md).

## License

MIT, see [LICENSE](LICENSE).