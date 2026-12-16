import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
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
import { createEntry, deleteEntry, describeEntry, FsError, fsStatusFor, renameEntry } from "../src/fs-ops.ts";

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

    expect(
      kindOf(() =>
        deleteEntry(root, {
          path: "a.txt",
          trash: { platform: "linux", trashDir },
          hooks: {
            rename: () => {
              throw denied;
            },
          },
        }),
      ),
    ).toBe("permission");
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("stay");
    expect(readdirSync(join(trashDir, "files"))).toEqual([]);
    expect(readdirSync(join(trashDir, "info"))).toEqual([]);
  });

  test("a failed cross-device copy cleans its partial trash entry and never deletes the source", () => {
    const trashDir = join(base, "trash");
    writeFileSync(join(root, "a.txt"), "stay");
    const crossDevice = Object.assign(new Error("cross-device link"), { code: "EXDEV" });
    let removedSource = false;

    expect(
      kindOf(() =>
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
        }),
      ),
    ).toBe("io");
    expect(removedSource).toBe(false);
    expect(readFileSync(join(root, "a.txt"), "utf8")).toBe("stay");
    expect(readdirSync(join(trashDir, "files"))).toEqual([]);
    expect(readdirSync(join(trashDir, "info"))).toEqual([]);
  });

  test("a failed source removal after a successful copy reports an error and keeps the copy", () => {
    const trashDir = join(base, "trash");
    writeFileSync(join(root, "a.txt"), "copy first");
    const crossDevice = Object.assign(new Error("cross-device link"), { code: "EXDEV" });

    expect(
      kindOf(() =>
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
        }),
      ),
    ).toBe("permission");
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
