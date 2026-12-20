// The generated pages built on top of the page shell: a source or text file read
// as code. Like markdownPage these are pure functions - no request, token or
// socket - so a viewer cannot grow a policy of its own; the daemon decides, this
// only renders.

import { highlight } from "./highlight.ts";
import { escapeHtml } from "./html.ts";
import type { Theme } from "./config.ts";
import { t } from "./i18n.ts";
import { formatBytes, generatedPage, generatedPageParts, renderMarkdown, sanitizeHtml, streamScript } from "./page.ts";
import { codeLanguage, extensionOf } from "./render-policy.ts";
import { encodePath } from "./shared.ts";
import { safeCut, textChunks } from "./stream.ts";
import type { BrowserTreeShell as FileTreeShell } from "./ui/browser.tsx";

/**
 * Bytes of source one Prism call sees. Prism's TypeScript grammar goes
 * quadratic on a long identifier, so a small chunk bounds both block time and
 * the total work a pathological single line can cause.
 */
const STREAM_CHUNK = 2 * 1024;

export interface CodePageInput {
  /** The file's text, read by the caller. */
  source: string;
  /** The file name: the title, the heading and the source of the grammar. */
  name: string;
  nonce: string;
  /** The entry the document is served under; without it there is no stream. */
  id?: string;
  /** The document's path relative to the served root, percent-encoded. */
  path?: string;
  /** The configured page theme; auto follows the system. */
  theme?: Theme;
  tree?: FileTreeShell;
  sessions?: string;
}

/**
 * A source or text file as a page. The numbers are a second `<pre>` beside the
 * code rather than client script: both columns are `white-space: pre`, so a
 * wrapped or scrolled line cannot move the numbering out of step.
 */
export function codePage({ source, name, nonce, id, path, theme, tree, sessions }: CodePageInput): string {
  const body = `<h1 class="path">${escapeHtml(name)}</h1>` + codeView(source, name).html;
  return entryPage({ name, body, nonce, id, path, theme, tree, sessions });
}

/** The one generated-page shell shared by the per-file viewer pages. */
function entryPage({
  name,
  body,
  nonce,
  id,
  path,
  theme,
  tree,
  sessions,
  bodyClass,
}: {
  name: string;
  body: string;
  nonce: string;
  id?: string;
  path?: string;
  theme?: Theme;
  tree?: FileTreeShell;
  sessions?: string;
  bodyClass?: string;
}): string {
  const script = id ? streamScript({ id, path: path ?? "", index: false }) : "";
  return generatedPage({ title: name, body, nonce, script, theme, tree, sessions, bodyClass });
}

/** The viewer's markup alone: the page adds its heading, the pane does not. */
export function codeView(source: string, name: string): { html: string } {
  return { html: codeBody(source, name) };
}

function codeBody(source: string, name: string): string {
  const text = source.replace(/\r\n?/g, "\n");
  if (text === "") return `<p class="empty">${t("viewer.emptyFile")}</p>`;
  // One trailing newline is the end of the last line, not a line of its own; it
  // would otherwise print an unnumbered blank row the file does not have.
  const shown = text.endsWith("\n") ? text.slice(0, -1) : text;
  const count = shown.split("\n").length;
  const numbers = Array.from({ length: count }, (_, index) => String(index + 1)).join("\n");
  const language = codeLanguage(name);
  const code = highlight(shown, language);
  const className = language ? ` class="language-${escapeHtml(language)}"` : "";
  return (
    '<div class="code">' +
    `<pre class="gutter" aria-hidden="true">${numbers}</pre>` +
    `<pre class="source"><code${className}>${code}</code></pre>` +
    "</div>"
  );
}

/**
 * The code viewer streamed from disk. Line numbers follow after the source
 * closes (the stylesheet puts the gutter first visually), and the highlight
 * runs per bounded chunk so neither the file nor its token spans are held whole.
 */
