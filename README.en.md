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
it directly. The common use is browsing AI output: reports, charts, screenshots, PDFs and
single-file HTML left in temp directories are worth a glance, not a reader install.

## What it opens

| Kind | Formats | What you get | Example | Looks like |
| --- | --- | --- | --- | --- |
| Markdown | `.md` | A rendered page: headings, tables, code highlighted on the server, mermaid diagrams | [gfm.md](examples/gfm.md) | [![A rendered Markdown page](examples/screenshots/md.png)](examples/screenshots/md.png) |
|  | `.markdown` |  | [sample.markdown](examples/sample.markdown) | [![A rendered .markdown page](examples/screenshots/markdown-ext.png)](examples/screenshots/markdown-ext.png) |
| Directory | any directory | a tree on the left, the chosen file on the right; opens the directory's README by default: a folder's name opens that folder's own page (and its README), its icon or the rest of the row expands it in place, files swap the pane, clicking the tree header title returns to the root folder, a breadcrumb walks back up | [tree/](examples/tree/) | [![A directory page](examples/screenshots/directory.png)](examples/screenshots/directory.png) |
| Web page | `.html` | Served as HTML, its own styles and scripts run, so single-file reports and charts work; relative links inside the page also navigate, and a Markdown target renders in place without the shell | [report.html](examples/report.html) | [![A single-file HTML report](examples/screenshots/html.png)](examples/screenshots/html.png) |
| Image | `.png` | Fitted to a fixed viewer; click to open full-screen, zoom and drag; arrow keys or the on-page buttons switch between images in the same folder (SVG included) | [chart.png](examples/chart.png) | [![An image (PNG)](examples/screenshots/png.png)](examples/screenshots/png.png) |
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

Examples and screenshots live in `examples/`: run `openx examples/`, open them one by one, and click an image to view it on its own. The Markdown syntax fixture is [`examples/gfm.md`](examples/gfm.md).

## Install

With Homebrew on macOS or Linux:

```sh
brew install whinc/tap/openx
```

With Bun 1.4 or newer, install from this repository: Bun fetches the source and links one shim,
with nothing to download or build.

```sh
bun install -g github:whinc/openx
```

Without Bun, the install script checks `SHA256SUMS` and writes `~/.local/bin/openx`:

```sh
curl -fsSL https://github.com/whinc/openx/releases/latest/download/install.sh | sh
```

Or download `openx-<os>-<arch>` from Releases (darwin and linux, arm64 and x64) and `chmod +x` it.
The binary is about 65 MB, compiled ahead of time with unused runtime trimmed; on macOS, clear a
quarantine attribute with `xattr -d com.apple.quarantine <file>`.

To upgrade a Homebrew install, run `brew upgrade openx`; for the other channels, run `openx upgrade` or
`bun update -g @whinc/openx`. `github:whinc/openx#v0.16.0` pins a release. npm is not published yet.

## Use

```sh
openx report.md            # render it, open the browser, print the URL
openx docs/ chart.png      # one URL per path, in argument order; each one opens
openx --lan report.md      # print the LAN address a phone can open
openx --no-open report.md  # print the URL only
openx --idle 0 report.md   # keep sessions from releasing for a long read
openx --disable-write docs/ # register the path read-only even when write mode is on
openx examples/            # the repository's samples, one file per supported type
```

stdout carries only URLs, one per line, so it feeds a script directly; warnings go to stderr. If the browser opener is missing or fails, one stderr line says why while the URL is still printed and the exit code stays 0. Add `?shell=0` to a page URL to drop openx's shell (top bar, tree, sessions) and keep only the content; Markdown reached from an HTML preview iframe renders this way automatically.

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

The optional TOML config file lives at `~/.openx/config.toml`; when it is absent every setting uses its default. Run `openx restart` after editing it (`[hooks]` is read by the CLI on each open, so edits apply immediately).

```toml
idle = 600
theme = "auto"
language = "en"
write = false
gitignore = false
hide_hidden = false
```

