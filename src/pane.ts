// What the directory page shows on its right: the renderers the standalone
// pages already use, or the file itself where only the browser can draw it
// (an image, a video, a pdf, a served html).

import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { markdownView } from "./page.ts";
import { codeLanguage, decide, isMarkdownPath, normalizeType, rendererFor } from "./render-policy.ts";
import { codeView, csvView, notebookView, svgView } from "./viewers.ts";

/** The cap every rendered page shares: past it the file is not read. */
export const PANE_INPUT_LIMIT = 4 * 1024 * 1024;

export interface PaneView {
  /** The basename, for alt text and the frame's title. */
  name: string;
  /** The path the reader sees: relative to the page, never encoded. */
  path: string;
  /** What the file is and how big, in the reader's words: "Markdown · 2.6 KB". */
  meta: string;
  /** The file's URL relative to the page: the header links it, media load it. */
  url: string;
  kind: "html" | "image" | "video" | "audio" | "frame" | "note";
  /** Markup for "html", a URL for the media kinds, a sentence for "note". */
  content: string;
  /** True when the markup brings its own heading, so the pane adds none. */
  heading?: boolean;
  /** The inline boot the markup needs; the page adds the change stream to it. */
  script?: string;
  assets?: string[];
}

export interface PaneInput {
  /** The absolute file to show. */
  file: string;
  /** The file's path relative to the page, decoded. */
  path: string;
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

/** Names a reader recognises; a grammar the viewer already names beats a MIME string. */
const TYPE_NAMES: Record<string, string> = {
  typescript: "TypeScript", javascript: "JavaScript", tsx: "TSX", jsx: "JSX", python: "Python",
  ruby: "Ruby", go: "Go", rust: "Rust", java: "Java", kotlin: "Kotlin", c: "C", cpp: "C++",
  csharp: "C#", php: "PHP", json: "JSON", jsonc: "JSON", json5: "JSON5", yaml: "YAML",
  toml: "TOML", ini: "INI", bash: "Shell", sql: "SQL", log: "Log", diff: "Diff", css: "CSS",
  scss: "SCSS", less: "Less", markup: "XML", protobuf: "Protobuf", graphql: "GraphQL",
  makefile: "Makefile",
};

function bytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(size < 10 * 1024 ? 1 : 0)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * "Markdown · 2.6 KB": what the file is in the reader's words, and how much of
 * it there is. A code file is named by its language, a picture by its format.
 */
export function describe(file: string, type: string, size: number): string {
  const language = codeLanguage(file);
  let label: string;
  if (isMarkdownPath(file)) {
    label = "Markdown";
  } else if (rendererFor(file) === "notebook") {
    label = "Notebook";
  } else if (language !== null) {
    label = TYPE_NAMES[language] ?? language.toUpperCase();
  } else {
    const bare = normalizeType(type);
    const [kind = "", rest = ""] = bare.split("/");
    const sub = rest.replace(/^x-/, "").replace(/\+.*$/, "");
    if (bare === "application/pdf") label = "PDF";
    else if (bare === "application/octet-stream") label = "File";
    else if (sub === "") label = "File";
    // "MPEG · 16 KB" is a container format, not a thing the reader is holding:
    // a sound is an audio file, a clip is a video.
    else if (kind === "audio") label = "Audio";
    else if (kind === "video") label = "Video";
    else if (kind === "image" || kind === "text") label = sub.toUpperCase();
    else label = sub.charAt(0).toUpperCase() + sub.slice(1);
  }
  return `${label} · ${bytes(size)}`;
}

/**
 * What a terminal dump or an executable looks like once decoded as utf8: NUL
 * bytes, C0 controls, and ANSI colour sequences. Highlighting it produces a
 * screen of noise, so the pane says what it is instead.
 */
function unreadable(source: string): boolean {
  const head = source.slice(0, 8192);
  if (head.includes("\u0000")) return true;
  let controls = 0;
  for (let index = 0; index < head.length; index++) {
    const code = head.charCodeAt(index);
    if (code < 9 || (code > 13 && code < 32)) controls++;
  }
  return controls > head.length / 20;
}

/** SGR colour codes out of a text file, so a captured log still reads. */
function plainText(source: string): string {
  return source.replace(/\u001b\[[0-9;]*[A-Za-z]/g, "");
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
export function paneFor({ file, path, url, type, size, sample }: PaneInput): PaneView {
  const name = basename(file);
  const head = { name, path, url, meta: describe(file, type, size) };
  if (size > PANE_INPUT_LIMIT) {
    return { ...head, kind: "note", content: `${name} is larger than 4 MiB and is not previewed here.` };
  }
  if (isMarkdownPath(file)) {
    const view = markdownView({ source: text(file), name });
    return {
      ...head,
      kind: "html",
      content: relativeTo(view.html, url),
      heading: true,
      script: view.script,
      assets: view.assets,
    };
  }
  const decision = decide({ type, navigation: true, path: file, sample });
  switch (decision.renderer) {
    case "code": {
      const source = text(file);
      if (unreadable(source)) {
        return { ...head, kind: "note", content: `${name} is not text, so there is nothing to show here.` };
      }
      // A captured log carries colour codes; they would render as garbage.
      return { ...head, kind: "html", content: codeView(plainText(source), name).html };
    }
    case "csv":
      return { ...head, kind: "html", content: csvView(text(file), /\.tsv$/i.test(file) ? "\t" : ",").html };
    case "notebook":
      return { ...head, kind: "html", content: notebookView(text(file)).html };
    case "svg":
      // The svg is referenced as an image, exactly as its own page does it.
      return { ...head, kind: "html", content: svgView(url, name).html };
  }
  const bare = normalizeType(decision.type || type);
  if (bare.startsWith("image/")) return { ...head, kind: "image", content: url };
  if (bare.startsWith("video/")) return { ...head, kind: "video", content: url };
  if (bare.startsWith("audio/")) return { ...head, kind: "audio", content: url };
  // A pdf viewer and a served html both need their own document, so they get a
  // frame of this origin rather than markup folded into the page.
  if (bare === "application/pdf" || bare === "text/html") {
    return { ...head, kind: "frame", content: url };
  }
  return { ...head, kind: "note", content: "This file has no preview here; open it to get the file." };
}
