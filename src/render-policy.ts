// The type decision is a pure function: the daemon reads the 8 KiB sample and
// decides whether the request is a navigation, this module only classifies.
// Keeping it pure is what lets the same decision feed HEAD, GET and the tests.

/** A renderer a navigation may be handed to; the daemon routes on this name. */
export type Renderer = "code" | "csv" | "svg" | "notebook" | "download";

export interface Decision {
  inline: boolean;
  type: string;
  /**
   * The page the daemon builds instead of serving the bytes. Only a navigation
   * ever carries one; a subresource and `curl` keep the file's own response.
   */
  renderer?: Renderer;
}

export interface DecisionInput {
  /** The bare MIME type, as reported by the file system. May carry parameters. */
  type: string;
  /** Only a top-level navigation gets the human-facing policy. */
  navigation: boolean;
  /** The path as served, whose extension chooses the renderer and its grammar. */
  path: string;
  /** The first 8 KiB, supplied only when the type is empty or octet-stream. */
  sample?: Uint8Array;
}

const TEXT_APPLICATION = /^application\/(json|xml|toml|yaml|x-yaml|x-sh|javascript|ecmascript|sql|x-ndjson)$/;

/**
 * Markdown is recognised by extension before the type table, because the MIME
 * type a platform reports for it is not dependable: macOS may call it
 * text/plain and Linux text/markdown.
 */
export function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown)$/i.test(path);
}

const PLAIN = "text/plain; charset=utf-8";
const OCTET = "application/octet-stream";

/**
 * Extension → Prism grammar. This is the only place a file type is turned into
 * a language: the text viewer asks this, so the list and the highlighting can
 * never disagree. A format that needs its own page claims its extensions in
 * `rendererFor` below, ahead of the text fallback.
 */
const CODE_LANGUAGES: Record<string, string> = {
  ts: "typescript",
  tsx: "tsx",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "jsx",
  mjs: "javascript",
  cjs: "javascript",
  py: "python",
  rb: "ruby",
  go: "go",
  rs: "rust",
  java: "java",
  kt: "kotlin",
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  hpp: "cpp",
  cs: "csharp",
  php: "php",
  json: "json",
  jsonc: "json",
  json5: "json5",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  ini: "ini",
  conf: "ini",
  env: "bash",
  sql: "sql",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  fish: "bash",
  log: "log",
  diff: "diff",
  patch: "diff",
  css: "css",
  scss: "scss",
  less: "less",
  xml: "markup",
  proto: "protobuf",
  graphql: "graphql",
  mk: "makefile",
};

/** The extension lowercased, or "" for a name with none (a dotfile has none). */
export function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

/** The Prism grammar for a path, or null when there is nothing to highlight. */
export function codeLanguage(path: string): string | null {
  return CODE_LANGUAGES[extensionOf(path)] ?? null;
}

/**
 * The renderer a path's extension claims, or null when none does. One line per
 * renderer is the whole seam: a later page adds its extensions here and the
 * daemon's routing table grows by one case. The text viewer is not listed,
 * because it is also what an unclaimed text file falls back to.
 */
export function rendererFor(path: string): Renderer | null {
  // A table claims its two extensions before the highlight table is consulted:
  // the text viewer is what every other claimed text extension falls back to,
  // and a csv read as text would lose the structure the table page exists for.
  const extension = extensionOf(path);
  if (extension === "csv" || extension === "tsv") return "csv";
  // A notebook is JSON by container but a document by content: it claims its
  // extension ahead of the text viewer, which would otherwise show the raw JSON.
  if (extension === "ipynb") return "notebook";
  return codeLanguage(path) === null ? null : "code";
}

/**
 * The type without its parameters, lowercased: what the table compares. The
 * daemon and the table must read a reported type the same way, so both call
 * this rather than splitting the string again.
 */
export function normalizeType(type: string): string {
  return type.split(";")[0]!.trim().toLowerCase();
}

/**
 * The media type a browser is given. Chromium refuses a top-level
 * `video/quicktime` navigation and a `<video>` with that type; a QuickTime
 * movie that H.264/AAC can carry is an MP4-compatible container, so name the
 * type every browser plays. Every other type is handed back unchanged.
 */
export function mediaType(type: string): string {
  return normalizeType(type) === "video/quicktime" ? "video/mp4" : type;
}

/** Only an empty or octet-stream type needs the 8 KiB sample read for it. */
export function needsSample(type: string): boolean {
  const bare = normalizeType(type);
  return bare === "" || bare === OCTET;
}

/** An empty file, a NUL-free sample and a valid UTF-8 prefix all count as text. */
export function isTextSample(sample: Uint8Array): boolean {
  if (sample.length === 0) return true;
  if (sample.includes(0)) return false;
  // A multibyte character can be cut at the 8 KiB edge; drop up to three
  // trailing bytes before declaring the file binary.
  for (let cut = 0; cut <= 3 && sample.length - cut > 0; cut++) {
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(sample.subarray(0, sample.length - cut));
      return true;
    } catch {
      // try a shorter prefix
    }
  }
  return false;
}

/**
 * Everything that is text on a navigation opens in the text viewer: a claimed
 * extension keeps its grammar, an unclaimed one gets line numbers and escaped
 * text. Off a navigation the decision is bytes only, so no renderer is chosen.
 */
function textDecision(navigation: boolean, path: string): Decision {
  if (!navigation) return { inline: true, type: PLAIN };
  return { inline: true, type: PLAIN, renderer: rendererFor(path) ?? "code" };
}

/** Bytes for anything else: the download page on a navigation, raw bytes off it. */
function byteDecision(navigation: boolean, type: string): Decision {
  return navigation ? { inline: false, type, renderer: "download" } : { inline: false, type };
}

export function decide({ type, navigation, path, sample }: DecisionInput): Decision {
  // Bun appends ";charset=utf-8" to text types, so compare the bare type and
  // hand the original string back for the header.
  const bare = normalizeType(type);
  if (bare === "text/html") return { inline: true, type };
  // An SVG can carry script, so a navigation shows it in a wrapper that only
  // references it as an image; a subresource keeps its real type, or an
  // <img src="x.svg"> would break.
  if (bare === "image/svg+xml") {
    return navigation
      ? { inline: true, type: bare, renderer: "svg" }
      : { inline: true, type };
  }
  if (bare.startsWith("image/") || bare.startsWith("video/") || bare.startsWith("audio/")) {
    return { inline: true, type: mediaType(type) };
  }
  if (bare === "application/pdf") return { inline: true, type };
  // A code extension is text whatever the platform reports for it. Bun 1.4.5
  // calls a .sql `application/x-sql`, a .rs `application/rls-services+xml`, a
  // .php `application/x-httpd-php` and a .json5 `application/json5` — names the
  // table below does not carry, and names that are not stable across systems.
  // The extension is the dependable signal, and the text branch is where such a
  // file belongs anyway, so it is consulted before the type table.
  if (codeLanguage(path) !== null) return textDecision(navigation, path);
  if (bare.startsWith("text/") || TEXT_APPLICATION.test(bare)) return textDecision(navigation, path);
  if (!bare || bare === OCTET) {
    return isTextSample(sample ?? new Uint8Array())
      ? textDecision(navigation, path)
      : byteDecision(navigation, OCTET);
  }
  return byteDecision(navigation, type);
}
