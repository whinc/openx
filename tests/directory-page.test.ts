import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { directoryPage } from "../src/page.ts";

const ID = "3x7kq9ab";
let root = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "openx-index-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function put(rel: string, body = ""): void {
  const target = join(root, rel);
  mkdirSync(join(target, ".."), { recursive: true });
  writeFileSync(target, body);
}

describe("directoryPage", () => {
  test("the absolute path is the title and every child gets an ls -al row", () => {
    put("notes.txt", "hello");
    mkdirSync(join(root, "sub"));

    const html = directoryPage({ id: ID, root, dir: root });

    expect(html).toContain(`<h1 class="path">${root}</h1>`);
    // A directory row starts with d, a file row with -, and both carry the
    // uid/gid pair and the mtime the mode string sits beside.
    expect(html).toMatch(
      new RegExp(`d[-rwx]{9} +\\d+ +\\d+/\\d+ +\\d+ \\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2} </span><a class="dir" href="/d/${ID}/sub/">sub/</a>`),
    );
    expect(html).toMatch(
      new RegExp(`-[-rwx]{9} +\\d+ +\\d+/\\d+ +\\d+ \\d{4}-\\d{2}-\\d{2} \\d{2}:\\d{2} </span><a class="" href="/d/${ID}/notes.txt">notes.txt</a>`),
    );
  });

  test("directories come before files, and names sort inside each group", () => {
    put("b.txt");
    put("a.txt");
    mkdirSync(join(root, "zdir"));
    mkdirSync(join(root, "adir"));

    const html = directoryPage({ id: ID, root, dir: root })!;
    const at = (name: string) => html.indexOf(`>${name}</a>`);

    expect(at("adir/")).toBeGreaterThan(-1);
    expect(at("adir/")).toBeLessThan(at("zdir/"));
    expect(at("zdir/")).toBeLessThan(at("a.txt"));
    expect(at("a.txt")).toBeLessThan(at("b.txt"));
  });

  test("hidden entries are dimmed", () => {
    put(".secret");

    const html = directoryPage({ id: ID, root, dir: root });

    expect(html).toContain(`class=" hid" href="/d/${ID}/.secret"`);
  });

  test("an empty directory says so", () => {
    const html = directoryPage({ id: ID, root, dir: root });

    expect(html).toContain('<p class="empty">empty</p>');
  });

  test("the served root has no parent link", () => {
    mkdirSync(join(root, "sub"));

    const html = directoryPage({ id: ID, root, dir: root });

    expect(html).not.toContain(">..</a>");
  });

  test("a directory below the root links back to its parent, with a trailing slash", () => {
    mkdirSync(join(root, "a"));
    mkdirSync(join(root, "a", "b"));

    const deep = directoryPage({ id: ID, root, dir: join(root, "a", "b") });
    expect(deep).toContain(`href="/d/${ID}/a/">..</a>`);

    const oneDown = directoryPage({ id: ID, root, dir: join(root, "a") });
    expect(oneDown).toContain(`href="/d/${ID}/">..</a>`);
  });

  test("links are absolute, percent-encoded and slashed for directories", () => {
    mkdirSync(join(root, "a b"));
    put("报告 #1.txt");

    const html = directoryPage({ id: ID, root, dir: root });

    expect(html).toContain(`href="/d/${ID}/a%20b/"`);
    expect(html).toContain(`href="/d/${ID}/%E6%8A%A5%E5%91%8A%20%231.txt"`);
  });

  test("an index boots the change stream for its own subtree", () => {
    mkdirSync(join(root, "sub"));
    const html = directoryPage({ id: ID, root, dir: join(root, "sub"), nonce: "n1" });

    expect(html).toContain('"/__events/"');
    expect(html).toContain(`var ID = "${ID}"`);
    expect(html).toContain(', DOC = "sub",');
    expect(html).toContain(", INDEX = true;");
    expect(html).toContain('<script nonce="n1">');
  });

  test("the root index listens to the whole entry", () => {
    const html = directoryPage({ id: ID, root, dir: root, nonce: "n1" });

    expect(html).toContain(', DOC = "",');
    expect(html).toContain(", INDEX = true;");
  });

  test("an unreadable directory yields null", () => {
    expect(directoryPage({ id: ID, root, dir: join(root, "missing") })).toBeNull();
  });
});