export async function* codeViewStream(file: string, name: string): AsyncGenerator<string> {
  const language = codeLanguage(name);
  const className = language ? ` class="language-${escapeHtml(language)}"` : "";
  let newlines = 0;
  let hasText = false;
  let buffer = "";
  let delayed = "";
  let pendingCR = false;
  let opened = false;
  const output: string[] = [];
  const pushChunks = (): void => {
    while (buffer.length >= STREAM_CHUNK) {
      const newline = buffer.lastIndexOf("\n", STREAM_CHUNK);
      const cut = safeCut(buffer, newline > STREAM_CHUNK / 2 ? newline + 1 : STREAM_CHUNK);
      if (!opened) {
        opened = true;
        output.push('<div class="code"><pre class="source"><code' + className + ">");
      }
      output.push(highlight(buffer.slice(0, cut), language));
      buffer = buffer.slice(cut);
    }
  };
  const feed = (text: string): void => {
    if (text === "") return;
    hasText = true;
    for (let index = text.indexOf("\n"); index !== -1; index = text.indexOf("\n", index + 1)) {
      newlines++;
    }
    // Keep one character back so a trailing newline is not emitted before EOF.
    const combined = delayed + text;
    delayed = combined.slice(-1);
    buffer += combined.slice(0, -1);
    pushChunks();
  };
  for await (const chunk of textChunks(file)) {
    let text = (pendingCR ? "\r" : "") + chunk;
    pendingCR = false;
    if (text.endsWith("\r")) {
      pendingCR = true;
      text = text.slice(0, -1);
    }
    feed(text.replace(/\r\n?/g, "\n"));
    for (const piece of output.splice(0)) yield piece;
  }
  if (pendingCR) feed("\n");
  for (const piece of output.splice(0)) yield piece;
  if (!hasText) {
    yield `<p class="empty">${t("viewer.emptyFile")}</p>`;
    return;
  }
  if (delayed !== "\n" && delayed !== "") buffer += delayed;
  pushChunks();
  for (const piece of output.splice(0)) yield piece;
  const lineCount = delayed === "\n" ? newlines : newlines + 1;
  if (!opened) {
    opened = true;
    yield '<div class="code"><pre class="source"><code' + className + ">";
  }
  if (buffer !== "") yield highlight(buffer, language);
  yield "</code></pre>";
  yield '<pre class="gutter" aria-hidden="true">';
  for (let start = 1; start <= lineCount; start += 4096) {
    const end = Math.min(lineCount, start + 4095);
    let numbers = "";
    for (let number = start; number <= end; number++) numbers += (number === 1 ? "" : "\n") + number;
    yield numbers;
  }
  yield "</pre></div>";
}

/** The standalone code page, streamed. */
export async function* codePageStream({
  file,
  name,
  nonce,
  id,
  path,
  theme,
  tree,
  sessions,
}: {
  file: string;
  name: string;
  nonce: string;
  id?: string;
  path?: string;
  theme?: Theme;
  tree?: FileTreeShell;
  sessions?: string;
}): AsyncGenerator<string> {
  const script = id ? streamScript({ id, path: path ?? "", index: false }) : "";
  const parts = generatedPageParts({ title: name, nonce, script, theme, tree, sessions });
  yield parts.head;
  yield `<h1 class="path">${escapeHtml(name)}</h1>`;
  yield* codeViewStream(file, name);
  yield parts.tail;
}

export interface CsvPageInput {
  /** The file's text, read by the caller. */
  source: string;
  /** The file name: the title and the heading. */
  name: string;
  nonce: string;
  /** The field separator: a comma for csv, a tab for tsv. */
  delimiter: string;
  /** The entry the document is served under; without it there is no stream. */
  id?: string;
  /** The document's path relative to the served root, percent-encoded. */
  path?: string;
  /** The configured page theme; auto follows the system. */
  theme?: Theme;
  tree?: FileTreeShell;
  sessions?: string;
}

/**
 * A csv or tsv file as a table: the first row is the header, every later row a
 * body row, and a cell's own markup is escaped rather than parsed. The row cap
 * is stated in the page instead of being silent.
 */
export function csvPage({ source, name, nonce, delimiter, id, path, theme, tree, sessions }: CsvPageInput): string {
  const body = `<h1 class="path">${escapeHtml(name)}</h1>` + csvView(source, delimiter).html;
  return entryPage({ name, body, nonce, id, path, theme, tree, sessions });
}

/** The table and its row note, without the page around them. */
export function csvView(source: string, delimiter: string): { html: string } {
  return { html: tableBody(parseRows(source, delimiter)) };
}

/**
 * RFC 4180 as far as a preview needs it: a field is quoted or not, a doubled
 * quote inside one is a literal quote, and a delimiter or a line ending inside
 * quotes belongs to the field. A CRLF is one ending wherever it appears, and a
 * last line without one is still a row.
 */
function parseRows(source: string, delimiter: string): string[][] {
  // The byte-order mark a spreadsheet writes is not part of the first name.
  const text = source.charCodeAt(0) === 0xfeff ? source.slice(1) : source;
  const rows: { cells: string[]; blank: boolean }[] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quoted) {
      if (char === '"') {
        // Two quotes in a row are one quote in the value, not the end.
        if (text[index + 1] === '"') {
          field += '"';
          index++;
        } else {
          quoted = false;
        }
      } else if (char === "\r" && text[index + 1] === "\n") {
        field += "\n";
        index++;
      } else {
        field += char;
      }
      continue;
    }
    // A quote only opens a field at its start; anywhere else it is a literal.
    if (char === '"' && field === "") {
      quoted = true;
    } else if (char === delimiter) {
      row.push(field);
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") index++;
      // A line with no field on it is a blank line: it may separate rows, but
      // it is never a row of its own at the end of the file.
      rows.push({ cells: [...row, field], blank: field === "" && row.length === 0 });
      field = "";
      row = [];
    } else {
      field += char;
    }
  }
  // The last row is complete even when the file does not end with a newline.
  if (field !== "" || row.length > 0) rows.push({ cells: [...row, field], blank: false });
  // A newline ends the row above it rather than opening one; a trailing blank
  // line is that same ending written twice, so it goes instead of printing an
  // empty <tr> and counting towards the row total.
  while (rows.length > 0 && rows[rows.length - 1]!.blank) rows.pop();
  return rows.map((entry) => entry.cells);
}

