// Page-level concerns: the response headers every route shares, the policy of a
// served HTML file, the single generated page shell and the pages built on it -
// a directory index, a rendered Markdown document and (in viewers.ts) the
// code/text viewer.

import { readdirSync, statSync } from "node:fs";
import type { Dirent } from "node:fs";
import { dirname, join, relative } from "node:path";
import { assetUrl } from "./assets.ts";
import { highlight } from "./highlight.ts";
import { escapeHtml } from "./html.ts";
import { canonicalPath, encodePath } from "./shared.ts";

export { escapeHtml } from "./html.ts";

/**
 * The policy of a served HTML file. A single-file report or dashboard often
 * pulls its charting library from a CDN while it loads, so https: is an
 * admitted script source; the price is that such a script runs with the entry's
 * origin and can read every file it serves. object-src stays 'none' and both
 * base-uri and form-action stay 'self'. Generated pages do not use this string
 * — they carry pageCsp(), which allows no remote script.
 */
export const FILE_CSP =
  "script-src 'self' 'unsafe-inline' https:; object-src 'none'; base-uri 'self'; form-action 'self'";

/**
 * The schemes a URL attribute may keep, one list per attribute. The page's own
 * client script filters the rendered svg through the same table, so the
 * server-side and client-side allowlists cannot drift apart.
 */
export const URL_SCHEMES: Record<string, string[]> = {
  href: ["http:", "https:", "mailto:", "tel:"],
  src: ["http:", "https:", "data:"],
};

/**
 * A file in a served tree is content, not a document we wrote: the parser lets
 * a javascript: target through, so every URL attribute leaves through this
 * allowlist. The value is normalised first, because browsers strip whitespace
 * and control characters and decode entities before parsing a scheme.
 */
