import { assetUrl } from "./assets.ts";
import type { Theme } from "./config.ts";
import { escapeHtml } from "./html.ts";
import { getLanguage, t } from "./i18n.ts";
import { PAGE_CSS } from "./page-style.ts";
import type { BrowserTreeShell as FileTreeShell } from "./ui/browser.tsx";
import { SESSION_MENU_SCRIPT } from "./ui/sessions.tsx";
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
