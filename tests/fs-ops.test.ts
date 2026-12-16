import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEntry, FsError, fsStatusFor } from "../src/fs-ops.ts";

let base = "";
let root = "";
let outside = "";

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "openx-fs-ops-"));
  root = join(base, "root");
  outside = join(base, "outside");
  mkdirSync(root);
  mkdirSync(outside);
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

function kindOf(fn: () => unknown): string {
  try {
    fn();
  } catch (error) {
    if (error instanceof FsError) return error.kind;
    throw error;
  }
  return "no-error";
}

describe("createEntry", () => {
  test("creates an empty file named untitled at the root", () => {
    const result = createEntry(root, { kind: "file" });
    expect(result).toEqual({ path: "untitled", kind: "file", name: "untitled" });
    expect(statSync(join(root, "untitled")).isFile()).toBe(true);
    expect(readFileSync(join(root, "untitled"), "utf8")).toBe("");
  });

  test("creates an empty folder named untitled folder at the root", () => {
    const result = createEntry(root, { kind: "dir" });
    expect(result).toEqual({ path: "untitled folder", kind: "dir", name: "untitled folder" });
    expect(statSync(join(root, "untitled folder")).isDirectory()).toBe(true);
  });

  test("default names avoid existing entries by numeric fallback", () => {
    expect(createEntry(root, { kind: "file" }).name).toBe("untitled");
    expect(createEntry(root, { kind: "file" }).name).toBe("untitled-1");
    writeFileSync(join(root, "untitled-2"), "taken");
    expect(createEntry(root, { kind: "file" }).name).toBe("untitled-3");

    expect(createEntry(root, { kind: "dir" }).name).toBe("untitled folder");
    expect(createEntry(root, { kind: "dir" }).name).toBe("untitled folder-1");
  });

  test("creates inside an existing relative directory", () => {
    mkdirSync(join(root, "notes", "deep"), { recursive: true });
    const result = createEntry(root, { kind: "file", parent: "notes/deep" });
    expect(result).toEqual({
      path: "notes/deep/untitled",
      kind: "file",
      name: "untitled",
    });
    expect(statSync(join(root, "notes/deep/untitled")).isFile()).toBe(true);
  });

  test("an explicit name is created exclusively and conflicts without touching the target", () => {
    const first = createEntry(root, { kind: "file", name: "report.md" });
    expect(first).toEqual({ path: "report.md", kind: "file", name: "report.md" });
    writeFileSync(join(root, "report.md"), "keep me");
    expect(kindOf(() => createEntry(root, { kind: "file", name: "report.md" }))).toBe("conflict");
    expect(kindOf(() => createEntry(root, { kind: "dir", name: "report.md" }))).toBe("conflict");
    expect(readFileSync(join(root, "report.md"), "utf8")).toBe("keep me");
  });

  test("absolute paths, traversal, dot names and NUL are refused", () => {
    for (const parent of ["/etc", "a/../b", "./a", "a//b", "a/./b", "a\\b", "a\u0000b"]) {
      expect(kindOf(() => createEntry(root, { kind: "file", parent }))).toBe("invalid-path");
    }
    for (const name of ["", ".", "..", "a/b", "a\\b", "a\u0000b", "line\nbreak"]) {
      expect(kindOf(() => createEntry(root, { kind: "file", name }))).toBe("invalid-path");
    }
    expect(kindOf(() => createEntry(root, { kind: "file", parent: 7 as unknown as string }))).toBe("invalid-path");
  });

  test("a missing parent is not found and a file parent is not a directory", () => {
    expect(kindOf(() => createEntry(root, { kind: "file", parent: "missing" }))).toBe("not-found");
    writeFileSync(join(root, "file.txt"), "x");
    expect(kindOf(() => createEntry(root, { kind: "file", parent: "file.txt" }))).toBe("invalid-path");
  });

  test("a symlinked parent is never followed, even when it points inside the root", () => {
    mkdirSync(join(root, "real"));
    symlinkSync(join(root, "real"), join(root, "inside-link"));
    symlinkSync(outside, join(root, "outside-link"));
    expect(kindOf(() => createEntry(root, { kind: "file", parent: "inside-link" }))).toBe("outside-root");
    expect(kindOf(() => createEntry(root, { kind: "file", parent: "outside-link" }))).toBe("outside-root");
    expect(kindOf(() => createEntry(root, { kind: "file", parent: "inside-link/deeper" }))).toBe("outside-root");
    expect((() => { try { lstatSync(join(root, "real", "untitled")); return "is-file"; } catch { return "absent"; } })()).toBe("absent");
    expect((() => { try { lstatSync(join(outside, "untitled")); return "is-file"; } catch { return "absent"; } })()).toBe("absent");
  });

  test("an existing symlink target is a conflict and is not written through", () => {
    writeFileSync(join(outside, "secret.txt"), "secret");
    symlinkSync(join(outside, "secret.txt"), join(root, "link.txt"));
    expect(kindOf(() => createEntry(root, { kind: "file", name: "link.txt" }))).toBe("conflict");
    expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("secret");
  });

  test("structured errors map to HTTP statuses", () => {
    expect(fsStatusFor("invalid-path")).toBe(400);
    expect(fsStatusFor("outside-root")).toBe(400);
    expect(fsStatusFor("not-found")).toBe(404);
    expect(fsStatusFor("conflict")).toBe(409);
    expect(fsStatusFor("permission")).toBe(403);
    expect(fsStatusFor("io")).toBe(500);
  });
});
