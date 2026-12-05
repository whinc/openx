import { describe, expect, test } from "bun:test";
import { decide, isMarkdownPath, isTextSample, needsSample, normalizeType } from "../src/render-policy.ts";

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
    expect(decide({ type: "text/html;charset=utf-8", navigation: true })).toEqual({
      inline: true,
      type: "text/html;charset=utf-8",
    });
  });

  test("svg downloads on a navigation but keeps its type as a subresource", () => {
    expect(decide({ type: "image/svg+xml", navigation: true })).toEqual({
      inline: false,
      type: "image/svg+xml",
    });
    expect(decide({ type: "image/svg+xml", navigation: false })).toEqual({
      inline: true,
      type: "image/svg+xml",
    });
  });

  test("images, audio, video and pdf stay inline", () => {
    for (const type of ["image/png", "audio/mpeg", "video/mp4", "application/pdf"]) {
      expect(decide({ type, navigation: true })).toEqual({ inline: true, type });
    }
  });

  test("text and the application text types become plain text", () => {
    for (const type of [
      "text/plain",
      "text/markdown;charset=utf-8",
      "application/json",
      "application/x-yaml",
      "application/javascript",
      "application/x-sh",
    ]) {
      expect(decide({ type, navigation: true })).toEqual({
        inline: true,
        type: "text/plain; charset=utf-8",
      });
    }
  });

  test("an unknown type with a text sample is plain text", () => {
    const sample = new TextEncoder().encode("hello\nworld\n");
    expect(decide({ type: "application/octet-stream", navigation: true, sample })).toEqual({
      inline: true,
      type: "text/plain; charset=utf-8",
    });
  });

  test("an unknown type with a binary sample downloads", () => {
    const sample = new Uint8Array([0x00, 0x01, 0x02]);
    expect(decide({ type: "application/octet-stream", navigation: true, sample })).toEqual({
      inline: false,
      type: "application/octet-stream",
    });
  });

  test("an empty file counts as text", () => {
    expect(decide({ type: "", navigation: true, sample: new Uint8Array() })).toEqual({
      inline: true,
      type: "text/plain; charset=utf-8",
    });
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
