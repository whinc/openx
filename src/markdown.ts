import { highlight } from "./highlight.ts";
import { t } from "./i18n.ts";
import { PAGE_FONT, PAGE_MONO } from "./page-style.ts";
import { sanitizeHtml, URL_SCHEMES } from "./content-safety.ts";
import { textChunks, textLines } from "./stream.ts";
/**
 * The one inline script a Markdown page carries. The diagram bundle loads
 * deferred and same-origin, so this runs first and its DOMContentLoaded handler
 * finds pele ready; the code blocks are already coloured in the bytes.
 *
 * render() does not give an svg its own id prefix the way mount() does, so
 * every diagram on the page passes a different one. The two font stacks are the
 * same strings the CSS variables carry, because pele measures labels with these
 * options and draws them with those variables.
 */
function mermaidBoot(): string {
  return `addEventListener("DOMContentLoaded", () => {
  const blocks = Array.from(document.querySelectorAll("pre > code.language-mermaid"));
  if (window.pele) blocks.forEach((code, index) => {
    const pre = code.parentElement;
    try {
      const { svg } = window.pele.render(code.textContent, {
        idPrefix: "md" + index,
        fontFamily: ${JSON.stringify(PAGE_FONT)},
        fontFamilyMono: ${JSON.stringify(PAGE_MONO)},
      });
      const box = document.createElement("div");
      box.className = "diagram";
      box.innerHTML = svg;
      // The rendered svg is the one place file content becomes live DOM, so it
      // passes the same allowlist the Markdown source does.
      box.querySelectorAll("[href],[src]").forEach((node) => {
        const attr = node.hasAttribute("href") ? "href" : "src";
        let url;
        try {
          url = new URL(node.getAttribute(attr), location.href);
        } catch {
          node.removeAttribute(attr);
          return;
        }
        const allowed = attr === "src"
          ? ${JSON.stringify(URL_SCHEMES.src!)}
          : ${JSON.stringify(URL_SCHEMES.href!)};
        if (allowed.indexOf(url.protocol) === -1) node.removeAttribute(attr);
      });
      pre.before(box);
      pre.remove();
    } catch (error) {
      // A broken diagram keeps its source and says why, with the line pele
      // reported; its message is multi-line, so only the first line is shown.
      const note = document.createElement("p");
      note.className = "diagram-error";
      const line = error && error.line
        ? ${JSON.stringify(t("page.mermaidLinePrefix"))} + error.line + ${JSON.stringify(t("page.mermaidLineSuffix"))}
        : "";
      const message = String((error && error.message) || error || ${JSON.stringify(t("page.unknownError"))}).split("\\n")[0];
      note.textContent = ${JSON.stringify(t("page.mermaidFailed"))} + line + ": " + message;
      pre.before(note);
    }
  });
});`;
}

/**
 * Bun's Markdown output escapes exactly these five entities, and a fence body
 * has to be decoded before the highlighter sees it.
 */
const HTML_ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
};

function decodeEntities(text: string): string {
  return text.replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => HTML_ENTITIES[entity]!);
}

/**
 * A fenced block, with its language when the fence names one: Bun writes the
 * info string straight into the class, so this match is also the whole of the
 * grammar lookup.
 */
const FENCED_CODE = /<pre><code( class="language-([^"]*)")?>([\s\S]*?)<\/code><\/pre>/g;

/**
 * Colours every fenced block in the parsed document, so the reader's browser
 * never downloads the bundle: the body is decoded, run through the same
 * highlighter the code page uses, and Prism escapes the result again as it
 * emits its spans. A mermaid fence is left as source, because the page's own
 * script reads its text to draw the diagram; a fence whose grammar the bundle
 * does not carry comes back as escaped text. A notebook's Markdown cell goes
 * through this too, so one fenced block is coloured the same wherever it sits.
 */
export function highlightFences(html: string): string {
  return html.replace(
    FENCED_CODE,
    (match: string, attr: string | undefined, language: string | undefined, body: string) => {
      if (!attr || !language || language === "mermaid") return match;
      return `<pre><code${attr}>${highlight(decodeEntities(body), language)}</code></pre>`;
    },
  );
}

/**
 * GFM parsing shared by every Markdown surface: raw HTML blocks and spans are
 * parsed, bare URLs/www/emails become autolinks, and GFM's disallowed raw HTML
 * tags are escaped to text. sanitizeHtml still runs after it, because a .md
 * file is untrusted content that shares the daemon's origin and token cookie.
 */
export const MARKDOWN_OPTIONS = { autolinks: true, tagFilter: true };

