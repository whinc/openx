import { describe, expect, test } from "bun:test";
import {
  createSelectedReveal,
  directoryUrlFor,
  hiddenAfterKeep,
  isFolderLinkClick,
  joinRel,
  movePathProblem,
  panePathLinks,
  parentTreeDir,
  partitionChildLoad,
  relativeToPage,
  remapEditableForDuplicate,
  remapSelectedPath,
  remapTreePath,
  stripTrailingSlash,
} from "../src/client/directory-helpers.ts";
import { streamScript } from "../src/stream-script.ts";

describe("directory client helpers", () => {
  test("paths map between the served root and the current page folder", () => {
    expect(relativeToPage("sub/a.txt", "")).toBe("sub/a.txt");
    expect(relativeToPage("sub/a.txt", "sub")).toBe("a.txt");
    expect(relativeToPage("other/a.txt", "sub")).toBeNull();
    expect(joinRel("sub", "deep/file.txt")).toBe("sub/deep/file.txt");
    expect(stripTrailingSlash("dir/")).toBe("dir");
    expect(parentTreeDir("app.log")).toBe("");
    expect(parentTreeDir("a/b/")).toBe("a/");
    expect(parentTreeDir("a/b/c.txt")).toBe("a/b/");
  });

  test("a folder's name links to its own directory URL under the entry root, keeping the filter", () => {
    expect(directoryUrlFor("http://127.0.0.1:1/abcd1234/a.md?q=foo", "abcd1234", "sub/")).toBe(
      "http://127.0.0.1:1/abcd1234/sub/?q=foo",
    );
    expect(directoryUrlFor("http://127.0.0.1:1/abcd1234/a%20b/", "abcd1234", "a b/c d/deep/")).toBe(
      "http://127.0.0.1:1/abcd1234/a%20b/c%20d/deep/",
    );
  });

  test("pane path links keep every ancestor folder, encode the filter and leave the trailing name current", () => {
    const path = panePathLinks(
      "http://127.0.0.1:1/abcd1234/projects/%E5%8F%A4%E8%AF%97/dashboard.html?q=%E8%8D%89%E7%A8%BF",
      "abcd1234",
      "projects/古诗/dashboard.html",
    );
    expect(path).toEqual({
      name: "dashboard.html",
      links: [
        {
          text: "projects/",
          href: "http://127.0.0.1:1/abcd1234/projects/?q=%E8%8D%89%E7%A8%BF",
          label: "projects/ · Back to the folder",
        },
        {
          text: "古诗/",
          href: "http://127.0.0.1:1/abcd1234/projects/%E5%8F%A4%E8%AF%97/?q=%E8%8D%89%E7%A8%BF",
          label: "projects/古诗/ · Back to the folder",
        },
      ],
    });
    expect(panePathLinks("http://127.0.0.1:1/abcd1234/note.md?q=a%20b", "abcd1234", "note.md")).toEqual({
      name: "note.md",
      links: [],
    });
  });

  test("hidden counts subtract kept rows the page did not apply, once per row", () => {
    const kept = new Set(["a/.env", "a/", "sub/"]);
    expect(hiddenAfterKeep("", { paths: ["shown.txt"], unloaded: ["sub/"], hidden: 2 }, kept)).toBe(1);
    expect(hiddenAfterKeep("a/", { paths: ["visible.txt"], unloaded: [], hidden: 1 }, kept)).toBe(0);
    expect(hiddenAfterKeep("a/", { paths: [".env"], unloaded: [], hidden: 1 }, kept)).toBe(1);
    expect(hiddenAfterKeep("", { paths: [], unloaded: [], hidden: 0 }, kept)).toBe(0);
  });

  test("rename and move remap tree paths and the selected open file", () => {
    expect(remapTreePath("dir/a.txt", "dir/", "moved/", true)).toBe("moved/a.txt");
    expect(remapTreePath("dir/", "dir/", "moved/", true)).toBe("moved/");
    expect(remapTreePath("other.txt", "dir/", "moved/", true)).toBe("other.txt");
    expect(remapTreePath("a.txt", "a.txt", "b.txt", false)).toBe("b.txt");
    expect(remapSelectedPath("dir/a.txt", "dir", "moved", true)).toBe("moved/a.txt");
    expect(remapSelectedPath("a.txt", "a.txt", "b.txt", false)).toBe("b.txt");
    expect(remapSelectedPath("other.txt", "a.txt", "b.txt", false)).toBeNull();
    expect(remapSelectedPath(null, "a.txt", "b.txt", false)).toBeNull();
  });

  test("duplicating a file or folder registers editable copies for the new path", () => {
    expect(remapEditableForDuplicate(["a.txt"], "a.txt", "a copy.txt", false, true)).toEqual(["a copy.txt"]);
    expect(remapEditableForDuplicate([], "a.txt", "a copy.txt", false, false)).toEqual([]);
    expect(
      remapEditableForDuplicate(["dir/", "dir/a.txt", "dir/deep/b.txt", "other.txt"], "dir/", "dir copy/", true, false),
    ).toEqual(["dir copy/a.txt", "dir copy/deep/b.txt"]);
  });

  test("Move to validation rejects invalid paths and self-subtrees", () => {
    const ask = { source: "dir", isFolder: true };
    expect(movePathProblem("", ask)).toBe("");
    expect(movePathProblem("target", ask)).toBe("");
    expect(movePathProblem("/abs", ask)).toBe("Paths must be relative to the root.");
    expect(movePathProblem("a/../b", ask)).toBe("Paths must not contain . or .. segments.");
    expect(movePathProblem("../b", ask)).toBe("Paths must not contain . or .. segments.");
    expect(movePathProblem("dir/sub", ask)).toBe("A folder cannot be moved into itself.");
    expect(movePathProblem("dir", { source: "file.txt", isFolder: false })).toBe("");
  });

  test("a folder name click in a compacted row ignores the inline rename field", () => {
    const flattened = { name: "flattened" };
    const label = { closest: (selector: string) => (selector.startsWith("input") ? null : flattened) };
    const renameInput = { closest: (selector: string) => (selector.startsWith("input") ? renameInput : flattened) };
    const chevron = { closest: () => null };
    expect(isFolderLinkClick(label)).toBe(true);
    expect(isFolderLinkClick(renameInput)).toBe(false);
    expect(isFolderLinkClick(chevron)).toBe(false);
    expect(isFolderLinkClick(null)).toBe(false);
  });

  test("the selected row is revealed once; later folder loads do not scroll back to it", () => {
    const reveal = createSelectedReveal("docs/readme.md");
    expect(reveal.needed()).toBe(true);
    reveal.mark(null);
    reveal.mark("other.md");
    expect(reveal.needed()).toBe(true);
    reveal.mark("docs/readme.md");
    expect(reveal.needed()).toBe(false);
    expect(createSelectedReveal(null).needed()).toBe(false);
  });

  test("lazy folder loads keep direct children and lift terminal chain folders", () => {
    const missing = new Set(["projects/ucalc/", "projects/ucalc/promo/", "projects/uson/", "projects/readme.md"]);
    expect(
      partitionChildLoad(
        "projects/",
        ["ucalc/", "ucalc/promo/", "uson/", "readme.md"],
        ["ucalc/promo/", "uson/"],
        missing,
      ),
    ).toEqual({
      paths: ["projects/uson/", "projects/readme.md"],
      unloadedDirectories: ["projects/uson/"],
      chained: [{ path: "projects/ucalc/promo/", unloaded: true }],
    });
    const deep = new Set(["a/", "a/b/", "a/b/c/"]);
    expect(partitionChildLoad("", ["a/", "a/b/", "a/b/c/"], ["a/b/c/"], deep)).toEqual({
      paths: [],
      unloadedDirectories: [],
      chained: [{ path: "a/b/c/", unloaded: true }],
    });
  });

  test("the shared stream script explicitly ignores atomic-save temp names", () => {
    const script = streamScript({ id: "abcd1234", path: "", index: true, writable: true });
    expect(script).toContain("/^\\.openx-(?:tmp|move)-[0-9a-f]{12}$/");
  });
});
