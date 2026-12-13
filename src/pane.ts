// What the directory page shows on its right: the renderers the standalone
// pages already use, or the file itself where only the browser can draw it
// (an image, a video, a pdf, a served html).

import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { markdownView } from "./page.ts";
import { decide, isMarkdownPath, normalizeType } from "./render-policy.ts";
import { codeView, csvView, notebookView, svgView } from "./viewers.ts";

/** The cap every rendered page shares: past it the file is not read. */
export const PANE_INPUT_LIMIT = 4 * 1024 * 1024;

export interface PaneView {
  name: string;
  /** The file's URL relative to the page: the header links it, media load it. */
  url: string;
  kind: "html" | "image" | "video" | "audio" | "frame" | "note";
  /** Markup for "html", a URL for the media kinds, a sentence for "note". */
  content: string;
  /** The inline boot the markup needs; the page adds the change stream to it. */
  script?: string;
  assets?: string[];
}

export interface PaneInput {
  /** The absolute file to show. */
  file: string;
  /** The file's URL relative to the page, already percent-encoded. */
  url: string;
  /** The type the file system reports. */
  type: string;
  size: number;
  /** The first 8 KiB, supplied only when the type is empty or octet-stream. */
  sample?: Uint8Array;
}

function text(file: string): string {
  return readFileSync(file, "utf8");
}

/**
 * A nested document's relative links are written against its own URL, but the
 * pane renders them under the page's: every relative `href`/`src` gets the
 * file's directory in front. A scheme, an anchor or a root-relative path is
 * already absolute and is left alone.
 */
function relativeTo(html: string, url: string): string {
  const base = url.slice(0, url.lastIndexOf("/") + 1);
  if (base === "") return html;
  return html.replace(
    /(\s(?:href|src)=")([^"]*)"/g,
    (match: string, head: string, value: string) =>
      value === "" || value.startsWith("#") || value.startsWith("/") || /^[a-z][a-z0-9+.-]*:/i.test(value)
        ? match
        : head + base + value + '"',
  );
}

/**
 * One file as the pane sees it. The decision is the daemon's navigation policy,
 * so a file shows the same way whether it is opened alone or beside the tree;
 * a type with no renderer gets a sentence and the link to itself.
 */
export function paneFor({ file, url, type, size, sample }: PaneInput): PaneView {
  const name = basename(file);
  if (size > PANE_INPUT_LIMIT) {
    return { name, url, kind: "note", content: `${name} is larger than 4 MiB and is not previewed here.` };
  }
  if (isMarkdownPath(file)) {
    const view = markdownView({ source: text(file), name });
    return {
      name,
      url,
      kind: "html",
      content: relativeTo(view.html, url),
      script: view.script,
      assets: view.assets,
    };
  }
  const decision = decide({ type, navigation: true, path: file, sample });
  switch (decision.renderer) {
    case "code":
      return { name, url, kind: "html", content: codeView(text(file), name).html };
    case "csv":
      return { name, url, kind: "html", content: csvView(text(file), /\.tsv$/i.test(file) ? "\t" : ",").html };
    case "notebook":
      return { name, url, kind: "html", content: notebookView(text(file)).html };
    case "svg":
      // The svg is referenced as an image, exactly as its own page does it.
      return { name, url, kind: "html", content: svgView(url, name).html };
  }
  const bare = normalizeType(decision.type || type);
  if (bare.startsWith("image/")) return { name, url, kind: "image", content: url };
  if (bare.startsWith("video/")) return { name, url, kind: "video", content: url };
  if (bare.startsWith("audio/")) return { name, url, kind: "audio", content: url };
  // A pdf viewer and a served html both need their own document, so they get a
  // frame of this origin rather than markup folded into the page.
  if (bare === "application/pdf" || bare === "text/html") {
    return { name, url, kind: "frame", content: url };
  }
  return { name, url, kind: "note", content: "This file has no preview here; open it to get the file." };
}
