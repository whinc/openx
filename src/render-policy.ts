// The type decision is a pure function: the daemon reads the 8 KiB sample and
// decides whether the request is a navigation, this module only classifies.
// Keeping it pure is what lets the same decision feed HEAD, GET and the tests.

/** A renderer a navigation may be handed to; the daemon routes on this name. */
export type Renderer = "markdown" | "code" | "csv" | "svg" | "notebook" | "download";

/** The page wrapper a browser-native file gets; viewers only render it. */
export type NativeKind = "image" | "video" | "audio" | "frame";

/** The table page's separator; every extension that claims csv carries one. */
export type Delimiter = "," | "\t";

export interface Decision {
  inline: boolean;
  type: string;
  /**
   * The page the daemon builds instead of serving the bytes. Only a page
   * request carries one: a navigation, or markdown's HEAD and framed GET; a
   * subresource and `curl` keep the file's own response.
   */
  renderer?: Renderer;
  /** The browser-native wrapper for a navigation no renderer claims. */
  nativeKind?: NativeKind;
  /** The table page's separator, alongside the csv renderer. */
  delimiter?: Delimiter;
  /** The Prism grammar of a code page, when the extension has one. */
  language?: string;
}

export interface DecisionInput {
  /** The bare MIME type, as reported by the file system. May carry parameters. */
  type: string;
  /** Only a top-level navigation gets the human-facing policy. */
  navigation: boolean;
  /** A HEAD still answers markdown's generated page headers. */
  head?: boolean;
  /** A framed GET (an iframe linking a sibling document) renders markdown bare. */
  framed?: boolean;
  /** `?download=1` forces the file's own bytes and an attachment disposition. */
  download?: boolean;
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
  return formatOf(path)?.renderer === "markdown";
}

const PLAIN = "text/plain; charset=utf-8";
const OCTET = "application/octet-stream";

interface FormatRow {
  extensions: readonly string[];
  /** The Prism grammar; having one also makes the extension a code extension. */
  language?: string;
  /** The reader-facing name shown beside the file size. */
  label?: string;
  /** A dedicated page that claims the extension ahead of the text fallback. */
  renderer?: Renderer;
  /** The table page's separator. */
  delimiter?: Delimiter;
}

/**
 * Extension → format. This is the only place a file type is turned into a
 * grammar, a display name, a delimiter or a renderer: the decision, the text
 * viewer and the file description all read this table, so they cannot drift.
 */
const FORMATS: readonly FormatRow[] = [
  { language: "typescript", label: "TypeScript", extensions: ["ts", "mts", "cts"] },
  { language: "tsx", label: "TSX", extensions: ["tsx"] },
  { language: "javascript", label: "JavaScript", extensions: ["js", "mjs", "cjs"] },
  { language: "jsx", label: "JSX", extensions: ["jsx"] },
  { language: "python", label: "Python", extensions: ["py"] },
  { language: "ruby", label: "Ruby", extensions: ["rb"] },
  { language: "go", label: "Go", extensions: ["go"] },
  { language: "rust", label: "Rust", extensions: ["rs"] },
  { language: "java", label: "Java", extensions: ["java"] },
  { language: "kotlin", label: "Kotlin", extensions: ["kt"] },
  { language: "c", label: "C", extensions: ["c", "h"] },
  { language: "cpp", label: "C++", extensions: ["cc", "cpp", "hpp"] },
  { language: "csharp", label: "C#", extensions: ["cs"] },
  { language: "php", label: "PHP", extensions: ["php"] },
  { language: "json", label: "JSON", extensions: ["json", "jsonc"] },
  { language: "json5", label: "JSON5", extensions: ["json5"] },
  { language: "yaml", label: "YAML", extensions: ["yaml", "yml"] },
  { language: "toml", label: "TOML", extensions: ["toml"] },
  { language: "ini", label: "INI", extensions: ["ini", "conf"] },
  { language: "bash", label: "Shell", extensions: ["env", "sh", "bash", "zsh", "fish"] },
  { language: "sql", label: "SQL", extensions: ["sql"] },
  { language: "log", label: "Log", extensions: ["log"] },
  { language: "diff", label: "Diff", extensions: ["diff", "patch"] },
  { language: "css", label: "CSS", extensions: ["css"] },
  { language: "scss", label: "SCSS", extensions: ["scss"] },
  { language: "less", label: "Less", extensions: ["less"] },
  { language: "markup", label: "XML", extensions: ["xml"] },
  { language: "protobuf", label: "Protobuf", extensions: ["proto"] },
  { language: "graphql", label: "GraphQL", extensions: ["graphql"] },
  { language: "makefile", label: "Makefile", extensions: ["mk"] },
  // A table claims its two extensions before the text viewer, which would lose
  // the structure the table page exists for.
  { renderer: "csv", delimiter: ",", extensions: ["csv"] },
  { renderer: "csv", delimiter: "\t", extensions: ["tsv"] },
  // A notebook is JSON by container but a document by content.
  { renderer: "notebook", extensions: ["ipynb"] },
  { renderer: "markdown", extensions: ["md", "markdown"] },
];

