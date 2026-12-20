import { afterEach, describe, expect, test } from "bun:test";
import {
  defaultTreeView,
  parseTreeView,
  readGitignore,
  serializeTreeView,
  TREE_GITIGNORE_KEY,
  treeViewFromCookie,
  writeGitignore,
} from "../src/tree-prefs.ts";

const original = globalThis.localStorage;

afterEach(() => {
  Object.defineProperty(globalThis, "localStorage", { value: original, configurable: true, writable: true });
});

function stubStorage(store: Map<string, string>): void {
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
    },
    configurable: true,
    writable: true,
  });
}

describe("the tree gitignore preference", () => {
  test("localStorage wins over the config default and settings writes persist it", () => {
    const store = new Map<string, string>();
    stubStorage(store);
    expect(readGitignore(false)).toBe(false);
    expect(readGitignore(true)).toBe(true);
    writeGitignore(false);
    expect(store.get(TREE_GITIGNORE_KEY)).toBe("false");
    expect(readGitignore(true)).toBe(false);
    writeGitignore(true);
    expect(readGitignore(false)).toBe(true);
  });

  test("an unrecognised stored value falls back to the config default", () => {
    const store = new Map<string, string>([[TREE_GITIGNORE_KEY, "bogus"]]);
    stubStorage(store);
    expect(readGitignore(true)).toBe(true);
    expect(readGitignore(false)).toBe(false);
  });
});

describe("the tree drawer preference cookie", () => {
  test("serializes open and pinned as two digits and reads them back", () => {
    expect(serializeTreeView({ open: true, pinned: true })).toBe("11");
    expect(serializeTreeView({ open: true, pinned: false })).toBe("10");
    expect(parseTreeView("01")).toEqual({ open: false, pinned: true });
    expect(parseTreeView("00")).toEqual({ open: false, pinned: false });
  });

  test("an unreadable value is ignored and the default follows the entry kind", () => {
    expect(parseTreeView("bogus")).toBeNull();
    expect(parseTreeView(null)).toBeNull();
    expect(defaultTreeView("dir")).toEqual({ open: true, pinned: true });
    expect(defaultTreeView("file")).toEqual({ open: false, pinned: false });
  });

  test("the cookie is found among other cookies in the request header", () => {
    expect(treeViewFromCookie("a=1; openx-tree-view=10; b=2")).toEqual({ open: true, pinned: false });
    expect(treeViewFromCookie("openx-tree-view=01")).toEqual({ open: false, pinned: true });
    expect(treeViewFromCookie("other=11")).toBeNull();
    expect(treeViewFromCookie(null)).toBeNull();
  });
});
