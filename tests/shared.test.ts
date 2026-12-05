import { describe, expect, test } from "bun:test";
import {
  canonicalPath,
  encodeSegment,
  entryUrl,
  id,
  parseEnvelopes,
  requestLine,
} from "../src/shared.ts";

describe("encodeSegment", () => {
  test("percent-encodes everything outside the unreserved set", () => {
    expect(encodeSegment("report #3 (final).md")).toBe("report%20%233%20%28final%29.md");
    expect(encodeSegment("日本語")).toBe("%E6%97%A5%E6%9C%AC%E8%AA%9E");
    expect(encodeSegment("a+b&c=d")).toBe("a%2Bb%26c%3Dd");
  });

  test("leaves unreserved bytes alone", () => {
    expect(encodeSegment("notes-2026_01.txt")).toBe("notes-2026_01.txt");
  });
});

describe("canonicalPath", () => {
  test("a file entry serves under /f/<id>/<name relative to its parent", () => {
    expect(canonicalPath("/f/3x7kq9ab", "/Users/me/docs", "/Users/me/docs/a b.md")).toBe(
      "/f/3x7kq9ab/a%20b.md",
    );
  });

  test("a directory entry serves under /d/<id>/", () => {
    expect(canonicalPath("/d/3x7kq9ab", "/Users/me/docs", "/Users/me/docs")).toBe("/d/3x7kq9ab/");
  });

  test("a file deeper in a directory entry keeps its segments", () => {
    expect(canonicalPath("/d/3x7kq9ab", "/Users/me/docs", "/Users/me/docs/sub/x.md")).toBe(
      "/d/3x7kq9ab/sub/x.md",
    );
  });
});

describe("entryUrl", () => {
  test("composes origin, canonical path and token", () => {
    expect(
      entryUrl("http://127.0.0.1:8087", { id: "3x7kq9ab", path: "/a/b.md", root: "/a" }, "deadbeef"),
    ).toBe("http://127.0.0.1:8087/f/3x7kq9ab/b.md?token=deadbeef");
  });
});

describe("id", () => {
  test("is eight base-36 characters", () => {
    for (let i = 0; i < 50; i++) expect(id()).toMatch(/^[0-9a-z]{8}$/);
  });
});

describe("parseEnvelopes", () => {
  test("splits newline-delimited JSON and keeps a partial tail", () => {
    const frame = '{"v":1,"id":"a","op":"ping","ok":true}\n{"v":1,"id":"b","op":"ping","ok":true}\n{"v":1';
    const { messages, rest } = parseEnvelopes(frame);
    expect(messages.map((m) => m.id)).toEqual(["a", "b"]);
    expect(rest).toBe('{"v":1');
  });
});

describe("requestLine", () => {
  test("records the path without the query string", () => {
    expect(requestLine("GET", "/f/3x7kq9ab/a.md?token=secret")).toBe("GET /f/3x7kq9ab/a.md");
  });
});