| Key | Description | Default |
| --- | --- | --- |
| `idle` | Seconds without activity before a session releases its watchers and event streams; the link stays and restores the session automatically when opened (a release page appears if the path is gone); `0` never releases | `600` |
| `theme` | Default page theme: `light`, `dark`, or `auto` (follow the system) | `auto` |
| `language` | Page interface language: `en` or `zh-CN` | `en` |
| `write` | Allow modifying files on directory pages; off by default, read the write risks below before enabling | `false` |
| `gitignore` | Hide files matched by `.gitignore` rules in the tree and listing; when hiding is off, ignored entries stay listed but render muted to stand apart from ordinary entries. Version-control and OS metadata (`.git`, `.DS_Store`, and similar) are always hidden. The switch in the tree Settings dialog saves to the browser and takes precedence | `false` |
| `hide_hidden` | Hide dotfiles and dotfolders; independent of `gitignore`, toggled separately in the tree Settings dialog | `false` |

`--idle` and `OPENX_IDLE` take precedence over the config file; an invalid value is reported on stderr and falls back to the default. The daemon reads the config at start-up, so run `openx restart` after editing it.

### Open hooks

Declare `pre_open` / `post_open` commands under `[hooks]` to run them whenever `openx <path>` opens a local path. Subcommands and URL arguments never trigger hooks, and with no `[hooks]` table behaviour is unchanged. Commands run through `/bin/sh -c` with the target path in `$OPENX_PATH`.

```toml
[hooks]
# Synchronous before opening: adjust the file before the browser sees it
pre_open = ["bun ~/scripts/render.ts \"$OPENX_PATH\""]

[[hooks.pre_open]]
command = "prettier --write \"$OPENX_PATH\""
match = "*.md"
timeout = 5

[[hooks.post_open]]
command = "echo opened \"$OPENX_PATH\" >> /tmp/openx.log"
```

| Key | Description | Default |
| --- | --- | --- |
| `command` | Command run through `/bin/sh -c`; the target path is in `$OPENX_PATH` | required |
| `match` | Optional glob: without `/` it matches the file name (e.g. `*.md`), with `/` it matches the full path (e.g. `**/docs/*.md`); a non-match skips the hook | every path |
| `timeout` | Seconds a `pre_open` command may run before it is killed and the open continues | `10` |

Each hook is either a bare command string or a table with `command`, `match` and `timeout` (`[[hooks.pre_open]]` or inline); `timeout` applies to `pre_open` only and is ignored with a warning on `post_open`. Hooks run in declaration order, and with several paths each path matches in argument order. `pre_open` runs synchronously after path validation and before registration, URL printing and the browser handoff; a failure (non-zero exit, timeout, missing command) is only reported on stderr and never stops the open. `post_open` runs detached after the URL is printed and the browser handoff, never blocks the CLI's return, and its output is discarded. `pre_open` output goes to stderr; CLI stdout always carries only URLs. An invalid entry is reported on stderr and skipped or falls back to its default.

## Worth knowing

- One background daemon serves every path on port 8087. After 10 idle minutes (`idle`), a session
  releases its watchers and event streams while the link stays and restores the session automatically
  when opened; `--idle 0` never releases. The sessions switcher at the top right releases a session
  or closes all released sessions; `openx close` revokes directly.
- A link carries a token, so it can go to someone on the same network, never somewhere public.
  `openx ~/notes/x.md` is served through `~/notes`; do not open a directory that holds keys.
- Write mode is off by default: a directory entry becomes writable only after `write = true` and
  `openx restart`. `openx --disable-write <path>` keeps one entry read-only across restarts and
  plain `openx <path>`; to restore writes, run `openx close <id>` and register again. File entries
  are always read-only.
- A writable directory page supports creating, renaming, moving, duplicating, deleting and editing
  files, confined to the registered directory. Deletes move entries to the system trash (macOS
  `~/.Trash`, Linux `$XDG_DATA_HOME/Trash`). Only valid UTF-8, non-binary files up to 2 MiB are
  editable; saves replace the file atomically, and an external change on disk reports a conflict
  instead of being overwritten.
- A writable daemon bound to a non-loopback address warns at start-up: anyone on the network can
  modify files, and a same-origin HTML page shares the token and can call the write endpoints.

To host a site, or to get HTTPS or cache headers, use `caddy` or `nginx`. openx only turns one
local file into a link you can open.

Design notes live in [docs/adr](docs/adr) and the vocabulary in [GLOSSARY.md](GLOSSARY.md). See [CONTRIBUTING.md](CONTRIBUTING.md) for the development and release flow.

## License

MIT, see [LICENSE](LICENSE).