/**
 * The table itself. Rows are padded to the widest one, so a short or over-long
 * line cannot shift every column after it; the header stays in the head.
 */
function tableBody(rows: string[][]): string {
  if (rows.length === 0 || (rows.length === 1 && rows[0]!.length === 1 && rows[0]![0] === "")) {
    return `<p class="empty">${t("viewer.emptyTable")}</p>`;
  }
  const header = rows[0]!;
  const data = rows.slice(1);
  let columns = header.length;
  for (const values of data) if (values.length > columns) columns = values.length;
  const pad = (values: string[]): string[] =>
    values.length >= columns ? values : [...values, ...new Array<string>(columns - values.length).fill("")];
  const cell = (tag: "th" | "td", value: string): string => `<${tag}>${escapeHtml(value)}</${tag}>`;
  const head = `<thead><tr>${pad(header).map((value) => cell("th", value)).join("")}</tr></thead>`;
  const body = data.map((values) => `<tr>${pad(values).map((value) => cell("td", value)).join("")}</tr>`).join("");
  return `<div class="table"><table>${head}<tbody>${body}</tbody></table></div>`;
}


interface CsvRow {
  cells: string[];
  blank: boolean;
}

/** The same RFC 4180 rules as parseRows, fed a chunk at a time. */
async function* parseRowsStream(file: string, delimiter: string): AsyncGenerator<CsvRow> {
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let quoteSeen = false;
  let pendingCR = false;
  let first = true;
  const done: CsvRow[] = [];
  const endRow = (): void => {
    done.push({ cells: [...row, field], blank: field === "" && row.length === 0 });
    row = [];
    field = "";
  };
  for await (const chunk of textChunks(file)) {
    for (let index = 0; index < chunk.length; index++) {
      const char = chunk[index]!;
      if (first) {
        first = false;
        if (char === "\uFEFF") continue;
      }
      if (pendingCR) {
        pendingCR = false;
        if (quoted) {
          if (char === "\n") {
            field += "\n";
            continue;
          }
          field += "\r";
        } else {
          endRow();
          if (char === "\n") continue;
        }
      }
      if (quoted) {
        if (quoteSeen) {
          if (char === '"') {
            field += '"';
            quoteSeen = false;
            continue;
          }
          quoted = false;
          quoteSeen = false;
        } else {
          if (char === '"') {
            quoteSeen = true;
            continue;
          }
          if (char === "\r") {
            pendingCR = true;
            continue;
          }
          if (char === "\n") {
            field += "\n";
            continue;
          }
          field += char;
          continue;
        }
      }
      if (char === '"' && field === "") {
        quoted = true;
        quoteSeen = false;
      } else if (char === delimiter) {
        row.push(field);
        field = "";
      } else if (char === "\n") {
        endRow();
      } else if (char === "\r") {
        pendingCR = true;
      } else {
        field += char;
      }
    }
    if (done.length > 0) {
      for (const completed of done) yield completed;
      done.length = 0;
    }
  }
  if (pendingCR) {
    pendingCR = false;
    if (quoted) field += "\r";
    else endRow();
  }
  if (quoteSeen) {
    quoteSeen = false;
    quoted = false;
  }
  if (field !== "" || row.length > 0) done.push({ cells: [...row, field], blank: false });
  for (const completed of done) yield completed;
}

function rowMarkup(tag: "th" | "td", values: string[], columns: number): string {
  let cells = "";
  for (let index = 0; index < columns; index++) {
    cells += `<${tag}>${escapeHtml(values[index] ?? "")}</${tag}>`;
  }
  return "<tr>" + cells + "</tr>";
}

/**
 * The table streamed row by row, with no row cap. Trailing blank lines are
 * held back until the next real row so the file's final newlines never become
 * rows; columns are padded to the widest row seen so far.
 */
export async function* csvViewStream(file: string, delimiter: string): AsyncGenerator<string> {
  let started = false;
  let columns = 0;
  let pendingBlanks = 0;
  const emitBlanks = function* (): Generator<string> {
    while (pendingBlanks > 0) {
      pendingBlanks--;
      const cells = [""];
      if (!started) {
        started = true;
        columns = 1;
        yield '<div class="table"><table><thead>' + rowMarkup("th", cells, columns) + "</thead><tbody>";
      } else {
        yield rowMarkup("td", cells, columns);
      }
    }
  };
  for await (const row of parseRowsStream(file, delimiter)) {
    if (row.blank) {
      pendingBlanks++;
      continue;
    }
    if (pendingBlanks > 0) yield* emitBlanks();
    if (!started) {
      started = true;
      columns = row.cells.length;
      yield '<div class="table"><table><thead>' + rowMarkup("th", row.cells, columns) + "</thead><tbody>";
    } else {
      if (row.cells.length > columns) columns = row.cells.length;
      yield rowMarkup("td", row.cells, columns);
    }
  }
  if (!started) {
    yield `<p class="empty">${t("viewer.emptyTable")}</p>`;
    return;
  }
  yield "</tbody></table></div>";
}

