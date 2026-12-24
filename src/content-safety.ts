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
