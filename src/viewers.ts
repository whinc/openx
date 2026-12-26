// The rendered bodies of the non-Markdown viewers: code, tables, SVG, download
// cards, native media and notebooks. They are pure renderers - no request,
// token or socket - so a viewer cannot grow a policy of its own; the daemon
// decides, this only renders.

import { highlight } from "./highlight.ts";
import { escapeHtml } from "./html.ts";
import { t } from "./i18n.ts";
import { sanitizeHtml } from "./content-safety.ts";
import { formatBytes } from "./format.ts";
import { renderMarkdown } from "./markdown.ts";
import { codeLanguage, extensionOf, type NativeKind } from "./render-policy.ts";
import { safeCut, textChunks } from "./stream.ts";

/**
 * Bytes of source one Prism call sees. Prism's TypeScript grammar goes
 * quadratic on a long identifier, so a small chunk bounds both block time and
 * the total work a pathological single line can cause.
 */
const STREAM_CHUNK = 2 * 1024;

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

interface CsvRow {
  cells: string[];
  blank: boolean;
}

/**
 * RFC 4180 as far as a preview needs it: a field is quoted or not, a doubled
 * quote inside one is a literal quote, and a delimiter or a line ending inside
 * quotes belongs to the field. A CRLF is one ending wherever it appears, and a
 * last line without one is still a row.
 */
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

/**
 * An SVG referenced as an image from `reference`, which is already encoded:
 * a context where script does not run, so the file is neither rewritten nor
 * sanitised.
 */
export function svgView(reference: string, name: string): { html: string } {
  return {
    html:
      `<figure class="svg"><button type="button" class="image-zoom" aria-label="${escapeHtml(t("image.zoom", { name }))}">` +
      `<img src="${reference}" alt="${escapeHtml(name)}"></button></figure>` +
      `<p class="svg-note">${escapeHtml(t("viewer.svgNote"))}</p>`,
  };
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

/** The browser-native file's own markup, shared by the unified page. */
export function nativeView(kind: NativeKind, src: string, name: string): string {
  return kind === "image"
    ? `<figure class="native-image"><button type="button" class="image-zoom" aria-label="${escapeHtml(t("image.zoom", { name }))}">` +
        `<img src="${escapeHtml(src)}" alt="${escapeHtml(name)}"></button></figure>`
    : kind === "video"
      ? `<figure class="native-media"><video controls src="${escapeHtml(src)}"></video></figure>`
      : kind === "audio"
        ? `<figure class="native-media native-audio"><audio controls src="${escapeHtml(src)}"></audio></figure>`
        : `<iframe class="native-frame" src="${escapeHtml(src)}" title="${escapeHtml(name)}"></iframe>`;
}

export interface ImageNavLink {
  name: string;
  href: string;
}

export interface ImageNavInput {
  previous: ImageNavLink;
  next: ImageNavLink;
  /** 1-based position among the folder's images. */
  index: number;
  total: number;
}

/** Previous / next links across the images in one folder; the keys mirror them. */
export function imageNavView({ previous, next, index, total }: ImageNavInput): string {
  const link = (kind: "prev" | "next", label: string, href: string, path: string): string =>
    `<a class="image-nav-${kind}" href="${escapeHtml(href)}" title="${escapeHtml(label)}" aria-label="${escapeHtml(label)}" rel="${kind === "prev" ? "prev" : "next"}">` +
    '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    `<path d="${path}"/></svg></a>`;
  return (
    '<nav class="image-nav" aria-label="' +
    escapeHtml(t("image.nav")) +
    '">' +
    link("prev", t("image.previous", { name: previous.name }), previous.href, "M9.5 3.5 5 8l4.5 4.5") +
    `<span class="image-counter">${index} / ${total}</span>` +
    link("next", t("image.next", { name: next.name }), next.href, "M6.5 3.5 11 8l-4.5 4.5") +
    "</nav>"
  );
}

/** Arrow keys follow the nav's own links, leaving fields, dialogs and tree folders alone. */
export function imageNavScript(): string {
  return `addEventListener("DOMContentLoaded", function () {
  var nav = document.querySelector(".image-nav");
  if (!nav) return;
  function blocked(active) {
    if (!active || !active.closest) return false;
    if (active.closest("input, textarea, select, [contenteditable], details.sessions-drawer")) return true;
    if (!active.closest("aside.tree, .tree-host")) return false;
    var inner = active.shadowRoot && active.shadowRoot.activeElement;
    if (!inner) return false;
    if (inner.matches("input, textarea, select, [contenteditable]")) return true;
    var row = inner.closest("[data-item-path]");
    return row !== null && (row.getAttribute("data-item-path") || "").endsWith("/");
  }
  document.addEventListener("keydown", function (event) {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    if (blocked(document.activeElement)) return;
    if (document.querySelector('[data-slot="dialog-content"], [data-slot="alert-dialog-content"]')) return;
    var link = nav.querySelector(event.key === "ArrowLeft" ? "a.image-nav-prev" : "a.image-nav-next");
    if (!link) return;
    event.preventDefault();
    event.stopPropagation();
    window.location.assign(link.href);
  }, true);
});`;
}

interface NotebookCell {
  cell_type?: unknown;
  source?: unknown;
  outputs?: unknown;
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

