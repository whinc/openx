import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  insideRoot,
  parseRelativeDirParts,
  parseRelativeParts,
  PathViolation,
  resolveRequestPath,
  resolveTreePath,
  resolveWriteEntry,
  resolveWriteParent,
  validateWriteName,
} from "../src/path-containment.ts";

const base = realpathSync(mkdtempSync(join(tmpdir(), "openx-paths-")));
const root = join(base, "served");
const outside = join(base, "outside");
mkdirSync(join(root, "sub"), { recursive: true });
mkdirSync(outside, { recursive: true });
writeFileSync(join(root, "notes.txt"), "hello\n");
writeFileSync(join(root, "report%2020.md"), "literal percent\n");
writeFileSync(join(root, "sub", "inner.txt"), "inner\n");
writeFileSync(join(outside, "secret.txt"), "secret\n");
symlinkSync(join(outside, "secret.txt"), join(root, "escape.txt"));
symlinkSync(join(root, "notes.txt"), join(root, "alias.txt"));
symlinkSync(join(root, "sub"), join(root, "sub-link"));
symlinkSync(join(root, "missing-target"), join(root, "broken.txt"));

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

function reasonOf(run: () => unknown): string | undefined {
  try {
    run();
    return undefined;
  } catch (error) {
    return error instanceof PathViolation ? error.reason : `non-violation:${String(error)}`;
  }
}

describe("insideRoot", () => {
  test("accepts the root itself and paths below it only", () => {
    expect(insideRoot("/served", "/served")).toBe(true);
    expect(insideRoot("/served", "/served/a/b")).toBe(true);
    expect(insideRoot("/served", "/served-other/a")).toBe(false);
    expect(insideRoot("/", "/anything")).toBe(true);
  });
});

describe("read policy", () => {
  test("request paths decode per segment before joining and refuse traversal", () => {
    expect(resolveRequestPath(root, "sub/inner.txt")).toBe(join(root, "sub", "inner.txt"));
    expect(resolveRequestPath(root, "sub//inner.txt")).toBe(join(root, "sub", "inner.txt"));
    expect(resolveRequestPath(root, "%2e%2e/outside/secret.txt")).toBeNull();
    expect(resolveRequestPath(root, "sub%2F..%2F..%2Foutside/secret.txt")).toBeNull();
    expect(resolveRequestPath(root, "%zz")).toBeNull();
    expect(resolveRequestPath(root, "notes.txt%00")).toBeNull();
  });

  test("symlinks inside the root serve, escaping or broken links refuse", () => {
    expect(resolveRequestPath(root, "alias.txt")).toBe(join(root, "notes.txt"));
    expect(resolveRequestPath(root, "sub-link/inner.txt")).toBe(join(root, "sub", "inner.txt"));
    expect(resolveRequestPath(root, "escape.txt")).toBeNull();
    expect(resolveRequestPath(root, "broken.txt")).toBeNull();
  });

  test("tree paths are already decoded and are never decoded a second time", () => {
    expect(resolveTreePath(root, "report%2020.md")).toBe(join(root, "report%2020.md"));
    expect(resolveTreePath(root, "sub/inner.txt")).toBe(join(root, "sub", "inner.txt"));
    expect(resolveTreePath(root, "../outside/secret.txt")).toBeNull();
    expect(resolveTreePath(root, "sub/../../outside/secret.txt")).toBeNull();
    expect(resolveTreePath(root, "escape.txt")).toBeNull();
    expect(resolveTreePath(root, "broken.txt")).toBeNull();
  });
});

describe("write policy", () => {
  test("relative path validation refuses absolute, backslash, dot and empty segments", () => {
    expect(parseRelativeParts("")).toEqual([]);
    expect(parseRelativeParts("a/b")).toEqual(["a", "b"]);
    expect(parseRelativeDirParts("sub/")).toEqual(["sub"]);
    expect(reasonOf(() => parseRelativeParts("/etc"))).toBe("relative-root");
    expect(reasonOf(() => parseRelativeParts("a\\b"))).toBe("relative-root");
    expect(reasonOf(() => parseRelativeParts("a/../b"))).toBe("segments");
    expect(reasonOf(() => parseRelativeParts("a//b"))).toBe("segments");
    expect(validateWriteName("ok.txt")).toBe("ok.txt");
    expect(reasonOf(() => validateWriteName(".."))).toBe("invalid-name");
    expect(reasonOf(() => validateWriteName("a/b"))).toBe("invalid-chars");
  });

  test("parents must be real directories; a symlink component is refused even inside the root", () => {
    expect(resolveWriteParent(root, "sub")).toEqual({ dir: join(root, "sub"), parts: ["sub"] });
    expect(resolveWriteParent(root, "")).toEqual({ dir: root, parts: [] });
    expect(reasonOf(() => resolveWriteParent(root, "sub-link"))).toBe("symlink-write");
    expect(reasonOf(() => resolveWriteParent(root, "nope"))).toBe("parent-missing");
    expect(reasonOf(() => resolveWriteParent(root, "notes.txt"))).toBe("parent-not-dir");
  });

  test("targets distinguish missing, refused and allowed symlinks", () => {
    const file = resolveWriteEntry(root, "notes.txt", { symlinkEntry: "refuse" });
    expect(file.target).toBe(join(root, "notes.txt"));
    expect(file.parts).toEqual(["notes.txt"]);
    expect(resolveWriteEntry(root, "alias.txt", { symlinkEntry: "allow" }).name).toBe("alias.txt");
    expect(reasonOf(() => resolveWriteEntry(root, "alias.txt", { symlinkEntry: "refuse" }))).toBe(
      "symlink-entry",
    );
    expect(reasonOf(() => resolveWriteEntry(root, "gone.txt", { symlinkEntry: "allow" }))).toBe("missing");
    expect(reasonOf(() => resolveWriteEntry(root, "", { symlinkEntry: "allow" }))).toBe("empty-path");
    expect(reasonOf(() => resolveWriteEntry(root, "sub-link/x.txt", { symlinkEntry: "allow" }))).toBe(
      "symlink-write",
    );
  });
});
