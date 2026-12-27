import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { TreeData } from "../src/browser-contract.ts";
import { generatedPage } from "../src/page-shell.ts";
import { setLanguage } from "../src/i18n.ts";
import { findListing, treeListing } from "../src/tree.ts";
import { comparePaths } from "../src/tree-options.ts";
import {
  browserEditNote,
  browserHeader,
  browserTree,
  copyScript,
  directoryView,
} from "../src/ui/browser.tsx";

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

function treeData(html: string): TreeData {
  const start = html.indexOf("window.__openxTree=") + "window.__openxTree=".length;
  const end = html.indexOf(";", start);
  return JSON.parse(html.slice(start, end)) as TreeData;
}

function pageTree(input: Parameters<typeof browserTree>[0]) {
  const tree = browserTree(input);
  return { tree, data: treeData(tree.script) };
}

describe("browserTree", () => {
  test("the tree is rooted at the entry root, from the first level down", () => {
    put("notes.txt", "hello");
    mkdirSync(join(root, "sub"));

    const { tree, data } = pageTree({ entryId: ID, root, selected: null, query: null });

    expect(data.entry).toBe(ID);
    expect(data.dir).toBe("");
    expect(data.rootPath).toBe(root);
    expect(data.name).toBe(basename(root));
    expect(data.paths).toEqual(["sub/", "notes.txt"]);
    expect(data.unloadedDirectories).toEqual(["sub/"]);
    expect(tree.markup).toContain("data-drawer");
    expect(tree.markup).toContain('class="tree-handle"');
  });

  test("the selected file's ancestors are open, and it is selected", () => {
    put("a/b/deep.md", "# hi");

    const { data } = pageTree({ entryId: ID, root, selected: "a/b/deep.md", query: null });

    expect(data.paths).toContain("a/");
    expect(data.paths).toContain("a/b/");
    expect(data.paths).toContain("a/b/deep.md");
    expect(data.initialExpandedPaths).toEqual(["a/", "a/b/"]);
    expect(data.initialSelectedPaths).toEqual(["a/b/deep.md"]);
    expect(data.selected).toBe("a/b/deep.md");
    expect(data.unloadedDirectories).toEqual([]);
  });

  test("a directory view selects its folder while keeping the file target empty", () => {
    put("a/b/note.txt", "x");

    const { data } = pageTree({
      entryId: ID,
      root,
      selected: null,
      treeSelected: "a/b/",
      query: null,
    });

    expect(data.selected).toBeNull();
    expect(data.initialSelectedPaths).toEqual(["a/b/"]);
    expect(data.initialExpandedPaths).toEqual(["a/"]);
  });

  test("a writable tree carries editable files relative to the root", () => {
    put("note.txt", "hello");
    writeFileSync(join(root, "data.bin"), Buffer.from([0, 1, 2]));

    const { tree, data } = pageTree({
      entryId: ID,
      root,
      selected: "note.txt",
      query: null,
      writable: true,
    });

    expect(data.writable).toBe(true);
    expect(data.editable).toEqual(["note.txt"]);
    expect(tree.markup).toContain('data-action="new-file"');
    expect(tree.markup).toContain("New file");
    expect(tree.markup).toContain('data-action="new-folder"');
    expect(tree.markup).toContain("New folder");
  });

  test("a read-only tree renders no write controls or write data", () => {
    put("a.txt");

    const { tree, data } = pageTree({ entryId: ID, root, selected: null, query: null });

    expect(tree.markup).not.toContain("New file");
    expect(tree.markup).not.toContain("New folder");
    expect(tree.markup).not.toContain("new-file");
    expect(tree.markup).not.toContain("__write");
    expect(data).not.toHaveProperty("writable");
    expect(data).not.toHaveProperty("editable");
  });

  test("the drawer head carries pin and close controls", () => {
    put("a.txt");
    const { tree } = pageTree({ entryId: ID, root, selected: null, query: null });
    expect(tree.markup).toContain('class="file-tree-pin"');
    expect(tree.markup).toContain('aria-pressed="false"');
    expect(tree.markup).toContain('class="file-tree-close"');
  });

  test("the drawer title links back to the entry root, keeping the filter", () => {
    put("a/b.txt");
    const filtered = pageTree({ entryId: ID, root, selected: null, query: "a", entryKind: "dir" });
    expect(filtered.tree.markup).toContain(
      `<a class="file-tree-title" href="/${ID}/?q=a" title="Back to the root folder"`,
    );
    expect(filtered.tree.script).toContain(`"rootHref":"/${ID}/?q=a"`);
    const dirRoot = pageTree({ entryId: ID, root, selected: null, query: null, entryKind: "dir" });
    expect(dirRoot.tree.markup).toContain(
      `<a class="file-tree-title" href="/${ID}/" title="Back to the root folder"`,
    );
    const fileRoot = pageTree({ entryId: ID, root, selected: "a/b.txt", query: null });
    expect(fileRoot.tree.markup).toContain(
      `<a class="file-tree-title" href="/${ID}/" title="Back to the initial file"`,
    );
  });

  test("an empty directory still offers the drawer handle and says it is empty", () => {
    const { tree } = pageTree({ entryId: ID, root, selected: null, query: null });
    expect(tree.markup).toContain('class="tree-handle"');
    expect(tree.markup).toContain("This folder is empty.");
    expect(tree.markup).not.toContain("<file-tree-container");
  });
});