/** Parses, sanitises and colours one Markdown block the same way everywhere. */
export function renderMarkdown(source: string): string {
  return highlightFences(sanitizeHtml(Bun.markdown.html(source, MARKDOWN_OPTIONS)));
}

/** The diagram boot without the change stream: a pane brings its own. */
export function markdownBoot(): string {
  return mermaidBoot();
}

/** A line reader with push-back, shared by the Markdown title and body passes. */
const STREAM_LIMIT = 256 * 1024;
const FRONTMATTER_LIMIT = 64 * 1024;

class LineReader {
  private readonly lines: AsyncGenerator<string>;
  private readonly queue: string[] = [];

  constructor(chunks: AsyncIterable<string>) {
    this.lines = textLines(chunks, STREAM_LIMIT);
  }

  push(lines: string[]): void {
    this.queue.unshift(...lines);
  }

  async next(): Promise<string | null> {
    if (this.queue.length > 0) return this.queue.shift()!;
    const next = await this.lines.next();
    return next.done ? null : next.value;
  }

  async close(): Promise<void> {
    try {
      await this.lines.return(undefined);
    } catch {
      // the stream may already be finished or errored
    }
  }
}

function frontmatterOpen(line: string): boolean {
  return /^(---|\+\+\+)[ \t]*$/.test(line);
}

function frontmatterMarker(line: string): string {
  return line.replace(/[ \t]+$/, "");
}

function headingIn(line: string): string | null {
  const heading = /^ {0,3}#[ \t]+(.+)$/.exec(line);
  return heading ? heading[1]!.trim() : null;
}

/**
 * The page title comes from the first ATX heading, scanned within a bounded
 * prefix of the document; the body is read a second time and streamed.
 */
export async function markdownTitle(file: string, fallback: string): Promise<string> {
  const reader = new LineReader(textChunks(file));
  try {
    let scanned = 0;
    const first = await reader.next();
    if (first === null) return fallback;
    let start = first;
    if (frontmatterOpen(first)) {
      const marker = frontmatterMarker(first);
      const collected = [first];
      let size = first.length;
      let found = false;
      while (size < FRONTMATTER_LIMIT) {
        const line = await reader.next();
        if (line === null) break;
        collected.push(line);
        size += line.length + 1;
        if (frontmatterMarker(line) === marker) {
          found = true;
          break;
        }
      }
      if (found) {
        scanned = size;
        start = (await reader.next()) ?? "";
      } else {
        // An unclosed marker is body text, not frontmatter.
        for (const line of collected) {
          scanned += line.length + 1;
          if (scanned > STREAM_LIMIT) return fallback;
          const heading = headingIn(line);
          if (heading !== null) return heading;
        }
        start = "";
      }
    }
    if (start !== "") {
      scanned += start.length + 1;
      const heading = headingIn(start);
      if (heading !== null) return heading;
    }
    while (true) {
      if (scanned > STREAM_LIMIT) return fallback;
      const line = await reader.next();
      if (line === null) return fallback;
      scanned += line.length + 1;
      const heading = headingIn(line);
      if (heading !== null) return heading;
    }
  } finally {
    await reader.close();
  }
}

/**
 * The Markdown body streamed block by block. Fenced code is tracked so blank
 * lines inside it stay in one block; each block is parsed, sanitised and
 * highlighted as before. A reference-style link defined later in the document
 * cannot resolve in an earlier block: that is the price of not holding the
 * whole document in memory.
 */
