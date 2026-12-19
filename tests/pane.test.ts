import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe as describeFile, prefixRelativeUrls } from "../src/describe.ts";
import { treePath } from "../src/tree.ts";

let root = "";
let out = "";

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "openx-file-meta-"));
  out = mkdtempSync(join(tmpdir(), "openx-outside-"));
  writeFileSync(join(root, "note.md"), "# Title\n");
  writeFileSync(join(root, "app.ts"), "const x = 1;\n");
  writeFileSync(join(out, "secret.txt"), "secret\n");
  symlinkSync(join(out, "secret.txt"), join(root, "link.txt"));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(out, { recursive: true, force: true });
});

describe("describe", () => {
  test("names a markdown document, a code language and a pdf in the reader's words", () => {
    expect(describeFile("note.md", "text/plain", 5)).toContain("Markdown · ");
    expect(describeFile("app.ts", "application/x-typescript", 10)).toContain("TypeScript · ");
    expect(describeFile("doc.pdf", "application/pdf", 2048)).toBe("PDF · 2.0 KB");
  });

  test("names media by what it is rather than its container", () => {
    expect(describeFile("clip.mp4", "video/mp4", 10)).toContain("Video · ");
    expect(describeFile("tone.wav", "audio/wav", 10)).toContain("Audio · ");
    expect(describeFile("pic.png", "image/png", 10)).toContain("PNG · ");
  });

  test("an unknown binary is a generic file", () => {
    expect(describeFile("blob", "application/octet-stream", 10)).toContain("File · ");
  });
});

describe("prefixRelativeUrls", () => {
  test("a README found in docs/ resolves its relative links under docs/", () => {
    const html = prefixRelativeUrls(
      '<a href="other.md">x</a> <img src="pic.png"> <a href="#top">t</a> <a href="/root">r</a> <a href="https://x.test/">w</a>',
      "docs/",
    );
    expect(html).toContain('href="docs/other.md"');
    expect(html).toContain('src="docs/pic.png"');
    expect(html).toContain('href="#top"');
    expect(html).toContain('href="/root"');
    expect(html).toContain('href="https://x.test/"');
  });

  test("a README beside the directory keeps its links unchanged", () => {
    const html = '<a href="other.md">x</a>';
    expect(prefixRelativeUrls(html, "")).toBe(html);
  });
});

describe("treePath", () => {
  test("resolves a decoded path inside the directory", () => {
    const base = realpathSync(root);
    expect(treePath(base, "note.md")).toBe(join(base, "note.md"));
  });

  test("refuses a segment that climbs out or a link that leaves", () => {
    const base = realpathSync(root);
    expect(treePath(base, "../outside.txt")).toBeNull();
    expect(treePath(base, "dir/../../x")).toBeNull();
    expect(treePath(base, "link.txt")).toBeNull();
  });
});
