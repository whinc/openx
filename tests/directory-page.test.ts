import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setLanguage } from "../src/i18n.ts";
import { comparePaths, treeSurface } from "../src/tree-options.ts";
import { directoryPage } from "../src/ui/directory.tsx";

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

interface TreeData {
  paths: string[];
  unloadedDirectories: string[];
  initialExpandedPaths: string[];
  initialSelectedPaths: string[];
  entry: string;
  dir: string;
  selected: string | null;
}

function treeData(html: string): TreeData {
  const start = html.indexOf("window.__openxTree=") + "window.__openxTree=".length;
  const end = html.indexOf(";\n", start);
  return JSON.parse(html.slice(start, end)) as TreeData;
}

describe("directoryPage", () => {
  test("the tree lists the page's own directory, directories slashed", () => {
    put("notes.txt", "hello");
    mkdirSync(join(root, "sub"));

    const html = directoryPage({ id: ID, dir: root, rel: "", nonce: "n1" })!;
    const data = treeData(html);

    expect(data.paths).toEqual(["sub/", "notes.txt"]);
    expect(data.unloadedDirectories).toEqual(["sub/"]);
    // The tab names the folder, not the machine path: a bookmark should not
    // carry the reader's home directory.
    expect(html).toContain(`<title>${basename(root)}</title>`);
  });

  test("the selected file's ancestors are open, and it is selected", () => {
    put("a/b/deep.md", "# hi");

    const data = treeData(directoryPage({ id: ID, dir: root, rel: "", selected: "a/b/deep.md", nonce: "n1" })!);

    expect(data.paths).toContain("a/");
    expect(data.paths).toContain("a/b/");
    expect(data.paths).toContain("a/b/deep.md");
    expect(data.initialExpandedPaths).toEqual(["a/", "a/b/"]);
    expect(data.initialSelectedPaths).toEqual(["a/b/deep.md"]);
    // Every directory on the way is open, so none of them is still unloaded.
    expect(data.unloadedDirectories).toEqual([]);
  });

  test("a directory below the entry root is breadcrumbed by absolute links", () => {
    mkdirSync(join(root, "a"));
    mkdirSync(join(root, "a", "b"));

    const html = directoryPage({
      id: ID,
      dir: join(root, "a", "b"),
      rel: "a/b",
      crumbs: [
        { name: "root", href: `/d/${ID}/` },
        { name: "a", href: `/d/${ID}/a/` },
        { name: "b", href: `/d/${ID}/a/b/` },
      ],
    })!;

    expect(html).toContain(`href="/d/${ID}/a/"`);
    expect(html).toContain('<span class="here">b</span>');
  });

  test("the pane path is complete relative to the served root and can show its absolute path", () => {
    mkdirSync(join(root, "a"));
    put("a/note.md", "# hi");
    const html = directoryPage({
      id: ID,
      dir: join(root, "a"),
      rel: "a",
      servedRoot: root,
      nonce: "n1",
      pane: { name: "note.md", path: "note.md", url: "note.md", meta: "Markdown · 4 B", kind: "html", content: "<h1>hi</h1>" },
    })!;

    expect(html).toContain('data-relative="a/note.md"');
    expect(html).toContain(`data-absolute="${join(root, "a", "note.md")}"`);
    expect(html).toContain('<a class="pane-dir" href="?" title="Back to the folder">a/note.md</a>');
    expect(html).toContain(">Absolute path</button>");
    expect(JSON.parse(html.match(/window\.__openxTree=(.*?);/)![1]!).rootPath).toBe(root);
  });

  test("the pane is the file: markup, an image, a frame or a sentence", () => {
    put("note.md", "# hi");

    const markup = directoryPage({
      id: ID,
      dir: root,
      rel: "",
      pane: { name: "note.md", path: "note.md", url: "note.md", meta: "Markdown · 6 B", kind: "html", content: "<h1>hi</h1>" },
    })!;
    // The file name is the pane's h1; a rendered document's first heading steps down.
    expect(markup).toContain('<h1 class="pane-title" id="pane-title" title="note.md">note.md</h1>');
    expect(markup).toContain('<a href="note.md" target="_blank" rel="noopener">Open without the tree</a>');
    expect(markup).toContain('<button type="button" class="copy" aria-live="polite">Copy link</button>');
    expect(markup).toContain('data-relative="note.md"');
    expect(markup).toContain('class="pane-path-copy"');
    expect(markup).toContain('class="pane-path-toggle"');
    expect(markup).toContain('class="pane-path-info"');
    expect(markup).toContain("View info");
    expect(markup).toContain("<h1>hi</h1>");

    // The page's address has lost its token to a cookie; a copied link has to
    // put it back, or the reader it is handed to lands on a 403.
    const shared = directoryPage({ id: ID, dir: root, rel: "", token: "tok-123", nonce: "n0nce" })!;
    expect(shared).toContain('var token = "tok-123"');
    expect(shared).toContain('link.searchParams.set("token", token)');

    const image = directoryPage({
      id: ID,
      dir: root,
      rel: "",
      pane: { name: "a.png", path: "a.png", url: "a.png", meta: "PNG · 1.2 KB", kind: "image", content: "a.png" },
    })!;
    expect(image).toContain('<figure class="pane-image"><img src="a.png" alt="a.png"/></figure>');

    const frame = directoryPage({
      id: ID,
      dir: root,
      rel: "",
      pane: { name: "a.pdf", path: "a.pdf", url: "a.pdf", meta: "PDF · 2.0 MB", kind: "frame", content: "a.pdf" },
    })!;
    expect(frame).toContain('<iframe class="pane-frame" src="a.pdf"');
    expect(frame).toContain('<section class="pane frame"');

    const note = directoryPage({
      id: ID,
      dir: root,
      rel: "",
      pane: { name: "a.bin", path: "a.bin", url: "a.bin", meta: "File · 12 B", kind: "note", content: "No preview." },
    })!;
    expect(note).toContain('<p class="note">No preview.</p>');
  });

  test("with no file chosen the pane says how to choose one", () => {
    put("a.txt");
    const html = directoryPage({ id: ID, dir: root, rel: "" })!;
    expect(html).toContain("Choose a file in the tree and it opens here.");
    expect(html).toContain('<div class="pane-empty">');
    expect(html).not.toContain('<header class="pane-head"');
  });

  test("an empty directory says so instead of drawing a tree", () => {
    const html = directoryPage({ id: ID, dir: root, rel: "" })!;
    expect(html).toContain("This folder is empty.");
    expect(html).not.toContain("<file-tree-container");
  });

  test("the tree and opening listing still show entries ignored by .gitignore", () => {
    put(".gitignore", "dist/\n*.log\n");
    mkdirSync(join(root, "dist"));
    put("app.log", "hello");

    const html = directoryPage({ id: ID, dir: root, rel: "", nonce: "n1" })!;
    const data = treeData(html);

    expect(data.paths).toContain("dist/");
    expect(data.paths).toContain("app.log");
    expect(html).toContain('<span class="folder">dist/</span>');
    expect(html).toContain('<a href="?file=app.log">app.log</a>');
  });

  test("the opening listing shows names, types, sizes and mtimes like ls", () => {
    put("notes.txt", "hello");
    mkdirSync(join(root, "sub"));
    const html = directoryPage({ id: ID, dir: root, rel: "" })!;
    expect(html).toContain('<table class="listing">');
    expect(html).toContain("<th>Name</th>");
    expect(html).toContain("<th>Modified</th>");
    expect(html).toContain('<span class="folder">sub/</span>');
    expect(html).toContain('<a href="?file=notes.txt">notes.txt</a>');
    expect(html).toContain('<td class="type">txt</td>');
    expect(html).toContain('<td class="size">5 B</td>');
    expect(html).toContain("<time dateTime=");
    // folders sort before files and stay unlinked
    expect(html.indexOf("sub/")).toBeLessThan(html.indexOf("notes.txt"));
  });

  test("a big folder's opening listing stops at 100 rows and says how many", () => {
    for (let index = 0; index < 105; index++) put(`f${String(index).padStart(3, "0")}.txt`);
    const html = directoryPage({ id: ID, dir: root, rel: "" })!;
    expect(html).toContain("Showing 100 of 105 entries");
    const table = html.slice(html.indexOf('<table class="listing">'), html.indexOf("</table>"));
    expect(table).toContain("f099.txt");
    expect(table).not.toContain("f100.txt");
  });

  test("the configured language localizes the page and its html lang", () => {
    put("note.txt", "hello");
    setLanguage("zh-CN");
    try {
      const html = directoryPage({ id: ID, dir: root, rel: "", nonce: "n1" })!;
      expect(html).toContain('<html lang="zh-CN"');
      expect(html).toContain("在文件树中选择一个文件，它会在这里打开。");
      expect(html).toContain("1 个文件 · 0 个文件夹");
      expect(html).not.toContain("Choose a file in the tree and it opens here.");
    } finally {
      setLanguage("en");
    }
  });

  test("the configured theme lands on the root without a switcher or storage", () => {
    put("a.txt");
    const html = directoryPage({
      id: ID,
      dir: root,
      rel: "",
      pane: { name: "a.txt", path: "a.txt", url: "a.txt", meta: "File · 0 B", kind: "note", content: "No preview." },
      nonce: "n1",
      theme: "dark",
    })!;
    expect(html).toContain('<html lang="en" data-theme="dark">');
    expect(html).not.toContain("theme-switch");
    expect(html).not.toContain("localStorage");
    const aside = html.slice(html.indexOf("<aside"), html.indexOf("</aside>"));
    expect(aside).toContain('class="tree-note"');
  });

  test("the default theme is auto", () => {
    put("a.txt");
    const html = directoryPage({ id: ID, dir: root, rel: "", nonce: "n1" })!;
    expect(html).toContain('data-theme="auto"');
  });

  test("the tree's shadow colors come from the page theme variables", () => {
    put("a.txt");
    const html = directoryPage({ id: ID, dir: root, rel: "", nonce: "n1" })!;
    const start = html.indexOf(".tree-host file-tree-container {");
    expect(start).toBeGreaterThan(-1);
    const rule = html.slice(start, html.indexOf("}", start));
    expect(rule).toContain("color-scheme: inherit");
    expect(rule).toContain("--trees-bg: var(--surface)");
    expect(rule).toContain("--trees-fg: var(--text)");
    expect(rule).toContain("--trees-fg-muted: var(--muted)");
    expect(rule).toContain("--trees-input-bg: var(--bg)");
    expect(rule).toContain("--trees-border-color: var(--line)");
    expect(treeSurface().unsafeCSS).toContain("input::placeholder { color: var(--muted); opacity: 1; }");
  });

  test("the page boots the change stream for the whole subtree", () => {
    mkdirSync(join(root, "sub"));
    const html = directoryPage({ id: ID, dir: join(root, "sub"), rel: "sub", nonce: "n1" })!;

    expect(html).toContain('"/__events/"');
    expect(html).toContain(`var ID = "${ID}"`);
    expect(html).toContain(', DOC = "sub",');
    expect(html).toContain(", INDEX = true;");
    expect(html).toContain('<script nonce="n1">');
    expect(html).toContain('<body class="split">');
  });

  test("a writable directory page offers New file and New folder above the tree", () => {
    put("a.txt");
    const html = directoryPage({ id: ID, dir: root, rel: "", nonce: "n1", writable: true })!;
    expect(html).toContain('data-action="new-file"');
    expect(html).toContain("New file");
    expect(html).toContain('data-action="new-folder"');
    expect(html).toContain("New folder");
    const data = treeData(html) as TreeData & { writable?: boolean };
    expect(data.writable).toBe(true);
    expect(html).toContain("__openxOwnChanges");
  });

  test("a writable page offers Edit only for editable files and explains ineligible ones", () => {
    put("note.txt", "hello");
    writeFileSync(join(root, "data.bin"), Buffer.from([0, 1, 2]));
    const paneNote = (name: string) => ({
      name,
      path: name,
      url: name,
      meta: "File · 5 B",
      kind: "note" as const,
      content: "No preview.",
    });
    const editable = directoryPage({
      id: ID,
      dir: root,
      rel: "",
      selected: "note.txt",
      pane: paneNote("note.txt"),
      nonce: "n1",
      writable: true,
    })!;
    expect(editable).toContain('class="edit"');
    expect(editable).toContain(">Edit</button>");
    const editableData = treeData(editable) as TreeData & { editable?: string[] };
    expect(editableData.editable).toEqual(["note.txt"]);

    const binary = directoryPage({
      id: ID,
      dir: root,
      rel: "",
      selected: "data.bin",
      pane: paneNote("data.bin"),
      nonce: "n1",
      writable: true,
    })!;
    expect(binary).not.toContain('class="edit"');
    expect(binary).toContain("Binary files cannot be edited.");
    const binaryData = treeData(binary) as TreeData & { editable?: string[] };
    expect(binaryData.editable).toEqual(["note.txt"]);

    const readOnly = directoryPage({
      id: ID,
      dir: root,
      rel: "",
      selected: "note.txt",
      pane: paneNote("note.txt"),
      nonce: "n1",
    })!;
    expect(readOnly).not.toContain('class="edit"');
    expect(readOnly).not.toContain("Editable");
    expect(treeData(readOnly)).not.toHaveProperty("editable");
  });

  test("a read-only directory page renders no write controls or write data", () => {
    put("a.txt");
    const html = directoryPage({ id: ID, dir: root, rel: "", nonce: "n1" })!;
    expect(html).not.toContain("New file");
    expect(html).not.toContain("New folder");
    expect(html).not.toContain("new-file");
    expect(html).not.toContain("__write");
    expect(html).not.toContain('"writable"');
    expect(html).not.toContain("__openxOwnChanges");
    expect(html).not.toContain("Row actions");
    expect(html).not.toContain("Rename");
    expect(treeData(html)).not.toHaveProperty("writable");
  });

  test("the client bundle is the page's only asset", () => {
    put("a.txt");
    const html = directoryPage({ id: ID, dir: root, rel: "", nonce: "n1" })!;
    expect(html).toContain('/__assets/');
    expect(html).toContain("/directory.js");
    expect(html).not.toContain("pele.js");
  });

  test("an unreadable directory yields null", () => {
    expect(directoryPage({ id: ID, dir: join(root, "missing"), rel: "missing" })).toBeNull();
  });

  test("the tree's order puts a folder before its contents, not every subfolder first", () => {
    const entry = (path: string, isDirectory: boolean) => {
      const segments = path.split("/").filter(Boolean);
      return {
        path,
        basename: segments[segments.length - 1]!,
        depth: segments.length,
        isDirectory,
        segments,
      };
    };
    // A flat list, the way the tree hands its paths to the comparator: sorting
    // by basename alone would put "tree/data/" above the folder holding it.
    const paths = [
      entry("tree/src/main.ts", false),
      entry("tree/README.md", false),
      entry("screenshots/", true),
      entry("notes.md", false),
      entry("tree/", true),
      entry("tree/data/", true),
      entry(".git/", true),
    ];
    expect(paths.sort(comparePaths).map((item) => item.path)).toEqual([
      "screenshots/",
      "tree/",
      "tree/data/",
      "tree/src/main.ts",
      "tree/README.md",
      ".git/",
      "notes.md",
    ]);
  });

});