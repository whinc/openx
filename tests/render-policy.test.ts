import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  codeLanguage,
  decide,
  isMarkdownPath,
  isTextSample,
  languageName,
  mediaType,
  needsSample,
  normalizeType,
  rendererFor,
} from "../src/render-policy.ts";

describe("type normalisation", () => {
  test("a reported type is compared without its parameters or case", () => {
    expect(normalizeType("text/html; charset=UTF-8")).toBe("text/html");
    expect(normalizeType("  APPLICATION/PDF ")).toBe("application/pdf");
    expect(normalizeType("")).toBe("");
  });

  test("only an empty or octet-stream type asks for the sample", () => {
    expect(needsSample("")).toBe(true);
    expect(needsSample("application/octet-stream")).toBe(true);
    expect(needsSample("application/octet-stream; x=y")).toBe(true);
    expect(needsSample("text/plain")).toBe(false);
    expect(needsSample("image/png")).toBe(false);
  });
});

describe("decide", () => {
  test("html keeps its own type and runs its own scripts", () => {
    expect(decide({ type: "text/html;charset=utf-8", navigation: true, path: "page.html" })).toEqual({
      inline: true,
      type: "text/html;charset=utf-8",
      nativeKind: "frame",
    });
  });

  test("svg becomes a page on a navigation but keeps its type as a subresource", () => {
    expect(decide({ type: "image/svg+xml", navigation: true, path: "icon.svg" })).toEqual({
      inline: true,
      type: "image/svg+xml",
      renderer: "svg",
    });
    expect(decide({ type: "image/svg+xml", navigation: false, path: "icon.svg" })).toEqual({
      inline: true,
      type: "image/svg+xml",
    });
  });

  test("a subresource keeps the svg type exactly as reported, parameters included", () => {
    expect(decide({ type: "image/svg+xml; charset=utf-8", navigation: false, path: "i.svg" })).toEqual({
      inline: true,
      type: "image/svg+xml; charset=utf-8",
    });
  });

  test("images, audio, video and pdf stay inline with their native wrapper on a navigation", () => {
    const cases: [string, "image" | "audio" | "video" | "frame"][] = [
      ["image/png", "image"],
      ["audio/mpeg", "audio"],
      ["video/mp4", "video"],
      ["application/pdf", "frame"],
    ];
    for (const [type, nativeKind] of cases) {
      expect(decide({ type, navigation: true, path: "media.bin" })).toEqual({
        inline: true,
        type,
        nativeKind,
      });
      expect(decide({ type, navigation: false, path: "media.bin" })).toEqual({ inline: true, type });
    }
  });

  test("a quicktime movie is served as video/mp4 so Chromium plays it", () => {
    expect(mediaType("video/quicktime")).toBe("video/mp4");
    expect(mediaType("video/quicktime; codecs=h264")).toBe("video/mp4");
    expect(mediaType("video/mp4")).toBe("video/mp4");
    expect(decide({ type: "video/quicktime", navigation: true, path: "sample.mov" })).toEqual({
      inline: true,
      type: "video/mp4",
      nativeKind: "video",
    });
  });

  test("text and the application text types become plain text in the text viewer", () => {
    const cases: [string, string, string | undefined][] = [
      ["text/plain", "notes.txt", undefined],
      ["text/markdown;charset=utf-8", "readme.mdown", undefined],
      ["application/json", "data.json", "json"],
      ["application/x-yaml", "config.yml", "yaml"],
      ["application/javascript", "app.js", "javascript"],
      ["application/x-sh", "run.sh", "bash"],
    ];
    for (const [type, path, language] of cases) {
      expect(decide({ type: type!, navigation: true, path: path! })).toEqual({
        inline: true,
        type: "text/plain; charset=utf-8",
        renderer: "code",
        ...(language ? { language } : {}),
      });
    }
  });

  // The reported type of a source file is not dependable: Bun 1.4.5 on macOS
  // calls these four application/*, and none of those names is in the text
  // table, so they used to fall through to an attachment.
  test("a code extension is text whatever type the platform reports", () => {
    const cases: [string, string, string][] = [
      ["application/x-sql", "report.sql", "sql"],
      ["application/rls-services+xml", "main.rs", "rust"],
      ["application/x-httpd-php", "index.php", "php"],
      ["application/json5", "tsconfig.json5", "json5"],
    ];
    for (const [type, path, language] of cases) {
      expect(decide({ type, navigation: true, path })).toEqual({
        inline: true,
        type: "text/plain; charset=utf-8",
        renderer: "code",
        language,
      });
    }
  });

  test("the type Bun reports for a real file still lands on the text page", () => {
    const dir = mkdtempSync(join(tmpdir(), "openx-types-"));
    try {
      for (const name of ["a.sql", "b.rs", "c.php", "d.json5"]) {
        writeFileSync(join(dir, name), "x\n");
        const reported = Bun.file(join(dir, name)).type;
        expect(decide({ type: reported, navigation: true, path: name }).renderer).toBe("code");
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("an unknown type with a text sample lands on the text viewer", () => {
    const sample = new TextEncoder().encode("hello\nworld\n");
    expect(
      decide({ type: "application/octet-stream", navigation: true, path: "sample.zzz", sample }),
    ).toEqual({ inline: true, type: "text/plain; charset=utf-8", renderer: "code" });
  });

  test("an unknown type with a binary sample gets the download page on a navigation", () => {
    const sample = new Uint8Array([0x00, 0x01, 0x02]);
    expect(
      decide({ type: "application/octet-stream", navigation: true, path: "sample.zzz", sample }),
    ).toEqual({ inline: false, type: "application/octet-stream", renderer: "download" });
  });

  test("zip and office documents get the download page on a navigation", () => {
    for (const [type, path] of [
      ["application/zip", "archive.zip"],
      ["application/vnd.openxmlformats-officedocument.wordprocessingml.document", "report.docx"],
    ]) {
      expect(decide({ type: type!, navigation: true, path: path! })).toEqual({
        inline: false,
        type,
        renderer: "download",
      });
    }
  });

  test("an empty file counts as text", () => {
    expect(decide({ type: "", navigation: true, path: "empty.txt", sample: new Uint8Array() })).toEqual({
      inline: true,
      type: "text/plain; charset=utf-8",
      renderer: "code",
    });
  });

  test("markdown becomes the markdown page on a navigation, HEAD or framed GET", () => {
    for (const input of [
      { navigation: true },
      { navigation: false, head: true },
      { navigation: false, framed: true },
    ]) {
      expect(decide({ type: "text/plain", path: "README.MD", ...input })).toEqual({
        inline: true,
        type: "text/plain; charset=utf-8",
        renderer: "markdown",
      });
    }
  });

  test("markdown off a page request keeps its bytes and markdown type", () => {
    expect(decide({ type: "text/plain", navigation: false, path: "README.md" })).toEqual({
      inline: true,
      type: "text/markdown; charset=utf-8",
    });
    expect(decide({ type: "text/plain", navigation: true, path: "README.md", download: true })).toEqual({
      inline: false,
      type: "text/plain",
    });
  });

  test("off a navigation the file keeps its reported bytes and type", () => {
    expect(decide({ type: "text/javascript", navigation: false, path: "a.ts" })).toEqual({
      inline: true,
      type: "text/javascript",
    });
    expect(decide({ type: "text/csv", navigation: false, path: "a.csv" })).toEqual({
      inline: true,
      type: "text/csv",
    });
    expect(decide({ type: "application/zip", navigation: false, path: "a.zip" })).toEqual({
      inline: true,
      type: "application/zip",
    });
    expect(decide({ type: "application/zip", navigation: false, path: "a.zip", download: true })).toEqual({
      inline: false,
      type: "application/zip",
    });
    expect(decide({ type: "", navigation: false, path: "blob" })).toEqual({
      inline: true,
      type: "application/octet-stream",
    });
  });

  test("a non-navigation never selects a renderer", () => {
    const sample = new TextEncoder().encode("const x = 1;\n");
    for (const type of ["text/plain", "application/json", "application/octet-stream", "application/zip"]) {
      const decision = decide({ type, navigation: false, path: "a.ts", sample });
      expect(decision.renderer).toBeUndefined();
      expect(decision.nativeKind).toBeUndefined();
      expect(decision.delimiter).toBeUndefined();
      expect(decision.language).toBeUndefined();
    }
  });
});

describe("rendererFor", () => {
  test("a highlightable extension selects the text viewer", () => {
    for (const path of [
      "a.ts",
      "b.py",
      "c.json",
      "d.yaml",
      "e.sql",
      "f.sh",
      "g.log",
      "h.diff",
      "/x/y/Z.TS",
      "C:\\work\\Main.PY",
    ]) {
      expect(rendererFor(path)).toBe("code");
    }
  });

  test("a notebook extension selects the notebook viewer", () => {
    for (const path of ["analysis.ipynb", "/x/y/REPORT.IPYNB", "C:\\work\\nb.ipynb"]) {
      expect(rendererFor(path)).toBe("notebook");
    }
  });

  test("a markdown extension selects the markdown page", () => {
    for (const path of ["a.md", "README.MD", "notes.Markdown", "/x/y/c.markdown"]) {
      expect(rendererFor(path)).toBe("markdown");
    }
  });

  test("a path no renderer claims is null, so the text fallback decides", () => {
    for (const path of ["x.zzz", "LICENSE", "README", "notes", "/a/b/c"]) {
      expect(rendererFor(path)).toBeNull();
    }
  });
});

describe("codeLanguage", () => {
  test("the extension names the grammar, whatever its case", () => {
    const cases: [string, string][] = [
      ["a.ts", "typescript"],
      ["a.tsx", "tsx"],
      ["a.js", "javascript"],
      ["a.py", "python"],
      ["a.json", "json"],
      ["a.yaml", "yaml"],
      ["a.yml", "yaml"],
      ["a.toml", "toml"],
      ["a.sql", "sql"],
      ["a.sh", "bash"],
      ["a.log", "log"],
      ["a.diff", "diff"],
      ["A.TS", "typescript"],
    ];
    for (const [path, language] of cases) {
      expect(codeLanguage(path)).toBe(language);
    }
  });

  test("a file with nothing to highlight has no grammar", () => {
    for (const path of ["notes.txt", "LICENSE", ".bashrc", "a.zzz", "noext"]) {
      expect(codeLanguage(path)).toBeNull();
    }
  });
});

describe("languageName", () => {
  test("a known grammar gets its reader-facing name", () => {
    expect(languageName("typescript")).toBe("TypeScript");
    expect(languageName("cpp")).toBe("C++");
    expect(languageName("bash")).toBe("Shell");
    expect(languageName("json")).toBe("JSON");
  });

  test("an unknown grammar falls back to upper case", () => {
    expect(languageName("unknown")).toBe("UNKNOWN");
  });
});

describe("isMarkdownPath", () => {
  test(".md and .markdown are markdown whatever their case", () => {
    for (const path of ["x.md", "README.MD", "notes.Markdown", "/a/b/c.markdown"]) {
      expect(isMarkdownPath(path)).toBe(true);
    }
  });

  test("names that only look like markdown are not", () => {
    for (const path of ["x.mdx", "readme.md.txt", "md", "markdown", "x.markdown.bak"]) {
      expect(isMarkdownPath(path)).toBe(false);
    }
  });
});

describe("isTextSample", () => {
  test("a NUL byte anywhere disqualifies", () => {
    expect(isTextSample(new Uint8Array([0x61, 0x00, 0x62]))).toBe(false);
  });

  test("a multibyte character cut at the edge is retried", () => {
    const full = new TextEncoder().encode("日本語");
    expect(isTextSample(full.subarray(0, full.length - 1))).toBe(true);
  });

  test("invalid utf-8 is binary", () => {
    expect(isTextSample(new Uint8Array([0xff, 0xfe, 0xfd]))).toBe(false);
  });
});

describe("the table renderer", () => {
  test("csv and tsv claim the table page, whatever their case", () => {
    for (const path of ["a.csv", "b.tsv", "/x/y/Report.CSV", "C:\\work\\Data.TSV"]) {
      expect(rendererFor(path)).toBe("csv");
    }
  });

  test("a navigation of a csv hands it to the table renderer with its separator", () => {
    for (const [path, delimiter] of [
      ["a.csv", ","],
      ["b.tsv", "\t"],
      ["/x/y/Report.CSV", ","],
      ["C:\\work\\Data.TSV", "\t"],
    ] as const) {
      expect(decide({ type: "text/csv", navigation: true, path })).toEqual({
        inline: true,
        type: "text/plain; charset=utf-8",
        renderer: "csv",
        delimiter,
      });
    }
  });

  test("a non-navigation of a csv keeps its bytes", () => {
    const decision = decide({ type: "text/csv", navigation: false, path: "a.csv" });
    expect(decision.renderer).toBeUndefined();
  });
});
