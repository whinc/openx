import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEntry, duplicateEntry, FsError, fsStatusFor, renameEntry } from "../src/fs-ops.ts";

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

describe("renameEntry", () => {
  test("renames a file in place, preserving its content and permissions", () => {
    writeFileSync(join(root, "notes.txt"), "keep me");
    chmodSync(join(root, "notes.txt"), 0o640);

    const result = renameEntry(root, { path: "notes.txt", name: "renamed.md" });

    expect(result).toEqual({ path: "renamed.md", name: "renamed.md", kind: "file" });
    expect(readFileSync(join(root, "renamed.md"), "utf8")).toBe("keep me");
    expect(statSync(join(root, "renamed.md")).mode & 0o777).toBe(0o640);
    expect((() => { try { lstatSync(join(root, "notes.txt")); return "present"; } catch { return "absent"; } })()).toBe("absent");
  });

  test("renames a nested file inside a relative directory", () => {
    mkdirSync(join(root, "notes"));
    writeFileSync(join(root, "notes", "draft.md"), "draft");

    const result = renameEntry(root, { path: "notes/draft.md", name: "final.md" });

    expect(result).toEqual({ path: "notes/final.md", name: "final.md", kind: "file" });
    expect(readFileSync(join(root, "notes", "final.md"), "utf8")).toBe("draft");
  });

  test("renames a folder with its contents intact", () => {
    mkdirSync(join(root, "old", "deep"), { recursive: true });
    writeFileSync(join(root, "old", "deep", "file.txt"), "inside");

    const result = renameEntry(root, { path: "old", name: "new" });

    expect(result).toEqual({ path: "new", name: "new", kind: "dir" });
    expect(statSync(join(root, "new")).isDirectory()).toBe(true);
    expect(readFileSync(join(root, "new", "deep", "file.txt"), "utf8")).toBe("inside");
  });

  test("refuses invalid names and paths with readable errors", () => {
    writeFileSync(join(root, "file.txt"), "x");
    for (const name of ["", ".", "..", "a/b", "a\\b", "a\u0000b", "line\nbreak"]) {
      expect(kindOf(() => renameEntry(root, { path: "file.txt", name }))).toBe("invalid-path");
    }
    for (const path of ["", "/file.txt", "../file.txt", "a/../file.txt", "./file.txt", "missing//x", "a\\b"]) {
      expect(kindOf(() => renameEntry(root, { path, name: "new.txt" }))).toBe("invalid-path");
    }
    expect(readFileSync(join(root, "file.txt"), "utf8")).toBe("x");
  });

  test("a missing source is not found", () => {
    expect(kindOf(() => renameEntry(root, { path: "missing.txt", name: "new.txt" }))).toBe("not-found");
  });

  test("an existing destination is a conflict and leaves both entries untouched", () => {
    writeFileSync(join(root, "source.txt"), "source");
    writeFileSync(join(root, "target.txt"), "target");

    expect(kindOf(() => renameEntry(root, { path: "source.txt", name: "target.txt" }))).toBe("conflict");

    expect(readFileSync(join(root, "source.txt"), "utf8")).toBe("source");
    expect(readFileSync(join(root, "target.txt"), "utf8")).toBe("target");
  });

  test("a single file replace overwrites the target after explicit replace", () => {
    writeFileSync(join(root, "source.txt"), "source");
    writeFileSync(join(root, "target.txt"), "target");
    chmodSync(join(root, "source.txt"), 0o640);

    const result = renameEntry(root, { path: "source.txt", name: "target.txt", replace: true });

    expect(result).toEqual({ path: "target.txt", name: "target.txt", kind: "file" });
    expect(readFileSync(join(root, "target.txt"), "utf8")).toBe("source");
    expect(statSync(join(root, "target.txt")).mode & 0o777).toBe(0o640);
    expect((() => { try { lstatSync(join(root, "source.txt")); return "present"; } catch { return "absent"; } })()).toBe("absent");
  });

  test("a folder conflict aborts even with replace and changes nothing", () => {
    mkdirSync(join(root, "left"));
    writeFileSync(join(root, "left", "a.txt"), "left");
    mkdirSync(join(root, "right"));
    writeFileSync(join(root, "right", "b.txt"), "right");

    expect(kindOf(() => renameEntry(root, { path: "left", name: "right", replace: true }))).toBe("conflict");

    expect(readFileSync(join(root, "left", "a.txt"), "utf8")).toBe("left");
    expect(readFileSync(join(root, "right", "b.txt"), "utf8")).toBe("right");
  });

  test("a file cannot replace an existing folder even with replace", () => {
    writeFileSync(join(root, "source.txt"), "source");
    mkdirSync(join(root, "folder"));
    writeFileSync(join(root, "folder", "keep.txt"), "keep");

    expect(kindOf(() => renameEntry(root, { path: "source.txt", name: "folder", replace: true }))).toBe("conflict");

    expect(readFileSync(join(root, "source.txt"), "utf8")).toBe("source");
    expect(readFileSync(join(root, "folder", "keep.txt"), "utf8")).toBe("keep");
  });

  test("renaming a symlink moves the link itself without touching its target", () => {
    writeFileSync(join(outside, "secret.txt"), "secret");
    symlinkSync(join(outside, "secret.txt"), join(root, "link.txt"));

    const result = renameEntry(root, { path: "link.txt", name: "moved-link.txt" });

    expect(result).toEqual({ path: "moved-link.txt", name: "moved-link.txt", kind: "file" });
    expect(lstatSync(join(root, "moved-link.txt")).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("secret");
  });

  test("an existing symlink destination is a conflict and is not followed", () => {
    writeFileSync(join(root, "source.txt"), "source");
    writeFileSync(join(outside, "secret.txt"), "secret");
    symlinkSync(join(outside, "secret.txt"), join(root, "link.txt"));

    expect(kindOf(() => renameEntry(root, { path: "source.txt", name: "link.txt" }))).toBe("conflict");
    expect(readFileSync(join(root, "source.txt"), "utf8")).toBe("source");
    expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("secret");
  });

  test("replacing a symlink destination swaps the link entry and leaves the target alone", () => {
    writeFileSync(join(root, "source.txt"), "source");
    writeFileSync(join(outside, "secret.txt"), "secret");
    symlinkSync(join(outside, "secret.txt"), join(root, "link.txt"));

    const result = renameEntry(root, { path: "source.txt", name: "link.txt", replace: true });

    expect(result).toEqual({ path: "link.txt", name: "link.txt", kind: "file" });
    expect(lstatSync(join(root, "link.txt")).isSymbolicLink()).toBe(false);
    expect(readFileSync(join(root, "link.txt"), "utf8")).toBe("source");
    expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("secret");
  });

  test("a symlinked parent is never followed for rename", () => {
    mkdirSync(join(root, "real"));
    writeFileSync(join(root, "real", "file.txt"), "x");
    symlinkSync(join(root, "real"), join(root, "inside-link"));
    symlinkSync(outside, join(root, "outside-link"));
    writeFileSync(join(outside, "file.txt"), "outside");

    expect(kindOf(() => renameEntry(root, { path: "inside-link/file.txt", name: "new.txt" }))).toBe("outside-root");
    expect(kindOf(() => renameEntry(root, { path: "outside-link/file.txt", name: "new.txt" }))).toBe("outside-root");
    expect(readFileSync(join(root, "real", "file.txt"), "utf8")).toBe("x");
    expect(readFileSync(join(outside, "file.txt"), "utf8")).toBe("outside");
  });

  test("a root path cannot be renamed", () => {
    expect(kindOf(() => renameEntry(root, { path: "", name: "new" }))).toBe("invalid-path");
  });
});

describe("duplicateEntry", () => {
  test("duplicates a file alongside it with copy in the name and preserves content and permissions", () => {
    writeFileSync(join(root, "notes.txt"), "keep me");
    chmodSync(join(root, "notes.txt"), 0o640);

    const result = duplicateEntry(root, { path: "notes.txt" });

    expect(result).toEqual({ path: "notes copy.txt", name: "notes copy.txt", kind: "file" });
    expect(readFileSync(join(root, "notes copy.txt"), "utf8")).toBe("keep me");
    expect(statSync(join(root, "notes copy.txt")).mode & 0o777).toBe(0o640);
    expect(readFileSync(join(root, "notes.txt"), "utf8")).toBe("keep me");
  });

  test("duplicates a folder recursively, preserving contents, nested permissions and its own permissions", () => {
    mkdirSync(join(root, "docs", "deep"), { recursive: true });
    writeFileSync(join(root, "docs", "readme.md"), "docs");
    writeFileSync(join(root, "docs", "deep", "draft.txt"), "draft");
    chmodSync(join(root, "docs", "readme.md"), 0o640);
    chmodSync(join(root, "docs", "deep"), 0o750);
    chmodSync(join(root, "docs"), 0o750);

    const result = duplicateEntry(root, { path: "docs" });

    expect(result).toEqual({ path: "docs copy", name: "docs copy", kind: "dir" });
    expect(statSync(join(root, "docs copy")).isDirectory()).toBe(true);
    expect(statSync(join(root, "docs copy")).mode & 0o777).toBe(0o750);
    expect(statSync(join(root, "docs copy", "deep")).mode & 0o777).toBe(0o750);
    expect(readFileSync(join(root, "docs copy", "readme.md"), "utf8")).toBe("docs");
    expect(statSync(join(root, "docs copy", "readme.md")).mode & 0o777).toBe(0o640);
    expect(readFileSync(join(root, "docs copy", "deep", "draft.txt"), "utf8")).toBe("draft");
    expect(readFileSync(join(root, "docs", "deep", "draft.txt"), "utf8")).toBe("draft");
  });

  test("names copies after the last extension segment and increments on collision", () => {
    writeFileSync(join(root, "report.md"), "report");
    writeFileSync(join(root, "archive.tar.gz"), "archive");
    writeFileSync(join(root, "README"), "readme");
    writeFileSync(join(root, ".env"), "env");
    mkdirSync(join(root, "docs"));
    writeFileSync(join(root, "docs", "inside.txt"), "inside");

    expect(duplicateEntry(root, { path: "report.md" }).name).toBe("report copy.md");
    expect(duplicateEntry(root, { path: "report.md" }).name).toBe("report copy 2.md");
    expect(duplicateEntry(root, { path: "archive.tar.gz" }).name).toBe("archive.tar copy.gz");
    expect(duplicateEntry(root, { path: "README" }).name).toBe("README copy");
    expect(duplicateEntry(root, { path: "README" }).name).toBe("README copy 2");
    expect(duplicateEntry(root, { path: ".env" }).name).toBe(".env copy");
    expect(duplicateEntry(root, { path: "docs" })).toEqual({ path: "docs copy", name: "docs copy", kind: "dir" });
    expect(duplicateEntry(root, { path: "docs" })).toEqual({ path: "docs copy 2", name: "docs copy 2", kind: "dir" });
    expect(readFileSync(join(root, "docs copy 2", "inside.txt"), "utf8")).toBe("inside");
  });

  test("skips occupied copy names without overwriting any entry", () => {
    writeFileSync(join(root, "notes.txt"), "source");
    writeFileSync(join(root, "notes copy.txt"), "existing");
    mkdirSync(join(root, "notes copy 2.txt"));
    writeFileSync(join(root, "notes copy 2.txt", "keep"), "keep");

    const result = duplicateEntry(root, { path: "notes.txt" });

    expect(result).toEqual({ path: "notes copy 3.txt", name: "notes copy 3.txt", kind: "file" });
    expect(readFileSync(join(root, "notes copy.txt"), "utf8")).toBe("existing");
    expect(readFileSync(join(root, "notes copy 3.txt"), "utf8")).toBe("source");
  });

  test("duplicates inside a nested relative directory", () => {
    mkdirSync(join(root, "notes", "deep"), { recursive: true });
    writeFileSync(join(root, "notes", "deep", "draft.md"), "draft");

    const result = duplicateEntry(root, { path: "notes/deep/draft.md" });

    expect(result).toEqual({
      path: "notes/deep/draft copy.md",
      name: "draft copy.md",
      kind: "file",
    });
    expect(readFileSync(join(root, "notes", "deep", "draft copy.md"), "utf8")).toBe("draft");
  });

  test("refuses invalid paths, traversal, absolute paths and the root itself", () => {
    writeFileSync(join(root, "file.txt"), "x");
    for (const path of ["", "/etc/passwd", "../outside/file.txt", "a/../file.txt", "./file.txt", "missing//x", "a\\b"]) {
      expect(kindOf(() => duplicateEntry(root, { path }))).toBe("invalid-path");
    }
    expect(kindOf(() => duplicateEntry(root, { path: 7 as unknown as string }))).toBe("invalid-path");
    expect(kindOf(() => duplicateEntry(root, null as unknown as { path: string }))).toBe("invalid-path");
  });

  test("a missing source is not found", () => {
    expect(kindOf(() => duplicateEntry(root, { path: "missing.txt" }))).toBe("not-found");
  });

  test("a symlinked parent is never followed or written through", () => {
    mkdirSync(join(root, "real"));
    writeFileSync(join(root, "real", "file.txt"), "inside");
    symlinkSync(join(root, "real"), join(root, "inside-link"));
    symlinkSync(outside, join(root, "outside-link"));
    writeFileSync(join(outside, "file.txt"), "outside");

    expect(kindOf(() => duplicateEntry(root, { path: "inside-link/file.txt" }))).toBe("outside-root");
    expect(kindOf(() => duplicateEntry(root, { path: "outside-link/file.txt" }))).toBe("outside-root");
    expect((() => { try { lstatSync(join(root, "real", "file copy.txt")); return "present"; } catch { return "absent"; } })()).toBe("absent");
    expect((() => { try { lstatSync(join(outside, "file copy.txt")); return "present"; } catch { return "absent"; } })()).toBe("absent");
  });

  test("symlinks are copied as links without following them outside the root", () => {
    writeFileSync(join(outside, "secret.txt"), "secret");
    symlinkSync(join(outside, "secret.txt"), join(root, "link.txt"));
    mkdirSync(join(root, "bundle"));
    writeFileSync(join(root, "bundle", "a.txt"), "a");
    symlinkSync(join(outside, "secret.txt"), join(root, "bundle", "secret-link"));

    const fileCopy = duplicateEntry(root, { path: "link.txt" });
    expect(fileCopy).toEqual({ path: "link copy.txt", name: "link copy.txt", kind: "file" });
    expect(lstatSync(join(root, "link copy.txt")).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("secret");

    const dirCopy = duplicateEntry(root, { path: "bundle" });
    expect(dirCopy.path).toBe("bundle copy");
    expect(readFileSync(join(root, "bundle copy", "a.txt"), "utf8")).toBe("a");
    expect(lstatSync(join(root, "bundle copy", "secret-link")).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("secret");
  });
});
