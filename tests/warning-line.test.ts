import { describe, expect, test } from "bun:test";
import { noteLine, warningLine } from "../src/cli.ts";

describe("the warning line", () => {
  test("paints orange when the terminal wants colour", () => {
    expect(warningLine("reused: /a", true)).toBe("\x1b[38;5;208mreused: /a\x1b[0m");
  });

  test("stays plain for a redirected stderr, a dumb terminal or NO_COLOR", () => {
    expect(warningLine("reused: /a", false)).toBe("reused: /a");
  });
});

describe("the note line", () => {
  test("dims a notice instead of warning about it", () => {
    expect(noteLine("reused: /a", true)).toBe("\x1b[38;5;244mreused: /a\x1b[0m");
  });

  test("stays plain when no colour is wanted", () => {
    expect(noteLine("reused: /a", false)).toBe("reused: /a");
  });
});
