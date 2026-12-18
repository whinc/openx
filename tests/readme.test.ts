import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readmePath } from "../src/tree.ts";

let root = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "openx-readme-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function put(rel: string, body = "# readme\n"): void {
  const target = join(root, rel);
  mkdirSync(join(target, ".."), { recursive: true });
  writeFileSync(target, body);
}

function expected(rel: string): string {
  return join(realpathSync(root), rel);
}

describe("readmePath", () => {
  test("picks a README.md in the directory, matching the name case-insensitively", () => {
    put("readme.md");
    expect(readmePath(root)).toBe(expected("readme.md"));
  });

  test("prefers .md over .markdown", () => {
    put("README.markdown");
    put("readme.md");
    expect(readmePath(root)).toBe(expected("readme.md"));
  });

  test("returns the name as it is on disk", () => {
    put("README.md");
    expect(readmePath(root)).toBe(expected("README.md"));
  });

  test("falls back from .github to the root to docs", () => {
    put("docs/README.md");
    expect(readmePath(root)).toBe(expected("docs/README.md"));
    put("README.md");
    expect(readmePath(root)).toBe(expected("README.md"));
    put(".github/README.md");
    expect(readmePath(root)).toBe(expected(".github/README.md"));
  });

  test("ignores nested, non-README and non-file candidates", () => {
    put("README.txt");
    put("docs/nested/README.md");
    mkdirSync(join(root, "sub"));
    mkdirSync(join(root, "README.md"));
    expect(readmePath(root)).toBeNull();
  });

  test("skips README symlinks that leave the directory and keeps looking", () => {
    const outside = mkdtempSync(join(tmpdir(), "openx-readme-outside-"));
    try {
      writeFileSync(join(outside, "README.md"), "# outside\n");
      symlinkSync(join(outside, "README.md"), join(root, "README.md"));
      put("docs/README.md");
      expect(readmePath(root)).toBe(expected("docs/README.md"));
      symlinkSync(outside, join(root, ".github"));
      expect(readmePath(root)).toBe(expected("docs/README.md"));
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