/** The standalone CSV/TSV page, streamed. */
export async function* csvPageStream({
  file,
  name,
  nonce,
  delimiter,
  id,
  path,
  theme,
  tree,
  sessions,
}: {
  file: string;
  name: string;
  nonce: string;
  delimiter: string;
  id?: string;
  path?: string;
  theme?: Theme;
  tree?: FileTreeShell;
  sessions?: string;
}): AsyncGenerator<string> {
  const script = id ? streamScript({ id, path: path ?? "", index: false }) : "";
  const parts = generatedPageParts({ title: name, nonce, script, theme, tree, sessions });
  yield parts.head;
  yield `<h1 class="path">${escapeHtml(name)}</h1>`;
  yield* csvViewStream(file, delimiter);
  yield parts.tail;
}

export interface SvgPageInput {
  /** The file name: the title, the heading and the image's alt text. */
  name: string;
  nonce: string;
  /** The entry the document is served under; without it there is no stream. */
  id?: string;
  /** The document's path relative to the served root, percent-encoded. */
  path?: string;
  /** The configured page theme; auto follows the system. */
  theme?: Theme;
  tree?: FileTreeShell;
  sessions?: string;
}

/**
 * An SVG as a page. The drawing is referenced from an `<img>`, a context where
 * script does not run, so the file is neither rewritten nor sanitised and a
 * navigation cannot execute what it carries.
 */
export function svgPage({ name, nonce, id, path, theme, tree, sessions }: SvgPageInput): string {
  const reference = escapeHtml(lastSegment(path === undefined || path === "" ? encodePath(name) : path));
  const body =
    `<h1 class="path">${escapeHtml(name)}</h1>` +
    svgView(reference, name).html;
  return entryPage({ name, body, nonce, id, path, theme, tree, sessions });
}

/**
 * An SVG referenced as an image from `reference`, which is already encoded:
 * a context where script does not run, so the file is neither rewritten nor
 * sanitised.
 */
export function svgView(reference: string, name: string): { html: string } {
  return {
    html:
      `<figure class="svg"><img src="${reference}" alt="${escapeHtml(name)}"></figure>` +
      `<p class="svg-note">${escapeHtml(t("viewer.svgNote"))}</p>`,
  };
}

/**
 * The file's own relative reference: its last segment, already percent-encoded,
 * which resolves against the page's own URL without repeating the directories
 * that URL already carries.
 */
function lastSegment(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** The query pair the download button adds and the daemon recognises. */
export const DOWNLOAD_PARAM = "download";
export const DOWNLOAD_VALUE = "1";

/** The attachment URL for a file's own encoded URL. */
export function downloadHref(base: string): string {
  return `${base}?${DOWNLOAD_PARAM}=${DOWNLOAD_VALUE}`;
}

export interface DownloadViewInput {
  /** The file name: the source of the icon's extension badge. */
  name: string;
  /** The file size in bytes. */
  size: number;
  /** The download URL, relative to the page and already percent-encoded. */
  href: string;
}

/** The upper-case extension shown on the icon; a name with none uses the file label. */
function badgeFor(name: string): string {
  return escapeHtml((extensionOf(name) || t("meta.file")).toUpperCase());
}

/**
 * A file with no preview: its icon, size and the one link that downloads it.
 * The landing page adds the file name; the directory pane already shows it in
 * the header, so the markup itself stays the same in both places.
 */
export function downloadView({ name, size, href }: DownloadViewInput): string {
  return (
    '<figure class="download">' +
    '<span class="download-icon" aria-hidden="true">' +
    '<svg viewBox="0 0 48 60" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round">' +
    '<path d="M9 2h20l10 10v46H9z"/><path d="M29 2v10h10"/>' +
    "</svg>" +
    `<span class="download-ext">${badgeFor(name)}</span>` +
    "</span>" +
    `<p class="download-size">${escapeHtml(formatBytes(size))}</p>` +
    `<a class="download-button" href="${escapeHtml(href)}">${escapeHtml(t("viewer.download"))}</a>` +
    "</figure>"
  );
}

export interface DownloadPageInput {
  name: string;
  size: number;
  nonce: string;
  /** The entry the document is served under; without it there is no stream. */
  id?: string;
  /** The document's path relative to the served root, percent-encoded. */
  path?: string;
  /** The configured page theme; auto follows the system. */
  theme?: Theme;
  tree?: FileTreeShell;
  sessions?: string;
}

/**
 * A non-renderable file's landing page. The download link keeps the document's
 * own URL and adds the attachment query, which turns the response into an
 * attachment.
 */
export function downloadPage({ name, size, nonce, id, path, theme, tree, sessions }: DownloadPageInput): string {
  const base = lastSegment(path === undefined || path === "" ? encodePath(name) : path);
  const body = `<h1 class="path">${escapeHtml(name)}</h1>` + downloadView({ name, size, href: downloadHref(base) });
  return entryPage({ name, body, nonce, id, path, theme, tree, sessions });
}

export type NativeKind = "image" | "video" | "audio" | "frame";

/** The browser-native file's own markup, shared by the unified page. */
export function nativeView(kind: NativeKind, src: string, name: string): string {
  return kind === "image"
    ? `<figure class="native-image"><img src="${escapeHtml(src)}" alt="${escapeHtml(name)}"></figure>`
    : kind === "video"
      ? `<figure class="native-media"><video controls src="${escapeHtml(src)}"></video></figure>`
      : kind === "audio"
        ? `<figure class="native-media native-audio"><audio controls src="${escapeHtml(src)}"></audio></figure>`
        : `<iframe class="native-frame" src="${escapeHtml(src)}" title="${escapeHtml(name)}"></iframe>`;
}

/** A browser-native file wrapped in the same shell as the generated viewers. */
export function nativePage({
  name,
  kind,
  src,
  nonce,
  id,
  path,
  theme,
  tree,
  sessions,
}: {
  name: string;
  kind: NativeKind;
  src: string;
  nonce: string;
  id?: string;
  path?: string;
  theme?: Theme;
  tree?: FileTreeShell;
  sessions?: string;
}): string {
  const body = nativeView(kind, src, name);
  return entryPage({
    name,
    body,
    nonce,
    id,
    path,
    theme,
    tree,
    sessions,
    bodyClass: kind === "frame" ? "native frame" : "native",
  });
}

export interface NotebookPageInput {
  /** The notebook's JSON text, read by the caller. */
  source: string;
  name: string;
  nonce: string;
  id?: string;
  path?: string;
  /** The configured page theme; auto follows the system. */
  theme?: Theme;
  tree?: FileTreeShell;
  sessions?: string;
}

interface NotebookCell {
  cell_type?: unknown;
  source?: unknown;
  outputs?: unknown;
}

interface Notebook {
  cells: NotebookCell[];
  metadata?: unknown;
}

/**
 * A notebook that parses but is not nbformat 4 (no cells array) is as unreadable
 * as one that does not parse: both get one line rather than a page of JSON.
 */
function parseNotebook(source: string): Notebook | null {
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const cells = (value as { cells?: unknown }).cells;
  if (!Array.isArray(cells)) return null;
  return { cells: cells as NotebookCell[], metadata: (value as { metadata?: unknown }).metadata };
}

/**
 * A notebook as a page: the cells in the order the author wrote them, each in
 * its own form. Nothing is executed here - the file's stored outputs are all
 * this page ever shows.
 */
export function notebookPage({ source, name, nonce, id, path, theme, tree, sessions }: NotebookPageInput): string {
  const body = `<h1 class="path">${escapeHtml(name)}</h1>` + notebookView(source).html;
  return entryPage({ name, body, nonce, id, path, theme, tree, sessions });
}

/** The cells and their stored outputs, without the page around them. */
export function notebookView(source: string): { html: string } {
  return { html: notebookBody(parseNotebook(source)) };
}

/** The text a cell's source or an output's text carries: a string or lines. */
function joined(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value.filter((part): part is string => typeof part === "string").join("");
  }
  return "";
}

