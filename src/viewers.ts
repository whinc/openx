// The generated pages built on top of the page shell: a source or text file read
// as code. Like markdownPage these are pure functions - no request, token or
// socket - so a viewer cannot grow a policy of its own; the daemon decides, this
// only renders.

import { highlight } from "./highlight.ts";
import { escapeHtml } from "./html.ts";
import { generatedPage, highlightFences, sanitizeHtml, streamScript } from "./page.ts";
import { codeLanguage } from "./render-policy.ts";
import { encodePath } from "./shared.ts";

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
}

/**
 * A source or text file as a page. The numbers are a second `<pre>` beside the
 * code rather than client script: both columns are `white-space: pre`, so a
 * wrapped or scrolled line cannot move the numbering out of step.
 */
export function codePage({ source, name, nonce, id, path }: CodePageInput): string {
  const body = `<h1 class="path">${escapeHtml(name)}</h1>` + codeView(source, name).html;
  const script = id ? streamScript({ id, path: path ?? "", index: false }) : "";
  return generatedPage({ title: name, body, nonce, script });
}

/** The viewer's markup alone: the page adds its heading, the pane does not. */
export function codeView(source: string, name: string): { html: string } {
  return { html: codeBody(source, name) };
}

function codeBody(source: string, name: string): string {
  const text = source.replace(/\r\n?/g, "\n");
  if (text === "") return '<p class="empty">This file is empty.</p>';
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
 * How many body rows a table page shows. A csv is data, not prose, and a file
 * with a million rows would put every one of them in one response; past this
 * count the page says how many it left out. It counts data rows only: the
 * header is always shown.
 */
export const CSV_ROW_LIMIT = 2000;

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
}

/**
 * A csv or tsv file as a table: the first row is the header, every later row a
 * body row, and a cell's own markup is escaped rather than parsed. The row cap
 * is stated in the page instead of being silent.
 */
export function csvPage({ source, name, nonce, delimiter, id, path }: CsvPageInput): string {
  const body = `<h1 class="path">${escapeHtml(name)}</h1>` + csvView(source, delimiter).html;
  const script = id ? streamScript({ id, path: path ?? "", index: false }) : "";
  return generatedPage({ title: name, body, nonce, script });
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
    return '<p class="empty">This table is empty.</p>';
  }
  const header = rows[0]!;
  const data = rows.slice(1);
  let columns = header.length;
  for (const values of data) if (values.length > columns) columns = values.length;
  const pad = (values: string[]): string[] =>
    values.length >= columns ? values : [...values, ...new Array<string>(columns - values.length).fill("")];
  const cell = (tag: "th" | "td", value: string): string => `<${tag}>${escapeHtml(value)}</${tag}>`;
  const shown = data.slice(0, CSV_ROW_LIMIT);
  const head = `<thead><tr>${pad(header).map((value) => cell("th", value)).join("")}</tr></thead>`;
  const body = shown.map((values) => `<tr>${pad(values).map((value) => cell("td", value)).join("")}</tr>`).join("");
  const omitted = data.length - shown.length;
  const note = omitted
    ? `<p class="note">Showing ${shown.length} of ${data.length} rows; ${omitted} are not shown.</p>`
    : "";
  return `<div class="table"><table>${head}<tbody>${body}</tbody></table></div>${note}`;
}


export interface SvgPageInput {
  /** The file name: the title, the heading and the image's alt text. */
  name: string;
  nonce: string;
  /** The entry the document is served under; without it there is no stream. */
  id?: string;
  /** The document's path relative to the served root, percent-encoded. */
  path?: string;
}

/**
 * An SVG as a page. The drawing is referenced from an `<img>`, a context where
 * script does not run, so the file is neither rewritten nor sanitised and a
 * navigation cannot execute what it carries.
 */
export function svgPage({ name, nonce, id, path }: SvgPageInput): string {
  const reference = escapeHtml(lastSegment(path === undefined || path === "" ? encodePath(name) : path));
  const body =
    `<h1 class="path">${escapeHtml(name)}</h1>` +
    svgView(reference, name).html;
  const script = id ? streamScript({ id, path: path ?? "", index: false }) : "";
  return generatedPage({ title: name, body, nonce, script });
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
      '<p class="svg-note">SVG image · shown as an image, so any script inside the file does not run.</p>',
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

export interface NotebookPageInput {
  /** The notebook's JSON text, read by the caller. */
  source: string;
  name: string;
  nonce: string;
  id?: string;
  path?: string;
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
export function notebookPage({ source, name, nonce, id, path }: NotebookPageInput): string {
  const body = `<h1 class="path">${escapeHtml(name)}</h1>` + notebookView(source).html;
  const script = id ? streamScript({ id, path: path ?? "", index: false }) : "";
  return generatedPage({ title: name, body, nonce, script });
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
  if (notebook === null) return '<p class="empty">This notebook could not be read.</p>';
  if (notebook.cells.length === 0) return '<p class="empty">This notebook has no cells.</p>';
  const language = notebookLanguage(notebook.metadata);
  return notebook.cells.map((cell) => renderCell(cell, language)).join("");
}

function renderCell(cell: NotebookCell, language: string): string {
  switch (cell.cell_type) {
    case "markdown": {
      const source = joined(cell.source);
      if (source === "") return "";
      // Raw HTML is escaped by the parser, so a Markdown cell cannot inject the
      // markup a code output is allowed to carry.
      const html = Bun.markdown.html(source, { noHtmlBlocks: true, noHtmlSpans: true });
      // A fence in a cell is the same fence as in a document: the allowlist
      // first, then the server-side highlight the Markdown page uses.
      return '<div class="cell cell-markdown">' + highlightFences(sanitizeHtml(html)) + "</div>";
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
    '<details class="fold"><summary>Output (' +
    lines +
    " " +
    (lines === 1 ? "line" : "lines") +
    ')</summary>' +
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
