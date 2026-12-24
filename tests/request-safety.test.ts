import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBodyText, resolvePath } from "../src/daemon.ts";
import { contentDisposition, percentEncodeFilename } from "../src/http.ts";
import { insideRoot } from "../src/shared.ts";

// Request paths are decoded segment by segment and then realpath'd, so every
// case here is expressed in the encoded form a browser or an attacker sends.
const base = realpathSync(mkdtempSync(join(tmpdir(), "openx-safety-")));
const root = join(base, "served");
const outside = join(base, "outside");
mkdirSync(join(root, "sub"), { recursive: true });
mkdirSync(outside, { recursive: true });
writeFileSync(join(root, "notes.txt"), "hello\n");
writeFileSync(join(root, "sub", "inner.txt"), "inner\n");
writeFileSync(join(outside, "secret.txt"), "secret\n");
symlinkSync(join(outside, "secret.txt"), join(root, "escape.txt"));
symlinkSync(join(root, "notes.txt"), join(root, "alias.txt"));
symlinkSync(join(root, "sub"), join(root, "dirlink"));
symlinkSync(join(root, "loop"), join(root, "loop"));

afterAll(() => rmSync(base, { recursive: true, force: true }));

describe("resolvePath", () => {
  test("a plain file and a nested file resolve inside the root", () => {
    expect(resolvePath(root, "/notes.txt")).toBe(join(root, "notes.txt"));
    expect(resolvePath(root, "/sub/inner.txt")).toBe(join(root, "sub", "inner.txt"));
  });

  test("an empty rest is the served root itself", () => {
    expect(resolvePath(root, "")).toBe(root);
    expect(resolvePath(root, "/")).toBe(root);
  });

  test("dot segments and their encoded forms never leave the root", () => {
    for (const raw of [
      "/../outside/secret.txt",
      "/%2e%2e/outside/secret.txt",
      "/%2E%2E%2Foutside%2Fsecret.txt",
      "/..%2f..%2foutside%2fsecret.txt",
      "/sub/..%2F..%2Foutside%2Fsecret.txt",
    ]) {
      expect(resolvePath(root, raw)).toBeNull();
    }
  });

  test("a single dot segment is refused rather than normalised", () => {
    expect(resolvePath(root, "/./notes.txt")).toBeNull();
  });

  test("a NUL byte, a bad escape and a missing name are all a miss", () => {
    expect(resolvePath(root, "/notes%00.txt")).toBeNull();
    expect(resolvePath(root, "/%zz")).toBeNull();
    expect(resolvePath(root, "/none.txt")).toBeNull();
  });

  test("a symlink pointing out of the root is a miss", () => {
    expect(resolvePath(root, "/escape.txt")).toBeNull();
    expect(resolvePath(root, "/sub/../escape.txt")).toBeNull();
  });

  test("a symlink that stays inside the root resolves to its target", () => {
    expect(resolvePath(root, "/alias.txt")).toBe(join(root, "notes.txt"));
    expect(resolvePath(root, "/dirlink/inner.txt")).toBe(join(root, "sub", "inner.txt"));
  });

  test("a symlink loop is a miss", () => {
    expect(resolvePath(root, "/loop")).toBeNull();
  });

  test("a root of / serves everything below it", () => {
    const file = realpathSync(join(root, "notes.txt"));
    expect(resolvePath("/", file)).toBe(file);
    expect(resolvePath("/", "/")).toBe("/");
  });
});

describe("insideRoot", () => {
  test("a directory contains itself and its children, including under /", () => {
    expect(insideRoot("/", "/etc/hosts")).toBe(true);
    expect(insideRoot("/", "/")).toBe(true);
    expect(insideRoot(root, root)).toBe(true);
    expect(insideRoot(root, join(root, "sub", "inner.txt"))).toBe(true);
    expect(insideRoot(root, outside)).toBe(false);
    expect(insideRoot("/served", "/served-other/file")).toBe(false);
  });
});

describe("readBodyText", () => {
  const streamed = (chunks: string[]): Request =>
    new Request("http://127.0.0.1/x", {
      method: "POST",
      body: new ReadableStream({
        start(controller) {
          for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
          controller.close();
        },
      }),
    });

  test("a body within the limit is decoded as one string", async () => {
    expect(await readBodyText(streamed(["hel", "lo"]), 5)).toBe("hello");
    expect(await readBodyText(streamed([]), 5)).toBe("");
  });

  test("a streamed body over the limit is refused mid-stream", async () => {
    expect(await readBodyText(streamed(["12345", "67890"]), 8)).toBeNull();
  });
});

describe("contentDisposition", () => {
  test("an ascii name keeps its bytes under filename*", () => {
    expect(contentDisposition(true, "notes.txt")).toBe(
      'inline; filename="notes.txt"; filename*=UTF-8\'\'notes.txt',
    );
    expect(contentDisposition(false, "data.bin")).toBe(
      'attachment; filename="data.bin"; filename*=UTF-8\'\'data.bin',
    );
  });

  test("a non-ascii name is percent-encoded for RFC 5987", () => {
    expect(contentDisposition(false, "bärit ö.bin")).toBe(
      'attachment; filename="b_rit _.bin"; filename*=UTF-8\'\'b%C3%A4rit%20%C3%B6.bin',
    );
  });

  test("quotes, parentheses, asterisks and line breaks are all escaped", () => {
    expect(percentEncodeFilename("a'b(c)*d")).toBe("a%27b%28c%29%2Ad");
    const header = contentDisposition(true, "a\r\nb\"c.txt");
    expect(header).not.toContain("\r");
    expect(header).not.toContain("\n");
    expect(header).toContain("%22");
  });
});