export function safeUrl(attr: string, raw: string): string {
  const probe = raw
    .replace(/&(?:amp|#0*38|#x0*26);/gi, "&")
    .replace(/&(?:colon|#0*58|#x0*3a);/gi, ":")
    .replace(/&(?:tab|newline|#0*9|#x0*9|#0*10|#x0*a);/gi, "")
    .replace(/[\u0000-\u0020\u007f]/g, "");
  const m = /^([a-z][a-z0-9+.-]*):/i.exec(probe);
  const allowed = URL_SCHEMES[attr] ?? URL_SCHEMES.href!;
  if (!m || allowed.includes(m[1]!.toLowerCase() + ":")) return raw;
  return "#";
}

/**
 * Every attribute that can carry a URL, whatever quoting the parser chose: an
 * unquoted or single-quoted value must not slip past the allowlist just because
 * it is not the shape a well-behaved serialiser emits. `srcset` is absent on
 * purpose — Bun's Markdown output never produces one, and half-parsing a
 * candidate list would be worse than not touching it.
 */
const URL_ATTRIBUTE =
  /\b(href|src|action|formaction|poster|background|xlink:href)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;

/**
 * Elements that execute code or embed another document. A page built here
 * never needs one, and an output that carries one is not trusted markup: the
 * whole element goes, body included. `<style>` belongs here too: a rule can
 * hide the change banner or lay the document out over itself, and our own
 * stylesheet is inlined by the shell, not carried by file content.
 */
const ACTIVE_ELEMENTS = ["script", "iframe", "object", "embed", "applet", "frame", "frameset", "style"];

/**
 * Elements that carry no body but act on the document: a `meta` refresh
 * navigates the reader away and a `link` loads a stylesheet or prefetches a
 * URL. Only the tag goes, because there is no body to take with it.
 */
const VOID_ELEMENTS = ["meta", "link"];

function stripActive(html: string): string {
  let out = html;
  for (const tag of ACTIVE_ELEMENTS) {
    // The pair first: a script's body is not markup and goes with its tags.
    out = out.replace(new RegExp("<" + tag + "\\b[^>]*>[\\s\\S]*?<\\/" + tag + "\\s*>", "gi"), "");
    // An unclosed one runs to the end: everything after it was its body.
    out = out.replace(new RegExp("<" + tag + "\\b[\\s\\S]*$", "i"), "");
    // Whatever is left is a stray close tag.
    out = out.replace(new RegExp("<\\/?" + tag + "\\b[^>]*>", "gi"), "");
  }
  for (const tag of VOID_ELEMENTS) {
    out = out.replace(new RegExp("<" + tag + "\\b[^>]*>", "gi"), "");
  }
  return out;
}

/** One tag: its name, the attribute text and an optional self-closing slash. */
const TAG = /^<([a-zA-Z][^\s/>]*)([\s\S]*?)(\/?)>$/;

/**
 * An event handler attribute runs code on a DOM event. It only counts inside a
 * tag: prose that happens to write `onerror=` around a word is a text node, and
 * cutting the pattern out of the whole document ate the words beside it.
 */
function stripEventAttributes(tag: string): string {
  const parsed = TAG.exec(tag);
  if (parsed === null) return tag;
  const [, name, body, selfClose] = parsed;
  const kept: string[] = [];
  // Another attribute's value may contain the name, so this walks the tag's
  // attributes rather than searching the string for "on…=".
  const attribute = /([^\s/>=]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>]*))?/g;
  for (let match = attribute.exec(body!); match !== null; match = attribute.exec(body!)) {
    if (!/^on/i.test(match[1]!)) kept.push(match[0]);
  }
  return "<" + name + (kept.length > 0 ? " " + kept.join(" ") : "") + (selfClose ? "/" : "") + ">";
}

/**
 * Applies `map` to every tag and to nothing else. A tag ends at the first `>`
 * outside a quoted value, the way a parser reads one; a `<` that cannot begin a
 * tag — a stray comparison in a text node — is left where it is.
 */
function mapTags(html: string, map: (tag: string) => string): string {
  let out = "";
  let cursor = 0;
  while (cursor < html.length) {
    const open = html.indexOf("<", cursor);
    if (open === -1) break;
    if (!/[a-z!/?]/i.test(html[open + 1] ?? "")) {
      out += html.slice(cursor, open + 1);
      cursor = open + 1;
      continue;
    }
    let end = open + 1;
    let quote = "";
    for (; end < html.length; end++) {
      const char = html[end]!;
      if (quote !== "") {
        if (char === quote) quote = "";
      } else if (char === '"' || char === "'") {
        quote = char;
      } else if (char === ">") {
        break;
      }
    }
    if (end >= html.length) break;
    out += html.slice(cursor, open) + map(html.slice(open, end + 1));
    cursor = end + 1;
  }
  return out + html.slice(cursor);
}

/**
 * A tag's attributes with its event handlers gone and every URL rewritten. The
 * URL filter runs per tag for the same reason the handler filter does: a text
 * node that prints `href="…"` must survive as text.
 */
function safeAttributes(tag: string): string {
  return stripEventAttributes(tag).replace(
    URL_ATTRIBUTE,
    (
      _match: string,
      attr: string,
      _quoted: string,
      doubleQuoted: string | undefined,
      singleQuoted: string | undefined,
      bare: string | undefined,
    ) => {
      const name = attr.toLowerCase();
      const value = doubleQuoted ?? singleQuoted ?? bare ?? "";
      const quote = singleQuoted === undefined ? '"' : "'";
      return `${name}=${quote}${safeUrl(name, value)}${quote}`;
    },
  );
}

export function sanitizeHtml(html: string): string {
  return mapTags(stripActive(html), safeAttributes);
}

const PAGE_FONT =
  '-apple-system, "Segoe UI", Helvetica, Arial, "PingFang SC", "Microsoft YaHei", sans-serif';
const PAGE_MONO = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";

// One stylesheet for every generated page, inlined: a page must not fetch a
// stylesheet, and style-src therefore allows only inline rules. The Markdown
// rules are GitHub light (highlight.js github.css token values carried under
// Prism class names); the directory rules only touch their own class names.
const PAGE_CSS = `
:root { color-scheme: light;
  --pele-font: ${PAGE_FONT}; --pele-font-mono: ${PAGE_MONO}; }
* { box-sizing: border-box; }
body { margin: 0; background: #fff; color: #24292e;
  font: 16px/1.6 ${PAGE_FONT}; }
main { max-width: 860px; margin: 0 auto; padding: 32px 24px 64px; }
h1, h2 { border-bottom: 1px solid #d1d9e0; padding-bottom: .3em; }
h1, h2, h3, h4, h5, h6 { line-height: 1.25; margin: 1.5em 0 .6em; }
a { color: #0969da; text-decoration: none; }
a:hover { text-decoration: underline; }
code, pre { font-family: ${PAGE_MONO}; }
code { background: #f6f8fa; padding: .2em .4em; border-radius: 6px; font-size: 85%; }
pre { background: #f6f8fa; border: 1px solid #d1d9e0; border-radius: 6px; padding: 16px; overflow: auto; }
pre code { background: none; padding: 0; font-size: 85%; }
table { border-collapse: collapse; margin: 1em 0; }
th, td { border: 1px solid #d1d9e0; padding: 6px 13px; }
tr:nth-child(2n) { background: #f6f8fa; }
blockquote { margin: 0 0 1em; padding: 0 1em; color: #59636e; border-left: .25em solid #d1d9e0; }
img { max-width: 100%; }
hr { border: 0; border-top: 1px solid #d1d9e0; margin: 24px 0; }
/* GitHub light syntax tokens (highlight.js github.css values, Prism class names) */
.token.comment, .token.prolog, .token.doctype, .token.cdata { color: #6a737d; }
.token.punctuation { color: #24292e; }
.token.keyword, .token.atrule, .token.important, .token.deleted { color: #d73a49; }
.token.function, .token.class-name { color: #6f42c1; }
.token.number, .token.boolean, .token.constant, .token.symbol, .token.attr-name, .token.operator, .token.variable { color: #005cc5; }
.token.string, .token.char, .token.regex, .token.url { color: #032f62; }
.token.builtin { color: #e36209; }
.token.tag, .token.selector, .token.inserted { color: #22863a; }
/* mermaid (pele) diagrams */
.diagram { margin: 1em 0; }
p.diagram-error { margin: 0 0 1em; color: #59636e; font: 85%/1.6 ${PAGE_MONO}; }
/* a skill's frontmatter, rendered as a metadata card */
header.frontmatter { margin: 0 0 32px; padding: 14px 18px; border: 1px solid #d1d9e0;
  border-radius: 8px; background: #f6f8fa; }
header.frontmatter .frontmatter-name { margin: 0 0 4px; font: 600 13px/1.4 ${PAGE_MONO}; color: #59636e; }
header.frontmatter h1 { margin: 0 0 6px; padding: 0; border: 0; font-size: 26px; }
header.frontmatter .frontmatter-description { margin: 0; font-size: 14px; line-height: 1.6;
  color: #59636e; white-space: pre-wrap; }
header.frontmatter dl { display: grid; grid-template-columns: max-content 1fr; gap: 4px 14px;
  margin: 12px 0 0; padding-top: 12px; border-top: 1px solid #d1d9e0; font-size: 13px; }
header.frontmatter dt { color: #59636e; }
header.frontmatter dd { margin: 0; font-family: ${PAGE_MONO}; white-space: pre-wrap; word-break: break-word; }
/* landing page: the reason comes first, the guidance after */
.notice { margin: 0 0 28px; padding: 14px 18px; border: 1px solid #d4a72c;
  border-left: 4px solid #d4a72c; border-radius: 8px; background: #fff8c5; }
.notice p { margin: 0; }
.notice .notice-title { margin: 0 0 4px; font-weight: 600; font-size: 15px; }
.notice .notice-detail { font-size: 14px; line-height: 1.5; }
.notice code { background: #ffffffb3; word-break: break-all; }
/* directory index */
main > h1.path { margin: 0 0 16px; border: 0; padding: 0;
  font: 600 14px/1.4 ${PAGE_MONO}; word-break: break-all; }
pre.listing { font: 13px/1.5 ${PAGE_MONO}; white-space: pre; }
pre.listing a { color: #24292e; text-decoration: none; }
pre.listing a.dir { color: #0969da; font-weight: 600; }
pre.listing a:hover { text-decoration: underline; }
pre.listing .hid { opacity: .55; }
p.empty { color: #59636e; }
/* code and text viewer: two pre columns, both never wrapping, so a number
   stays beside its line however far the code scrolls */
div.code { display: grid; grid-template-columns: max-content max-content;
  align-items: start; overflow: auto; border: 1px solid #d1d9e0;
  border-radius: 6px; background: #f6f8fa; }
div.code pre { margin: 0; border: 0; border-radius: 0; background: none; overflow: visible;
  padding: 12px 0; font: 13px/1.5 ${PAGE_MONO}; white-space: pre; tab-size: 4; }
div.code pre.gutter { position: sticky; left: 0; z-index: 1; padding: 12px 10px 12px 14px;
  text-align: right; color: #8c959f; background: #f6f8fa; border-right: 1px solid #d1d9e0;
  user-select: none; }
div.code pre.source { padding: 12px 16px 12px 14px; }
div.code code { background: none; padding: 0; border-radius: 0; font-size: inherit; }
/* a csv table: the head sticks while the rows scroll, and a wide or long cell
   scrolls inside the table instead of pushing the page sideways */
div.table { margin: 1em 0; max-height: 80vh; overflow: auto; }
div.table table { margin: 0; }
div.table th { position: sticky; top: 0; z-index: 1; background: #f6f8fa; text-align: left; }
div.table td { max-width: 42em; vertical-align: top; white-space: pre-wrap; word-break: break-word; }
p.note { color: #59636e; font-size: 14px; }
/* the change banner: fixed, so a notice never moves the document */
#openx-banner { position: fixed; top: 0; left: 0; right: 0; z-index: 2147483647;
  display: none; gap: 12px; align-items: center; justify-content: center;
  padding: 8px 14px; background: #fff8c5; border-bottom: 1px solid #d4a72c;
  color: #24292e; font: 13px/1.4 ${PAGE_FONT}; box-shadow: 0 1px 4px rgba(0, 0, 0, .12); }
#openx-banner.show { display: flex; }
#openx-banner button { font: inherit; padding: 2px 10px; border: 1px solid #d4a72c;
  border-radius: 6px; background: #fff; color: #24292e; cursor: pointer; }
#openx-banner button:hover { background: #fffdf0; }
/* svg wrapper: the file is referenced as an image, so it is centred and fits
   the viewport instead of scrolling the page */
figure.svg { display: flex; align-items: center; justify-content: center; margin: 0;
  padding: 24px; min-height: 60vh; background: #f6f8fa; border: 1px solid #d1d9e0;
  border-radius: 6px; }
figure.svg img { max-width: 100%; max-height: 80vh; width: auto; height: auto; }
p.svg-note { margin: 12px 0 0; color: #59636e; font-size: 13px; }
/* notebook: one block per cell, its outputs framed so a long one stays bounded.
   The cell classes are prefixed so they cannot collide with the code viewer. */
div.cell { margin: 0 0 18px; }
div.cell.cell-code pre.source { margin: 0; }
div.cell pre.output { margin: 8px 0 0; }
div.cell pre.output.stream.stderr, div.cell pre.output.error { color: #a40e26; }
div.cell pre.output.error { background: #fff5f5; border-color: #f0c0c4; }
div.cell div.output.html { margin: 8px 0 0; padding: 0 12px; border: 1px solid #d1d9e0;
  border-radius: 6px; overflow: auto; }
div.cell img.output { display: block; margin: 8px 0 0; border: 1px solid #d1d9e0;
  border-radius: 6px; }
div.cell details.fold { margin: 8px 0 0; }
div.cell details.fold > summary { color: #59636e; font-size: 13px; cursor: pointer; }
div.cell details.fold > summary:hover { color: #24292e; }
`;

export interface PageCspOptions {
  nonce: string;
  /** Markdown documents may reference remote images, so diagram icons load. */
  images?: boolean;
}

/**
 * The CSP every generated page shares. A page carries only our own markup plus
 * inline styles, so nearly everything is off; script-src keeps 'self' for the
 * embedded assets of ticket 07 and the nonce for the inline boot, and
 * connect-src 'self' is the change stream of ticket 08.
 */
export function pageCsp({ nonce, images = false }: PageCspOptions): string {
  return [
    "default-src 'none'",
    "img-src 'self' data:" + (images ? " https: http:" : ""),
    "media-src 'self' data:",
    "style-src 'unsafe-inline'",
    `script-src 'self' 'nonce-${nonce}'`,
    "connect-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
}

export interface StreamScriptInput {
  /** The entry the page belongs to. */
  id: string;
  /** The page's own path relative to the served root, percent-encoded. */
  path: string;
  /** A directory index hears everything under `path`; a document only its subtree and ancestors. */
  index: boolean;
}

/**
 * The change-stream client both generated pages share: a fixed banner, no
 * automatic reload, a visibility gate that releases the stream while the tab is
 * hidden, a probe that separates expired / gone / unreachable, and a 5 s poll
 * fallback when the daemon already holds its four streams.
 */
export function streamScript({ id, path, index }: StreamScriptInput): string {
  return CLIENT_CODE.replace("__ID__", JSON.stringify(id))
    .replace("__DOC__", JSON.stringify(path))
    .replace("__INDEX__", index ? "true" : "false");
}

const CLIENT_CODE = String.raw`(function () {
  var ID = __ID__, DOC = __DOC__, INDEX = __INDEX__;
  var counter = 0, seen = false, stream = null, pollTimer = null;
  var finished = false, declined = false;
  var bar = null, message = null, reload = null;

  function make(tag, text) {
    var node = document.createElement(tag);
    if (text) node.textContent = text;
    return node;
  }

  // A dismissed banner stays down until the next event; a change never reloads
  // the page by itself.
  function show(text, canReload) {
    message.textContent = text;
    reload.style.display = canReload ? "" : "none";
    bar.classList.add("show");
  }

  function build() {
    bar = make("div", "");
    bar.id = "openx-banner";
    bar.setAttribute("role", "status");
    bar.setAttribute("aria-live", "polite");
    message = make("span", "");
    reload = make("button", "Reload");
    reload.type = "button";
    reload.addEventListener("click", function () {
      try {
        sessionStorage.setItem("openx-scroll:" + location.pathname, String(window.scrollY));
      } catch (error) {}
      location.reload();
    });
    var dismiss = make("button", "Dismiss");
    dismiss.type = "button";
    dismiss.setAttribute("aria-label", "Dismiss");
    dismiss.addEventListener("click", function () {
      bar.classList.remove("show");
    });
    bar.appendChild(message);
    bar.appendChild(reload);
    bar.appendChild(dismiss);
    document.body.insertBefore(bar, document.body.firstChild);
    // A reload keeps the reader where they were: the position was saved on the
    // way into the reload, and is restored here on the way out.
    try {
      var saved = sessionStorage.getItem("openx-scroll:" + location.pathname);
      if (saved !== null) window.scrollTo(0, Number(saved));
      sessionStorage.removeItem("openx-scroll:" + location.pathname);
    } catch (error) {}
  }

  // A document hears about itself and its ancestors; a directory index hears
  // about everything under the directory it lists. An empty path is the entry
  // root, which concerns every page in it.
  function concerns(path) {
    if (path === "" || path === DOC) return true;
    if (DOC === "") return true;
    if (path.indexOf(DOC + "/") === 0) return true;
    return !INDEX && DOC.indexOf(path + "/") === 0;
  }

  function counted(event) {
    seen = true;
    var id = Number(event.lastEventId);
    if (!isNaN(id) && id > counter) counter = id;
  }

  function closeStream() {
    if (stream === null) return;
    var closing = stream;
    stream = null;
    try {
      closing.close();
    } catch (error) {}
  }

  function change(event) {
    counted(event);
    var payload = {};
    try {
      payload = JSON.parse(event.data || "{}");
    } catch (error) {}
    if (typeof payload.path !== "string") return;
    if (concerns(payload.path)) show("File changed ·", true);
  }

  function replay(event) {
    counted(event);
    show("File changed ·", true);
  }

  function closed(event) {
    counted(event);
    finished = true;
    closeStream();
    if (pollTimer !== null) clearTimeout(pollTimer);
    pollTimer = null;
    show("Entry closed", false);
  }

  // The daemon declined a fifth stream: stop holding one, ignore the error the
  // close would otherwise look like, and fall back to a short request.
  function poll(event) {
    counted(event);
    // Closing an EventSource raises no error, but if one arrives it belongs to
    // a stream the daemon declined, not to a stream that failed.
    declined = true;
    closeStream();
    schedule(0);
  }

  function failed() {
    if (declined) {
      declined = false;
      return;
    }
    closeStream();
    if (finished) return;
    probe();
  }

  // One reading of an answer, shared by the probe and the poll: an expired
  // token is 403, a dropped entry 404, a redirect still means a live daemon,
  // and anything else that is not ok means it stopped. An empty string means
  // the page may carry on.
  function verdict(response) {
    if (response.status === 403) {
      finished = true;
      return "URL expired · re-run the openx command";
    }
    if (response.status === 404) {
      finished = true;
      return "no longer served";
    }
    if (response.ok || (response.status >= 300 && response.status < 400)) return "";
    return "server stopped · re-run the openx command";
  }

  // A dropped stream is ambiguous: the daemon may be gone, the tab may have
  // been asleep, or the token may be stale. One probe with a 3 s timeout tells
  // the three apart, and the answer decides the state the reader sees.
  function probe() {
    var done = false;
    var timer = setTimeout(function () {
      if (done) return;
      done = true;
      show("server stopped · re-run the openx command", false);
    }, 3000);
    fetch(location.href, { cache: "no-store", credentials: "same-origin", redirect: "follow" })
      .then(function (response) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        var text = verdict(response);
        if (text === "") connect();
        else show(text, false);
      })
      .catch(function () {
        if (done) return;
        done = true;
        clearTimeout(timer);
        show("server stopped · re-run the openx command", false);
      });
  }

  function schedule(delay) {
    if (pollTimer !== null) clearTimeout(pollTimer);
    pollTimer = setTimeout(pollOnce, delay === undefined ? 5000 : delay);
  }

  function pollOnce() {
    pollTimer = null;
    if (finished || document.visibilityState !== "visible") return;
    fetch("/__events/" + ID + "?last=" + counter, {
      cache: "no-store",
      credentials: "same-origin",
    })
      .then(function (response) {
        var text = verdict(response);
        if (text !== "") {
          show(text, false);
          return null;
        }
        return response.text();
      })
      .then(function (body) {
        if (body === null || body === undefined) return;
        // Not seen: that name is the outer "has this page ever received an
        // event" flag, which the reconnect query depends on.
        var latest = -1;
        var idPattern = /(?:^|\n)id: (\d+)/g;
        var hit;
        while ((hit = idPattern.exec(body)) !== null) latest = Number(hit[1]);
        if (latest > counter) {
          counter = latest;
          seen = true;
        }
        if (/(?:^|\n)event: replay/.test(body)) show("File changed ·", true);
        if (/(?:^|\n)event: closed/.test(body)) {
          finished = true;
          closeStream();
          show("Entry closed", false);
          return;
        }
        schedule(5000);
      })
      .catch(function () {
        if (!finished) show("server stopped · re-run the openx command", false);
      });
  }

  // A freshly constructed EventSource cannot send Last-Event-ID, so the counter
  // it had seen travels in the query string.
  function connect() {
    if (finished || document.visibilityState !== "visible") return;
    if (pollTimer !== null) clearTimeout(pollTimer);
    pollTimer = null;
    closeStream();
    // The first connection has seen nothing, so it sends no counter: a replay
    // would raise a banner over content that was just rendered. Every later
    // connection carries the last id it saw, because a fresh EventSource
    // cannot send Last-Event-ID.
    var query = seen ? "?last=" + counter : "";
    stream = new EventSource("/__events/" + ID + query);
    stream.addEventListener("sync", counted);
    stream.addEventListener("change", change);
    stream.addEventListener("replay", replay);
    stream.addEventListener("closed", closed);
    stream.addEventListener("poll", poll);
    stream.addEventListener("error", failed);
  }

  // Hiding the tab releases the stream, which is what lets an idle daemon exit;
  // showing it again reconnects carrying the last counter it saw.
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "visible") {
      if (!finished) connect();
      return;
    }
    closeStream();
    if (pollTimer !== null) clearTimeout(pollTimer);
    pollTimer = null;
  });

  function boot() {
    build();
    connect();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();`;

export interface GeneratedPageInput {
  title: string;
  /** Page content, placed inside <main>. Built by the caller, already escaped. */
  body: string;
  /**
   * The inline script slot. A generated page always has exactly one inline
   * script carrying the same nonce as its CSP; ticket 07 mounts diagrams
   * through it and ticket 08 opens the change stream through it.
   */
  nonce?: string;
  /** The inline script body; empty for a page that only reserves the slot. */
  script?: string;
  /** Embedded asset names to load, deferred, from this build's own origin. */
  assets?: string[];
}

/**
 * The one document shell every generated page is built from: the doctype, the
 * viewport, the title, the shared stylesheet and the nonced script slot. A page
 * without a nonce omits the slot (only unit callers do that).
 */
export function generatedPage({
  title,
  body,
  nonce,
  script = "",
  assets = [],
}: GeneratedPageInput): string {
  return [
    '<!doctype html><html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(title)}</title><style>${PAGE_CSS}</style>`,
    // The inline script comes before the deferred bundles: the nonce and the
    // durable 'self' in script-src authorise this order. The change-stream and
    // diagram boots wait for DOMContentLoaded, so running here is safe for them.
    nonce ? `<script nonce="${escapeHtml(nonce)}">${script}</script>` : "",
    ...assets.map((name) => `<script src="${assetUrl(name)}" defer></script>`),
    `</head><body><main>${body}</main></body></html>`,
  ].join("");
}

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
      const line = error && error.line ? " (line " + error.line + ")" : "";
      const message = String((error && error.message) || error || "unknown error").split("\\n")[0];
      note.textContent = "Mermaid render failed" + line + ": " + message;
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

export interface MarkdownPageInput {
  /** The Markdown source, read by the caller. */
  source: string;
  /** The file name, used as the title when the document has no heading. */
  name: string;
  nonce: string;
  /** The entry the document is served under; without it there is no stream. */
  id?: string;
  /** The document's path relative to the served root, percent-encoded. */
  path?: string;
}

interface FrontmatterField {
  key: string;
  value: string;
  /** A list or nested map followed the key: its text is not a scalar value. */
  nested?: boolean;
}

/** Only a SKILL.md opens with frontmatter; any other Markdown starts as prose. */
function isSkillFile(name: string): boolean {
  return name.toLowerCase() === "skill.md";
}

/**
 * Splits a leading YAML frontmatter block into its top-level keys. This is not
 * a YAML parser: a value is one line, and indented lines under a key (a list or
 * a nested map) stay attached to it as text.
 */
function splitFrontmatter(source: string): { fields: FrontmatterField[]; body: string } | null {
  const block = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(source);
  if (!block) return null;
  const fields: FrontmatterField[] = [];
  for (const line of block[1]!.split(/\r?\n/)) {
    const pair = /^([A-Za-z0-9_.-]+):[ \t]*(.*)$/.exec(line);
    if (pair) {
      // A block scalar's marker is not text; its lines arrive indented below.
      const value = /^[|>][-+]?$/.test(pair[2]!.trim()) ? "" : unquote(pair[2]!);
      fields.push({ key: pair[1]!, value });
      continue;
    }
    const text = line.trim().replace(/^- /, "");
    const last = fields[fields.length - 1];
    if (last && text) {
      last.nested = true;
      last.value = last.value ? last.value + "\n" + text : text;
    }
  }
  return { fields, body: source.slice(block[0].length) };
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return JSON.parse(trimmed) as string;
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replace(/''/g, "'");
  }
  return trimmed;
}

/**
 * Frontmatter as the page's header: the name as its title when the body does
 * not already carry one, the description, then the remaining scalar keys. A
 * nested map or a list is only summarised by its key here, so those lines are
 * left out rather than dumped as a wall of text.
 */
function frontmatterCard(fields: FrontmatterField[], title: string): string {
  const value = (key: string) => fields.find((field) => field.key === key)?.value ?? "";
  const name = value("name");
  const description = value("description");
  // A body that already names itself keeps that heading; the id is a label.
  const label = title ? "" : name;
  const rest = fields.filter(
    (field) =>
      field.key !== "name" &&
      field.key !== "description" &&
      field.value &&
      !field.nested,
  );
  if (!title && !description && rest.length === 0) return "";
  return [
    '<header class="frontmatter">',
    title ? `<h1>${escapeHtml(title)}</h1>` : "",
    label ? `<p class="frontmatter-name">${escapeHtml(label)}</p>` : "",
    description ? `<p class="frontmatter-description">${escapeHtml(description)}</p>` : "",
    rest.length
      ? `<dl>${rest.map((field) => `<dt>${escapeHtml(field.key)}</dt><dd>${escapeHtml(field.value)}</dd>`).join("")}</dl>`
      : "",
    "</header>",
  ].join("");
}

/**
 * Renders a Markdown document server-side. Raw HTML blocks and spans are
 * escaped and every URL attribute passes the allowlist, because a .md file is
 * untrusted content that shares the daemon's origin and its token cookie.
 */
export function markdownPage({ source, name, nonce, id, path }: MarkdownPageInput): string {
  // A skill's frontmatter read as Markdown becomes prose, and its closing ---
  // turns the whole block into a setext heading. It becomes the page header
  // instead, and a body heading that only repeats the name is dropped.
  const skill = isSkillFile(name) ? splitFrontmatter(source) : null;
  const raw = skill ? skill.body : source;
  const heading = /^ {0,3}#[ \t]+(.+)$/m.exec(raw)?.[1]?.trim();
  const metaName = skill?.fields.find((field) => field.key === "name")?.value ?? "";
  const named = !!metaName && !!heading && heading.toLowerCase() === metaName.toLowerCase();
  const doc = named ? raw.replace(/^ {0,3}#[ \t]+.+\r?\n?/m, "") : raw;
  const title = metaName || heading || name;
  // The name is the card's heading when that leaves exactly one on the page.
  const cardTitle = metaName && (!heading || named) ? metaName : "";
  // The allowlist runs over the parsed document, before the highlight: Prism
  // escapes what it emits and adds nothing but its own token spans, while the
  // URL filter would rewrite a fence that merely prints `href="…"`.
  const body =
    (skill ? frontmatterCard(skill.fields, cardTitle) : "") +
    highlightFences(
      sanitizeHtml(Bun.markdown.html(doc, { noHtmlBlocks: true, noHtmlSpans: true })),
    );
  // One inline slot carries both boots: the diagram pass first, then the
  // change stream.
  const boot = id
    ? mermaidBoot() + "\n" + streamScript({ id, path: path ?? "", index: false })
    : mermaidBoot();
  return generatedPage({ title, body, nonce, script: boot, assets: ["pele.js"] });
}

export function baseHeaders(): Headers {
  const headers = new Headers();
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  return headers;
}

/** Percent-encode for RFC 5987 filename*, stricter than encodeURIComponent. */
export function percentEncodeFilename(name: string): string {
  return encodeURIComponent(name).replace(
    /['()*]/g,
    (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
  );
}

/** A quoted-string filename falls back to ASCII, so a pre-RFC 6266 client still
 * gets a name; `filename*` carries the real one for everything else. */
export function contentDisposition(inline: boolean, name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${percentEncodeFilename(name)}`;
}

// --- directory index ------------------------------------------------------

export interface DirectoryPageInput {
  /** The entry id, which every link is addressed by. */
  id: string;
  /** The entry's served root; request paths resolve against it. */
  root: string;
  /** The absolute directory to list. */
  dir: string;
  /** The page's script nonce; the daemon always supplies one. */
  nonce?: string;
}

interface Row {
  name: string;
  isDir: boolean;
  mode: string;
  nlink: number;
  owner: string;
  size: number;
  mtime: string;
  hidden: boolean;
  href: string;
}

function modeString(mode: number): string {
  const type = mode & 0o170000;
  const bit = (mask: number, letter: string) => (mode & mask ? letter : "-");
  return (
    (type === 0o040000 ? "d" : type === 0o120000 ? "l" : "-") +
    bit(0o400, "r") + bit(0o200, "w") + bit(0o100, "x") +
    bit(0o040, "r") + bit(0o020, "w") + bit(0o010, "x") +
    bit(0o004, "r") + bit(0o002, "w") + bit(0o001, "x")
  );
}

function fmtTime(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** An absolute /d/<id>/... link: percent-encoded per segment, slashed for dirs. */
function indexPath(id: string, root: string, target: string, isDir: boolean): string {
  const path = canonicalPath(`/d/${id}`, root, target);
  return isDir && !path.endsWith("/") ? path + "/" : path;
}

function rowFor(id: string, root: string, path: string, name: string, fallbackDir: boolean): Row {
  let isDir = fallbackDir;
  let mode = "??????????";
  let nlink = 0;
  let owner = "-";
  let size = 0;
  let mtime = "-";
  try {
    const stat = statSync(path);
    isDir = stat.isDirectory();
    mode = modeString(stat.mode);
    nlink = stat.nlink;
    owner = `${stat.uid}/${stat.gid}`;
    size = stat.size;
    mtime = fmtTime(stat.mtimeMs);
  } catch {
    // a broken symlink still lists, with its metadata unknown
  }
  return {
    name,
    isDir,
    mode,
    nlink,
    owner,
    size,
    mtime,
    hidden: name.startsWith("."),
    href: indexPath(id, root, path, isDir),
  };
}

function renderRow(row: Row): string {
  const cls = (row.isDir ? "dir" : "") + (row.hidden ? " hid" : "");
  const num = (v: number | string, width: number) => String(v).padStart(width);
  const label = row.isDir && row.name !== ".." ? row.name + "/" : row.name;
  const meta = `${row.mode} ${num(row.nlink, 3)} ${num(row.owner, 11)} ${num(row.size, 9)} ${row.mtime} `;
  return `<span class="${cls}">${meta}</span><a class="${cls}" href="${row.href}">${escapeHtml(label)}</a>`;
}

/**
 * An ls -al style index. An entry's root lists without a parent; every
 * directory below it starts with a ".." row, so a reader can walk back up.
 * Links are absolute and address the entry by id, not by a relative path.
 */
export function directoryPage({ id, root, dir, nonce }: DirectoryPageInput): string | null {
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }

  const rows = entries.map((entry) => rowFor(id, root, join(dir, entry.name), entry.name, entry.isDirectory()));
  rows.sort((a, b) => (a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const parent = dir === root ? null : rowFor(id, root, dirname(dir), "..", true);
  const listing = [...(parent ? [parent] : []), ...rows];
  const body =
    (listing.length ? '<pre class="listing">' + listing.map(renderRow).join("\n") + "</pre>" : "") +
    (rows.length === 0 ? '<p class="empty">empty</p>' : "");

  // A document's stream ignores events elsewhere; an index hears its whole
  // listing, which for the entry's root is the whole entry.
  const rel = dir === root ? "" : relative(root, dir).split("\\").join("/");
  const script = streamScript({ id, path: encodePath(rel), index: true });
  return generatedPage({
    title: dir,
    body: `<h1 class="path">${escapeHtml(dir)}</h1>${body}`,
    nonce,
    script,
  });
}

// --- landing page ---------------------------------------------------------

export type LandingKind = "home" | "not-found" | "bad-token" | "revoked";

export interface LandingPageInput {
  kind: LandingKind;
  nonce?: string;
  /** The path that missed, shown back so a reader can see what was asked for. */
  path?: string;
}

export const REPO_URL = "https://github.com/whinc/openx";

/**
 * What a browser sees when it lands on the daemon itself rather than on a
 * link: the port's root, an unknown path, a bad token, a closed entry. A local
 * tool has no crawler to answer, so this is always 200-shaped in content; the
 * status the caller pairs it with still tells the truth.
 */
export function landingPage({ kind, nonce, path }: LandingPageInput): string {
  // The page answers a question first: a reason that fits the case, in a
  // banner, before anything about the tool. Only then does it introduce itself
  // and hand out the ways in.
  const alert: Record<Exclude<LandingKind, "home">, { title: string; detail: string }> = {
    "not-found": {
      title: "Path not found",
      detail: "The path you asked for is not registered on this daemon.",
    },
    "bad-token": {
      title: "Token not accepted",
      detail:
        "This URL is missing its token, or the token is no longer valid. Re-run the command that printed this link to get a working one.",
    },
    revoked: {
      title: "Link unavailable",
      detail:
        "This link is no longer registered: it was closed, or the daemon that created it is gone. Run openx again to make a new one.",
    },
  };
  const notice =
    kind === "home"
      ? ""
      : [
          '<section class="notice" role="status">',
          `<p class="notice-title">${alert[kind].title}</p>`,
          `<p class="notice-detail">${alert[kind].detail}</p>`,
          kind === "not-found" && path
            ? `<p class="notice-detail">Requested: <code>${escapeHtml(path)}</code></p>`
            : "",
          "</section>",
        ].join("");
  const body = [
    notice,
    "<h1>openx</h1>",
    "<p>Turn a local file or directory into a temporary local URL the browser renders properly.</p>",
    kind === "home"
      ? '<p class="empty">The daemon is running. It serves the links openx prints; nothing else is registered at this address.</p>'
      : "",
    "<h2>Install</h2>",
    "<pre><code>bun install -g github:whinc/openx</code></pre>",
    "<h2>Use</h2>",
    "<pre><code>openx README.md\nopenx ./docs</code></pre>",
    `<p>Each command prints a link. Source and releases: <a href="${REPO_URL}">${REPO_URL.replace("https://", "")}</a>.</p>`,
  ].join("");
  return generatedPage({ title: "openx", body, nonce });
}