const FORMAT_BY_EXTENSION = new Map<string, FormatRow>();
const LANGUAGE_LABELS = new Map<string, string>();
for (const row of FORMATS) {
  for (const extension of row.extensions) FORMAT_BY_EXTENSION.set(extension, row);
  if (row.language) LANGUAGE_LABELS.set(row.language, row.label ?? row.language.toUpperCase());
}

/** The extension lowercased, or "" for a name with none (a dotfile has none). */
export function extensionOf(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

function formatOf(path: string): FormatRow | undefined {
  return FORMAT_BY_EXTENSION.get(extensionOf(path));
}

/** The Prism grammar for a path, or null when there is nothing to highlight. */
export function codeLanguage(path: string): string | null {
  return formatOf(path)?.language ?? null;
}

/** The reader-facing name of a Prism grammar; an unknown one is upper-cased. */
export function languageName(language: string): string {
  return LANGUAGE_LABELS.get(language) ?? language.toUpperCase();
}

/**
 * The renderer a path's extension claims, or null when none does. One row per
 * renderer in the table is the whole seam: a later page adds its extensions
 * there and the daemon's routing table grows by one case. The text viewer is
 * not listed, because it is also what an unclaimed text file falls back to.
 */
export function rendererFor(path: string): Renderer | null {
  const row = formatOf(path);
  if (row?.renderer) return row.renderer;
  return row?.language !== undefined ? "code" : null;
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
  const row = formatOf(path);
  const decision: Decision = { inline: true, type: PLAIN, renderer: row?.renderer ?? "code" };
  if (row?.language) decision.language = row.language;
  if (row?.delimiter) decision.delimiter = row.delimiter;
  return decision;
}

/** Bytes for anything else: the download page on a navigation, raw bytes off it. */
function byteDecision(navigation: boolean, type: string): Decision {
  return navigation ? { inline: false, type, renderer: "download" } : { inline: false, type };
}

/** The browser-native wrapper for a bare or served type, if any. */
function nativeKindOf(bare: string): NativeKind | null {
  if (bare.startsWith("image/")) return "image";
  if (bare.startsWith("video/")) return "video";
  if (bare.startsWith("audio/")) return "audio";
  if (bare === "application/pdf" || bare === "text/html") return "frame";
  return null;
}

export function decide({
  type,
  navigation,
  path,
  sample,
  head = false,
  framed = false,
  download = false,
}: DecisionInput): Decision {
  // Bun appends ";charset=utf-8" to text types, so compare the bare type and
  // hand the original string back for the header.
  const bare = normalizeType(type);
  // Markdown is recognised by extension before the type table and the
  // navigation test: a HEAD or a framed GET still renders the page.
  if (isMarkdownPath(path)) {
    if (!download && (navigation || head || framed)) {
      return { inline: true, type: PLAIN, renderer: "markdown" };
    }
    return download
      ? { inline: false, type: mediaType(type) || OCTET }
      : { inline: true, type: "text/markdown; charset=utf-8" };
  }
  // Off a navigation, or when downloading, the file's own bytes and type go
  // out unchanged, so a subresource or curl keeps its own response.
  if (download || !navigation) {
    return { inline: !download, type: mediaType(type) || OCTET };
  }
  if (bare === "text/html") {
    return navigation
      ? { inline: true, type, nativeKind: "frame" }
      : { inline: true, type };
  }
  // An SVG can carry script, so a navigation shows it in a wrapper that only
  // references it as an image; a subresource keeps its real type, or an
  // <img src="x.svg"> would break.
  if (bare === "image/svg+xml") {
    return navigation
      ? { inline: true, type: bare, renderer: "svg" }
      : { inline: true, type };
  }
  if (bare.startsWith("image/") || bare.startsWith("video/") || bare.startsWith("audio/")) {
    const served = mediaType(type);
    const nativeKind = navigation ? nativeKindOf(normalizeType(served)) : null;
    return nativeKind
      ? { inline: true, type: served, nativeKind }
      : { inline: true, type: served };
  }
  if (bare === "application/pdf") {
    return navigation
      ? { inline: true, type, nativeKind: "frame" }
      : { inline: true, type };
  }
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