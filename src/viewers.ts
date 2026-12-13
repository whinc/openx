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

export interface SvgPageInput {
  /** The file name: the title, the heading and the image's alt text. */
  name: string;
  nonce: string;
  /** The entry the document is served under; without it there is no stream. */
  id?: string;
  /** The file's path relative to the served root, percent-encoded. */
  path?: string;
}

/**
 * An SVG document as a page. The file is never read, rewritten or inlined: the
 * page holds one <img> pointing at the same URL, because an image context runs
 * none of the script an SVG may carry. Opened as a document it would be one,
 * with the entry's origin behind it; referenced as an image it is just pixels.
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

