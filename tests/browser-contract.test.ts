import { describe, expect, test } from "bun:test";
import {
  encodeLegacyPath,
  encodePath,
  encodeSegment,
  entryDirHref,
  entryFileHref,
  entryRootHref,
  panePathParts,
  querySuffix,
  withToken,
} from "../src/browser-contract.ts";

describe("encoding", () => {
  test("strict segments escape the five RFC 3986 extras", () => {
    expect(encodeSegment("a(b)!'*c.md")).toBe("a%28b%29%21%27%2Ac.md");
    expect(encodeSegment("report #3 (final).md")).toBe("report%20%233%20%28final%29.md");
    expect(encodeSegment("日本語")).toBe("%E6%97%A5%E6%9C%AC%E8%AA%9E");
    expect(encodePath("sub/(x)!'*")).toBe("sub/%28x%29%21%27%2A");
  });

  test("legacy stays RFC 2396 for .trashinfo", () => {
    expect(encodeLegacyPath("sub/(x)!'* y")).toBe("sub/(x)!'*%20y");
  });
});

describe("entry URLs", () => {
  test("directories always end in a slash and files never do", () => {
    expect(entryRootHref("id1")).toBe("/id1/");
    expect(entryDirHref("id1", "sub/a")).toBe("/id1/sub/a/");
    expect(entryDirHref("id1", "sub/a/")).toBe("/id1/sub/a/");
    expect(entryFileHref("id1", "sub/a b.md")).toBe("/id1/sub/a%20b.md");
  });

  test("the q filter is carried when non-empty", () => {
    expect(querySuffix(null)).toBe("");
    expect(querySuffix("")).toBe("");
    expect(querySuffix("a b")).toBe("?q=a%20b");
    expect(entryRootHref("id1", "a")).toBe("/id1/?q=a");
    expect(entryDirHref("id1", "sub", "a")).toBe("/id1/sub/?q=a");
    expect(entryFileHref("id1", "x.md", "a")).toBe("/id1/x.md?q=a");
  });

  test("withToken appends the token as its own query parameter", () => {
    expect(withToken("http://127.0.0.1:8087", "/id1/", "tok")).toBe(
      "http://127.0.0.1:8087/id1/?token=tok",
    );
    expect(withToken("http://127.0.0.1:8087", "/id1/?q=a", "tok")).toBe(
      "http://127.0.0.1:8087/id1/?q=a&token=tok",
    );
  });
});

describe("panePathParts", () => {
  test("splits a relative path into linked directories and the trailing name", () => {
    expect(panePathParts("/")).toEqual({ dirs: [], name: "/" });
    expect(panePathParts("note.md")).toEqual({ dirs: [], name: "note.md" });
    expect(panePathParts("docs/")).toEqual({ dirs: [], name: "docs/" });
    expect(panePathParts("a/b/note.md")).toEqual({
      dirs: [
        { name: "a", rel: "a" },
        { name: "b", rel: "a/b" },
      ],
      name: "note.md",
    });
    expect(panePathParts("a/b/")).toEqual({ dirs: [{ name: "a", rel: "a" }], name: "b/" });
    expect(panePathParts("projects/古诗/dashboard.html")).toEqual({
      dirs: [
        { name: "projects", rel: "projects" },
        { name: "古诗", rel: "projects/古诗" },
      ],
      name: "dashboard.html",
    });
  });
});
