import { describe, expect, test } from "bun:test";
import { installedMatchesTag, installChannel, isNewer, tagFromLocation } from "../src/upgrade.ts";

describe("installChannel", () => {
  test("a compiled binary updates the file it was launched from", () => {
    expect(installChannel("/$bunfs/root", "/opt/openx/openx")).toEqual({
      kind: "binary",
      dir: "/opt/openx",
    });
  });

  test("a bun global git install is recognised", () => {
    expect(
      installChannel(
        "/Users/x/.bun/install/global/node_modules/@whinc/openx/src",
        "/Users/x/.bun/bin/bun",
      ),
    ).toEqual({ kind: "bun-global" });
  });

  test("a Homebrew cellar binary is left to brew", () => {
    expect(installChannel("/$bunfs/root", "/opt/homebrew/Cellar/openx/0.12.1/bin/openx")).toEqual({
      kind: "homebrew",
    });
    expect(
      installChannel("/$bunfs/root", "/home/linuxbrew/.linuxbrew/Cellar/openx/0.12.1/bin/openx"),
    ).toEqual({ kind: "homebrew" });
  });

  test("anything else is refused instead of guessing", () => {
    const channel = installChannel("/Users/x/src/openx/src", "/Users/x/.bun/bin/bun");
    expect(channel.kind).toBe("unsupported");
  });
});

describe("tagFromLocation", () => {
  test("reads the tag from a release redirect", () => {
    expect(tagFromLocation("https://github.com/whinc/openx/releases/tag/v0.4.0")).toBe("v0.4.0");
    expect(tagFromLocation("https://github.com/whinc/openx/releases/tag/v0.4.0/")).toBe("v0.4.0");
  });

  test("a missing, foreign or non-release location is null", () => {
    expect(tagFromLocation(null)).toBeNull();
    expect(tagFromLocation("https://github.com/whinc/openx/releases")).toBeNull();
    expect(tagFromLocation("https://github.com/whinc/openx/releases/tag/nightly")).toBeNull();
  });
});

describe("installedMatchesTag", () => {
  test("accepts only the exact version the tag names", () => {
    expect(installedMatchesTag("0.14.0", "v0.14.0")).toBe(true);
    expect(installedMatchesTag("0.14.0", "0.14.0")).toBe(true);
    expect(installedMatchesTag("0.13.0", "v0.14.0")).toBe(false);
    expect(installedMatchesTag(undefined, "v0.14.0")).toBe(false);
  });
});

describe("isNewer", () => {
  test("compares plain versions with or without the v", () => {
    expect(isNewer("v0.4.0", "0.3.1")).toBe(true);
    expect(isNewer("0.3.1", "v0.3.1")).toBe(false);
    expect(isNewer("0.3.0", "0.3.1")).toBe(false);
    expect(isNewer("0.10.0", "0.9.9")).toBe(true);
  });

  test("anything unparseable is not newer", () => {
    expect(isNewer("latest", "0.3.1")).toBe(false);
    expect(isNewer("v0.4", "0.3.1")).toBe(false);
  });
});
