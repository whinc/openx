import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createEntry,
  editabilityOf,
  FsError,
  fsStatusFor,
  MAX_EDIT_BYTES,
  readForEdit,
  renameEntry,
  saveForEdit,
} from "../src/fs-ops.ts";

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

describe("edit load and save", () => {
  test("reads an editable UTF-8 file with its mtime and size baseline", () => {
    writeFileSync(join(root, "note.txt"), "hello\n世界\n");
    const loaded = readForEdit(root, "note.txt");
    expect(loaded.path).toBe("note.txt");
    expect(loaded.content).toBe("hello\n世界\n");
    const stat = statSync(join(root, "note.txt"));
    expect(loaded.baseline).toEqual({ mtimeMs: stat.mtimeMs, size: stat.size });
    expect(editabilityOf(root, "note.txt")).toEqual({ editable: true });
  });

  test("refuses binary, non-UTF-8 and oversized files with a reason", () => {
    writeFileSync(join(root, "nul.bin"), Buffer.from("abc\u0000def"));
    writeFileSync(join(root, "bad.txt"), Buffer.from([0xc3, 0x28]));
    writeFileSync(join(root, "big.txt"), Buffer.alloc(MAX_EDIT_BYTES + 1, 0x61));
    for (const path of ["nul.bin", "bad.txt", "big.txt"]) {
      expect(kindOf(() => readForEdit(root, path))).toBe("not-editable");
      const info = editabilityOf(root, path);
      expect(info.editable).toBe(false);
      expect(info.message).toBeTruthy();
    }
    writeFileSync(join(root, "exact.txt"), Buffer.alloc(MAX_EDIT_BYTES, 0x61));
    expect(readForEdit(root, "exact.txt").content.length).toBe(MAX_EDIT_BYTES);
  });

  test("load and save refuse symlinks and symlinked parents without touching the target", () => {
    writeFileSync(join(outside, "secret.txt"), "secret");
    symlinkSync(join(outside, "secret.txt"), join(root, "link.txt"));
    expect(kindOf(() => readForEdit(root, "link.txt"))).toBe("outside-root");
    expect(kindOf(() => saveForEdit(root, { path: "link.txt", content: "x", baseline: { mtimeMs: 0, size: 0 }, overwrite: true }))).toBe("outside-root");
    expect(editabilityOf(root, "link.txt").editable).toBe(false);
    expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("secret");

    mkdirSync(join(root, "real"));
    writeFileSync(join(root, "real", "a.txt"), "a");
    symlinkSync(join(root, "real"), join(root, "inside-link"));
    expect(kindOf(() => readForEdit(root, "inside-link/a.txt"))).toBe("outside-root");
    expect(kindOf(() => saveForEdit(root, { path: "inside-link/a.txt", content: "b", baseline: { mtimeMs: 0, size: 0 }, overwrite: true }))).toBe("outside-root");
    expect(readFileSync(join(root, "real", "a.txt"), "utf8")).toBe("a");
  });

  test("saves atomically through a temp file and rename, preserving permissions", () => {
    writeFileSync(join(root, "doc.txt"), "old\n");
    chmodSync(join(root, "doc.txt"), 0o640);
    linkSync(join(root, "doc.txt"), join(outside, "hardlink.txt"));
    const loaded = readForEdit(root, "doc.txt");

    const saved = saveForEdit(root, {
      path: "doc.txt",
      content: "new content\n",
      baseline: loaded.baseline,
    });

    expect(readFileSync(join(root, "doc.txt"), "utf8")).toBe("new content\n");
    expect(statSync(join(root, "doc.txt")).mode & 0o777).toBe(0o640);
    expect(saved.baseline).toEqual({
      mtimeMs: statSync(join(root, "doc.txt")).mtimeMs,
      size: statSync(join(root, "doc.txt")).size,
    });
    expect(statSync(join(root, "doc.txt")).ino).not.toBe(statSync(join(outside, "hardlink.txt")).ino);
    expect(readFileSync(join(outside, "hardlink.txt"), "utf8")).toBe("old\n");
    expect(readdirSync(root).filter((name) => name.startsWith(".openx-tmp-"))).toEqual([]);
  });

  test("a stale baseline conflicts without writing; overwrite replaces explicitly", () => {
    writeFileSync(join(root, "doc.txt"), "original");
    const loaded = readForEdit(root, "doc.txt");
    writeFileSync(join(root, "doc.txt"), "external change");

    expect(
      kindOf(() => saveForEdit(root, { path: "doc.txt", content: "local", baseline: loaded.baseline })),
    ).toBe("conflict");
    expect(readFileSync(join(root, "doc.txt"), "utf8")).toBe("external change");

    const saved = saveForEdit(root, {
      path: "doc.txt",
      content: "local",
      baseline: loaded.baseline,
      overwrite: true,
    });
    expect(readFileSync(join(root, "doc.txt"), "utf8")).toBe("local");
    expect(saved.baseline.size).toBe(5);
  });

  test("refuses oversized content, bad paths and missing or non-file targets", () => {
    writeFileSync(join(root, "doc.txt"), "ok");
    const loaded = readForEdit(root, "doc.txt");
    expect(
      kindOf(() => saveForEdit(root, { path: "doc.txt", content: "a".repeat(MAX_EDIT_BYTES + 1), baseline: loaded.baseline })),
    ).toBe("not-editable");
    for (const path of ["", "/etc/passwd", "../doc.txt", "a/../doc.txt", "./doc.txt"]) {
      expect(kindOf(() => readForEdit(root, path))).toBe("invalid-path");
      expect(kindOf(() => saveForEdit(root, { path, content: "x", baseline: loaded.baseline }))).toBe("invalid-path");
    }
    expect(kindOf(() => readForEdit(root, "missing.txt"))).toBe("not-found");
    expect(kindOf(() => saveForEdit(root, { path: "missing.txt", content: "x", baseline: loaded.baseline }))).toBe("not-found");
    mkdirSync(join(root, "folder"));
    expect(kindOf(() => readForEdit(root, "folder"))).toBe("not-editable");
    expect(editabilityOf(root, "folder").editable).toBe(false);
  });
});
