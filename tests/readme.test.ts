import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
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

describe("README support tables", () => {
  const repo = join(import.meta.dir, "..");

  function tableRows(markdown: string, heading: string): string[][] {
    const start = markdown.indexOf(heading);
    expect(start).toBeGreaterThan(-1);
    const table: string[][] = [];
    let started = false;
    for (const line of markdown.slice(start).split("\n").slice(1)) {
      if (line.startsWith("|")) {
        started = true;
        table.push(
          line
            .split("|")
            .slice(1, -1)
            .map((cell) => cell.trim()),
        );
      } else if (started) {
        break;
      }
    }
    return table.slice(2);
  }

  const zh = tableRows(readFileSync(join(repo, "README.md"), "utf8"), "## 支持的文件");
  const en = tableRows(readFileSync(join(repo, "README.en.md"), "utf8"), "## What it opens");

  test("both languages list the same concrete formats", () => {
    expect(zh).toHaveLength(31);
    expect(en).toHaveLength(31);
    const codeFormats = (rows: string[][]): string[] =>
      rows.map((row) => row[1]!).filter((cell) => cell.startsWith("`"));
    expect(codeFormats(zh)).toHaveLength(28);
    expect(codeFormats(zh)).toEqual(codeFormats(en));
    const links = (rows: string[][]): string[] =>
      rows.map((row) => /\]\(([^)]+)\)/.exec(row[3]!)![1]!);
    const shots = (rows: string[][]): string[] =>
      rows.map((row) => /\]\(([^)]+)\)/.exec(row[4]!)![1]!);
    expect(links(zh)).toEqual(links(en));
    expect(shots(zh)).toEqual(shots(en));
  });

  test("the group column and description only appear on a group's first row", () => {
    let group = "";
    for (const cells of zh) {
      if (cells[0] !== "") {
        group = cells[0]!;
        expect(cells[2]!.length).toBeGreaterThan(0);
      } else {
        expect(group).not.toBe("");
        expect(cells[2]).toBe("");
      }
    }
  });

  test("every example link and screenshot exists, and screenshots are 1200x800", () => {
    const shots = new Set<string>();
    for (const table of [zh, en]) {
      for (const cells of table) {
        expect(cells).toHaveLength(5);
        const example = /\]\(([^)]+)\)/.exec(cells[3]!);
        expect(example).not.toBeNull();
        expect(existsSync(join(repo, example![1]!))).toBe(true);
        const image = /\]\(([^)]+)\)/.exec(cells[4]!);
        expect(image).not.toBeNull();
        const path = image![1]!;
        shots.add(path);
        expect(cells[4]).toContain(`](${path})](${path})`);
        const png = readFileSync(join(repo, path));
        expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 800]);
      }
    }
    expect(shots.size).toBe(31);
  });
});
