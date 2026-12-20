import { afterEach, describe, expect, test } from "bun:test";
import { readGitignore, TREE_GITIGNORE_KEY, writeGitignore } from "../src/tree-prefs.ts";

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
