// What the directory page shows on its right: the renderers the standalone
// pages already use, or the file itself where only the browser can draw it
// (an image, a video, a pdf, a served html).

import { basename } from "node:path";
import { hasCjk } from "./html.ts";
import { t } from "./i18n.ts";
import { markdownBoot, markdownChunks } from "./page.ts";
import { codeLanguage, decide, isMarkdownPath, normalizeType, rendererFor } from "./render-policy.ts";
import { PANE_STREAM_MARKER } from "./stream.ts";
import { codeViewStream, csvViewStream, notebookViewStream, svgView } from "./viewers.ts";

export { PANE_STREAM_MARKER } from "./stream.ts";

/** A server-rendered pane whose body is streamed from the file at response time. */
export interface PaneStream {
  kind: "markdown" | "code" | "csv" | "notebook";
  file: string;
  name: string;
  /** The file's URL relative to the page, for resolving relative links. */
  url: string;
  delimiter?: string;
}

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
  /** Markup for a static "html" pane, a URL for the media kinds, a sentence for "note". */
  content: string;
  /** Set when the markup is streamed at response time; content is then the placeholder. */
  stream?: PaneStream;
  /** True when the file opens with Chinese text; a streamed pane has no body to sniff. */
  cjk?: boolean;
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

/** Names a reader recognises; a grammar the viewer already names beats a MIME string. */
const TYPE_NAMES: Record<string, string> = {
  typescript: "TypeScript", javascript: "JavaScript", tsx: "TSX", jsx: "JSX", python: "Python",
  ruby: "Ruby", go: "Go", rust: "Rust", java: "Java", kotlin: "Kotlin", c: "C", cpp: "C++",
  csharp: "C#", php: "PHP", json: "JSON", jsonc: "JSON", json5: "JSON5", yaml: "YAML",
  toml: "TOML", ini: "INI", bash: "Shell", sql: "SQL", log: "Log", diff: "Diff", css: "CSS",
  scss: "SCSS", less: "Less", markup: "XML", protobuf: "Protobuf", graphql: "GraphQL",
  makefile: "Makefile",
};

export function formatBytes(size: number): string {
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
    label = t("meta.notebook");
  } else if (language !== null) {
    label = TYPE_NAMES[language] ?? language.toUpperCase();
  } else {
    const bare = normalizeType(type);
    const [kind = "", rest = ""] = bare.split("/");
    const sub = rest.replace(/^x-/, "").replace(/\+.*$/, "");
    if (bare === "application/pdf") label = "PDF";
    else if (bare === "application/octet-stream") label = t("meta.file");
    else if (sub === "") label = t("meta.file");
    // "MPEG · 16 KB" is a container format, not a thing the reader is holding:
    // a sound is an audio file, a clip is a video.
    else if (kind === "audio") label = t("meta.audio");
    else if (kind === "video") label = t("meta.video");
    else if (kind === "image" || kind === "text") label = sub.toUpperCase();
    else label = sub.charAt(0).toUpperCase() + sub.slice(1);
  }
  return `${label} · ${formatBytes(size)}`;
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
  const cjk = sample !== undefined && hasCjk(new TextDecoder().decode(sample));
  const streamed = (stream: PaneStream, extra: Partial<PaneView> = {}): PaneView => ({
    ...head,
    kind: "html",
    content: PANE_STREAM_MARKER,
    stream,
    ...(cjk ? { cjk: true } : {}),
    ...extra,
  });
  if (isMarkdownPath(file)) {
    return streamed(
      { kind: "markdown", file, name, url },
      { script: markdownBoot(), assets: ["pele.js"] },
    );
  }
  const decision = decide({ type, navigation: true, path: file, sample });
  switch (decision.renderer) {
    case "code":
      return streamed({ kind: "code", file, name, url });
    case "csv":
      return streamed({ kind: "csv", file, name, url, delimiter: /\.tsv$/i.test(file) ? "\t" : "," });
    case "notebook":
      return streamed({ kind: "notebook", file, name, url });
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
  return { ...head, kind: "note", content: t("pane.noPreview") };
}

/** The pane body streamed from disk, with relative Markdown links resolved. */
export async function* paneStreamChunks(stream: PaneStream): AsyncGenerator<string> {
  switch (stream.kind) {
    case "markdown": {
      // The pane header already carries the page's h1, so the document's first
      // heading steps down one level instead of competing with the file name.
      let demoted = false;
      yield* markdownChunks(stream.file, (html) => {
        const linked = relativeTo(html, stream.url);
        if (demoted) return linked;
        return linked.replace(/<h1(\s[^>]*)?>([\s\S]*?)<\/h1>/, (_match: string, attrs = "", body: string) => {
          demoted = true;
          return `<h2${attrs}>${body}</h2>`;
        });
      });
      break;
    }
    case "code":
      yield* codeViewStream(stream.file, stream.name);
      break;
    case "csv":
      yield* csvViewStream(stream.file, stream.delimiter ?? ",");
      break;
    case "notebook":
      yield* notebookViewStream(stream.file);
      break;
  }
}
