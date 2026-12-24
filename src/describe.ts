// What a file is in the reader's words, and how its relative links resolve
// when a nested document is rendered under a directory URL.

import { formatBytes } from "./format.ts";
import { t } from "./i18n.ts";
import { codeLanguage, isMarkdownPath, normalizeType, rendererFor } from "./render-policy.ts";

/** Names a reader recognises; a grammar the viewer already names beats a MIME string. */
const TYPE_NAMES: Record<string, string> = {
  typescript: "TypeScript", javascript: "JavaScript", tsx: "TSX", jsx: "JSX", python: "Python",
  ruby: "Ruby", go: "Go", rust: "Rust", java: "Java", kotlin: "Kotlin", c: "C", cpp: "C++",
  csharp: "C#", php: "PHP", json: "JSON", jsonc: "JSONC", json5: "JSON5", yaml: "YAML",
  toml: "TOML", ini: "INI", bash: "Shell", sql: "SQL", log: "Log", diff: "Diff", css: "CSS",
  scss: "SCSS", less: "Less", markup: "XML", protobuf: "Protobuf", graphql: "GraphQL",
  makefile: "Makefile",
};

/**
 * "Markdown · 2.6 KB": what the file is in the reader's words, and how much of
 * there is. A code file is named by its language, a picture by its format.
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
    else if (kind === "audio") label = t("meta.audio");
    else if (kind === "video") label = t("meta.video");
    else if (kind === "image" || kind === "text") label = sub.toUpperCase();
    else label = sub.charAt(0).toUpperCase() + sub.slice(1);
  }
  return `${label} · ${formatBytes(size)}`;
}

/**
 * A document's relative links are written against its own directory, but a
 * README rendered at the directory's URL needs the README's directory in front
 * of every relative href/src. A scheme, an anchor or a root-relative path is
 * already absolute and is left alone.
 */
export function prefixRelativeUrls(html: string, base: string): string {
  if (base === "") return html;
  return html.replace(
    /(\s(?:href|src)=")([^"]*)"/g,
    (match: string, head: string, value: string) =>
      value === "" ||
      value.startsWith("#") ||
      value.startsWith("?") ||
      value.startsWith("/") ||
      /^[a-z][a-z0-9+.-]*:/i.test(value)
        ? match
        : head + base + value + '"',
  );
}