/** One trailing newline ends the last line rather than opening a blank one. */
function trimmed(value: string): string {
  return value.endsWith("\n") ? value.slice(0, -1) : value;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;
}

function stringField(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Kernels whose name is Python; Prism's grammar for all of them is python. */
const PYTHON_KERNELS = new Set(["python", "python2", "python3", "ipython", "ipython3"]);

/**
 * The grammar a notebook's code cells are written in: language_info first, the
 * kernel name after it, and Python when the document says nothing - the
 * language a notebook without metadata is overwhelmingly written in.
 */
function notebookLanguage(metadata: unknown): string {
  const meta = asRecord(metadata);
  const info = asRecord(meta?.language_info);
  const kernel = asRecord(meta?.kernelspec);
  const name = (stringField(info?.name) || stringField(kernel?.name)).toLowerCase();
  if (name === "") return "python";
  return PYTHON_KERNELS.has(name) ? "python" : name;
}

function notebookBody(notebook: Notebook | null): string {
  if (notebook === null) return `<p class="empty">${t("viewer.notebookUnreadable")}</p>`;
  if (notebook.cells.length === 0) return `<p class="empty">${t("viewer.notebookEmpty")}</p>`;
  const language = notebookLanguage(notebook.metadata);
  return notebook.cells.map((cell) => renderCell(cell, language)).join("");
}

function renderCell(cell: NotebookCell, language: string): string {
  switch (cell.cell_type) {
    case "markdown": {
      const source = joined(cell.source);
      if (source === "") return "";
      // A cell renders like a document: raw HTML, tagfilter, sanitizing and
      // server-side fence highlighting all come from the one shared pipeline.
      return '<div class="cell cell-markdown">' + renderMarkdown(source) + "</div>";
    }
    case "code":
      return codeCell(cell, language);
    case "raw": {
      const source = trimmed(joined(cell.source));
      if (source === "") return "";
      return '<div class="cell cell-raw"><pre>' + escapeHtml(source) + "</pre></div>";
    }
    default:
      return "";
  }
}

/** A traceback is one string per line, unlike a source array of fragments. */
function joinedLines(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value.filter((line): line is string => typeof line === "string").join("\n");
  }
  return "";
}

