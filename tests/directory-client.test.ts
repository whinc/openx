import { describe, expect, test } from "bun:test";
import {
  directoryUrlFor,
  joinRel,
  movePathProblem,
  relativeToPage,
  remapEditableForDuplicate,
  remapSelectedPath,
  remapTreePath,
  stripTrailingSlash,
} from "../src/client/directory-helpers.ts";
import { streamScript } from "../src/page.ts";

describe("directory client helpers", () => {
  test("paths map between the served root and the current page folder", () => {
    expect(relativeToPage("sub/a.txt", "")).toBe("sub/a.txt");
    expect(relativeToPage("sub/a.txt", "sub")).toBe("a.txt");
    expect(relativeToPage("other/a.txt", "sub")).toBeNull();
    expect(joinRel("sub", "deep/file.txt")).toBe("sub/deep/file.txt");
    expect(stripTrailingSlash("dir/")).toBe("dir");
  });

  test("a folder's name links to its own directory page, keeping the filter", () => {
    expect(directoryUrlFor("http://127.0.0.1:1/d/abcd1234/?file=a.md&q=foo", "abcd1234", "", "sub/")).toBe(
      "http://127.0.0.1:1/d/abcd1234/sub/?q=foo",
    );
    expect(directoryUrlFor("http://127.0.0.1:1/d/abcd1234/a%20b/", "abcd1234", "a%20b", "c d/deep/")).toBe(
      "http://127.0.0.1:1/d/abcd1234/a%20b/c%20d/deep/",
    );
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

  test("the shared stream script explicitly ignores atomic-save temp names", () => {
    const script = streamScript({ id: "abcd1234", path: "", index: true, writable: true });
    expect(script).toContain(".openx-tmp-");
  });
});
