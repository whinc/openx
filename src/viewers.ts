// The generated pages built on top of the page shell: a source or text file read
// as code. Like markdownPage these are pure functions - no request, token or
// socket - so a viewer cannot grow a policy of its own; the daemon decides, this
// only renders.

import { highlight } from "./highlight.ts";
import { escapeHtml, generatedPage, sanitizeHtml, streamScript } from "./page.ts";
import { codeLanguage } from "./render-policy.ts";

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
  const body = `<h1 class="path">${escapeHtml(name)}</h1>` + codeBody(source, name);
  const script = id ? streamScript({ id, path: path ?? "", index: false }) : "";
  return generatedPage({ title: name, body, nonce, script });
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
  const notebook = parseNotebook(source);
  const body = `<h1 class="path">${escapeHtml(name)}</h1>` + notebookBody(notebook);
  const script = id ? streamScript({ id, path: path ?? "", index: false }) : "";
  return generatedPage({ title: name, body, nonce, script });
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
      return '<div class="cell cell-markdown">' + sanitizeHtml(html) + "</div>";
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