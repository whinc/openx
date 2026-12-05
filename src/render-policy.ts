// The type decision is a pure function: the daemon reads the 8 KiB sample and
// decides whether the request is a navigation, this module only classifies.
// Keeping it pure is what lets the same decision feed HEAD, GET and the tests.

export interface Decision {
  inline: boolean;
  type: string;
}

export interface DecisionInput {
  /** The bare MIME type, as reported by the file system. May carry parameters. */
  type: string;
  /** Only a top-level navigation gets the human-facing policy. */
  navigation: boolean;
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
 * The type without its parameters, lowercased: what the table compares. The
 * daemon and the table must read a reported type the same way, so both call
 * this rather than splitting the string again.
 */
export function normalizeType(type: string): string {
  return type.split(";")[0]!.trim().toLowerCase();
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

export function decide({ type, navigation, sample }: DecisionInput): Decision {
  // Bun appends ";charset=utf-8" to text types, so compare the bare type and
  // hand the original string back for the header.
  const bare = normalizeType(type);
  if (bare === "text/html") return { inline: true, type };
  // SVG is a document that can carry script: on a navigation it downloads, as
  // a subresource it keeps its type or an <img> would break.
  if (bare === "image/svg+xml") return { inline: !navigation, type: navigation ? bare : type };
  if (bare.startsWith("image/") || bare.startsWith("video/") || bare.startsWith("audio/")) {
    return { inline: true, type };
  }
  if (bare === "application/pdf") return { inline: true, type };
  if (bare.startsWith("text/") || TEXT_APPLICATION.test(bare)) return { inline: true, type: PLAIN };
  if (!bare || bare === OCTET) {
    return isTextSample(sample ?? new Uint8Array())
      ? { inline: true, type: PLAIN }
      : { inline: false, type: OCTET };
  }
  return { inline: false, type };
}
