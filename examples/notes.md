# Rendering examples

Every file in this directory is a fixture: open it with `openx examples/<name>` to see
how that type renders, and reuse it when a change needs checking by eye.

| file | shows |
| --- | --- |
| `notes.md` | headings, a table, a highlighted fence, a mermaid diagram |
| `analysis.ipynb` | notebook cells, stream/result/image/error outputs, a folded long output |
| `data.csv` `sample.tsv` | a table: quoted commas, doubled quotes, a newline inside a cell |
| `app.ts` `patch.diff` `notes.txt` | line numbers, syntax highlighting, diff colours |
| `empty.txt` | the "this file is empty" page |
| `icon.svg` `scripted.svg` | the wrapper page; the scripted one must not run its script |
| `report.html` | a served page, with a script tag pointing at an https CDN |
| `chart.png` `report.pdf` `tone.wav` `clip.mp4` | the browser's own viewers |
| `tree/` | the directory page, a tree beside the chosen file |

The prose paragraph below deliberately contains `onerror=` and `onclick=` as text: a
regression this repository has already had once is the sanitizer eating prose that
looks like an event attribute.

The onerror= handler and the onclick= attribute must stay readable.

| column | meaning |
| --- | --- |
| id | entry id |
| path | the file it serves |

```ts
const live = entries.filter((entry) => !entry.missing).length;
```

```mermaid
graph TD; A[openx file]-->B[URL]; B-->C[browser page];
```
