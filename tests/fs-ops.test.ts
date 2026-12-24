import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { completeDirectories, createEntry, deleteEntry, describeEntry, duplicateEntry, editabilityForListing, editabilityOf, FsError, fsStatusFor, fsStatusForError, MAX_EDIT_BYTES, moveEntry, readForEdit, renameEntry, sampleEditable, saveForEdit } from "../src/fs-ops.ts";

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
    expect(fsStatusFor("save-conflict")).toBe(409);
    expect(fsStatusFor("not-editable")).toBe(415);
    expect(fsStatusForError(new FsError("trash-failure", "x", { cause: "permission" }, 403))).toBe(403);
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

describe("moveEntry", () => {
  test("moves a file to a nested folder, preserving its content and permissions", () => {
    writeFileSync(join(root, "file.txt"), "keep me");
    chmodSync(join(root, "file.txt"), 0o640);
    mkdirSync(join(root, "notes", "deep"), { recursive: true });

    const result = moveEntry(root, { path: "file.txt", to: "notes/deep" });

    expect(result).toEqual({ path: "notes/deep/file.txt", name: "file.txt", kind: "file" });
    expect(readFileSync(join(root, "notes", "deep", "file.txt"), "utf8")).toBe("keep me");
    expect(statSync(join(root, "notes", "deep", "file.txt")).mode & 0o777).toBe(0o640);
    expect((() => { try { lstatSync(join(root, "file.txt")); return "present"; } catch { return "absent"; } })()).toBe("absent");
  });

  test("moves a folder and its subtree into another folder and back to the root", () => {
    mkdirSync(join(root, "old", "deep"), { recursive: true });
    writeFileSync(join(root, "old", "deep", "file.txt"), "inside");
    mkdirSync(join(root, "target"));

    const moved = moveEntry(root, { path: "old", to: "target" });
    expect(moved).toEqual({ path: "target/old", name: "old", kind: "dir" });
    expect(readFileSync(join(root, "target", "old", "deep", "file.txt"), "utf8")).toBe("inside");

    const back = moveEntry(root, { path: "target/old", to: "" });
    expect(back).toEqual({ path: "old", name: "old", kind: "dir" });
    expect(readFileSync(join(root, "old", "deep", "file.txt"), "utf8")).toBe("inside");
    expect((() => { try { lstatSync(join(root, "target", "old")); return "present"; } catch { return "absent"; } })()).toBe("absent");
  });

  test("accepts a single trailing slash on the destination folder", () => {
    writeFileSync(join(root, "file.txt"), "x");
    mkdirSync(join(root, "dest"));
    expect(moveEntry(root, { path: "file.txt", to: "dest/" })).toEqual({
      path: "dest/file.txt",
      name: "file.txt",
      kind: "file",
    });
    expect(readFileSync(join(root, "dest", "file.txt"), "utf8")).toBe("x");
  });

  test("moving into the same folder is a no-op", () => {
    writeFileSync(join(root, "file.txt"), "x");
    expect(moveEntry(root, { path: "file.txt", to: "" })).toEqual({
      path: "file.txt",
      name: "file.txt",
      kind: "file",
    });
    expect(readFileSync(join(root, "file.txt"), "utf8")).toBe("x");
  });

  test("refuses invalid sources, targets and types", () => {
    writeFileSync(join(root, "file.txt"), "x");
    writeFileSync(join(root, "target.txt"), "y");
    mkdirSync(join(root, "folder"));
    expect(kindOf(() => moveEntry(root, { path: "missing.txt", to: "" }))).toBe("not-found");
    expect(kindOf(() => moveEntry(root, { path: "file.txt", to: "missing" }))).toBe("not-found");
    expect(kindOf(() => moveEntry(root, { path: "file.txt", to: "target.txt" }))).toBe("invalid-path");
    for (const to of ["/etc", "../outside", "a/../b", "./a", "a//b", "a\\b", "a\u0000b"]) {
      expect(kindOf(() => moveEntry(root, { path: "file.txt", to }))).toBe("invalid-path");
    }
    for (const path of ["", "/file.txt", "../file.txt", "a/../file.txt", "./file.txt", "missing//x", "a\\b"]) {
      expect(kindOf(() => moveEntry(root, { path, to: "folder" }))).toBe("invalid-path");
    }
    expect(kindOf(() => moveEntry(root, { path: "file.txt", to: "folder", replace: "yes" as unknown as boolean }))).toBe("invalid-path");
    expect(readFileSync(join(root, "file.txt"), "utf8")).toBe("x");
  });

  test("refuses moving a folder into itself or one of its descendants", () => {
    mkdirSync(join(root, "outer", "inner"), { recursive: true });
    writeFileSync(join(root, "outer", "inner", "file.txt"), "x");

    expect(kindOf(() => moveEntry(root, { path: "outer", to: "outer" }))).toBe("invalid-path");
    expect(kindOf(() => moveEntry(root, { path: "outer", to: "outer/inner" }))).toBe("invalid-path");
    expect(readFileSync(join(root, "outer", "inner", "file.txt"), "utf8")).toBe("x");
  });

  test("an existing destination is a conflict unless a single file is replaced", () => {
    writeFileSync(join(root, "source.txt"), "source");
    chmodSync(join(root, "source.txt"), 0o640);
    writeFileSync(join(root, "target.txt"), "target");
    mkdirSync(join(root, "dest"));
    writeFileSync(join(root, "dest", "source.txt"), "existing");

    expect(kindOf(() => moveEntry(root, { path: "source.txt", to: "dest" }))).toBe("conflict");
    expect(readFileSync(join(root, "source.txt"), "utf8")).toBe("source");
    expect(readFileSync(join(root, "dest", "source.txt"), "utf8")).toBe("existing");

    const replaced = moveEntry(root, { path: "source.txt", to: "dest", replace: true });
    expect(replaced).toEqual({ path: "dest/source.txt", name: "source.txt", kind: "file" });
    expect(readFileSync(join(root, "dest", "source.txt"), "utf8")).toBe("source");
    expect(statSync(join(root, "dest", "source.txt")).mode & 0o777).toBe(0o640);
    expect((() => { try { lstatSync(join(root, "source.txt")); return "present"; } catch { return "absent"; } })()).toBe("absent");
  });

  test("a folder conflict aborts even with replace and a file cannot replace a folder", () => {
    mkdirSync(join(root, "left"));
    writeFileSync(join(root, "left", "a.txt"), "left");
    mkdirSync(join(root, "dest", "left"), { recursive: true });
    writeFileSync(join(root, "dest", "left", "b.txt"), "right");
    writeFileSync(join(root, "plain.txt"), "plain");
    mkdirSync(join(root, "dest", "plain.txt"));

    expect(kindOf(() => moveEntry(root, { path: "left", to: "dest", replace: true }))).toBe("conflict");
    expect(kindOf(() => moveEntry(root, { path: "plain.txt", to: "dest", replace: true }))).toBe("conflict");
    expect(readFileSync(join(root, "left", "a.txt"), "utf8")).toBe("left");
    expect(readFileSync(join(root, "dest", "left", "b.txt"), "utf8")).toBe("right");
    expect(readFileSync(join(root, "plain.txt"), "utf8")).toBe("plain");
  });

  test("a symlinked parent or target is never followed", () => {
    mkdirSync(join(root, "real"));
    writeFileSync(join(root, "real", "file.txt"), "x");
    symlinkSync(join(root, "real"), join(root, "inside-link"));
    symlinkSync(outside, join(root, "outside-link"));
    writeFileSync(join(outside, "file.txt"), "outside");

    expect(kindOf(() => moveEntry(root, { path: "inside-link/file.txt", to: "real" }))).toBe("outside-root");
    expect(kindOf(() => moveEntry(root, { path: "real/file.txt", to: "inside-link" }))).toBe("outside-root");
    expect(kindOf(() => moveEntry(root, { path: "real/file.txt", to: "outside-link" }))).toBe("outside-root");
    expect(readFileSync(join(root, "real", "file.txt"), "utf8")).toBe("x");
    expect(readFileSync(join(outside, "file.txt"), "utf8")).toBe("outside");
  });

  test("moves a symlink entry itself without touching its target", () => {
    writeFileSync(join(outside, "secret.txt"), "secret");
    symlinkSync(join(outside, "secret.txt"), join(root, "link.txt"));
    mkdirSync(join(root, "dest"));

    const result = moveEntry(root, { path: "link.txt", to: "dest" });
    expect(result).toEqual({ path: "dest/link.txt", name: "link.txt", kind: "file" });
    expect(lstatSync(join(root, "dest", "link.txt")).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("secret");
  });
});

describe("completeDirectories", () => {
  test("lists matching existing folders as relative paths without symlinks", () => {
    mkdirSync(join(root, "docs", "guide"), { recursive: true });
    mkdirSync(join(root, "downloads"));
    mkdirSync(join(outside, "outside-dir"));
    symlinkSync(join(outside, "outside-dir"), join(root, "docs-link"));
    symlinkSync(join(root, "docs"), join(root, "docs-alias"));

    expect(completeDirectories(root, "do")).toEqual({
      directories: ["docs", "docs/guide", "downloads"],
      valid: false,
    });
    expect(completeDirectories(root, "docs")).toEqual({
      directories: ["docs", "docs/guide"],
      valid: true,
    });
    expect(completeDirectories(root, "docs-")).toEqual({ directories: [], valid: false });
    expect(completeDirectories(root, "docs/gu")).toEqual({
      directories: ["docs/guide"],
      valid: false,
    });
    expect(completeDirectories(root, "docs/guide/")).toEqual({
      directories: ["docs/guide"],
      valid: true,
    });
  });

  test("empty query lists top-level folders and means the root", () => {
    mkdirSync(join(root, "a", "b"), { recursive: true });
    writeFileSync(join(root, "file.txt"), "x");
    expect(completeDirectories(root, "")).toEqual({ directories: ["a"], valid: true });
  });

  test("rejects paths leaving the root or malformed paths as invalid", () => {
    mkdirSync(join(root, "docs"));
    for (const query of ["/etc", "../outside", "docs/../x", "./docs", "docs//x", "docs//", "docs\\x", "docs\u0000x"]) {
      expect(completeDirectories(root, query)).toEqual({ directories: [], valid: false });
    }
    expect(completeDirectories(root, "missing")).toEqual({ directories: [], valid: false });
    expect(kindOf(() => completeDirectories(root, 7 as unknown as string))).toBe("invalid-path");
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

describe("describeEntry", () => {
  test("counts a folder's descendants without following symlinks", () => {
    mkdirSync(join(root, "folder", "deep"), { recursive: true });
    writeFileSync(join(root, "folder", "a.txt"), "a");
    writeFileSync(join(root, "folder", "deep", "b.txt"), "b");
    symlinkSync(outside, join(root, "folder", "link"));
    expect(describeEntry(root, "folder")).toEqual({
      path: "folder",
      kind: "dir",
      name: "folder",
      files: 3,
      folders: 1,
    });
  });

  test("describes a file and rejects root, missing paths and symlinked parents", () => {
    writeFileSync(join(root, "note.txt"), "x");
    expect(describeEntry(root, "note.txt")).toEqual({
      path: "note.txt",
      kind: "file",
      name: "note.txt",
      files: 1,
      folders: 0,
    });
    expect(kindOf(() => describeEntry(root, ""))).toBe("invalid-path");
    expect(kindOf(() => describeEntry(root, "missing"))).toBe("not-found");
    symlinkSync(outside, join(root, "link"));
    expect(kindOf(() => describeEntry(root, "link/x"))).toBe("outside-root");
  });
});

describe("deleteEntry", () => {
  test("on macOS moves a file into the injected home's .Trash", () => {
    const home = join(base, "home");
    writeFileSync(join(root, "notes.txt"), "keep me");

    const result = deleteEntry(root, { path: "notes.txt", trash: { platform: "darwin", home } });

    expect(result).toEqual({ path: "notes.txt", kind: "file", name: "notes.txt" });
    expect(readFileSync(join(home, ".Trash", "notes.txt"), "utf8")).toBe("keep me");
    expect(() => lstatSync(join(root, "notes.txt"))).toThrow();
  });

  test("on Linux moves into $XDG_DATA_HOME/Trash/files and writes a .trashinfo", () => {
    const home = join(base, "home");
    const xdg = join(base, "xdg");
    writeFileSync(join(root, "a b.txt"), "linux");

    const result = deleteEntry(root, { path: "a b.txt", trash: { platform: "linux", home, xdgDataHome: xdg } });

    expect(result).toEqual({ path: "a b.txt", kind: "file", name: "a b.txt" });
    expect(readFileSync(join(xdg, "Trash", "files", "a b.txt"), "utf8")).toBe("linux");
    const info = readFileSync(join(xdg, "Trash", "info", "a b.txt.trashinfo"), "utf8");
    const lines = info.split("\n");
    expect(lines[0]).toBe("[Trash Info]");
    const expectedPath =
      realpathSync(root).split("/").map((part) => encodeURIComponent(part)).join("/") + "/a%20b.txt";
    expect(lines[1]).toBe(`Path=${expectedPath}`);
    expect(lines[2]).toMatch(/^DeletionDate=\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/);
    expect(lines[3]).toBe("");
  });

  test("the trash location can be injected directly through trashDir", () => {
    const trashDir = join(base, "injected");
    writeFileSync(join(root, "a.txt"), "mac");
    deleteEntry(root, { path: "a.txt", trash: { platform: "darwin", trashDir } });
    expect(readFileSync(join(trashDir, "a.txt"), "utf8")).toBe("mac");

    writeFileSync(join(root, "b.txt"), "linux");
    deleteEntry(root, { path: "b.txt", trash: { platform: "linux", trashDir } });
    expect(readFileSync(join(trashDir, "files", "b.txt"), "utf8")).toBe("linux");
    expect(readFileSync(join(trashDir, "info", "b.txt.trashinfo"), "utf8")).toContain("Path=/");
  });

  test("names that already exist in the trash are avoided with a numeric suffix", () => {
    const trashDir = join(base, "trash");
    mkdirSync(trashDir);
    writeFileSync(join(trashDir, "notes.txt"), "first");
    writeFileSync(join(root, "notes.txt"), "second");
    deleteEntry(root, { path: "notes.txt", trash: { platform: "darwin", trashDir } });
    writeFileSync(join(root, "notes.txt"), "third");
    deleteEntry(root, { path: "notes.txt", trash: { platform: "darwin", trashDir } });

    expect(readFileSync(join(trashDir, "notes.txt"), "utf8")).toBe("first");
    expect(readFileSync(join(trashDir, "notes 2.txt"), "utf8")).toBe("second");
    expect(readFileSync(join(trashDir, "notes 3.txt"), "utf8")).toBe("third");
  });

  test("on Linux a taken .trashinfo name also counts as a collision", () => {
    const trashDir = join(base, "trash");
    mkdirSync(join(trashDir, "files"), { recursive: true });
    mkdirSync(join(trashDir, "info"), { recursive: true });
    writeFileSync(join(trashDir, "info", "a.txt.trashinfo"), "old info");
    writeFileSync(join(root, "a.txt"), "new");

    deleteEntry(root, { path: "a.txt", trash: { platform: "linux", trashDir } });

    expect(readFileSync(join(trashDir, "files", "a 2.txt"), "utf8")).toBe("new");
    expect(readFileSync(join(trashDir, "info", "a 2.txt.trashinfo"), "utf8")).toContain("[Trash Info]");
    expect(readFileSync(join(trashDir, "info", "a.txt.trashinfo"), "utf8")).toBe("old info");
  });

  test("a non-empty folder is refused without recursive and moves with it", () => {
    mkdirSync(join(root, "folder", "deep"), { recursive: true });
    writeFileSync(join(root, "folder", "a.txt"), "a");
    writeFileSync(join(root, "folder", "deep", "b.txt"), "b");
    const trashDir = join(base, "trash");

    let details: Record<string, unknown> | undefined;
    try {
      deleteEntry(root, { path: "folder", trash: { platform: "darwin", trashDir } });
    } catch (error) {
      expect(error).toBeInstanceOf(FsError);
      expect((error as FsError).kind).toBe("conflict");
      details = (error as FsError).details;
    }
    expect(details).toEqual({ reason: "not-empty", files: 2, folders: 1 });
    expect(readFileSync(join(root, "folder", "a.txt"), "utf8")).toBe("a");
    expect(() => lstatSync(trashDir)).toThrow();

    const result = deleteEntry(root, {
      path: "folder",
      recursive: true,
      trash: { platform: "darwin", trashDir },
    });
    expect(result).toEqual({ path: "folder", kind: "dir", name: "folder" });
    expect(readFileSync(join(trashDir, "folder", "deep", "b.txt"), "utf8")).toBe("b");
    expect(() => lstatSync(join(root, "folder"))).toThrow();
  });

  test("an empty folder deletes with one step and needs no recursive flag", () => {
    mkdirSync(join(root, "empty"));
    const trashDir = join(base, "trash");
    expect(deleteEntry(root, { path: "empty", trash: { platform: "darwin", trashDir } })).toEqual({
      path: "empty",
      kind: "dir",
      name: "empty",
    });
    expect(statSync(join(trashDir, "empty")).isDirectory()).toBe(true);
  });

  test("a cross-device rename falls back to copy then remove, preserving symlinks and modes", () => {
    const trashDir = join(base, "trash");
    mkdirSync(join(root, "tree", "sub"), { recursive: true });
    writeFileSync(join(root, "tree", "sub", "file.txt"), "copied");
    chmodSync(join(root, "tree", "sub", "file.txt"), 0o640);
    symlinkSync("sub/file.txt", join(root, "tree", "link"));
    const crossDevice = Object.assign(new Error("cross-device link"), { code: "EXDEV" });
    let fallbackRenames = 0;

    const result = deleteEntry(root, {
      path: "tree",
      recursive: true,
      trash: { platform: "darwin", trashDir },
      hooks: {
        rename: () => {
          fallbackRenames += 1;
          throw crossDevice;
        },
      },
    });

    expect(result.kind).toBe("dir");
    expect(fallbackRenames).toBe(1);
    expect(readFileSync(join(trashDir, "tree", "sub", "file.txt"), "utf8")).toBe("copied");
    expect(statSync(join(trashDir, "tree", "sub", "file.txt")).mode & 0o777).toBe(0o640);
    expect(lstatSync(join(trashDir, "tree", "link")).isSymbolicLink()).toBe(true);
    expect(() => lstatSync(join(root, "tree"))).toThrow();
  });

  test("a failed move returns an error, leaves the source and cleans the info file", () => {
    const trashDir = join(base, "trash");
    writeFileSync(join(root, "a.txt"), "stay");
    const denied = Object.assign(new Error("denied"), { code: "EACCES" });
    let caught: FsError | undefined;
    try {
      deleteEntry(root, {
        path: "a.txt",
        trash: { platform: "linux", trashDir },
        hooks: {
          rename: () => {
            throw denied;
          },
        },
      });
    } catch (error) {
      caught = error as FsError;
    }
    expect(caught?.kind).toBe("trash-failure");
    expect(caught?.status).toBe(403);
    expect(caught?.details?.cause).toBe("permission");
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("stay");
    expect(readdirSync(join(trashDir, "files"))).toEqual([]);
    expect(readdirSync(join(trashDir, "info"))).toEqual([]);
  });

  test("a failed cross-device copy cleans its partial trash entry and never deletes the source", () => {
    const trashDir = join(base, "trash");
    writeFileSync(join(root, "a.txt"), "stay");
    const crossDevice = Object.assign(new Error("cross-device link"), { code: "EXDEV" });
    let removedSource = false;
    let caught: FsError | undefined;
    try {
      deleteEntry(root, {
        path: "a.txt",
        trash: { platform: "linux", trashDir },
        hooks: {
          rename: () => {
            throw crossDevice;
          },
          copy: (_source, destination) => {
            writeFileSync(destination, "partial");
            throw Object.assign(new Error("disk full"), { code: "EIO" });
          },
          remove: () => {
            removedSource = true;
          },
        },
      });
    } catch (error) {
      caught = error as FsError;
    }
    expect(caught?.kind).toBe("trash-failure");
    expect(caught?.details?.cause).toBe("io");
    expect(caught?.status).toBe(500);
    expect(removedSource).toBe(false);
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("stay");
    expect(readdirSync(join(trashDir, "files"))).toEqual([]);
    expect(readdirSync(join(trashDir, "info"))).toEqual([]);
  });

  test("a failed source removal after a successful copy reports an error and keeps the copy", () => {
    const trashDir = join(base, "trash");
    writeFileSync(join(root, "a.txt"), "copy first");
    const crossDevice = Object.assign(new Error("cross-device link"), { code: "EXDEV" });

    let caught: FsError | undefined;
    try {
      deleteEntry(root, {
        path: "a.txt",
        trash: { platform: "darwin", trashDir },
        hooks: {
          rename: () => {
            throw crossDevice;
          },
          copy: (source, destination) => {
            writeFileSync(destination, readFileSync(source));
          },
          remove: () => {
            throw Object.assign(new Error("denied"), { code: "EACCES" });
          },
        },
      });
    } catch (error) {
      caught = error as FsError;
    }
    expect(caught?.kind).toBe("trash-failure");
    expect(caught?.details?.cause).toBe("permission");
    expect(caught?.status).toBe(403);
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("copy first");
    expect(readFileSync(join(trashDir, "a.txt"), "utf8")).toBe("copy first");
  });

  test("deleting a symlink removes the link itself and leaves its target alone", () => {
    const trashDir = join(base, "trash");
    writeFileSync(join(outside, "secret.txt"), "secret");
    symlinkSync(join(outside, "secret.txt"), join(root, "link.txt"));

    expect(deleteEntry(root, { path: "link.txt", trash: { platform: "darwin", trashDir } }).kind).toBe("file");
    expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("secret");
    expect(lstatSync(join(trashDir, "link.txt")).isSymbolicLink()).toBe(true);
    expect(() => lstatSync(join(root, "link.txt"))).toThrow();
  });

  test("delete refuses invalid paths, the root, missing entries and symlinked parents", () => {
    mkdirSync(join(root, "real"));
    writeFileSync(join(root, "real", "a.txt"), "a");
    symlinkSync(join(root, "real"), join(root, "inside-link"));
    symlinkSync(outside, join(root, "outside-link"));
    const trash = { platform: "darwin" as const, trashDir: join(base, "trash") };

    for (const path of ["", "/etc/passwd", "../outside/secret", "./real/a.txt", "real/../a.txt", "a\\b"]) {
      expect(kindOf(() => deleteEntry(root, { path, trash }))).toBe("invalid-path");
    }
    expect(kindOf(() => deleteEntry(root, { path: "missing", trash }))).toBe("not-found");
    expect(kindOf(() => deleteEntry(root, { path: "inside-link/a.txt", trash }))).toBe("outside-root");
    expect(kindOf(() => deleteEntry(root, { path: "outside-link/a.txt", trash }))).toBe("outside-root");
    expect(kindOf(() => deleteEntry(root, { path: "real/a.txt", recursive: "yes" as unknown as boolean, trash }))).toBe(
      "invalid-path",
    );
    expect(readFileSync(join(root, "real", "a.txt"), "utf8")).toBe("a");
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

  test("the editable flag is judged from an 8 KiB sample and edit-load checks the rest", () => {
    writeFileSync(join(root, "tail.bin"), Buffer.concat([Buffer.from("a".repeat(8192)), Buffer.from([0])]));
    // sampleEditable handles the edge cut of a multibyte character.
    expect(sampleEditable(new Uint8Array())).toBe("ok");
    expect(sampleEditable(new TextEncoder().encode("abc"))).toBe("ok");
    expect(sampleEditable(new Uint8Array([0x61, 0]))).toBe("binary");
    expect(sampleEditable(new Uint8Array([0xff]))).toBe("utf8");
    expect(sampleEditable(new TextEncoder().encode("aé").subarray(0, 2))).toBe("ok");
    // The listing check does not read past its sample; edit-load still refuses.
    expect(editabilityOf(root, "tail.bin").editable).toBe(true);
    expect(kindOf(() => readForEdit(root, "tail.bin"))).toBe("not-editable");
  });

  test("load and save refuse symlinks and symlinked parents without touching the target", () => {
    writeFileSync(join(outside, "secret.txt"), "secret");
    symlinkSync(join(outside, "secret.txt"), join(root, "link.txt"));
    expect(kindOf(() => readForEdit(root, "link.txt"))).toBe("outside-root");
    expect(kindOf(() => saveForEdit(root, { path: "link.txt", content: "x", baseline: { mtimeMs: 0, size: 0 } }))).toBe("outside-root");
    expect(editabilityOf(root, "link.txt").editable).toBe(false);
    expect(readFileSync(join(outside, "secret.txt"), "utf8")).toBe("secret");

    mkdirSync(join(root, "real"));
    writeFileSync(join(root, "real", "a.txt"), "a");
    symlinkSync(join(root, "real"), join(root, "inside-link"));
    expect(kindOf(() => readForEdit(root, "inside-link/a.txt"))).toBe("outside-root");
    expect(kindOf(() => saveForEdit(root, { path: "inside-link/a.txt", content: "b", baseline: { mtimeMs: 0, size: 0 } }))).toBe("outside-root");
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

  test("a stale baseline is a save conflict; retrying the latest baseline writes", () => {
    writeFileSync(join(root, "doc.txt"), "original");
    const loaded = readForEdit(root, "doc.txt");
    writeFileSync(join(root, "doc.txt"), "external change");

    let conflict: FsError | undefined;
    try {
      saveForEdit(root, { path: "doc.txt", content: "local", baseline: loaded.baseline });
    } catch (error) {
      conflict = error as FsError;
    }
    expect(conflict?.kind).toBe("save-conflict");
    expect(fsStatusForError(conflict!)).toBe(409);
    expect(readFileSync(join(root, "doc.txt"), "utf8")).toBe("external change");

    const latest = readForEdit(root, "doc.txt");
    const saved = saveForEdit(root, { path: "doc.txt", content: "local", baseline: latest.baseline });
    expect(readFileSync(join(root, "doc.txt"), "utf8")).toBe("local");
    expect(saved.baseline.size).toBe(5);
  });

  test("a target replaced by a directory before save is a structured error", () => {
    writeFileSync(join(root, "doc.txt"), "ok");
    const loaded = readForEdit(root, "doc.txt");
    rmSync(join(root, "doc.txt"));
    mkdirSync(join(root, "doc.txt"));
    expect(kindOf(() => saveForEdit(root, { path: "doc.txt", content: "x", baseline: loaded.baseline }))).toBe(
      "not-editable",
    );
  });

  test("editability is cached by mtime and size and re-checked when the file changes", () => {
    const file = join(root, "a.txt");
    writeFileSync(file, "hello");
    expect(editabilityOf(root, "a.txt")).toEqual({ editable: true });
    expect(editabilityForListing(root, root, ["a.txt", "sub/"]).editable).toEqual(["a.txt"]);
    writeFileSync(file, Buffer.from([0, 1, 2, 3]));
    expect(editabilityOf(root, "a.txt").editable).toBe(false);
    writeFileSync(file, "plain");
    expect(editabilityOf(root, "a.txt")).toEqual({ editable: true });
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

describe("cross-device relocation", () => {
  const exdev = () => {
    throw Object.assign(new Error("cross-device link"), { code: "EXDEV" });
  };

  test("rename of a file falls back to copy then remove on EXDEV", () => {
    writeFileSync(join(root, "a.txt"), "portable");
    chmodSync(join(root, "a.txt"), 0o640);
    const result = renameEntry(root, {
      path: "a.txt",
      name: "b.txt",
      hooks: { rename: exdev },
    });
    expect(result).toEqual({ path: "b.txt", name: "b.txt", kind: "file" });
    expect(readFileSync(join(root, "b.txt"), "utf8")).toBe("portable");
    expect(statSync(join(root, "b.txt")).mode & 0o777).toBe(0o640);
    expect(() => lstatSync(join(root, "a.txt"))).toThrow();
  });

  test("move of a folder falls back to a recursive copy then remove on EXDEV", () => {
    mkdirSync(join(root, "src", "deep"), { recursive: true });
    writeFileSync(join(root, "src", "deep", "f.txt"), "inside");
    symlinkSync("deep/f.txt", join(root, "src", "link"));
    mkdirSync(join(root, "dest"));
    const result = moveEntry(root, {
      path: "src",
      to: "dest",
      hooks: { rename: exdev },
    });
    expect(result).toEqual({ path: "dest/src", name: "src", kind: "dir" });
    expect(readFileSync(join(root, "dest", "src", "deep", "f.txt"), "utf8")).toBe("inside");
    expect(lstatSync(join(root, "dest", "src", "link")).isSymbolicLink()).toBe(true);
    expect(() => lstatSync(join(root, "src"))).toThrow();
  });

  test("replace over an existing destination on EXDEV swaps in the source and removes it", () => {
    writeFileSync(join(root, "src.txt"), "source");
    writeFileSync(join(root, "dst.txt"), "old");
    const result = renameEntry(root, {
      path: "src.txt",
      name: "dst.txt",
      replace: true,
      hooks: { rename: exdev },
    });
    expect(result.path).toBe("dst.txt");
    expect(readFileSync(join(root, "dst.txt"), "utf8")).toBe("source");
    expect(() => lstatSync(join(root, "src.txt"))).toThrow();
  });

  test("a failed cross-device copy reports an error and leaves the source untouched", () => {
    writeFileSync(join(root, "a.txt"), "keep");
    const kind = kindOf(() =>
      renameEntry(root, {
        path: "a.txt",
        name: "b.txt",
        hooks: {
          rename: exdev,
          copy: () => {
            throw Object.assign(new Error("disk full"), { code: "EIO" });
          },
        },
      }),
    );
    expect(kind).toBe("io");
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("keep");
    expect(() => lstatSync(join(root, "b.txt"))).toThrow();
  });

  test("a failed source removal is reported and never silent success", () => {
    writeFileSync(join(root, "a.txt"), "copy first");
    let caught: FsError | undefined;
    try {
      renameEntry(root, {
        path: "a.txt",
        name: "b.txt",
        hooks: {
          rename: exdev,
          remove: () => {
            throw Object.assign(new Error("denied"), { code: "EACCES" });
          },
        },
      });
    } catch (error) {
      caught = error as FsError;
    }
    expect(caught?.kind).toBe("permission");
    expect(caught !== undefined && fsStatusForError(caught)).toBe(403);
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("copy first");
    expect(readFileSync(join(root, "b.txt"), "utf8")).toBe("copy first");
  });
});
