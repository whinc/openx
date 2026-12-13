// The generated pages built on top of the page shell: a source or text file read
// as code. Like markdownPage these are pure functions - no request, token or
// socket - so a viewer cannot grow a policy of its own; the daemon decides, this
// only renders.

import { highlight } from "./highlight.ts";
import { escapeHtml, generatedPage, streamScript } from "./page.ts";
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
  const rows = parseRows(source, delimiter);
  const body = `<h1 class="path">${escapeHtml(name)}</h1>` + tableBody(rows);
  const script = id ? streamScript({ id, path: path ?? "", index: false }) : "";
  return generatedPage({ title: name, body, nonce, script });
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
  const rows: string[][] = [];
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
      row.push(field);
      field = "";
      rows.push(row);
      row = [];
    } else {
      field += char;
    }
  }
  // The last row is complete even when the file does not end with a newline.
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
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
    `<figure class="svg"><img src="${reference}" alt="${escapeHtml(name)}"></figure>` +
    '<p class="svg-note">SVG image · shown as an image, so any script inside the file does not run.</p>';
  const script = id ? streamScript({ id, path: path ?? "", index: false }) : "";
  return generatedPage({ title: name, body, nonce, script });
}

/**
 * The file's own relative reference: its last segment, already percent-encoded,
 * which resolves against the page's own URL without repeating the directories
 * that URL already carries.
 */
function lastSegment(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}
