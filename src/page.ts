// Page-level concerns: the response headers every route shares, the policy of a
// served HTML file, the single generated page shell and the pages built on it -
// a rendered Markdown document and (in viewers.ts) the code/text viewer. The
// directory page itself is a React component in ui/directory.tsx.

import { assetUrl } from "./assets.ts";
import type { Theme } from "./config.ts";
import { highlight } from "./highlight.ts";
import { escapeHtml } from "./html.ts";
import { getLanguage, t } from "./i18n.ts";
import { textChunks, textLines } from "./stream.ts";
import { TREE_GITIGNORE_EVENT, TREE_GITIGNORE_KEY, TREE_SETTINGS_EVENT } from "./tree-prefs.ts";
import type { BrowserTreeShell as FileTreeShell } from "./ui/browser.tsx";
import { SESSION_MENU_SCRIPT } from "./ui/sessions.tsx";

export { escapeHtml } from "./html.ts";

/** A byte count in the reader's words: "512 B", "2.6 KB", "1.0 MB". */
export function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(size < 10 * 1024 ? 1 : 0)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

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
function decodeUrlEntities(value: string): string {
  return value.replace(
    /&(?:#x([0-9a-f]+);?|#([0-9]+);?|(amp|colon|tab|newline));?/gi,
    (whole: string, hex: string | undefined, dec: string | undefined, name: string | undefined) => {
      if (hex !== undefined || dec !== undefined) {
        const code = parseInt(hex ?? dec ?? "", hex !== undefined ? 16 : 10);
        return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
      }
      switch (name?.toLowerCase()) {
        case "amp":
          return "&";
        case "colon":
          return ":";
        case "tab":
          return "\t";
        case "newline":
          return "\n";
        default:
          return whole;
      }
    },
  );
}

export function safeUrl(attr: string, raw: string): string {
  const probe = decodeUrlEntities(raw).replace(/[\u0000-\u0020\u007f]/g, "");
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
 * navigates the reader away, a `link` loads a stylesheet or prefetches a URL,
 * and a `base` rewrites where relative links and assets resolve. Only the tag
 * goes, because there is no body to take with it.
 */
const VOID_ELEMENTS = ["meta", "link", "base"];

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
 * An event handler attribute runs code on a DOM event, and a `style` attribute
 * can hide the banner or lay the document out over itself. They only count
 * inside a tag: prose that happens to write `onerror=` around a word is a text
 * node, and cutting the pattern out of the whole document ate the words beside
 * it.
 */
function stripUnsafeAttributes(tag: string): string {
  const parsed = TAG.exec(tag);
  if (parsed === null) return tag;
  const [, name, body, selfClose] = parsed;
  const kept: string[] = [];
  // Another attribute's value may contain the name, so this walks the tag's
  // attributes rather than searching the string for "on…=".
  const attribute = /([^\s/>=]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s>]*))?/g;
  for (let match = attribute.exec(body!); match !== null; match = attribute.exec(body!)) {
    const name = match[1]!.toLowerCase();
    if (!/^on/.test(name) && name !== "style") kept.push(match[0]);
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
 * A tag's attributes with its event handlers and style gone and every URL
 * rewritten. The URL filter runs per tag for the same reason the handler filter
 * does: a text node that prints `href="…"` must survive as text.
 */
function safeAttributes(tag: string): string {
  return stripUnsafeAttributes(tag).replace(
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

// DESIGN.md: GitHub product UI. Mona Sans VF is GitHub's web font, named first
// but never fetched: a local file browser must read the same offline, so it
// falls back to the system UI stack GitHub itself falls back to. The monospace
// stack is GitHub's own.
const PAGE_FONT =
  '"Mona Sans VF", "Mona Sans", -apple-system, system-ui, "Segoe UI", "Noto Sans", Helvetica, Arial, "PingFang SC", "Microsoft YaHei", sans-serif, "Apple Color Emoji", "Segoe UI Emoji"';
const PAGE_MONO = 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace';

// One stylesheet for every generated page, inlined: a page must not fetch a
// stylesheet, and style-src therefore allows only inline rules. The Markdown
// rules are GitHub light/dark tokens carried under Prism class names; the
// directory rules only touch their own class names.
const PAGE_CSS = `
:root { color-scheme: light;
  --bg: #ffffff; --surface: #f6f8fa; --surface-2: #eaeef2; --hover: #eaeef2;
  --text: #1f2328; --muted: #59636e; --line: #d1d9e0; --line-muted: #d1d9e0b3;
  --line-strong: #818b98;
  --selection: rgba(208, 215, 222, .32); --focus: #0969da; --card: #ffffff;
  --accent: #0969da; --code-bg: rgba(129, 139, 152, .12);
  --btn-bg: #f6f8fa; --btn-hover: #f3f4f6; --btn-border: #d1d9e0;
  --btn-primary-bg: #1f883d; --btn-primary-hover: #1a7f37; --btn-primary-text: #ffffff;
  --backdrop: rgba(31, 35, 40, .5);
  --shadow-sheet: 0 8px 24px rgba(140, 149, 159, .2);
  --shadow-banner: 0 1px 3px rgba(31, 35, 40, .12);
  --notice-bg: #fff8c5; --notice-line: rgba(212, 167, 44, .4); --notice-text: #7d4e00;
  --notice-hover: #fffdf0; --notice-code: rgba(255, 255, 255, .7);
  --error-bg: #ffebe9; --error-line: rgba(255, 129, 130, .4); --error-text: #d1242f;
  --token-comment: #6a737d; --token-keyword: #b31d28; --token-function: #6f42c1;
  --token-number: #005cc5; --token-string: #032f62; --token-builtin: #e36209; --token-tag: #22863a;
  --pele-bg: #ffffff; --pele-fg: #1f2328; --pele-muted: #59636e; --pele-line: #1f2328;
  --pele-surface: #f6f8fa; --pele-surface-alt: #eaeef2; --pele-border: #d1d9e0; --pele-accent: #0969da;
  --pele-font: ${PAGE_FONT}; --pele-font-mono: ${PAGE_MONO}; }
/* An explicit dark theme from config overrides the OS; auto follows it. */
:root[data-theme="dark"] { color-scheme: dark;
  --bg: #0d1117; --surface: #151b23; --surface-2: #21262d; --hover: #21262d;
  --text: #f0f6fc; --muted: #9198a1; --line: #3d444d; --line-muted: #3d444db3;
  --line-strong: #656c76;
  --selection: rgba(177, 186, 196, .12); --focus: #3094ff; --card: #151b23;
  --accent: #4493f8; --code-bg: rgba(101, 108, 118, .2);
  --btn-bg: #21262d; --btn-hover: #30363d; --btn-border: #3d444d;
  --btn-primary-bg: #238636; --btn-primary-hover: #2ea043; --btn-primary-text: #ffffff;
  --backdrop: rgba(1, 4, 9, .8);
  --shadow-sheet: 0 8px 24px rgba(1, 4, 9, .8);
  --shadow-banner: 0 1px 3px rgba(1, 4, 9, .6);
  --notice-bg: rgba(187, 128, 9, .15); --notice-line: rgba(187, 128, 9, .4); --notice-text: #d29922;
  --notice-hover: rgba(187, 128, 9, .25); --notice-code: rgba(255, 255, 255, .07);
  --error-bg: rgba(248, 81, 73, .1); --error-line: rgba(248, 81, 73, .4); --error-text: #f85149;
  --token-comment: #8b949e; --token-keyword: #ff7b72; --token-function: #d2a8ff;
  --token-number: #79c0ff; --token-string: #a5d6ff; --token-builtin: #ffa657; --token-tag: #7ee787;
  --pele-bg: #0d1117; --pele-fg: #f0f6fc; --pele-muted: #9198a1; --pele-line: #c9d1d9;
  --pele-surface: #151b23; --pele-surface-alt: #21262d; --pele-border: #3d444d; --pele-accent: #4493f8; }
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) { color-scheme: dark;
    --bg: #0d1117; --surface: #151b23; --surface-2: #21262d; --hover: #21262d;
    --text: #f0f6fc; --muted: #9198a1; --line: #3d444d; --line-muted: #3d444db3;
    --line-strong: #656c76;
    --selection: rgba(177, 186, 196, .12); --focus: #3094ff; --card: #151b23;
    --accent: #4493f8; --code-bg: rgba(101, 108, 118, .2);
    --btn-bg: #21262d; --btn-hover: #30363d; --btn-border: #3d444d;
    --btn-primary-bg: #238636; --btn-primary-hover: #2ea043; --btn-primary-text: #ffffff;
    --backdrop: rgba(1, 4, 9, .8);
    --shadow-sheet: 0 8px 24px rgba(1, 4, 9, .8);
    --shadow-banner: 0 1px 3px rgba(1, 4, 9, .6);
    --notice-bg: rgba(187, 128, 9, .15); --notice-line: rgba(187, 128, 9, .4); --notice-text: #d29922;
    --notice-hover: rgba(187, 128, 9, .25); --notice-code: rgba(255, 255, 255, .07);
    --error-bg: rgba(248, 81, 73, .1); --error-line: rgba(248, 81, 73, .4); --error-text: #f85149;
    --token-comment: #8b949e; --token-keyword: #ff7b72; --token-function: #d2a8ff;
    --token-number: #79c0ff; --token-string: #a5d6ff; --token-builtin: #ffa657; --token-tag: #7ee787;
    --pele-bg: #0d1117; --pele-fg: #f0f6fc; --pele-muted: #9198a1; --pele-line: #c9d1d9;
    --pele-surface: #151b23; --pele-surface-alt: #21262d; --pele-border: #3d444d; --pele-accent: #4493f8; }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text);
  font: 16px/1.5 ${PAGE_FONT}; }
main { max-width: 860px; margin: 0 auto; padding: 32px 24px 64px; }
/* GitHub Markdown headings: semibold, 24px block rhythm, a rule under the top two levels */
h1, h2, h3, h4, h5, h6 { font-weight: 600; line-height: 1.25; margin: 24px 0 16px; }
h1 { font-size: 2em; }
h2 { font-size: 1.5em; }
h3 { font-size: 1.25em; }
h4 { font-size: 1em; }
h5 { font-size: .875em; }
h6 { font-size: .85em; }
h1, h2 { padding-bottom: .3em; border-bottom: 1px solid var(--line-muted); }
a { color: var(--accent); text-decoration: none; }
a:hover { text-decoration: underline; }
code, pre { font-family: ${PAGE_MONO}; }
code { background: var(--code-bg); padding: .2em .4em; border-radius: 6px; font-size: 85%; }
/* long inline code wraps instead of widening a narrow page */
:not(pre) > code { overflow-wrap: anywhere; }
pre { background: var(--surface); border: 0; border-radius: 6px; padding: 16px; overflow: auto;
  font-size: 85%; line-height: 1.45; }
pre code { background: none; padding: 0; font-size: 100%; }
table { border-collapse: collapse; margin: 1em 0; }
th, td { border: 1px solid var(--line); padding: 6px 13px; }
/* a heading over left-aligned cells reads as a misalignment, and the csv table
   already aligns both to the start */
th { text-align: left; font-weight: 600; }
tr:nth-child(2n) { background: var(--surface); }
blockquote { margin: 0 0 1em; padding: 0 1em; color: var(--muted); border-left: .25em solid var(--line); }
img { max-width: 100%; }
/* a wide table scrolls inside its own box instead of pressing on the pane's edge */
main > table, section.pane > table, section.pane > div:not(.table) > table { display: block; width: fit-content;
  max-width: 100%; margin-inline: 0; overflow-x: auto; }
hr { height: 4px; padding: 0; margin: 24px 0; background: var(--line); border: 0; }
/* Prism class names, GitHub light tokens and their dark counterparts */
.token.comment, .token.prolog, .token.doctype, .token.cdata { color: var(--token-comment); }
.token.punctuation { color: var(--text); }
/* keyword red: the stock #d73a49 was 4.3:1 on the code block grey, under AA */
.token.keyword, .token.atrule, .token.property, .token.important, .token.deleted { color: var(--token-keyword); }
.token.function, .token.class-name { color: var(--token-function); }
.token.number, .token.boolean, .token.constant, .token.symbol, .token.attr-name, .token.operator, .token.variable { color: var(--token-number); }
.token.string, .token.char, .token.regex, .token.url { color: var(--token-string); }
.token.builtin { color: var(--token-builtin); }
.token.tag, .token.selector, .token.inserted { color: var(--token-tag); }
/* mermaid (pele) diagrams */
.diagram { margin: 1em 0; }
p.diagram-error { margin: 0 0 1em; color: var(--muted); font: 85%/1.6 ${PAGE_MONO}; }
/* landing page: the reason comes first, the guidance after */
.notice { margin: 0 0 28px; padding: 14px 18px; border: 1px solid var(--notice-line);
  border-radius: 6px; background: var(--notice-bg); }
.notice p { margin: 0; }
.notice .notice-title { margin: 0 0 4px; font-weight: 600; font-size: 15px; }
.notice .notice-detail { font-size: 14px; line-height: 1.5; }
.notice code { background: var(--notice-code); word-break: break-all; }
/* released session landing page */
.released-card { max-width: 560px; margin: 48px auto; padding: 28px 24px; border: 1px solid var(--line); border-radius: 6px;
  background: var(--surface); }
.released-kicker { margin: 0 0 4px; color: var(--muted); font: 11px/1.4 ${PAGE_MONO}; }
.released-card h1 { margin: 0 0 10px; font-size: 22px; line-height: 1.3; }
.released-detail { margin: 0 0 12px; color: var(--muted); font-size: 14px; line-height: 1.6; }
.released-path { margin: 0 0 18px; word-break: break-all; }
.released-path code { padding: 2px 6px; border-radius: 6px; background: var(--code-bg); font: 12px/1.5 ${PAGE_MONO}; }
button.released-restore { display: inline-flex; align-items: center; justify-content: center; min-height: 32px; padding: 0 12px;
  border: 1px solid var(--btn-primary-bg); border-radius: 6px; background: var(--btn-primary-bg);
  color: var(--btn-primary-text); font: 500 14px/21px ${PAGE_FONT}; cursor: pointer; }
button.released-restore:hover:not(:disabled) { background: var(--btn-primary-hover); border-color: var(--btn-primary-hover); }
button.released-restore:disabled { opacity: .65; cursor: default; }
button.released-restore:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
.released-error { margin: 12px 0 0; color: var(--error-text); font-size: 13px; line-height: 1.5; }
/* unified browser page: one tree drawer, one content column */
body.browser { min-height: 100dvh; --bar-h: 48px; }
body.browser main { padding: calc(var(--bar-h) + 16px) 24px 64px; }
body.tree-pinned main { margin-left: max(280px, calc((100vw + 280px - 860px) / 2)); margin-right: auto; }
#tree-aside-root, aside.tree [data-slot="collapsible"] { display: contents; }
aside.tree .tree-panel { display: flex; flex-direction: column; flex: 1; min-height: 0; }
aside.tree .tree-panel[hidden] { display: none; }
/* ui-sdk's Dialog ships no styles: the backdrop and the sheet are placed here */
[data-slot="dialog-backdrop"], [data-slot="alert-dialog-backdrop"] {
  position: fixed; inset: 0; z-index: 20; background: var(--backdrop); }
[data-slot="dialog-content"].help-sheet,
[data-slot="dialog-content"].move-dialog,
[data-slot="dialog-content"].info-dialog,
[data-slot="dialog-content"].settings-dialog,
[data-slot="alert-dialog-content"].confirm-dialog { position: fixed; inset: 50% auto auto 50%; z-index: 21;
  transform: translate(-50%, -50%); width: min(380px, calc(100vw - 32px));
  border: 1px solid var(--line); border-radius: 12px; padding: 20px 24px;
  background: var(--card); color: var(--text); font: 13px/1.6 ${PAGE_FONT};
  box-shadow: var(--shadow-sheet); }
[data-slot="dialog-content"].help-sheet:focus,
[data-slot="dialog-content"].move-dialog:focus,
[data-slot="dialog-content"].info-dialog:focus,
[data-slot="dialog-content"].settings-dialog:focus,
[data-slot="alert-dialog-content"].confirm-dialog:focus { outline: none; }
[data-slot="dialog-content"].info-dialog { width: min(480px, calc(100vw - 32px)); }
[data-slot="dialog-content"].settings-dialog { width: min(420px, calc(100vw - 32px)); }
.settings-dialog [data-slot="dialog-title"] { margin: 0 0 12px; padding: 0; border: 0; font-size: 15px; }
.settings-dialog .settings-field { display: flex; align-items: flex-start; gap: 12px; margin: 0 0 18px; }
.settings-dialog [data-slot="switch"] { position: relative; flex: none; width: 34px; height: 20px; margin-top: 1px;
  padding: 0; border: 1px solid var(--line-strong); border-radius: 999px; background: var(--surface-2); cursor: pointer; }
.settings-dialog [data-slot="switch"][data-checked] { background: var(--accent); border-color: var(--accent); }
.settings-dialog [data-slot="switch-thumb"] { position: absolute; top: 2px; left: 2px; width: 14px; height: 14px;
  border-radius: 50%; background: var(--card); transition: transform .12s ease; }
.settings-dialog [data-slot="switch"][data-checked] [data-slot="switch-thumb"] { transform: translateX(14px); }
.settings-dialog [data-slot="switch"]:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
.settings-dialog [data-slot="field-label"] { display: block; margin: 0 0 4px; font-weight: 600; }
.settings-dialog [data-slot="field-description"] { margin: 0; color: var(--muted); font-size: 12.5px; line-height: 1.5; }
.settings-dialog .info-actions { margin: 0; text-align: right; }
.settings-dialog button:not([data-slot="switch"]) { min-height: 32px; padding: 0 12px; border: 1px solid var(--btn-border);
  border-radius: 6px; background: var(--btn-bg); color: var(--text);
  font: 500 13px/1.4 ${PAGE_FONT}; cursor: pointer; }
.settings-dialog button:not([data-slot="switch"]):hover { background: var(--btn-hover); }
.info-dialog [data-slot="dialog-title"] { margin: 0 0 10px; padding: 0; border: 0; font-size: 15px; }
.info-dialog dl { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 5px 14px;
  margin: 0 0 16px; }
.info-dialog dt { font: 600 12px/1.6 ${PAGE_MONO}; }
.info-dialog dd { margin: 0; color: var(--muted); overflow-wrap: anywhere; }
.info-dialog .info-actions { margin: 0; text-align: right; }
.info-dialog button { font: inherit; padding: 4px 12px; border: 1px solid var(--btn-border); border-radius: 6px;
  background: var(--btn-bg); color: var(--text); cursor: pointer; }
.info-dialog button:hover { background: var(--btn-hover); }
.confirm-dialog [data-slot="alert-dialog-title"] { margin: 0 0 8px; padding: 0; border: 0; font-size: 15px; }
.confirm-dialog [data-slot="alert-dialog-description"] { margin: 0 0 16px; color: var(--muted); }
.confirm-dialog .confirm-actions { display: flex; justify-content: flex-end; gap: 8px; margin: 0; }
.confirm-dialog button,
.move-dialog button { font: inherit; padding: 4px 12px; border: 1px solid var(--btn-border); border-radius: 6px;
  background: var(--btn-bg); color: var(--text); cursor: pointer; }
.confirm-dialog button:hover,
.move-dialog button:hover { background: var(--btn-hover); }
.confirm-dialog button[data-variant="solid"],
.move-dialog button[data-variant="solid"] { background: var(--btn-primary-bg); border-color: var(--btn-primary-bg);
  color: var(--btn-primary-text); }
.confirm-dialog button[data-variant="solid"]:hover,
.move-dialog button[data-variant="solid"]:hover { background: var(--btn-primary-hover); border-color: var(--btn-primary-hover); }
.move-form { display: flex; flex-direction: column; gap: 12px; }
.move-form [data-slot="dialog-title"] { margin: 0 0 8px; padding: 0; border: 0; font-size: 15px; }
.move-form [data-slot="dialog-description"] { margin: 0; color: var(--muted); }
.move-form [data-slot="field-label"] { display: block; margin: 0 0 4px; font-weight: 500; }
.move-form [data-slot="field-description"] { margin: 4px 0 0; color: var(--muted); }
.move-form [data-slot="field-error"] { margin: 4px 0 0; color: var(--error-text); }
.move-form input { width: 100%; font: inherit; padding: 8px 12px; border: 1px solid var(--line);
  border-radius: 6px; background: var(--bg); color: var(--text); }
.move-form input:focus-visible { outline: 2px solid var(--focus); outline-offset: -1px; }
.move-suggestions { list-style: none; margin: 0; padding: 0; max-height: 156px; overflow: auto;
  border: 1px solid var(--line); border-radius: 6px; }
.move-suggestions li { margin: 0; }
.move-suggestions button { display: block; width: 100%; border: 0; border-radius: 0; background: none;
  color: var(--text); text-align: left; font: 12px/1.5 ${PAGE_MONO}; padding: 4px 12px; }
.move-suggestions button:hover, .move-suggestions button:focus-visible { background: var(--hover); outline: none; }
.move-empty { margin: 0; color: var(--muted); font: 12px/1.5 ${PAGE_FONT}; }
.move-actions { display: flex; justify-content: flex-end; gap: 8px; margin: 0; }
.move-dialog button:disabled { opacity: .5; cursor: default; }
@media (pointer: coarse) { .move-dialog button, .move-form input { min-height: 44px; } }
.help-sheet [data-slot="dialog-title"] { margin: 0 0 10px; padding: 0; border: 0; font-size: 15px; }
.help-sheet dl { display: grid; grid-template-columns: max-content 1fr; gap: 5px 14px; margin: 0 0 12px; }
.help-sheet dt { font: 600 12px/1.6 ${PAGE_MONO}; }
.help-sheet dd { margin: 0; color: var(--muted); }
.help-sheet p { margin: 0 0 14px; color: var(--muted); }
.help-sheet .touch-only { display: none; }
/* a phone has no keyboard, so the sheet tells it what a thumb can do */
@media (pointer: coarse), (max-width: 900px) {
  .help-sheet .keys-only { display: none; }
  .help-sheet .touch-only { display: block; }
}
.help-sheet .help-actions { margin: 0; text-align: right; }
.help-sheet button { font: inherit; padding: 4px 12px; border: 1px solid var(--btn-border); border-radius: 6px;
  background: var(--btn-bg); color: var(--text); cursor: pointer; }
.help-sheet button:hover { background: var(--btn-hover); }
/* writable pages: creation buttons above the tree and a status line for errors */
aside.tree .tree-actions { display: flex; gap: 8px; padding: 8px 12px; flex: none; }
aside.tree .tree-actions button { font: 500 12px/1.4 ${PAGE_FONT}; padding: 4px 12px;
  border: 1px solid var(--btn-border); border-radius: 6px; background: var(--btn-bg); color: var(--text);
  cursor: pointer; }
aside.tree .tree-actions button:hover { background: var(--btn-hover); border-color: var(--line-strong); }
aside.tree .tree-actions button:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
@media (pointer: coarse) { aside.tree .tree-actions button { min-height: 44px; } }
aside.tree p.tree-write-status { margin: 0; padding: 8px 12px; color: var(--error-text);
  background: var(--error-bg); border-bottom: 1px solid var(--error-line);
  font: 12px/1.5 ${PAGE_FONT}; }
aside.tree p.tree-write-status[data-state="busy"] { color: var(--muted); background: var(--surface);
  border-bottom-color: var(--line); }
aside.tree p.tree-write-status[hidden] { display: none; }
/* editable file pane: top-bar Edit button, ineligible note and native textarea */
.browser-bar button.edit { font: inherit; padding: 4px 0;
  border: 0; background: none; color: var(--text); cursor: pointer; }
.browser-bar button.edit:hover { text-decoration: underline; }
.browser-bar button.edit:disabled { color: var(--muted); cursor: default; text-decoration: none; }
section.pane p.pane-edit-note { margin: 0 0 16px; color: var(--muted); font-size: 13px; line-height: 1.5; }
section.pane p.pane-edit-note[hidden] { display: none; }
section.pane.pane-editor-open > :not(.pane-editor) { display: none !important; }
section.pane div.pane-editor { display: flex; flex-direction: column; gap: 12px; }
section.pane .editor-bar { display: flex; align-items: center; gap: 8px; }
section.pane .editor-state { margin-right: auto; color: var(--muted); font-size: 13px; }
section.pane .editor-bar button, section.pane .editor-conflict button {
  font: inherit; font-size: 13px; padding: 4px 12px; border: 1px solid var(--btn-border);
  border-radius: 6px; background: var(--btn-bg); color: var(--text); cursor: pointer; }
section.pane .editor-bar button:hover, section.pane .editor-conflict button:hover { background: var(--btn-hover); }
section.pane .editor-save { background: var(--btn-primary-bg) !important; border-color: var(--btn-primary-bg) !important; color: var(--btn-primary-text) !important; }
section.pane .editor-save:hover { background: var(--btn-primary-hover) !important; border-color: var(--btn-primary-hover) !important; }
section.pane .editor-notice { margin: 0; color: var(--muted); font-size: 13px; line-height: 1.5; }
section.pane .editor-notice[data-kind="error"] { color: var(--error-text); }
section.pane .editor-notice[hidden], section.pane .editor-conflict[hidden] { display: none; }
section.pane .editor-conflict { display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
  padding: 12px; border: 1px solid var(--notice-line); border-radius: 6px;
  background: var(--notice-bg); color: var(--text); font-size: 13px; line-height: 1.5; }
section.pane .editor-conflict span { margin-right: auto; }
section.pane textarea.editor-text { width: 100%; min-height: min(60vh, 640px); padding: 12px 16px;
  border: 1px solid var(--line); border-radius: 6px; background: var(--surface);
  color: var(--text); font: 13px/1.55 ${PAGE_MONO}; tab-size: 2; resize: vertical; }
section.pane textarea.editor-text:focus { outline: 2px solid var(--focus); outline-offset: 1px; }
/* the ui-sdk menu used by row and blank-area actions */
[data-slot="menu-content"].tree-menu-content { position: fixed; z-index: 30; display: flex; flex-direction: column;
  min-width: 160px; margin: 0; padding: 4px; border: 1px solid var(--line); border-radius: 12px;
  background: var(--card); box-shadow: var(--shadow-sheet); color: var(--text);
  font: 13px/1.4 ${PAGE_FONT}; }
.tree-menu-content [data-slot="menu-item"] { display: block; width: 100%; padding: 8px 12px; border: 0;
  border-radius: 6px; background: none; color: var(--text); text-align: left; font: inherit; cursor: pointer; }
.tree-menu-content [data-slot="menu-item"][data-highlighted] { background: var(--hover); outline: none; }
.tree-menu-content [data-slot="menu-item"][data-destructive] { color: var(--error-text); }
.tree-menu-content [data-slot="menu-separator"] { height: 1px; margin: 4px 0; background: var(--line); }
aside.tree p.tree-note { margin: auto 0 0; padding: 8px 12px; border-top: 1px solid var(--line);
  color: var(--muted); font: 12px/1.5 ${PAGE_MONO}; }
aside.tree .tree-settings { display: flex; padding: 6px 12px 10px; flex: none; }
aside.tree .tree-settings-button { display: inline-flex; align-items: center; gap: 6px; padding: 4px 8px;
  border: 0; border-radius: 6px; background: transparent; color: var(--muted); cursor: pointer;
  font: 500 12px/1.4 ${PAGE_FONT}; }
aside.tree .tree-settings-button:hover { background: var(--hover); color: var(--text); }
aside.tree .tree-settings-button:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
aside.tree .tree-settings-button svg { width: 14px; height: 14px; }
@media (pointer: coarse) { aside.tree .tree-settings-button { min-height: 44px; } }
/* finding nothing is not a warning: yellow is kept for what the disk did */
aside.tree p.tree-nomatch { margin: 0; padding: 8px 12px; color: var(--muted);
  border-bottom: 1px solid var(--line); background: var(--hover);
  font: 12px/1.5 ${PAGE_FONT}; }
/* still looking: the same line, without the alarm a dead end would earn */
aside.tree p.tree-nomatch[data-pending] { background: var(--surface); }
aside.tree p.tree-nomatch[hidden] { display: none; }
/* a failed request is a state the reader can recover from, not a dead end */
aside.tree p.tree-retry { margin: 0; padding: 8px 12px; display: flex; gap: 8px; align-items: center;
  justify-content: space-between; color: var(--notice-text); background: var(--notice-bg);
  border-bottom: 1px solid var(--line); font: 12px/1.5 ${PAGE_FONT}; }
aside.tree p.tree-retry[hidden] { display: none; }
aside.tree p.tree-hidden-note { margin: 0; padding: 8px 12px; color: var(--muted);
  border-bottom: 1px solid var(--line); font: 12px/1.5 ${PAGE_FONT}; }
aside.tree p.tree-hidden-note[hidden] { display: none; }
aside.tree p.tree-nomatch, aside.tree p.tree-retry { flex-wrap: wrap; }
aside.tree p.tree-nomatch button, aside.tree p.tree-retry button {
  font: inherit; padding: 2px 10px; border: 1px solid var(--notice-line); border-radius: 6px;
  background: var(--bg); color: var(--text); cursor: pointer; }
aside.tree p.tree-nomatch button[hidden] { display: none; }
/* nothing to list: the filter keeps its place and the list stops filling the column */
.tree-host[data-nomatches] { flex: none; }
aside.tree .tree-fallback { padding: 8px 12px; font: 12px/1.6 ${PAGE_MONO}; }
aside.tree .tree-fallback p { margin: 0 0 6px; color: var(--muted); }
aside.tree .tree-fallback ul { margin: 0; padding-left: 16px; word-break: break-all; }
aside.tree .tree-fallback a { color: var(--text); }
/* the tree's stylesheet follows the page's color-scheme, so the host inherits it;
   the selected row stays a quiet neutral fill far enough from hover to be obvious */
/* A row cut in half by the column's edge reads as a rendering fault, not as
   "more below": the last 14px of the scroll box fade out instead. */
.tree-host { display: flex; flex: 1; min-height: 0;
  -webkit-mask-image: linear-gradient(to bottom, #000 calc(100% - 14px), transparent);
  mask-image: linear-gradient(to bottom, #000 calc(100% - 14px), transparent); }
.tree-host file-tree-container { flex: 1; min-height: 0;
  /* the tree's own stylesheet uses light-dark(), which reads the host's
     color-scheme; inherit so the configured page theme pins it too */
  color-scheme: inherit;
  /* the selected row is a quiet neutral fill, not a black box: the focus ring
     is only for a row the reader has moved onto without choosing it (1px grey),
     and an open file never wears a second outline around its selection */
  --trees-bg: var(--surface); --trees-fg: var(--text); --trees-fg-muted: var(--muted);
  --trees-input-bg: var(--bg); --trees-border-color: var(--line);
  --trees-selected-bg: var(--selection); --trees-selected-fg: var(--text);
  --trees-bg-muted: var(--surface-2); --trees-focus-ring-color-override: var(--focus);
  --trees-selected-focused-border-color-override: transparent;
  --trees-focus-ring-width-override: 1px; --trees-focus-ring-offset-override: -1px;
  --trees-scrollbar-thumb: var(--line-strong); }
/* No top padding: it would become the sticky header's ceiling (a scrollport's
   sticky offset starts inside its padding), leaving a band of scrolling text
   above the header. The header carries the top space itself. */
section.pane { min-width: 0; padding: 0; }
/* One hard left margin: every block in the pane starts at the same x, so the
   document has a single edge to read down. Blocks that hold layout - code, a
   table, a picture - run wider than prose, which stops at 38rem (about 78
   characters) because a line past that is hard to track back to. Only the
   right edge is ragged, and that is what a column looks like. */
section.pane > * { max-width: 56rem; margin-inline: 0 auto; }
section.pane :is(h1, h2, h3, h4, h5, h6, p, ul, ol, dl, blockquote, details, hr) {
  max-width: 38rem; }
/* the header's own padding already holds the space under it */
section.pane :is(h1, h2, h3, h4, h5, h6):first-child,
section.pane > div > :is(h1, h2, h3, h4, h5, h6):first-child { margin-top: 0; }
/* the opening screen sits on the same left edge as the documents it leads to;
   centring it in a wide empty pane pulled the eye off the tree */
section.pane div.pane-empty { max-width: 56rem; width: 100%; margin: 0; display: flex; flex-direction: column;
  align-items: flex-start; padding-top: 0; }
/* the directory listing names itself for assistive tech, in the top bar's place */
section.pane div.pane-empty:not(.pane-deleted) h1 { position: absolute; width: 1px; height: 1px; padding: 0;
  margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; }
section.pane div.pane-empty p { margin: 0; font-size: 15px; }
section.pane div.pane-empty p.hint { margin-top: 8px; color: var(--muted); font-size: 13px; line-height: 1.6; }
/* the only way out of an empty filter: a plain link is 15px tall */
section.pane div.pane-empty p.hint a,
section.pane div.pane-empty p.hint button.pane-settings-link { display: inline-block; padding-block: 5px; }
section.pane div.pane-empty p.hint button.pane-settings-link { padding-inline: 0; border: 0;
  background: none; color: var(--accent); font: inherit; cursor: pointer; text-decoration: underline;
  text-underline-offset: 2px; }
/* the opening screen lists this level like ls -l: name, type, size, modified */
section.pane div.pane-empty .pane-listing { width: 100%; }
section.pane table.listing { margin: 0; width: 100%; max-width: 56rem;
  border-collapse: collapse; font: 14px/1.4 ${PAGE_FONT}; }
section.pane table.listing th, section.pane table.listing td
  { border: 0; border-bottom: 1px solid var(--line); padding: 6px 10px 6px 0;
    text-align: left; vertical-align: baseline; }
section.pane table.listing th { color: var(--muted); font: 500 12px/1.5 ${PAGE_FONT};
  border-bottom: 1px solid var(--line-strong); }
section.pane table.listing tr, section.pane table.listing tr:nth-child(2n) { background: none; }
section.pane table.listing td.name { overflow-wrap: anywhere; min-width: 0; }
section.pane table.listing td.name a { font-weight: 500; text-decoration: none; }
section.pane table.listing td.name a:hover { text-decoration: underline; }
section.pane table.listing tr[data-ignored="true"] td.name a { color: var(--muted); }
section.pane table.listing td.type, section.pane table.listing td.size,
section.pane table.listing td.modified { color: var(--muted); font: 12px/1.5 ${PAGE_MONO};
  white-space: nowrap; font-variant-numeric: tabular-nums; }
section.pane table.listing th.size, section.pane table.listing td.size { text-align: right; }
@media (max-width: 640px) {
  section.pane table.listing { font-size: 13px; }
  section.pane table.listing th:nth-child(2), section.pane table.listing td.type { display: none; }
  section.pane table.listing th, section.pane table.listing td { padding-right: 6px; }
}
/* keys are for keyboards: the same sentence in two voices, one shown */
section.pane .touch { display: none; }
@media (max-width: 900px) {
  section.pane .keys { display: none; }
  section.pane .touch { display: inline; }
}
/* The fixed top bar carries every bit of page chrome; the content column
   starts right under it. On a pinned tree the bar follows the content column. */
.browser-bar { position: fixed; top: 0; left: 0; right: 0; z-index: 10; height: var(--bar-h, 48px);
  background: var(--bg); border-bottom: 1px solid var(--line); }
body.tree-pinned .browser-bar { left: 280px; }
.browser-bar-inner { position: relative; display: flex; align-items: center; gap: 12px; max-width: 860px;
  height: 100%; margin: 0 auto; padding: 0 24px; font: 400 12px/1.5 ${PAGE_FONT}; color: var(--muted); }
/* The filename and its meta live in the View info dialog; the heading stays
   in the document for the page's accessible name without taking a row. */
.browser-bar .pane-heading { position: absolute; width: 1px; height: 1px; padding: 0;
  margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; }
.browser-bar .pane-title { margin: 0; padding: 0; border: 0;
  font: 600 20px/28px ${PAGE_FONT}; color: var(--text);
  word-break: normal; overflow-wrap: anywhere; }
.browser-bar .pane-dir { display: flex; align-items: baseline; min-width: 0; flex: 0 1 auto;
  color: var(--muted); font: 400 12px/1.5 ${PAGE_MONO}; text-decoration: none; white-space: nowrap; }
.browser-bar .pane-dir:hover { color: var(--text); text-decoration: underline; }
.browser-bar .pane-dir-prefix { min-width: 0; flex: 0 1 auto; overflow: hidden;
  text-overflow: ellipsis; white-space: nowrap; }
.browser-bar .pane-dir-name { flex: none; white-space: nowrap; }
.browser-bar .pane-path-actions { display: inline-flex; flex: none; gap: 8px; align-items: baseline;
  white-space: nowrap; }
.browser-bar .pane-path-actions button { font: inherit; padding: 4px 0; border: 0; background: none;
  color: var(--muted); cursor: pointer; }
.browser-bar .pane-path-actions button:hover { color: var(--text); text-decoration: underline; }
.browser-bar .pane-tools { display: flex; gap: 12px; align-items: center; flex: none; margin-left: auto;
  font-size: 12px; font-weight: 400; white-space: nowrap; }
.bar-more { display: none; position: relative; flex: none; }
.bar-more > summary { list-style: none; display: inline-flex; align-items: center; justify-content: center;
  width: 28px; height: 28px; border-radius: 6px; color: var(--muted); cursor: pointer;
  font: 600 15px/1 ${PAGE_FONT}; }
.bar-more > summary::-webkit-details-marker { display: none; }
.bar-more > summary:hover, .bar-more[open] > summary { background: var(--surface); color: var(--text); }
.bar-more > summary:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
.bar-more-panel { position: absolute; top: calc(100% + 8px); right: 0; min-width: 180px; padding: 6px;
  display: flex; flex-direction: column; gap: 2px; background: var(--surface); border: 1px solid var(--line);
  border-radius: 8px; box-shadow: var(--shadow-sheet); }
.bar-more-panel button { display: flex; align-items: center; min-height: 36px; padding: 0 10px;
  border: 0; border-radius: 6px; background: none; color: var(--text); font: 400 13px/1.4 ${PAGE_FONT};
  text-align: left; cursor: pointer; white-space: nowrap; }
.bar-more-panel button:hover { background: var(--hover); }
.bar-more-panel button:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
/* openx demotes a document's first h1 to h2 for its single h1; keep GitHub's
   32px README title look on that top-level heading */
section.pane > div > h2:first-child { font-size: 32px; line-height: 1.25; }
@media (max-width: 900px) {
  body.browser { --bar-h: 56px; }
  body.browser main { padding: calc(var(--bar-h) + 12px) 16px 48px; }
  .browser-bar-inner { padding: 0 60px; gap: 8px; }
  .browser-bar .pane-path-actions { display: none; }
  .bar-more { display: block; }
  section.pane div.pane-empty { min-height: 0; padding-block: 0; justify-content: flex-start; }
}
/* A thumb is not a mouse: the controls a phone shows get targets a thumb can
   hit without changing what they look like. Every control is at least 44px in
   both directions; inline prose links keep their line box. */
@media (pointer: coarse), (max-width: 900px) {
  .browser-bar button.edit,
  .browser-bar .pane-path-actions button,
  .bar-more > summary,
  aside.tree .tree-handle,
  section.pane table.listing td.name a,
  section.pane div.pane-empty p.hint a,
  aside.tree p.tree-nomatch button, aside.tree p.tree-retry button,
  .help-sheet button,
  .info-dialog button,
  .settings-dialog button:not([data-slot="switch"]) {
    display: inline-flex; align-items: center; justify-content: center;
    min-height: 44px; min-width: 44px;
  }
  .browser-bar .pane-dir { align-items: center; min-height: 44px; }
  .browser-bar button.edit { padding: 0 12px; }
  section.pane .editor-bar button, section.pane .editor-conflict button { min-height: 44px; }
  a.download-button { min-height: 44px; }
  .bar-more > summary { width: 44px; height: 44px; }
  .bar-more-panel button { min-height: 44px; }
  aside.tree .tree-handle { padding: 0 12px; }
  section.pane table.listing td { padding-block: 0; }
  aside.tree p.tree-nomatch button, aside.tree p.tree-retry button { padding: 0 12px; }
  section.pane details > summary { min-height: 44px; display: flex; align-items: center; }
}
p.empty { color: var(--muted); }
/* code and text viewer: two pre columns, both never wrapping, so a number
   stays beside its line however far the code scrolls */
div.code { display: grid; grid-template-columns: max-content max-content;
  align-items: start; overflow: auto; border: 1px solid var(--line);
  border-radius: 6px; background: var(--surface); }
div.code pre { margin: 0; border: 0; border-radius: 0; background: none; overflow: visible;
  padding: 12px 0; font: 13px/1.5 ${PAGE_MONO}; white-space: pre; tab-size: 4; }
div.code pre.gutter { position: sticky; left: 0; z-index: 1; order: -1; padding: 12px 10px 12px 14px;
  text-align: right; color: var(--token-comment); background: var(--surface); border-right: 1px solid var(--line);
  user-select: none; }
div.code pre.source { padding: 12px 16px 12px 14px; }
div.code code { background: none; padding: 0; border-radius: 0; font-size: inherit; }
/* a csv table: the head sticks while the rows scroll, and a wide or long cell
   scrolls inside the table instead of pushing the page sideways */
div.table { margin: 1em 0; max-height: 80vh; overflow: auto; }
div.table table { margin: 0; }
div.table th { position: sticky; top: 0; z-index: 1; background: var(--surface); text-align: left; }
div.table td { max-width: 42em; vertical-align: top; white-space: pre-wrap; word-break: break-word; }
p.note { color: var(--muted); font-size: 14px; }
/* "This file is empty" is a state, not a sentence that failed to render: a
   dashed placeholder says the emptiness is the answer. */
section.pane p.empty { margin: 0; padding: 16px 18px; border: 1px dashed var(--line);
  border-radius: 6px; background: var(--surface); color: var(--muted); font-size: 14px; }
/* the change banner: fixed, so a notice never moves the document */
#openx-banner { position: fixed; top: 0; left: 0; right: 0; z-index: 2147483647;
  display: none; gap: 12px; align-items: center; justify-content: center;
  padding: 8px 14px; background: linear-gradient(var(--notice-bg), var(--notice-bg)), var(--bg);
  border-bottom: 1px solid var(--notice-line);
  color: var(--text); font: 13px/1.4 ${PAGE_FONT}; box-shadow: var(--shadow-banner); }
#openx-banner.show { display: flex; }
#openx-banner button { font: inherit; padding: 2px 10px; border: 1px solid var(--notice-line);
  border-radius: 6px; background: var(--card); color: var(--text); cursor: pointer; }
#openx-banner button:hover { background: var(--notice-hover); }
#openx-banner button.banner-link { padding: 0; border: 0; background: none; color: var(--accent);
  text-decoration: none; cursor: pointer; }
#openx-banner button.banner-link:hover, #openx-banner button.banner-link:focus-visible {
  background: none; text-decoration: underline; }
/* svg wrapper: the file is referenced as an image, so it is centred and fits
   the viewport instead of scrolling the page */
figure.svg { display: flex; align-items: center; justify-content: center; margin-inline: 0 auto;
  padding: 24px; min-height: 60vh; background: var(--surface); border: 1px solid var(--line);
  border-radius: 6px; }
figure.svg img { max-width: 100%; max-height: 80vh; width: auto; height: auto; }
p.svg-note { margin: 12px 0 0; color: var(--muted); font-size: 13px; }
/* download landing page: a file with no preview shows its icon, size and one way out */
figure.download { display: flex; flex-direction: column; align-items: center; gap: 12px; margin: 0;
  padding: 48px 24px; background: var(--surface); border: 1px solid var(--line);
  border-radius: 6px; text-align: center; }
span.download-icon { position: relative; display: block; width: 72px; height: 90px; color: var(--line-strong); }
span.download-icon svg { display: block; width: 100%; height: 100%; }
span.download-ext { position: absolute; left: 6px; right: 6px; bottom: 14px; padding: 1px 0;
  background: var(--accent); color: var(--btn-primary-text); border-radius: 3px; text-align: center;
  font: 600 10px/1.5 ${PAGE_MONO}; letter-spacing: .04em; overflow: hidden; text-overflow: ellipsis;
  white-space: nowrap; }
p.download-size { margin: 0; color: var(--muted); font: 13px/1.5 ${PAGE_MONO}; }
a.download-button { display: inline-flex; align-items: center; justify-content: center;
  min-height: 32px; padding: 0 12px; border: 1px solid var(--btn-primary-bg); border-radius: 6px;
  background: var(--btn-primary-bg); color: var(--btn-primary-text); font-size: 14px; line-height: 21px;
  font-weight: 500; text-decoration: none; }
a.download-button:hover { background: var(--btn-primary-hover); border-color: var(--btn-primary-hover);
  text-decoration: none; }
/* notebook: one block per cell, its outputs framed so a long one stays bounded.
   The cell classes are prefixed so they cannot collide with the code viewer. */
div.cell { margin: 0 0 20px; }
/* One cell is one box: the code it ran on top, what it printed below, under a
   hairline. Two identical boxes made a result look like another cell. */
div.cell.cell-code { border: 1px solid var(--line); border-radius: 6px; overflow: hidden; }
div.cell.cell-code pre.source { margin: 0; border: 0; border-radius: 0; background: var(--surface); }
div.cell pre.output { margin: 0; padding: 6px 14px; border: 0; border-top: 1px solid var(--line);
  border-radius: 0; background: var(--bg); }
div.cell details { border-top: 1px solid var(--line); padding: 6px 14px; background: var(--bg);
  max-width: none; }
div.cell details > summary { cursor: pointer; }
div.cell pre.output.stream.stderr, div.cell pre.output.error { color: var(--error-text); }
div.cell pre.output.error { background: var(--error-bg); border-color: var(--error-line); }
div.cell div.output.html { margin: 8px 0 0; padding: 0 12px; border: 1px solid var(--line);
  border-radius: 6px; overflow: auto; }
div.cell img.output { display: block; margin: 8px 0 0; border: 1px solid var(--line);
  border-radius: 6px; }
div.cell details.fold { margin: 8px 0 0; }
div.cell details.fold > summary { color: var(--muted); font-size: 13px; cursor: pointer; }
div.cell details.fold > summary:hover { color: var(--text); }
/* browser-native file content inside the unified shell */
figure.native-image { margin: 0; min-height: max(320px, calc(100dvh - 180px)); display: flex; align-items: center; justify-content: center; padding: 16px; background: var(--surface); border: 1px solid var(--line); border-radius: 6px; }
figure.native-image img { display: block; max-width: 100%; max-height: calc(100dvh - 220px); width: auto; height: auto; }
figure.native-media { margin: 0; min-height: max(320px, calc(100dvh - 180px)); padding: 16px; display: flex; align-items: center; justify-content: center; background: var(--surface); border: 1px solid var(--line); border-radius: 6px; }
figure.native-media video { display: block; max-width: 100%; max-height: calc(100dvh - 220px); }
figure.native-media.native-audio { min-height: 0; justify-content: flex-start; width: min(30rem, 100%); }
figure.native-media.native-audio audio { display: block; width: 100%; max-width: 30rem; }
iframe.native-frame { display: block; width: 100%; height: calc(100dvh - 190px); min-height: 60vh; border: 0; background: var(--bg); }
/* an iframe page is its own document: it fills the content area edge to edge
   under the top bar, with no centred column cap or side padding */
body.frame main { max-width: none; margin: 0; padding: var(--bar-h, 48px) 0 0; }
body.frame.tree-pinned main { margin-left: 280px; margin-right: 0; }
body.frame section.pane > iframe.native-frame { max-width: none; margin: 0; }
body.frame iframe.native-frame { height: calc(100dvh - var(--bar-h, 48px)); min-height: 0; }
/* single-file tree drawer: a quiet corner button and a left sheet */
aside.tree[data-drawer] { position: fixed; inset: 0; z-index: 45; height: auto; min-height: 0; display: block;
  background: none; border: 0; pointer-events: none; }
aside.tree[data-drawer] > * { pointer-events: auto; }
.file-tree-backdrop { position: fixed; inset: 0; z-index: 44; background: var(--backdrop); }
aside.tree[data-drawer] .tree-handle { position: fixed; top: 12px; left: 12px; z-index: 1; display: inline-flex;
  align-items: center; justify-content: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 6px;
  background: transparent; color: var(--muted); opacity: .58; cursor: pointer; font: 600 15px/1 ${PAGE_FONT}; }
aside.tree[data-drawer] .tree-handle:hover,
aside.tree[data-drawer] .tree-handle:focus-visible { opacity: 1; color: var(--text); background: var(--surface); }
aside.tree[data-drawer] .tree-handle:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
aside.tree[data-drawer]:not([data-collapsed]) .tree-handle { display: none; }
aside.tree[data-drawer] .tree-handle .handle-label,
aside.tree[data-drawer] .tree-handle .handle-hint { position: absolute; width: 1px; height: 1px; margin: -1px; padding: 0;
  overflow: hidden; clip-path: inset(50%); white-space: nowrap; border: 0; }
aside.tree[data-drawer] .tree-panel { position: fixed; left: 0; top: 0; bottom: 0; z-index: 1; width: 320px; max-width: 88vw;
  border-right: 1px solid var(--line); box-shadow: var(--shadow-sheet); background: var(--surface); }
aside.tree[data-drawer] .tree-panel[hidden] { display: none; }
aside.tree[data-drawer] .file-tree-head { display: flex; align-items: flex-start; gap: 10px; padding: 14px 12px 10px 16px; flex: none; }
.file-tree-titles { flex: 1; min-width: 0; }
.file-tree-kicker { margin-bottom: 1px; color: var(--muted); font: 11px/1.4 ${PAGE_MONO}; }
.file-tree-title { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 600 14px/1.35 ${PAGE_FONT};
  color: inherit; text-decoration: none; }
.file-tree-title:hover,
.file-tree-title:focus-visible { color: var(--accent); text-decoration: underline; }
.file-tree-title:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; border-radius: 3px; }
aside.tree[data-drawer] .file-tree-close,
aside.tree[data-drawer] .file-tree-pin { flex: none; display: inline-flex; align-items: center; justify-content: center;
  width: 26px; height: 26px; padding: 0; border: 0; border-radius: 6px; background: transparent; color: var(--muted); cursor: pointer; }
aside.tree[data-drawer] .file-tree-close:hover,
aside.tree[data-drawer] .file-tree-pin:hover { background: var(--hover); color: var(--text); }
aside.tree[data-drawer] .file-tree-close:focus-visible,
aside.tree[data-drawer] .file-tree-pin:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
aside.tree[data-drawer] .file-tree-pin[aria-pressed="true"] { color: var(--accent); background: var(--surface-2); }
aside.tree[data-drawer] .file-tree-close svg,
aside.tree[data-drawer] .file-tree-pin svg { width: 14px; height: 14px; }
aside.tree[data-drawer]:not([data-collapsed])[data-pinned] .tree-panel { width: 280px; max-width: 280px; box-shadow: none; }
aside.tree[data-drawer] p.tree-note { display: block; }
aside.tree[data-drawer] p.tree-empty { margin: 12px 16px; color: var(--muted); font: 13px/1.5 ${PAGE_FONT}; }
@media (pointer: coarse), (max-width: 900px) {
  aside.tree[data-drawer] .tree-handle { width: 44px; height: 44px; }
  aside.tree[data-drawer] .file-tree-close { width: 44px; height: 44px; }
  aside.tree[data-drawer] .file-tree-pin { display: none; }
}
/* Before hydration a directory page paints the drawer pinned; a narrow screen
   starts folded, so the server-side pinned drawer stays hidden until then. */
@media (max-width: 900px) {
  body.tree-pinned main, body.frame.tree-pinned main { margin-left: 0; }
  body.tree-pinned .browser-bar { left: 0; }
  aside.tree[data-drawer][data-pinned]:not([data-collapsed]) .tree-panel { display: none; }
  aside.tree[data-drawer][data-pinned]:not([data-collapsed]) .tree-handle { display: inline-flex; }
}
/* open-sessions corner entry: one quiet button opening a right-hand sheet */
details.sessions-drawer { position: fixed; top: 12px; right: 12px; z-index: 46; }
details.sessions-drawer > summary { list-style: none; }
details.sessions-drawer > summary::-webkit-details-marker { display: none; }
.sessions-trigger { position: fixed; top: 12px; right: 12px; z-index: 2; width: 28px; height: 28px; display: inline-flex;
  align-items: center; justify-content: center; padding: 0; border: 0; border-radius: 6px; background: transparent;
  color: var(--muted); opacity: .58; cursor: pointer; }
.sessions-trigger:hover, .sessions-trigger:focus-visible, details.sessions-drawer[open] .sessions-trigger {
  opacity: 1; color: var(--text); background: var(--surface); }
.sessions-trigger:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
.sessions-trigger svg { width: 16px; height: 16px; }
.sessions-backdrop { position: fixed; inset: 0; z-index: 1; background: var(--backdrop); }
.sessions-panel { position: fixed; top: 0; right: 0; bottom: 0; z-index: 2; width: 320px; max-width: 88vw; display: flex;
  flex-direction: column; background: var(--surface); border-left: 1px solid var(--line); box-shadow: var(--shadow-sheet); }
.sessions-head { display: flex; align-items: flex-start; gap: 10px; padding: 14px 12px 10px 16px; }
.sessions-head > div { flex: 1; min-width: 0; }
.sessions-toolbar { padding: 0 12px 10px 16px; }
.sessions-close-released { width: 100%; min-height: 28px; padding: 4px 10px; border: 1px solid var(--btn-border); border-radius: 6px;
  background: var(--btn-bg); color: var(--text); font: 500 12px/1.4 ${PAGE_FONT}; cursor: pointer; }
.sessions-close-released:hover:not(:disabled) { background: var(--btn-hover); border-color: var(--line-strong); }
.sessions-close-released:disabled { opacity: .5; cursor: default; }
.sessions-close-released:focus-visible, .session-action:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
.sessions-error { margin: 0 16px 10px; color: var(--error-text); font: 12px/1.5 ${PAGE_FONT}; }
.sessions-kicker { margin-bottom: 1px; color: var(--muted); font: 11px/1.4 ${PAGE_MONO}; }
.sessions-title { font: 600 14px/1.35 ${PAGE_FONT}; }
.sessions-close { flex: none; display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px;
  padding: 0; border: 0; border-radius: 6px; background: transparent; color: var(--muted); cursor: pointer; }
.sessions-close:hover { background: var(--hover); color: var(--text); }
.sessions-close:focus-visible { outline: 2px solid var(--focus); outline-offset: 1px; }
.sessions-close svg { width: 14px; height: 14px; }
.sessions-body { flex: 1; min-height: 0; overflow: auto; padding: 0 8px 10px; }
.sessions-list { list-style: none; margin: 0; padding: 0; }
.session-row { display: flex; align-items: center; gap: 4px; }
.session-row .session-link { flex: 1; min-width: 0; }
.session-action { flex: none; min-height: 28px; padding: 2px 8px; border: 1px solid var(--btn-border); border-radius: 6px;
  background: var(--btn-bg); color: var(--text); font: 500 12px/1.4 ${PAGE_FONT}; cursor: pointer; }
.session-action:hover:not(:disabled) { background: var(--btn-hover); border-color: var(--line-strong); }
.session-action:disabled { opacity: .5; cursor: default; }
.session-link { display: flex; align-items: flex-start; gap: 8px; padding: 6px 8px; border-radius: 6px; color: var(--text);
  text-decoration: none; }
.session-link:hover { background: var(--hover); }
.session-link[aria-current="page"] { background: var(--selection); }
.session-link.missing { opacity: .5; }
.session-ico { flex: none; width: 15px; height: 15px; margin-top: 2px; color: var(--muted); }
.session-main { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 1px; }
.session-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: 500 13px/1.35 ${PAGE_FONT}; }
.session-path { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--muted); font: 11.5px/1.4 ${PAGE_MONO}; }
.session-badge { flex: none; align-self: center; padding: 0 5px; border: 1px solid var(--line); border-radius: 999px;
  color: var(--muted); font: 10.5px/1.5 ${PAGE_FONT}; }
.session-link[aria-current="page"] .session-badge { border-color: color-mix(in srgb, var(--accent) 45%, var(--line)); color: var(--accent); }
.session-row.released .session-name { color: var(--muted); }
.session-row.released .session-badge { border-color: color-mix(in srgb, var(--accent) 35%, var(--line)); color: var(--accent); }
.sessions-foot { margin: 8px 6px 0; padding-top: 10px; border-top: 1px solid var(--line); color: var(--muted);
  font: 11.5px/1.5 ${PAGE_FONT}; }
@media (pointer: coarse), (max-width: 900px) {
  .sessions-trigger { width: 44px; height: 44px; }
  .sessions-close { width: 44px; height: 44px; }
  .session-link { padding: 9px 8px; }
  .session-action, .sessions-close-released { min-height: 44px; }
}
`;

export interface PageCspOptions {
  nonce: string;
  /** Markdown documents may reference remote images, so diagram icons load. */
  images?: boolean;
  /** The directory page frames a pdf or a served html from its own origin. */
  frame?: boolean;
}

/**
 * The CSP every generated page shares. A page carries only our own markup plus
 * inline styles, so nearly everything is off; script-src keeps 'self' for the
 * embedded assets of ticket 07 and the nonce for the inline boot, and
 * connect-src 'self' is the change stream of ticket 08.
 */
export function pageCsp({ nonce, images = false, frame = false }: PageCspOptions): string {
  return [
    "default-src 'none'",
    "img-src 'self' data:" + (images ? " https: http:" : ""),
    "media-src 'self' data:",
    ...(frame ? ["frame-src 'self'"] : []),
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
  /** Writable pages may suppress the watcher echo of their own mutations. */
  writable?: boolean;
}

/**
 * The change-stream client both generated pages share: a fixed banner, no
 * automatic reload, a visibility gate that releases the stream while the tab is
 * hidden, a probe that separates expired / gone / unreachable, and a 5 s poll
 * fallback when the daemon already holds its four streams.
 */
const OWN_CHANGE_CHECK = `    var own = window.__openxOwnChanges;
    var ownDeadline = null;
    if (own && Object.prototype.hasOwnProperty.call(own, payload.path)) {
      ownDeadline = own[payload.path];
      delete own[payload.path];
    }
    try {
      var ownRaw = sessionStorage.getItem("openx-own-changes");
      if (ownRaw) {
        var ownStored = JSON.parse(ownRaw);
        if (ownStored && Object.prototype.hasOwnProperty.call(ownStored, payload.path)) {
          if (ownDeadline === null) ownDeadline = ownStored[payload.path];
          delete ownStored[payload.path];
          sessionStorage.setItem("openx-own-changes", JSON.stringify(ownStored));
        }
      }
    } catch (error) {}
    var suppressed = typeof ownDeadline === "number" && ownDeadline > Date.now();
    if (!suppressed && own) {
      var cut = payload.path.lastIndexOf("/");
      while (cut > 0) {
        var until = own[payload.path.slice(0, cut + 1)];
        if (typeof until === "number" && until > Date.now()) {
          suppressed = true;
          break;
        }
        cut = payload.path.lastIndexOf("/", cut - 1);
      }
    }
    if (suppressed) return;
    var editor = window.__openxEditor;
    if (editor && editor.path === payload.path) {
      if (typeof editor.onExternalChange === "function") editor.onExternalChange(payload.path);
      return;
    }`;

function fillScript(source: string, values: Record<string, string>): string {
  let out = source;
  for (const [marker, value] of Object.entries(values)) out = out.replaceAll(marker, () => value);
  return out;
}

export function streamScript({ id, path, index, writable = false }: StreamScriptInput): string {
  return fillScript(CLIENT_CODE, {
    __ID__: JSON.stringify(id),
    __DOC__: JSON.stringify(path),
    __INDEX__: index ? "true" : "false",
    __OWN_CHECK__: writable ? OWN_CHANGE_CHECK : "",
    __T_RELOAD__: JSON.stringify(t("stream.reload")),
    __T_DISMISS__: JSON.stringify(t("stream.dismiss")),
    __T_CHANGED_FILE__: JSON.stringify(t("stream.changedFile")),
    __T_FILE_CHANGED__: JSON.stringify(t("stream.fileChanged")),
    __T_FILE_CHANGED_SHORT__: JSON.stringify(t("stream.fileChangedShort")),
    __T_ENTRY_CLOSED__: JSON.stringify(t("stream.entryClosed")),
    __T_URL_EXPIRED__: JSON.stringify(t("stream.urlExpired")),
    __T_NO_LONGER_SERVED__: JSON.stringify(t("stream.noLongerServed")),
    __T_SERVER_STOPPED__: JSON.stringify(t("stream.serverStopped")),
    __T_IGNORED_FILE__: JSON.stringify(t("tree.ignoredNoticeFile")),
    __T_IGNORED_DIR__: JSON.stringify(t("tree.ignoredNoticeDir")),
    __T_SETTINGS__: JSON.stringify(t("settings.entry")),
    __PREF_KEY__: JSON.stringify(TREE_GITIGNORE_KEY),
    __PREF_EVENT__: JSON.stringify(TREE_GITIGNORE_EVENT),
    __SETTINGS_EVENT__: JSON.stringify(TREE_SETTINGS_EVENT),
  });
}

const CLIENT_CODE = String.raw`(function () {
  var ID = __ID__, DOC = __DOC__, INDEX = __INDEX__;
  var counter = 0, seen = false, stream = null, pollTimer = null;
  var finished = false, declined = false;
  var bar = null, message = null, reload = null;
  var changeShown = false, changeText = "", changeReload = false, ignoredDismissed = false;
  var treeData = window.__openxTree || null;
  var ignoredTarget = !!(treeData && treeData.ignoredTarget);
  var ignoredIsDir = !!(treeData && treeData.ignoredIsDir);

  function make(tag, text) {
    var node = document.createElement(tag);
    if (text) node.textContent = text;
    return node;
  }

  function readPref() {
    try {
      var raw = localStorage.getItem(__PREF_KEY__);
      if (raw === "true") return true;
      if (raw === "false") return false;
    } catch (error) {}
    return !!(treeData && treeData.gitignore);
  }

  function render() {
    if (changeShown) {
      message.textContent = changeText;
      reload.style.display = changeReload ? "" : "none";
      bar.classList.add("show");
      return;
    }
    if (ignoredTarget && !ignoredDismissed && readPref()) {
      var template = ignoredIsDir ? __T_IGNORED_DIR__ : __T_IGNORED_FILE__;
      var parts = template.split("{{settings}}");
      message.textContent = "";
      if (parts[0]) message.appendChild(document.createTextNode(parts[0]));
      var link = make("button", __T_SETTINGS__);
      link.type = "button";
      link.className = "banner-link";
      link.addEventListener("click", function () {
        window.dispatchEvent(new Event(__SETTINGS_EVENT__));
      });
      message.appendChild(link);
      if (parts[1]) message.appendChild(document.createTextNode(parts[1]));
      reload.style.display = "none";
      bar.classList.add("show");
      return;
    }
    bar.classList.remove("show");
  }

  // A dismissed banner stays down until the next event; a change never reloads
  // the page by itself, and it wins the top slot while it is up.
  function show(text, canReload) {
    changeText = text;
    changeReload = canReload;
    changeShown = true;
    render();
  }

  function build() {
    bar = make("div", "");
    bar.id = "openx-banner";
    bar.setAttribute("role", "status");
    bar.setAttribute("aria-live", "polite");
    message = make("span", "");
    reload = make("button", __T_RELOAD__);
    reload.type = "button";
    reload.addEventListener("click", function () {
      try {
        sessionStorage.setItem("openx-scroll:" + location.pathname, String(window.scrollY));
        // A directory page scrolls its pane, not the document.
        var pane = document.querySelector("section.pane");
        if (pane) sessionStorage.setItem("openx-pane:" + location.pathname + location.search, String(pane.scrollTop));
      } catch (error) {}
      location.reload();
    });
    var dismiss = make("button", __T_DISMISS__);
    dismiss.type = "button";
    dismiss.setAttribute("aria-label", __T_DISMISS__);
    dismiss.addEventListener("click", function () {
      if (changeShown) {
        changeShown = false;
      } else {
        ignoredDismissed = true;
      }
      render();
    });
    bar.appendChild(message);
    bar.appendChild(reload);
    bar.appendChild(dismiss);
    document.body.insertBefore(bar, document.body.firstChild);
    window.addEventListener(__PREF_EVENT__, function () {
      render();
    });
    render();
    // A reload keeps the reader where they were: the position was saved on the
    // way into the reload, and is restored here on the way out.
    try {
      var saved = sessionStorage.getItem("openx-scroll:" + location.pathname);
      if (saved !== null) window.scrollTo(0, Number(saved));
      sessionStorage.removeItem("openx-scroll:" + location.pathname);
      var paneKey = "openx-pane:" + location.pathname + location.search;
      var paneSaved = sessionStorage.getItem(paneKey);
      if (paneSaved !== null) {
        var pane = document.querySelector("section.pane");
        if (pane) pane.scrollTop = Number(paneSaved);
        sessionStorage.removeItem(paneKey);
        // Diagrams and images arrive after this point and make the pane
        // taller, so the position is applied once more when loading is done.
        var wanted = Number(paneSaved);
        window.addEventListener("load", function () {
          var late = document.querySelector("section.pane");
          if (late) late.scrollTop = wanted;
        });
      }
    } catch (error) {}
  }

  // A document hears about its own path; a directory index hears about the
  // entries it lists (its direct children). Anything else is not this page.
  function concerns(path) {
    if (path === DOC) return true;
    if (!INDEX) return false;
    if (DOC === "") return path !== "" && path.indexOf("/") === -1;
    return path.indexOf(DOC + "/") === 0 && path.slice(DOC.length + 1).indexOf("/") === -1;
  }

  // Tells the daemon which paths this page shows, so a reconnect only replays
  // when one of the changes it missed was among them.
  function scopeQuery() {
    return "watch=" + encodeURIComponent(DOC) + "&scope=" + (INDEX ? "index" : "file");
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
    var base = payload.path.slice(payload.path.lastIndexOf("/") + 1);
    if (base.indexOf(".openx-tmp-") === 0) return;
    // This tab's own mutations suppress their watcher echo: the change was
    // already applied locally, so no reload banner is needed.
__OWN_CHECK__
    // The event carries the path: naming it tells the reader whether the file
    // they are reading is the one that moved.
    if (concerns(payload.path)) show(__T_CHANGED_FILE__.replace("{{name}}", function () { return payload.path.split("/").pop(); }), true);
  }

  function replay(event) {
    counted(event);
    show(__T_FILE_CHANGED__, true);
  }

  function closed(event) {
    counted(event);
    finished = true;
    closeStream();
    if (pollTimer !== null) clearTimeout(pollTimer);
    pollTimer = null;
    show(__T_ENTRY_CLOSED__, false);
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
      return __T_URL_EXPIRED__;
    }
    if (response.status === 404) {
      finished = true;
      return __T_NO_LONGER_SERVED__;
    }
    if (response.ok || (response.status >= 300 && response.status < 400)) return "";
    return __T_SERVER_STOPPED__;
  }

  // A dropped stream is ambiguous: the daemon may be gone, the tab may have
  // been asleep, or the token may be stale. One probe with a 3 s timeout tells
  // the three apart, and the answer decides the state the reader sees.
  function probe() {
    var done = false;
    var timer = setTimeout(function () {
      if (done) return;
      done = true;
      show(__T_SERVER_STOPPED__, false);
    }, 3000);
    fetch(location.href, { cache: "no-store", credentials: "same-origin", redirect: "follow" })
      .then(function (response) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        // A released session stops quietly: the page keeps its old content
        // until the reader refreshes or navigates.
        if (response.status === 410) {
          finished = true;
          closeStream();
          return;
        }
        var text = verdict(response);
        if (text === "") connect();
        else show(text, false);
      })
      .catch(function () {
        if (done) return;
        done = true;
        clearTimeout(timer);
        show(__T_SERVER_STOPPED__, false);
      });
  }

  function schedule(delay) {
    if (pollTimer !== null) clearTimeout(pollTimer);
    pollTimer = setTimeout(pollOnce, delay === undefined ? 5000 : delay);
  }

  function pollOnce() {
    pollTimer = null;
    if (finished || document.visibilityState !== "visible") return;
    fetch("/__events/" + ID + "?last=" + counter + "&" + scopeQuery(), {
      cache: "no-store",
      credentials: "same-origin",
    })
      .then(function (response) {
        if (response.status === 410) {
          finished = true;
          closeStream();
          return null;
        }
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
        if (/(?:^|\n)event: replay/.test(body)) show(__T_FILE_CHANGED_SHORT__, true);
        if (/(?:^|\n)event: closed/.test(body)) {
          finished = true;
          closeStream();
          show(__T_ENTRY_CLOSED__, false);
          return;
        }
        schedule(5000);
      })
      .catch(function () {
        if (!finished) show(__T_SERVER_STOPPED__, false);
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
    var query = (seen ? "?last=" + counter + "&" : "?") + scopeQuery();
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

/** A terminal prompt on a blue tile, encoded so it fits in an href. */
const FAVICON = encodeURIComponent(
  "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 16 16'>" +
    "<rect width='16' height='16' rx='4' fill='#24292f'/>" +
    "<path d='M4.2 5.2 7 8l-2.8 2.8' fill='none' stroke='#fff' stroke-width='1.6' " +
    "stroke-linecap='round' stroke-linejoin='round'/>" +
    "<path d='M8.6 10.8h3.2' stroke='#fff' stroke-width='1.6' stroke-linecap='round'/>" +
    "</svg>",
);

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
  /** A class on <body>; the directory page uses it for the two-column layout. */
  bodyClass?: string;
  /** The document's language, so a Chinese page is not spoken as English. */
  lang?: string;
  /** The configured page theme; auto follows the system colour scheme. */
  theme?: Theme;
  /** The single-file page's left tree drawer shell; absent on directory pages. */
  tree?: FileTreeShell;
  /** Fixed top bar rendered before <main> on browser pages. */
  bar?: string;
  /** Server-rendered open-sessions menu placed after </main>. */
  sessions?: string;
}

/**
 * The one document shell every generated page is built from: the doctype, the
 * viewport, the title, the shared stylesheet and the nonced script slot. A page
 * without a nonce omits the slot (only unit callers do that).
 */
export function generatedPageParts({
  title,
  nonce,
  script = "",
  assets = [],
  bodyClass = "",
  lang = getLanguage(),
  theme = "auto",
  tree,
  bar = "",
  sessions,
}: Omit<GeneratedPageInput, "body">): { head: string; tail: string } {
  const inlineScript = [tree?.script, script, sessions ? SESSION_MENU_SCRIPT : ""]
    .filter((part) => part !== undefined && part !== "")
    .join("\n");
  const head = [
    `<!doctype html><html lang="${escapeHtml(lang)}" data-theme="${theme}"><head><meta charset="utf-8">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    // A tab bar holding several openx pages is otherwise a row of identical
    // default icons; this one is drawn inline, so the page still asks for nothing.
    `<link rel="icon" href="data:image/svg+xml,${FAVICON}">`,
    `<title>${escapeHtml(title)}</title><style>${PAGE_CSS}</style>`,
    // The inline script comes before the deferred bundles: the nonce and the
    // durable 'self' in script-src authorise this order. The change-stream and
    // diagram boots wait for DOMContentLoaded, so running here is safe for them.
    nonce ? `<script nonce="${escapeHtml(nonce)}">${inlineScript}</script>` : "",
    ...assets.map((name) => `<script src="${assetUrl(name)}" defer></script>`),
    `</head><body${bodyClass ? ` class="${bodyClass}"` : ""}>${bar}<main>${tree?.markup ?? ""}`,
  ].join("");
  return { head, tail: `</main>${sessions ?? ""}</body></html>` };
}

export function generatedPage(input: GeneratedPageInput): string {
  const parts = generatedPageParts(input);
  return parts.head + input.body + parts.tail;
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
  /** The configured page theme; auto follows the system. */
  theme?: Theme;
  /** The single-file page's left tree drawer shell. */
  tree?: FileTreeShell;
  /** Server-rendered open-sessions menu. */
  sessions?: string;
}

/**
 * Splits a leading frontmatter block off the body, YAML (---) or TOML (+++).
 * The block is kept verbatim: it is shown as the source it is, so nothing here
 * parses keys.
 */
function splitFrontmatter(
  source: string,
): { block: string; language: "yaml" | "toml"; body: string } | null {
  const block = /^(---|\+\+\+)[ \t]*\r?\n[\s\S]*?\r?\n\1[ \t]*(?:\r?\n|$)/.exec(source);
  if (!block) return null;
  return {
    block: block[0].replace(/\r?\n$/, ""),
    language: block[1] === "+++" ? "toml" : "yaml",
    body: source.slice(block[0].length),
  };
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

/**
 * Renders a Markdown document server-side.
 */
export interface DocumentView {
  /** The page title: the first heading, or the file name. */
  title: string;
  /** The document's own markup, without the page shell. */
  html: string;
  /** The inline boot the markup needs (diagrams, the change stream). */
  script?: string;
  /** Embedded assets the boot needs beside it. */
  assets?: string[];
}

export function markdownView({ source, name, id, path }: Omit<MarkdownPageInput, "nonce">): DocumentView {
  // Frontmatter read as Markdown becomes prose, and its closing --- turns the
  // block into a setext heading. Any file that opens with one shows it as YAML.
  const meta = splitFrontmatter(source);
  const raw = meta ? meta.body : source;
  const heading = /^ {0,3}#[ \t]+(.+)$/m.exec(raw)?.[1]?.trim();
  const title = heading || name;
  // The allowlist runs over the parsed document, before the highlight: Prism
  // escapes what it emits and adds nothing but its own token spans, while the
  // URL filter would rewrite a fence that merely prints `href="…"`.
  const body =
    (meta
      ? `<pre><code class="language-${meta.language}">${highlight(meta.block, meta.language)}</code></pre>`
      : "") +
    renderMarkdown(raw);
  // One inline slot carries both boots: the diagram pass first, then the
  // change stream.
  const boot = id
    ? mermaidBoot() + "\n" + streamScript({ id, path: path ?? "", index: false })
    : mermaidBoot();
  return { title, html: body, script: boot, assets: ["pele.js"] };
}

export function markdownPage({ source, name, nonce, id, path, theme, tree, sessions }: MarkdownPageInput): string {
  const view = markdownView({ source, name, id, path });
  return generatedPage({
    title: view.title,
    body: view.html,
    nonce,
    script: view.script,
    assets: view.assets,
    theme,
    tree,
    sessions,
  });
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

/** The standalone Markdown page, with its body streamed from disk. */
export async function* markdownPageStream({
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
  const title = await markdownTitle(file, name);
  const script = id ? mermaidBoot() + "\n" + streamScript({ id, path: path ?? "", index: false }) : mermaidBoot();
  const parts = generatedPageParts({ title, nonce, script, assets: ["pele.js"], theme, tree, sessions });
  yield parts.head;
  yield* markdownChunks(file);
  yield parts.tail;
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

// --- landing page ---------------------------------------------------------

export type LandingKind = "home" | "not-found" | "bad-token" | "revoked";

export interface LandingPageInput {
  kind: LandingKind;
  nonce?: string;
  /** The path that missed, shown back so a reader can see what was asked for. */
  path?: string;
  /** The configured page theme; auto follows the system. */
  theme?: Theme;
}

export const REPO_URL = "https://github.com/whinc/openx";

/**
 * What a browser sees when it lands on the daemon itself rather than on a
 * link: the port's root, an unknown path, a bad token, a closed entry. A local
 * tool has no crawler to answer, so this is always 200-shaped in content; the
 * status the caller pairs it with still tells the truth.
 */
export function landingPage({ kind, nonce, path, theme }: LandingPageInput): string {
  // The page answers a question first: a reason that fits the case, in a
  // banner, before anything about the tool. Only then does it introduce itself
  // and hand out the ways in.
  const alert: Record<Exclude<LandingKind, "home">, { title: string; detail: string }> = {
    "not-found": {
      title: t("landing.notFound.title"),
      detail: t("landing.notFound.detail"),
    },
    "bad-token": {
      title: t("landing.badToken.title"),
      detail: t("landing.badToken.detail"),
    },
    revoked: {
      title: t("landing.revoked.title"),
      detail: t("landing.revoked.detail"),
    },
  };
  const notice =
    kind === "home"
      ? ""
      : [
          '<section class="notice" role="status">',
          `<p class="notice-title">${escapeHtml(alert[kind].title)}</p>`,
          `<p class="notice-detail">${escapeHtml(alert[kind].detail)}</p>`,
          kind === "not-found" && path
            ? `<p class="notice-detail">${escapeHtml(t("landing.requested"))}<code>${escapeHtml(path)}</code></p>`
            : "",
          "</section>",
        ].join("");
  const body = [
    notice,
    "<h1>openx</h1>",
    `<p>${escapeHtml(t("landing.description"))}</p>`,
    kind === "home"
      ? `<p class="empty">${escapeHtml(t("landing.daemonRunning"))}</p>`
      : "",
    `<h2>${escapeHtml(t("landing.install"))}</h2>`,
    "<pre><code>bun install -g github:whinc/openx</code></pre>",
    `<h2>${escapeHtml(t("landing.use"))}</h2>`,
    "<pre><code>openx README.md\nopenx ./docs</code></pre>",
    `<p>${escapeHtml(t("landing.sourceLead"))}<a href="${REPO_URL}">${REPO_URL.replace("https://", "")}</a>${escapeHtml(t("landing.sourceTail"))}</p>`,
  ].join("");
  return generatedPage({ title: "openx", body, nonce, theme });
}

export interface ReleasedPageInput {
  id: string;
  name: string;
  /** The entry's registered path as shown to the reader. */
  path: string;
  nonce?: string;
  theme?: Theme;
  /** Server-rendered open-sessions menu. */
  sessions?: string;
}

/** The page a released entry answers a navigation with: a notice and one restore button. */
export function releasedPage({ id, name, path, nonce, theme, sessions }: ReleasedPageInput): string {
  const body = [
    '<section class="released-card">',
    '<p class="released-kicker">openx</p>',
    `<h1>${escapeHtml(t("released.title"))}</h1>`,
    `<p class="released-detail">${escapeHtml(t("released.detail"))}</p>`,
    `<p class="released-path"><code>${escapeHtml(path)}</code></p>`,
    '<div class="released-actions">',
    `<button type="button" class="released-restore" data-released-restore="${escapeHtml(id)}" data-restoring="${escapeHtml(t("released.restoring"))}" data-failed="${escapeHtml(t("released.failed"))}"><span data-restore-label>${escapeHtml(t("released.restore"))}</span></button>`,
    "</div>",
    '<p class="released-error" role="alert" data-released-error hidden></p>',
    "</section>",
  ].join("");
  return generatedPage({
    title: name ? `${name} · ${t("released.title")}` : t("released.title"),
    body,
    nonce,
    script: RELEASED_RESTORE_SCRIPT,
    theme,
    sessions,
  });
}

const RELEASED_RESTORE_SCRIPT = `(function () {
  document.addEventListener("click", function (event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    var button = target.closest("[data-released-restore]");
    if (!button || button.disabled) return;
    event.preventDefault();
    var label = button.querySelector("[data-restore-label]") || button;
    var original = label.textContent;
    var id = button.getAttribute("data-released-restore");
    var error = document.querySelector("[data-released-error]");
    if (error) {
      error.hidden = true;
      error.textContent = "";
    }
    label.textContent = button.getAttribute("data-restoring") || original;
    button.disabled = true;
    fetch("/__sessions/" + encodeURIComponent(id || "") + "/restore", {
      method: "POST",
      credentials: "same-origin",
    })
      .then(function (response) {
        return response.json().catch(function () { return {}; }).then(function (data) {
          if (!response.ok || !data.ok) {
            throw new Error(data.message || button.getAttribute("data-failed") || "");
          }
          return data;
        });
      })
      .then(function () {
        location.reload();
      })
      .catch(function (failure) {
        button.disabled = false;
        label.textContent = original;
        if (error) {
          error.textContent = (failure && failure.message) || button.getAttribute("data-failed") || "";
          error.hidden = false;
        }
      });
  });
})();`;