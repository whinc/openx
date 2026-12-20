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
| Web page | `.html` | Served as HTML, its own styles and scripts run, so single-file reports and charts work; relative links inside the page also navigate, and a Markdown target renders in place without the shell | [report.html](examples/report.html) | [![A single-file HTML report](examples/screenshots/html.png)](examples/screenshots/html.png) |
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

Examples and screenshots live in `examples/`: run `openx examples/` to open them all, and click an image to view it on its own. The Markdown syntax fixture is [`examples/gfm.md`](examples/gfm.md); each extension syntax family has its own file and row in this table.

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

To upgrade, run `openx upgrade` or `bun update -g @whinc/openx`. `github:whinc/openx#v0.12.0` pins a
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

stdout carries nothing but URLs, one per line, so it feeds a script directly; warnings go to stderr. If the browser opener is missing or fails, one stderr line says why while the URL is still printed and the exit code stays 0. Add `?shell=0` to a page URL to drop openx's shell (top bar, tree, sessions) and keep only the content; Markdown reached from an HTML preview's iframe renders this way automatically.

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
gitignore = false
hide_hidden = false
```

| Key | Description | Default |
| --- | --- | --- |
| `idle` | Seconds without activity before a session releases its watchers and streams; the link stays on a release page with a restore button; `0` never releases | `600` |
| `theme` | Default page theme: `light`, `dark`, or `auto` to follow the system | `auto` |
| `language` | Page interface language: `en` English or `zh-CN` Simplified Chinese | `en` |
| `write` | Allow file-tree writes on directory pages (rename, move, delete, create, duplicate, edit); off by default — read the write risks below before enabling | `false` |
| `gitignore` | Hide files and folders matched by `.gitignore` rules in both the tree and folder listing (version-control and OS metadata such as `.git`, `.svn`, `.hg`, `.DS_Store` and `Thumbs.db` is always hidden); the switch in the tree's Settings dialog saves to the browser and takes precedence when present, otherwise this value is the initial setting | `false` |
| `hide_hidden` | Hide dotfiles and dotfolders such as `.env` and `.github`; independent of `gitignore` and toggled separately in the Settings dialog | `false` |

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

Write mode is off by default: a directory entry becomes writable only after `write = true` is in the config and the daemon has been restarted. Mark one entry read-only with `openx --disable-write <path>`; the marker survives restart, plain `openx <path>` keeps it, and restoring writes means `openx close <id>` then registering again. File entries are always read-only. A writable directory page supports creating, renaming, moving, duplicating, deleting and editing files, all confined to the registered directory. Deletes move entries to the system trash (macOS `~/.Trash`, Linux `$XDG_DATA_HOME/Trash`). Only valid UTF-8, non-binary files of at most 2 MiB are editable, and saves replace the file atomically. If the file changed on disk, the editor reports a conflict instead of overwriting it. A writable daemon bound to a non-loopback address prints a start-up warning: anyone on the network can modify files over plaintext HTTP, and a same-origin served HTML page shares the origin token and can call the write endpoints. That is why write mode must be opted into.

To host a real site, or to get HTTPS or cache headers, use `caddy` or `nginx`. openx only turns
one local file into a link you can open.

Design notes live in [docs/adr](docs/adr) and the vocabulary in [GLOSSARY.md](GLOSSARY.md).

## License

MIT, see [LICENSE](LICENSE).