/** The escape sequences a traceback carries for a terminal, not for a page. */
const ANSI = /\u001b\[[0-9;]*m/g;

/** Clean base64 only: a payload the browser would reject is not a picture. */
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * How much stored text is worth reading inline before it folds: twenty lines,
 * or a few thousand characters of one line, is already a screenful.
 */
const FOLD_LINES = 20;
const FOLD_CHARS = 4000;

interface OutputBlock {
  html: string;
  /** The text the threshold counts; null for a picture, which never folds. */
  measure: string | null;
}

const EMPTY_BLOCK: OutputBlock = { html: "", measure: null };

function imageDataUrl(mime: string, value: unknown): string | null {
  const payload = joined(value).replace(/\s+/g, "");
  if (payload === "" || payload.length % 4 !== 0 || !BASE64.test(payload)) return null;
  return "data:" + mime + ";base64," + payload;
}

/**
 * One output block: the richest representation the stored output carries wins,
 * because a chart arrives as a png beside its <Figure ...> text and a table as
 * html beside its plain rendering. A format nothing here can show is dropped.
 */
function dataOutput(data: unknown): OutputBlock {
  const record = asRecord(data);
  if (record === null) return EMPTY_BLOCK;
  for (const mime of ["image/png", "image/jpeg"]) {
    const url = imageDataUrl(mime, record[mime]);
    if (url !== null) return { html: '<img class="output image" alt="" src="' + url + '">', measure: null };
  }
  const html = sanitizeHtml(joined(record["text/html"]));
  if (html !== "") return { html: '<div class="output html">' + html + "</div>", measure: html };
  const plain = trimmed(joined(record["text/plain"]));
  if (plain !== "") return { html: '<pre class="output">' + escapeHtml(plain) + "</pre>", measure: plain };
  return EMPTY_BLOCK;
}

function errorOutput(output: Record<string, unknown>): OutputBlock {
  const name = stringField(output.ename);
  const value = stringField(output.evalue);
  const traceback = trimmed(joinedLines(output.traceback).replace(ANSI, ""));
  const fallback = value === "" ? name : name + ": " + value;
  const body = traceback !== "" ? traceback : fallback;
  if (body === "") return EMPTY_BLOCK;
  return { html: '<pre class="output error">' + escapeHtml(body) + "</pre>", measure: body };
}

/**
 * A long output folds behind the browser's own disclosure control, so a noisy
 * cell cannot push the next one off the screen and no script is involved.
 */
function folded(block: OutputBlock): string {
  if (block.html === "") return "";
  if (block.measure === null) return block.html;
  const text = trimmed(block.measure);
  const lines = text === "" ? 0 : text.split("\n").length;
  if (lines <= FOLD_LINES && text.length <= FOLD_CHARS) return block.html;
  return (
    '<details class="fold"><summary>' +
    escapeHtml(t("viewer.outputSummary", { count: lines })) +
    "</summary>" +
    block.html +
    "</details>"
  );
}

function renderOutput(output: unknown): string {
  const record = asRecord(output);
  if (record === null) return "";
  switch (record.output_type) {
    case "stream": {
      const channel = stringField(record.name) === "stderr" ? "stderr" : "stdout";
      const body = trimmed(joined(record.text));
      if (body === "") return "";
      return folded({
        html: '<pre class="output stream ' + channel + '">' + escapeHtml(body) + "</pre>",
        measure: body,
      });
    }
    case "error":
      return folded(errorOutput(record));
    case "execute_result":
    case "display_data":
      return folded(dataOutput(record.data));
    default:
      return "";
  }
}

function codeCell(cell: NotebookCell, language: string): string {
  const source = trimmed(joined(cell.source));
  const code =
    source === ""
      ? ""
      : '<pre class="source"><code class="language-' +
        escapeHtml(language) +
        '">' +
        highlight(source, language) +
        "</code></pre>";
  const outputs = Array.isArray(cell.outputs) ? cell.outputs.map(renderOutput).join("") : "";
  if (code === "" && outputs === "") return "";
  return '<div class="cell cell-code">' + code + outputs + "</div>";
}

/**
 * A small incremental JSON reader. It validates and builds values while only
 * holding the current chunk plus the value being assembled, so a notebook is
 * never parsed as one giant string.
 */
class JsonReader {
  private readonly chunks: AsyncGenerator<string>;
  private buffer = "";
  private pos = 0;
  private ended = false;

  constructor(chunks: AsyncGenerator<string>) {
    this.chunks = chunks;
  }

  async close(): Promise<void> {
    try {
      await this.chunks.return(undefined);
    } catch {
      // the stream may already be finished or errored
    }
  }

  private async refill(): Promise<boolean> {
    if (this.pos > 0) {
      this.buffer = this.buffer.slice(this.pos);
      this.pos = 0;
    }
    if (this.ended) return false;
    const next = await this.chunks.next();
    if (next.done) {
      this.ended = true;
      return false;
    }
    this.buffer += next.value;
    return true;
  }

  private async ready(): Promise<boolean> {
    while (this.pos >= this.buffer.length) {
      if (!(await this.refill())) return false;
    }
    return true;
  }

  async peek(): Promise<string | null> {
    if (!(await this.ready())) return null;
    return this.buffer[this.pos]!;
  }

  async advance(): Promise<string | null> {
    if (!(await this.ready())) return null;
    const char = this.buffer[this.pos]!;
    this.pos++;
    return char;
  }

  async skipWs(): Promise<void> {
    while (true) {
      while (this.pos < this.buffer.length) {
        const code = this.buffer.charCodeAt(this.pos);
        if (code === 32 || code === 10 || code === 13 || code === 9) this.pos++;
        else return;
      }
      if (!(await this.refill())) return;
    }
  }

  async expect(char: string): Promise<void> {
    await this.skipWs();
    const got = await this.advance();
    if (got !== char) throw new Error("invalid json");
  }

  private async hex4(): Promise<string> {
    let out = "";
    for (let index = 0; index < 4; index++) {
      const char = await this.advance();
      if (char === null || !/[0-9a-fA-F]/.test(char)) throw new Error("invalid json");
      out += char;
    }
    return out;
  }

  async readString(): Promise<string> {
    await this.skipWs();
    if ((await this.advance()) !== '"') throw new Error("invalid json");
    let out = "";
    while (true) {
      if (this.pos >= this.buffer.length) {
        if (!(await this.refill())) throw new Error("invalid json");
        continue;
      }
      const char = this.buffer[this.pos]!;
      this.pos++;
      if (char === '"') return out;
      if (char === "\\") {
        const escape = await this.advance();
        switch (escape) {
          case '"':
          case "\\":
          case "/":
            out += escape;
            break;
          case "b":
            out += "\b";
            break;
          case "f":
            out += "\f";
            break;
          case "n":
            out += "\n";
            break;
          case "r":
            out += "\r";
            break;
          case "t":
            out += "\t";
            break;
          case "u":
            out += String.fromCharCode(parseInt(await this.hex4(), 16));
            break;
          default:
            throw new Error("invalid json");
        }
      } else if (char.charCodeAt(0) < 0x20) {
        throw new Error("invalid json");
      } else {
        out += char;
      }
    }
  }

  private async skipString(): Promise<void> {
    await this.skipWs();
    if ((await this.advance()) !== '"') throw new Error("invalid json");
    while (true) {
      if (this.pos >= this.buffer.length) {
        if (!(await this.refill())) throw new Error("invalid json");
        continue;
      }
      const char = this.buffer[this.pos]!;
      this.pos++;
      if (char === '"') return;
      if (char === "\\") {
        const escape = await this.advance();
        if (escape === "u") {
          await this.hex4();
        } else if (escape === null || !'"\\/bfnrt'.includes(escape)) {
          throw new Error("invalid json");
        }
      } else if (char.charCodeAt(0) < 0x20) {
        throw new Error("invalid json");
      }
    }
  }

  private async readNumber(): Promise<number> {
    let text = "";
    while (true) {
      if (this.pos >= this.buffer.length) {
        if (!(await this.refill())) break;
        continue;
      }
      const char = this.buffer[this.pos]!;
      if (/[-+0-9.eE]/.test(char)) {
        text += char;
        this.pos++;
      } else {
        break;
      }
    }
    if (!/^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?$/.test(text)) throw new Error("invalid json");
    return Number(text);
  }

  private async skipNumber(): Promise<void> {
    let text = "";
    while (true) {
      if (this.pos >= this.buffer.length) {
        if (!(await this.refill())) break;
        continue;
      }
      const char = this.buffer[this.pos]!;
      if (/[-+0-9.eE]/.test(char)) {
        text += char;
        this.pos++;
      } else {
        break;
      }
    }
    if (!/^-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?$/.test(text)) throw new Error("invalid json");
  }

  private async expectWord(word: string): Promise<void> {
    for (let index = 0; index < word.length; index++) {
      if ((await this.advance()) !== word[index]) throw new Error("invalid json");
    }
  }

  async readValue(): Promise<unknown> {
    await this.skipWs();
    const char = await this.peek();
    if (char === null) throw new Error("invalid json");
    if (char === '"') return this.readString();
    if (char === "[" || char === "{") {
      if (char === "[") {
        await this.expect("[");
        const array: unknown[] = [];
        await this.skipWs();
        if ((await this.peek()) === "]") {
          this.pos++;
          return array;
        }
        while (true) {
          array.push(await this.readValue());
          await this.skipWs();
          const next = await this.advance();
          if (next === "]") return array;
          if (next !== ",") throw new Error("invalid json");
        }
      }
      await this.expect("{");
      const object: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
      await this.skipWs();
      if ((await this.peek()) === "}") {
        this.pos++;
        return object;
      }
      while (true) {
        const key = await this.readString();
        await this.expect(":");
        object[key] = await this.readValue();
        await this.skipWs();
        const next = await this.advance();
        if (next === "}") return object;
        if (next !== ",") throw new Error("invalid json");
      }
    }
    if (char === "-" || (char >= "0" && char <= "9")) return this.readNumber();
    if (char === "t") {
      await this.expectWord("true");
      return true;
    }
    if (char === "f") {
      await this.expectWord("false");
      return false;
    }
    if (char === "n") {
      await this.expectWord("null");
      return null;
    }
    throw new Error("invalid json");
  }

  async skipValue(): Promise<void> {
    await this.skipWs();
    const char = await this.peek();
    if (char === null) throw new Error("invalid json");
    if (char === '"') return this.skipString();
    if (char === "[") {
      await this.expect("[");
      await this.skipWs();
      if ((await this.peek()) === "]") {
        this.pos++;
        return;
      }
      while (true) {
        await this.skipValue();
        await this.skipWs();
        const next = await this.advance();
        if (next === "]") return;
        if (next !== ",") throw new Error("invalid json");
      }
    }
    if (char === "{") {
      await this.expect("{");
      await this.skipWs();
      if ((await this.peek()) === "}") {
        this.pos++;
        return;
      }
      while (true) {
        await this.skipString();
        await this.expect(":");
        await this.skipValue();
        await this.skipWs();
        const next = await this.advance();
        if (next === "}") return;
        if (next !== ",") throw new Error("invalid json");
      }
    }
    if (char === "-" || (char >= "0" && char <= "9")) return this.skipNumber();
    if (char === "t") return this.expectWord("true");
    if (char === "f") return this.expectWord("false");
    if (char === "n") return this.expectWord("null");
    throw new Error("invalid json");
  }
}

interface NotebookScan {
  valid: boolean;
  metadata: unknown;
  cells: "none" | "array" | "other";
}

/** First pass: validate the JSON and find the metadata before any cell prints. */
async function scanNotebook(file: string): Promise<NotebookScan> {
  const reader = new JsonReader(textChunks(file));
  try {
    await reader.skipWs();
    if ((await reader.peek()) !== "{") return { valid: false, metadata: undefined, cells: "none" };
    await reader.expect("{");
    let metadata: unknown = undefined;
    let cells: NotebookScan["cells"] = "none";
    await reader.skipWs();
    if ((await reader.peek()) !== "}") {
      while (true) {
        const key = await reader.readString();
        await reader.expect(":");
        if (key === "metadata") metadata = await reader.readValue();
        else if (key === "cells") {
          await reader.skipWs();
          cells = (await reader.peek()) === "[" ? "array" : "other";
          await reader.skipValue();
        } else await reader.skipValue();
        await reader.skipWs();
        const next = await reader.advance();
        if (next === "}") break;
        if (next !== ",") throw new Error("invalid json");
      }
    }
    await reader.skipWs();
    if ((await reader.peek()) !== null) throw new Error("invalid json");
    return { valid: true, metadata, cells };
  } catch {
    return { valid: false, metadata: undefined, cells: "none" };
  } finally {
    await reader.close();
  }
}

/** Second pass: emit each cell as soon as its JSON value is complete. */
async function* notebookCells(file: string, language: string): AsyncGenerator<string> {
  const reader = new JsonReader(textChunks(file));
  try {
    await reader.skipWs();
    await reader.expect("{");
    await reader.skipWs();
    if ((await reader.peek()) === "}") return;
    while (true) {
      const key = await reader.readString();
      await reader.expect(":");
      if (key === "cells") {
        await reader.expect("[");
        await reader.skipWs();
        if ((await reader.peek()) === "]") {
          await reader.advance();
        } else {
          while (true) {
            const cell = (await reader.readValue()) as NotebookCell;
            yield renderCell(cell, language);
            await reader.skipWs();
            const next = await reader.advance();
            if (next === "]") break;
            if (next !== ",") throw new Error("invalid json");
          }
        }
      } else {
        await reader.skipValue();
      }
      await reader.skipWs();
      const next = await reader.advance();
      if (next === "}") return;
      if (next !== ",") throw new Error("invalid json");
    }
  } finally {
    await reader.close();
  }
}

/** The notebook rendered in a streaming pass, one cell at a time. */
export async function* notebookViewStream(file: string): AsyncGenerator<string> {
  const scan = await scanNotebook(file);
  if (!scan.valid || scan.cells !== "array") {
    yield `<p class="empty">${t("viewer.notebookUnreadable")}</p>`;
    return;
  }
  const language = notebookLanguage(scan.metadata);
  let count = 0;
  try {
    for await (const cell of notebookCells(file, language)) {
      count++;
      if (cell !== "") yield cell;
    }
  } catch {
    yield `<p class="empty">${t("viewer.notebookUnreadable")}</p>`;
    return;
  }
  if (count === 0) yield `<p class="empty">${t("viewer.notebookEmpty")}</p>`;
}

/** The standalone notebook page, streamed. */
export async function* notebookPageStream({
  file,
  name,
  nonce,
  id,
  path,
  theme,
  tree,
  sessions,
}: {
  file: string;
  name: string;
  nonce: string;
  id?: string;
  path?: string;
  theme?: Theme;
  tree?: FileTreeShell;
  sessions?: string;
}): AsyncGenerator<string> {
  const script = id ? streamScript({ id, path: path ?? "", index: false }) : "";
  const parts = generatedPageParts({ title: name, nonce, script, theme, tree, sessions });
  yield parts.head;
  yield `<h1 class="path">${escapeHtml(name)}</h1>`;
  yield* notebookViewStream(file);
  yield parts.tail;
}