describe("browserHeader", () => {
  test("shows the complete path, copy path and view info, without removed actions", () => {
    const html = browserHeader({
      id: ID,
      relativePath: "a/note.md",
      absolutePath: join(root, "a", "note.md"),
      name: "note.md",
      meta: "Markdown · 4 B",
      query: null,
      writable: false,
    });
    expect(html).toContain('<header class="browser-bar">');
    expect(html).toContain('data-relative="a/note.md"');
    expect(html).toContain(`data-absolute="${join(root, "a", "note.md")}"`);
    expect(html).toContain(
      `<span class="pane-dir" title="a/note.md"><span class="pane-dir-prefix"><a href="/${ID}/a/" aria-label="a/ · Back to the folder">a/</a></span><span class="pane-dir-name">note.md</span></span>`,
    );
    expect(html).toContain('class="pane-title" id="pane-title" title="a/note.md"');
    expect(html).toContain('class="pane-path-copy"');
    expect(html).toContain('class="pane-path-info"');
    expect(html).toContain("Copy path");
    expect(html).toContain("View info");
    expect(html).toContain('class="bar-more"');
    expect(html).not.toContain('class="edit"');
    expect(html).not.toContain("Absolute path</button>");
    expect(html).not.toContain("Relative path</button>");
    expect(html).not.toContain("Copy link");
    expect(html).not.toContain("Open without the tree");
    expect(html).not.toContain('target="_blank"');
    expect(html).not.toContain('class="help');
    expect(html).not.toContain(">?</button>");
  });

  test("links every ancestor folder and leaves the trailing file name non-clickable", () => {
    const path = "projects/古诗/it's #1/dashboard.html";
    const html = browserHeader({
      id: ID,
      relativePath: path,
      absolutePath: join(root, path),
      name: "dashboard.html",
      meta: "HTML · 1 B",
      query: "草稿",
      writable: false,
    });
    const q = "?q=%E8%8D%89%E7%A8%BF";
    expect(html).toContain(`<a href="/${ID}/projects/${q}" aria-label="projects/ · Back to the folder">projects/</a>`);
    expect(html).toContain(
      `<a href="/${ID}/projects/%E5%8F%A4%E8%AF%97/${q}" aria-label="projects/古诗/ · Back to the folder">古诗/</a>`,
    );
    expect(html).toContain(
      `<a href="/${ID}/projects/%E5%8F%A4%E8%AF%97/it%27s%20%231/${q}" aria-label="projects/古诗/it&#x27;s #1/ · Back to the folder">it&#x27;s #1/</a>`,
    );
    expect(html).toContain('<span class="pane-dir-name">dashboard.html</span>');
    expect(html).not.toContain(">dashboard.html</a>");
    expect(html).toContain(`title="projects/古诗/it&#x27;s #1/dashboard.html"`);
    const start = html.indexOf('<span class="pane-dir"');
    const paneDir = html.slice(start, html.indexOf('<span class="pane-path-actions"', start));
    const text = paneDir
      .replace(/<[^>]+>/g, "")
      .replace(/&#x27;/g, "'")
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&");
    expect(text).toBe(path);
  });

  test("root and single-level paths render no folder links", () => {
    const rootHtml = browserHeader({
      id: ID,
      relativePath: "/",
      absolutePath: root,
      name: basename(root),
      meta: "",
      query: null,
      file: false,
    });
    expect(rootHtml).toContain(
      '<span class="pane-dir" title="/"><span class="pane-dir-prefix"></span><span class="pane-dir-name">/</span></span>',
    );
    expect(rootHtml).not.toContain("<a ");
    const single = browserHeader({
      id: ID,
      relativePath: "note.md",
      absolutePath: join(root, "note.md"),
      name: "note.md",
      meta: "Markdown · 4 B",
      query: "a b",
    });
    expect(single).toContain('<span class="pane-dir-name">note.md</span>');
    expect(single).not.toContain("<a ");
  });

  test("a nested directory page links its ancestor folders and not itself", () => {
    const html = browserHeader({
      id: ID,
      relativePath: "docs/guide/",
      absolutePath: join(root, "docs", "guide"),
      name: "guide",
      meta: "",
      query: null,
      file: false,
    });
    expect(html).toContain(
      `<span class="pane-dir" title="docs/guide/"><span class="pane-dir-prefix"><a href="/${ID}/docs/" aria-label="docs/ · Back to the folder">docs/</a></span><span class="pane-dir-name">guide/</span></span>`,
    );
    expect(html).not.toContain(`href="/${ID}/docs/guide/"`);
  });

  test("a writable page offers Edit only for editable files and explains ineligible ones", () => {
    const base = {
      id: ID,
      relativePath: "note.txt",
      absolutePath: join(root, "note.txt"),
      name: "note.txt",
      meta: "txt · 5 B",
      query: null,
      writable: true,
    };
    const editable = browserHeader({ ...base, edit: { editable: true } });
    expect(editable).toContain('class="edit"');
    expect(editable).toContain(">Edit</button>");
    expect(browserEditNote({ editable: true })).toBe("");

    const binary = browserHeader({
      ...base,
      relativePath: "data.bin",
      name: "data.bin",
      edit: { editable: false, message: "Binary files cannot be edited." },
    });
    expect(binary).not.toContain('class="edit"');
    expect(browserEditNote({ editable: false, message: "Binary files cannot be edited." })).toContain(
      "Binary files cannot be edited.",
    );
  });

  test("a directory listing's bar keeps only path actions and no file-only controls", () => {
    const html = browserHeader({
      id: ID,
      relativePath: "docs/",
      absolutePath: join(root, "docs"),
      name: "docs",
      meta: "",
      query: null,
      file: false,
    });
    expect(html).toContain('<header class="browser-bar">');
    expect(html).toContain('<span class="pane-dir-prefix"></span><span class="pane-dir-name">docs/</span>');
    expect(html).toContain('data-info-name="docs"');
    expect(html).toContain('class="pane-path-copy"');
    expect(html).toContain('class="pane-path-info"');
    expect(html).not.toContain('id="pane-title"');
    expect(html).not.toContain("Copy link");
    expect(html).not.toContain("Open without the tree");
    expect(html).not.toContain('class="edit"');
  });
});

describe("copyScript", () => {
  test("copies the displayed path without any removed link/toggle actions", () => {
    const script = copyScript();
    expect(script).toContain('target.closest(".pane-path-copy")');
    expect(script).toContain('row.querySelector(".pane-dir")');
    expect(script).not.toContain("token");
    expect(script).not.toContain("pane-path-toggle");
    expect(script).not.toContain("browser-bar button.copy");
  });
});

describe("directoryView", () => {
  test("lists names, types, sizes and mtimes like ls with the new file URLs", () => {
    put("notes.txt", "hello");
    mkdirSync(join(root, "sub"));

    const html = directoryView({ id: ID, dir: root, dirRel: "", folder: basename(root), query: null });
    expect(html).toContain('<table class="listing">');
    expect(html).toContain("<th>Name</th>");
    expect(html).toContain("<th>Modified</th>");
    expect(html).toContain(`<a href="/${ID}/sub/">sub/</a>`);
    expect(html).toContain(`<a href="/${ID}/notes.txt">notes.txt</a>`);
    expect(html).toContain('<td class="type">txt</td>');
    expect(html).toContain('<td class="size">5 B</td>');
    expect(html).toContain("<time dateTime=");
    expect(html.indexOf("sub/")).toBeLessThan(html.indexOf("notes.txt"));
  });

  test("a nested directory links files under its own path", () => {
    put("a/b/note.txt", "x");
    const dir = join(root, "a", "b");
    const html = directoryView({ id: ID, dir, dirRel: "a/b", folder: "b", query: null });
    expect(html).toContain(`<a href="/${ID}/a/b/note.txt">note.txt</a>`);
  });

  test("a nested directory listing still applies the entry root's .gitignore", () => {
    put(".gitignore", "*.log\n");
    put("a/app.log", "x");
    put("a/keep.txt", "y");
    const dir = join(root, "a");
    const html = directoryView({ id: ID, dir, root, dirRel: "a", folder: "a", query: null });
    expect(html).toContain(`<tr data-ignored="true"><td class="name"><a href="/${ID}/a/app.log">app.log</a>`);
    expect(html).toContain(`<tr><td class="name"><a href="/${ID}/a/keep.txt">keep.txt</a>`);
  });

  test("a big folder's opening listing stops at 100 rows and says how many", () => {
    for (let index = 0; index < 105; index++) put(`f${String(index).padStart(3, "0")}.txt`);
    const html = directoryView({ id: ID, dir: root, dirRel: "", folder: basename(root), query: null });
    expect(html).toContain("Showing 100 of 105 entries");
    const table = html.slice(html.indexOf('<table class="listing">'), html.indexOf("</table>"));
    expect(table).toContain("f099.txt");
    expect(table).not.toContain("f100.txt");
  });

  test("an empty directory says so", () => {
    const html = directoryView({ id: ID, dir: root, dirRel: "", folder: basename(root), query: null });
    expect(html).toContain("This folder is empty.");
  });

  test("the filtered block names the filter and keeps the listing hidden", () => {
    put("a.txt");
    const html = directoryView({ id: ID, dir: root, dirRel: "", folder: basename(root), query: "nope" });
    expect(html).toContain('class="pane-filtered"');
    expect(html).toContain('<span class="pane-filter-word">nope</span>');
    expect(html).not.toContain('class="pane-filtered" hidden');
    expect(html).toContain('class="pane-listing" hidden');
  });

  test("the gitignore filter hides ignored entries in both the tree and folder listing when enabled", () => {
    put(".gitignore", "dist/\n*.log\n");
    mkdirSync(join(root, "dist"));
    put("dist/app.js", "x");
    put("app.log", "hello");
    put("keep.txt", "ok");
    mkdirSync(join(root, ".git"));
    put(".git/HEAD", "ref: refs/heads/main\n");
    const all = pageTree({ entryId: ID, root, selected: null, query: null });
    expect(all.data.gitignore).toBe(false);
    expect([...all.data.paths].sort()).toEqual([".gitignore", "app.log", "dist/", "keep.txt"]);
    expect([...all.data.ignoredPaths!].sort()).toEqual(["app.log", "dist/"]);
    expect(all.tree.markup).toMatch(/data-item-path="app\.log"[^>]*data-ignored="true"/);
    expect(all.tree.markup).not.toMatch(/data-item-path="keep\.txt"[^>]*data-ignored="true"/);
    const allHtml = directoryView({ id: ID, dir: root, dirRel: "", folder: basename(root), query: null });
    expect(allHtml).toContain(`<a href="/${ID}/dist/">dist/</a>`);
    expect(allHtml).toContain(`<a href="/${ID}/app.log">app.log</a>`);
    expect(allHtml).toContain('<tr data-ignored="true"><td class="name"><a href="/' + ID + '/app.log">app.log</a>');
    expect(allHtml).not.toContain('<tr data-ignored="true"><td class="name"><a href="/' + ID + '/keep.txt">');
    expect(allHtml).not.toContain(`<a href="/${ID}/.git/">`);

    const filtered = pageTree({ entryId: ID, root, selected: null, query: null, gitignore: true });
    expect([...filtered.data.paths].sort()).toEqual([".gitignore", "keep.txt"]);
    expect(filtered.data.ignoredPaths).toEqual([]);
    expect(filtered.data.hiddenByDirectory[""]).toBe(2);
    const html = directoryView({
      id: ID,
      dir: root,
      dirRel: "",
      folder: basename(root),
      query: null,
      gitignore: true,
    });
    expect(html).not.toContain(`<a href="/${ID}/dist/">dist/</a>`);
    expect(html).not.toContain(`<a href="/${ID}/app.log">app.log</a>`);
    expect(html).toContain("pane-hidden-note");
    expect(html).toContain("2 items are hidden");
    expect(html).toContain("pane-settings-link");
  });

  test("hide_hidden hides dotfiles independently while VCS and OS metadata stay hidden", () => {
    put(".env", "A=1");
    put(".gitignore", "*.log\n");
    mkdirSync(join(root, ".github"));
    put(".github/ci.yml", "x");
    put("keep.txt", "ok");
    put(".DS_Store", "");
    mkdirSync(join(root, ".git"));
    put(".git/HEAD", "ref: refs/heads/main\n");
    const all = pageTree({ entryId: ID, root, selected: null, query: null });
    expect(all.data.hideHidden).toBe(false);
    expect([...all.data.paths].sort()).toEqual([".env", ".github/", ".gitignore", "keep.txt"]);
    const hidden = pageTree({ entryId: ID, root, selected: null, query: null, hideHidden: true });
    expect([...hidden.data.paths].sort()).toEqual(["keep.txt"]);
    expect(hidden.data.hiddenByDirectory[""]).toBe(3);
    const html = directoryView({
      id: ID,
      dir: root,
      dirRel: "",
      folder: basename(root),
      query: null,
      hideHidden: true,
    });
    expect(html).not.toContain(".env");
    expect(html).not.toContain(".github/");
    expect(html).toContain("3 items are hidden");
  });

  test("the selected ignored file stays in the tree and flags the ignored notice", () => {
    put(".gitignore", "*.log\ndist/\n");
    mkdirSync(join(root, "dist"));
    put("app.log", "hello");
    put("dist/out.md", "# out");
    const file = pageTree({ entryId: ID, root, selected: "app.log", query: null, gitignore: true });
    expect(file.data.paths).toContain("app.log");
    expect(file.data.ignoredTarget).toBe(true);
    expect(file.data.ignoredIsDir).toBe(false);
    const nested = pageTree({
      entryId: ID,
      root,
      selected: "dist/out.md",
      query: null,
      gitignore: true,
    });
    expect(nested.data.paths).toContain("dist/");
    expect(nested.data.paths).toContain("dist/out.md");
    expect(nested.data.ignoredTarget).toBe(true);
    const dir = pageTree({
      entryId: ID,
      root,
      selected: null,
      treeSelected: "dist/",
      query: null,
      gitignore: true,
    });
    expect(dir.data.paths).toContain("dist/");
    expect(dir.data.ignoredTarget).toBe(true);
    expect(dir.data.ignoredIsDir).toBe(true);
    const clean = pageTree({ entryId: ID, root, selected: "keep.txt", query: null, gitignore: true });
    expect(clean.data.ignoredTarget).toBe(false);
  });

  test("a directory page flags its ignored README or directory with the directory wording", () => {
    put(".gitignore", "dist/\n*.tmp\n");
    put("dist/README.md", "# dist");
    put("notes.tmp", "draft");
    const inIgnoredDir = pageTree({
      entryId: ID,
      root,
      selected: "dist/README.md",
      query: null,
      directoryTarget: "dist",
      entryKind: "dir",
    });
    expect(inIgnoredDir.data.ignoredTarget).toBe(true);
    expect(inIgnoredDir.data.ignoredIsDir).toBe(true);
    const ignoredReadme = pageTree({
      entryId: ID,
      root,
      selected: "notes.tmp",
      query: null,
      directoryTarget: "",
      entryKind: "dir",
    });
    expect(ignoredReadme.data.ignoredTarget).toBe(true);
    expect(ignoredReadme.data.ignoredIsDir).toBe(false);
  });

  test("a path-only listing can skip the .gitignore pass used for muted rows", () => {
    put(".gitignore", "*.log\n");
    put("app.log", "hello");
    expect(treeListing(root, null, { trackIgnored: true }).ignored).toEqual(["app.log"]);
    expect(treeListing(root, null, { trackIgnored: false }).ignored).toEqual([]);
  });

  test("name search honours the gitignore and hidden-file filters, while .git stays hidden", () => {
    put(".gitignore", "*.log\n");
    put("app.log", "hello");
    put(".hidden.log", "hello");
    mkdirSync(join(root, ".git"));
    put(".git/foo.log", "ref");
    expect(findListing(root, "app", { gitignore: true }).paths).toEqual([]);
    expect(findListing(root, "app", { gitignore: true }).ignored).toEqual([]);
    expect(findListing(root, "app", { gitignore: false }).paths).toEqual(["app.log"]);
    expect(findListing(root, "app", { gitignore: false }).ignored).toEqual(["app.log"]);
    expect(findListing(root, "foo", { gitignore: false }).paths).toEqual([]);
    expect(findListing(root, "hidden", { hideHidden: true }).paths).toEqual([]);
    expect(findListing(root, "hidden", { hideHidden: false }).paths).toEqual([".hidden.log"]);
  });

  test("symlinks whose target leaves the root are not listed or searched", () => {
    const outside = mkdtempSync(join(tmpdir(), "openx-outside-"));
    try {
      writeFileSync(join(outside, "secret.txt"), "secret");
      put("inside.txt", "ok");
      symlinkSync(outside, join(root, "escape-dir"));
      symlinkSync(join(outside, "secret.txt"), join(root, "escape.txt"));
      symlinkSync(join(root, "inside.txt"), join(root, "alias.txt"));
      symlinkSync(join(root, "missing.txt"), join(root, "dangling.txt"));

      const listed = treeListing(root, null).paths;
      expect(listed).toContain("inside.txt");
      expect(listed).toContain("alias.txt");
      expect(listed).not.toContain("escape-dir/");
      expect(listed).not.toContain("escape.txt");
      expect(listed).not.toContain("dangling.txt");
      expect(findListing(root, "escape").paths).toEqual([]);
      expect(findListing(root, "secret").paths).toEqual([]);
      expect(findListing(root, "alias").paths).toEqual(["alias.txt"]);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("directory entries default the drawer pinned open and file entries stay folded", () => {
    put("a.txt");
    const dir = pageTree({ entryId: ID, root, selected: null, query: null, entryKind: "dir" });
    expect(dir.tree.markup).toContain('data-pinned=""');
    expect(dir.tree.markup).not.toContain('data-collapsed=""');
    expect(dir.tree.markup).toContain('class="tree-settings-button"');
    const file = pageTree({ entryId: ID, root, selected: "a.txt", query: null, entryKind: "file" });
    expect(file.tree.markup).toContain('data-collapsed=""');
    expect(file.tree.markup).not.toContain('data-pinned=""');
    expect(file.tree.markup).toContain('class="tree-settings-button"');
  });

  test("a chain of single-folder children is listed through to its deepest folder", () => {
    put("a/b/c/deep.txt", "x");
    put("top.txt", "y");

    const { tree, data } = pageTree({ entryId: ID, root, selected: null, query: null });

    expect(data.paths).toEqual(["a/", "a/b/", "a/b/c/", "top.txt"]);
    expect(data.unloadedDirectories).toEqual(["a/b/c/"]);
    expect(data.flattenEmptyDirectories).toBe(true);
    expect(tree.markup).toContain("data-item-flattened-path");
    expect(tree.markup).toContain('data-item-path="a/b/c/"');
  });

  test("a single file ends a folder chain without folding the file into the row", () => {
    put("a/b/only.txt", "x");

    const { data } = pageTree({ entryId: ID, root, selected: null, query: null });

    expect(data.paths).toEqual(["a/", "a/b/"]);
    expect(data.unloadedDirectories).toEqual(["a/b/"]);
  });

  test("a folder with a sibling or a single file does not compact into a chain", () => {
    put("a/b/one.txt", "x");
    put("a/two.txt", "y");

    const { data } = pageTree({ entryId: ID, root, selected: null, query: null });

    expect(data.paths).toEqual(["a/"]);
    expect(data.unloadedDirectories).toEqual(["a/"]);
    put("single/only.txt", "z");
    const single = pageTree({ entryId: ID, root, selected: null, query: null });
    expect(single.data.paths).toContain("single/");
    expect(single.data.paths).not.toContain("single/only.txt");
    expect(single.data.unloadedDirectories).toContain("single/");
  });

  test("the gitignore filter decides whether a sibling breaks the chain", () => {
    put(".gitignore", "*.log\n");
    put("a/one/b/item.txt", "x");
    put("a/one/skip.log", "y");

    const filtered = pageTree({ entryId: ID, root, selected: null, query: null, gitignore: true });
    expect(filtered.data.paths).toEqual(expect.arrayContaining(["a/", "a/one/", "a/one/b/"]));
    expect(filtered.data.unloadedDirectories).toContain("a/one/b/");

    const shown = pageTree({ entryId: ID, root, selected: null, query: null, gitignore: false });
    expect(shown.data.paths).toContain("a/one/");
    expect(shown.data.paths).not.toContain("a/one/b/");
    expect(shown.data.unloadedDirectories).toContain("a/one/");
  });

  test("a remembered drawer choice is painted the same way the client will hydrate", () => {
    put("a.txt");
    const closed = pageTree({
      entryId: ID,
      root,
      selected: null,
      query: null,
      entryKind: "dir",
      treeView: { open: false, pinned: true },
    });
    expect(closed.tree.markup).toContain('data-collapsed=""');
    expect(closed.tree.script).toContain('"initialView":{"open":false,"pinned":true}');
    expect(closed.tree.script).toContain('"remembered":true');

    const opened = pageTree({
      entryId: ID,
      root,
      selected: "a.txt",
      query: null,
      entryKind: "file",
      treeView: { open: true, pinned: true },
    });
    expect(opened.tree.markup).not.toContain('data-collapsed=""');
    expect(opened.tree.markup).toContain('data-pinned=""');
  });
});

describe("the unified page shell", () => {
  test("the configured language localizes the tree and listing", () => {
    put("note.txt", "hello");
    setLanguage("zh-CN");
    try {
      const tree = browserTree({ entryId: ID, root, selected: null, query: null });
      const body = directoryView({ id: ID, dir: root, dirRel: "", folder: basename(root), query: null });
      const html = generatedPage({ title: "x", body, nonce: "n1", tree, assets: ["directory.js"] });
      expect(html).toContain('<html lang="zh-CN"');
      expect(html).toContain("在文件树中选择一个文件，它会在这里打开。");
      expect(html).toContain("1 个文件 · 0 个文件夹");
    } finally {
      setLanguage("en");
    }
  });

  test("the configured theme lands on the root without storage", () => {
    put("a.txt");
    const tree = browserTree({ entryId: ID, root, selected: null, query: null });
    const html = generatedPage({
      title: "x",
      body: directoryView({ id: ID, dir: root, dirRel: "", folder: basename(root), query: null }),
      nonce: "n1",
      theme: "dark",
    });
    expect(html).toContain('<html lang="en" data-theme="dark">');
    expect(html).not.toContain("theme-switch");
    expect(html).not.toContain("localStorage");
    expect(tree.markup).toContain("tree-note");
  });

  test("the tree's shadow colors come from the page theme variables", () => {
    put("a.txt");
    const tree = browserTree({ entryId: ID, root, selected: null, query: null });
    const html = generatedPage({ title: "x", body: tree.markup, nonce: "n1", tree });
    const start = html.indexOf(".tree-host file-tree-container {");
    expect(start).toBeGreaterThan(-1);
    const rule = html.slice(start, html.indexOf("}", start));
    expect(rule).toContain("color-scheme: inherit");
    expect(rule).toContain("--trees-bg: var(--surface)");
    expect(rule).toContain("--trees-fg: var(--text)");
    expect(rule).toContain("--trees-fg-muted: var(--muted)");
    expect(rule).toContain("--trees-input-bg: var(--bg)");
    expect(rule).toContain("--trees-border-color: var(--line)");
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
