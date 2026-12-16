import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GitIgnore } from "../src/gitignore.ts";

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "openx-ignore-"));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function put(rel: string, body: string): void {
  const file = join(root, rel);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, body);
}

describe("GitIgnore", () => {
  test("directory patterns only match directories, but hide their contents", () => {
    put(".gitignore", "dist/\n");
    const rules = new GitIgnore(root);
    expect(rules.ignores("dist", true)).toBe(true);
    expect(rules.ignores("dist", false)).toBe(false);
    expect(rules.ignores("dist/app.js", false)).toBe(true);
    expect(rules.ignores("dist/nested/app.js", false)).toBe(true);
  });

  test("negation unignores a file under the same file", () => {
    put(".gitignore", "*.log\n!keep.log\n");
    const rules = new GitIgnore(root);
    expect(rules.ignores("app.log", false)).toBe(true);
    expect(rules.ignores("keep.log", false)).toBe(false);
  });

  test("nested .gitignore overrides shallower rules for its own tree", () => {
    put(".gitignore", "*.tmp\n");
    put("sub/.gitignore", "!keep.tmp\n");
    const rules = new GitIgnore(root);
    expect(rules.ignores("keep.tmp", false)).toBe(true);
    expect(rules.ignores("sub/keep.tmp", false)).toBe(false);
    expect(rules.ignores("sub/drop.tmp", false)).toBe(true);
  });

  test("an ignored directory cannot be reopened from inside", () => {
    put(".gitignore", "build/\n");
    put("build/.gitignore", "!keep.js\n");
    const rules = new GitIgnore(root);
    expect(rules.ignores("build/keep.js", false)).toBe(true);
    expect(rules.ignores("build", true)).toBe(true);
  });

  test("anchored patterns only match the ignore root and .git is always ignored", () => {
    put(".gitignore", "/top.txt\n");
    const rules = new GitIgnore(root);
    expect(rules.ignores("top.txt", false)).toBe(true);
    expect(rules.ignores("a/top.txt", false)).toBe(false);
    expect(rules.ignores(".git/config", false)).toBe(true);
    expect(rules.ignores("sub/.git/HEAD", false)).toBe(true);
  });

  test("invalidate picks up an edited .gitignore", () => {
    put(".gitignore", "");
    const rules = new GitIgnore(root);
    expect(rules.ignores("out.txt", false)).toBe(false);
    put(".gitignore", "out.txt\n");
    rules.invalidate();
    expect(rules.ignores("out.txt", false)).toBe(true);
  });
});