export async function* markdownChunks(
  file: string,
  transform?: (html: string) => string,
): AsyncGenerator<string> {
  const reader = new LineReader(textChunks(file));
  try {
    const first = await reader.next();
    if (first === null) return;
    if (frontmatterOpen(first)) {
      const marker = frontmatterMarker(first);
      const collected = [first];
      let size = first.length;
      let found = false;
      while (size < FRONTMATTER_LIMIT) {
        const line = await reader.next();
        if (line === null) break;
        collected.push(line);
        size += line.length + 1;
        if (frontmatterMarker(line) === marker) {
          found = true;
          break;
        }
      }
      if (found) {
        const language = marker === "+++" ? "toml" : "yaml";
        const block = collected.join("\n");
        const pre = `<pre><code class="language-${language}">${highlight(block, language)}</code></pre>`;
        yield transform ? transform(pre) : pre;
      } else {
        reader.push(collected);
      }
    } else {
      reader.push([first]);
    }

    const render = (lines: string[]): string => {
      const html = renderMarkdown(lines.join("\n"));
      return transform ? transform(html) : html;
    };
    let block: string[] = [];
    let blockSize = 0;
    // A blank line does not end a list, blockquote, indented code block or
    // multi-line HTML block: hold the blanks until the next real line says
    // whether it continues, so loose lists, code blocks and HTML stay whole.
    let pendingBlanks = 0;
    const QUOTE = /^ {0,3}>/;
    const LIST = /^ {0,3}(?:[-+*]|\d{1,9}[.)])(?:[ \t]|$)/;
    const INDENT = /^(?: {4}|\t)/;
    const LIST_CONTINUATION = /^(?: {2,}|\t)/;
    type Container = "quote" | "list" | "indent" | null;
    const blockContainer = (line: string): Container =>
      QUOTE.test(line)
        ? "quote"
        : LIST.test(line)
          ? "list"
          : INDENT.test(line)
            ? "indent"
            : null;
    const continuesContainer = (kind: NonNullable<Container>, line: string): boolean =>
      kind === "quote"
        ? QUOTE.test(line)
        : kind === "list"
          ? LIST.test(line) || LIST_CONTINUATION.test(line)
          : INDENT.test(line);
    // CommonMark HTML block types 1-5 continue across blank lines until their
    // closing marker (types 6-7 end at the blank line, which needs no tracking).
    const HTML_BLOCKS: [RegExp, RegExp][] = [
      [/^ {0,3}<(?:script|pre|style|textarea)(?:[\s>]|$)/i, /<\/(?:script|pre|style|textarea)>/i],
      [/^ {0,3}<!--/, /-->/],
      [/^ {0,3}<\?/, /\?>/],
      [/^ {0,3}<!\[CDATA\[/, /\]\]>/],
      [/^ {0,3}<![A-Za-z]/, />/],
    ];
    const htmlBlockClose = (line: string): RegExp | null => {
      for (const [open, close] of HTML_BLOCKS) {
        if (open.test(line)) return close.test(line) ? null : close;
      }
      return null;
    };
    let container: Container = null;
    let htmlClose: RegExp | null = null;
    // A block is flushed at 256 KiB even without a blank line, and an open fence
    // is closed and reopened so a huge paragraph or code block cannot sit in memory
    // until EOF.
    const BLOCK_LIMIT = STREAM_LIMIT;
    const take = (): string => {
      const html = render(block);
      block = [];
      blockSize = 0;
      pendingBlanks = 0;
      container = null;
      htmlClose = null;
      return html;
    };
    let fence: { char: string; length: number; opening: string } | null = null;
    while (true) {
      const line = await reader.next();
      if (line === null) break;
      const fenceLine = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
      if (fence !== null) {
        const open = fence;
        if (block.length === 0) {
          block.push(open.opening);
          blockSize = open.opening.length + 1;
        }
        block.push(line);
        blockSize += line.length + 1;
        const closed =
          fenceLine !== null &&
          fenceLine[1]![0] === open.char &&
          fenceLine[1]!.length >= open.length &&
          fenceLine[2]!.trim() === "";
        if (closed) fence = null;
        if (blockSize >= BLOCK_LIMIT) {
          if (closed) {
            yield take();
          } else {
            yield render([...block, open.char.repeat(open.length)]);
            block = [];
            blockSize = 0;
            pendingBlanks = 0;
            container = null;
            htmlClose = null;
          }
        }
        continue;
      }
      if (line.trim() === "") {
        if (block.length > 0) pendingBlanks++;
        continue;
      }
      if (pendingBlanks > 0 && block.length > 0) {
        const kept =
          htmlClose !== null || (container !== null && continuesContainer(container, line));
        if (!kept) {
          yield take();
        } else {
          // Keep the exact blank run (a <pre> or indented code block shows it),
          // bounded by the same block limit as any other content.
          const blanks = Math.min(pendingBlanks, BLOCK_LIMIT - blockSize);
          for (let i = 0; i < blanks; i++) block.push("");
          blockSize += blanks;
          pendingBlanks = 0;
        }
      } else if (pendingBlanks > 0) {
        pendingBlanks = 0;
      }
      if (fenceLine !== null) {
        fence = { char: fenceLine[1]![0]!, length: fenceLine[1]!.length, opening: line };
        block.push(line);
        blockSize += line.length + 1;
        continue;
      }
      if (/^ {0,3}#{1,6}[ \t]/.test(line) && block.length > 0) {
        yield take();
      }
      if (block.length === 0) container = blockContainer(line);
      // Types 1-5 can start mid-block (after a paragraph, without a blank
      // line), so look for an opening marker on every line.
      if (htmlClose === null) {
        htmlClose = htmlBlockClose(line);
      } else if (htmlClose.test(line)) {
        htmlClose = null;
      }
      block.push(line);
      blockSize += line.length + 1;
      if (blockSize >= BLOCK_LIMIT) yield take();
    }
    if (block.length > 0) yield take();
  } finally {
    await reader.close();
  }
}
