import { describe, expect, test } from "bun:test";
import {
  isReadOnlyEntry,
  markerAfterDisableWrite,
  markerForNewEntry,
  persistedMarker,
  writeAccess,
} from "../src/entry-access.ts";

describe("writeAccess", () => {
  test("daemon write mode off denies every entry before kind or marker", () => {
    expect(writeAccess({ kind: "dir", readOnly: false }, false)).toEqual({
      writable: false,
      denial: "write-mode-off",
    });
    expect(writeAccess({ kind: "file", readOnly: true }, false)).toEqual({
      writable: false,
      denial: "write-mode-off",
    });
  });

  test("file entries are denied before the marker", () => {
    expect(writeAccess({ kind: "file", readOnly: false }, true)).toEqual({
      writable: false,
      denial: "file-entry",
    });
    expect(writeAccess({ kind: "file", readOnly: true }, true)).toEqual({
      writable: false,
      denial: "file-entry",
    });
  });

  test("a marked directory is denied; an unmarked one is writable", () => {
    expect(writeAccess({ kind: "dir", readOnly: true }, true)).toEqual({
      writable: false,
      denial: "read-only-marker",
    });
    expect(writeAccess({ kind: "dir", readOnly: false }, true)).toEqual({ writable: true });
  });
});

describe("entry markers", () => {
  test("status folds kinds and markers, file entries always read-only", () => {
    expect(isReadOnlyEntry({ kind: "file", readOnly: false })).toBe(true);
    expect(isReadOnlyEntry({ kind: "file", readOnly: true })).toBe(true);
    expect(isReadOnlyEntry({ kind: "dir", readOnly: true })).toBe(true);
    expect(isReadOnlyEntry({ kind: "dir", readOnly: false })).toBe(false);
  });

  test("only directory entries persist a marker", () => {
    expect(persistedMarker({ kind: "dir", readOnly: true })).toBe(true);
    expect(persistedMarker({ kind: "dir", readOnly: false })).toBe(false);
    expect(persistedMarker({ kind: "file", readOnly: true })).toBe(false);
    expect(persistedMarker({ kind: "file", readOnly: false })).toBe(false);
  });

  test("--disable-write tightens directories only", () => {
    expect(markerAfterDisableWrite({ kind: "dir", readOnly: false })).toBe(true);
    expect(markerAfterDisableWrite({ kind: "file", readOnly: false })).toBe(false);
    expect(markerForNewEntry("dir", true)).toBe(true);
    expect(markerForNewEntry("dir", false)).toBe(false);
    expect(markerForNewEntry("file", true)).toBe(false);
  });
});
