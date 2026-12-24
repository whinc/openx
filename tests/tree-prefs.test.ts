import { afterEach, describe, expect, test } from "bun:test";
import {
  defaultTreeView,
  filterQuery,
  filterReadScript,
  filtersFromQuery,
  parseTreeView,
  readFilters,
  readGitignore,
  readHidden,
  serializeTreeView,
  setFilter,
  TREE_GITIGNORE_KEY,
  TREE_HIDDEN_KEY,
  treeFiltersFromCookie,
  treeViewFromCookie,
  writeGitignore,
  writeHidden,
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

  test("the hidden-files preference is stored independently", () => {
    const store = new Map<string, string>();
    stubStorage(store);
    expect(readHidden(false)).toBe(false);
    expect(readHidden(true)).toBe(true);
    writeHidden(true);
    expect(store.get(TREE_HIDDEN_KEY)).toBe("true");
    expect(readHidden(false)).toBe(true);
    writeHidden(false);
    expect(store.get(TREE_HIDDEN_KEY)).toBe("false");
    expect(readGitignore(true)).toBe(true);
  });

  test("the server reads both filter choices from cookies over the config defaults", () => {
    const fallback = { gitignore: false, hideHidden: false };
    expect(treeFiltersFromCookie(null, fallback)).toEqual(fallback);
    expect(
      treeFiltersFromCookie("openx-tree-gitignore=1; openx-tree-hide-hidden=1", fallback),
    ).toEqual({ gitignore: true, hideHidden: true });
    expect(
      treeFiltersFromCookie("openx-tree-gitignore=0; openx-tree-hide-hidden=bogus", {
        gitignore: true,
        hideHidden: true,
      }),
    ).toEqual({ gitignore: false, hideHidden: true });
  });
});

describe("the unified filter preferences", () => {
  test("readFilters falls back per key and setFilter persists the same encoding", () => {
    const store = new Map<string, string>([[TREE_GITIGNORE_KEY, "true"]]);
    stubStorage(store);
    expect(readFilters({ gitignore: false, hideHidden: true })).toEqual({
      gitignore: true,
      hideHidden: true,
    });
    setFilter("hideHidden", false);
    expect(store.get(TREE_HIDDEN_KEY)).toBe("false");
    expect(readFilters({ gitignore: false, hideHidden: true }).hideHidden).toBe(false);
  });

  test("the /__tree query codec round-trips both filters", () => {
    const params = new URLSearchParams("gitignore=1&hidden=0");
    expect(filtersFromQuery(params, { gitignore: false, hideHidden: true })).toEqual({
      gitignore: true,
      hideHidden: false,
    });
    expect(
      filtersFromQuery(new URLSearchParams("gitignore=bogus"), {
        gitignore: false,
        hideHidden: true,
      }),
    ).toEqual({ gitignore: false, hideHidden: true });
    expect(filterQuery({ gitignore: true, hideHidden: false })).toBe("gitignore=1&hidden=0");
  });

  test("the inline reader script carries the same storage key and true/false encoding", () => {
    const script = filterReadScript();
    expect(script).toContain(JSON.stringify(TREE_GITIGNORE_KEY));
    expect(script).toContain('raw === "true"');
    expect(script).not.toContain("const ");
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
