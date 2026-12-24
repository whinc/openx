import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { keepSetFor, ListingPolicy } from "../src/listing-policy.ts";

const base = mkdtempSync(join(tmpdir(), "openx-policy-"));
const root = join(base, "root");
mkdirSync(join(root, "sub"), { recursive: true });
writeFileSync(join(root, ".gitignore"), "ignored.txt\n");

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

describe("ListingPolicy", () => {
  test("keep keeps hidden rows visible, muted and uncounted", () => {
    const keep = keepSetFor(".env");
    const policy = new ListingPolicy({
      root,
      filters: { gitignore: false, hideHidden: true },
      keep: (path) => keep.has(path),
    });
    expect(policy.verdict({ name: ".env", rel: ".env", base: "", isDir: false })).toEqual({
      visible: true,
      hidden: false,
      ignored: false,
      countable: false,
    });
    expect(keepSetFor("a/b/c.md")).toEqual(new Set(["a/b/c.md", "a/", "a/b/"]));
  });

  test("always-hidden rows are not counted; dotfiles and ignored rules are", () => {
    const policy = new ListingPolicy({
      root,
      filters: { gitignore: true, hideHidden: true },
      trackIgnored: true,
    });
    expect(policy.verdict({ name: ".git", rel: ".git/", base: "", isDir: true })).toEqual({
      visible: false,
      hidden: true,
      ignored: true,
      countable: false,
    });
    expect(policy.verdict({ name: ".env", rel: ".env", base: "", isDir: false }).countable).toBe(true);
    expect(policy.verdict({ name: "ignored.txt", rel: "ignored.txt", base: "", isDir: false })).toEqual({
      visible: false,
      hidden: true,
      ignored: true,
      countable: true,
    });
  });

  test("ignores reflects .gitignore regardless of listing filters", () => {
    const policy = new ListingPolicy({ root, filters: { gitignore: false, hideHidden: false } });
    expect(policy.ignores("ignored.txt", false)).toBe(true);
    expect(policy.verdict({ name: "ignored.txt", rel: "ignored.txt", base: "", isDir: false })).toEqual({
      visible: true,
      hidden: false,
      ignored: true,
      countable: false,
    });
    expect(policy.baseFor(join(root, "sub"))).toBe("sub/");
  });

  test("invalidate reloads the rule set", () => {
    const dir = join(base, "reload");
    mkdirSync(dir);
    writeFileSync(join(dir, ".gitignore"), "a.txt\n");
    const policy = new ListingPolicy({ root: dir });
    expect(policy.ignores("a.txt", false)).toBe(true);
    expect(policy.ignores("b.txt", false)).toBe(false);
    writeFileSync(join(dir, ".gitignore"), "b.txt\n");
    policy.invalidate();
    expect(policy.ignores("a.txt", false)).toBe(false);
    expect(policy.ignores("b.txt", false)).toBe(true);
  });
});
