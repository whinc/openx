import { describe, expect, test } from "bun:test";
import { warningLine } from "../src/cli.ts";

describe("the warning line", () => {
  test("paints orange when the terminal wants colour", () => {
    expect(warningLine("reused: /a", true)).toBe("\x1b[38;5;208mreused: /a\x1b[0m");
  });

  test("stays plain for a redirected stderr, a dumb terminal or NO_COLOR", () => {
    expect(warningLine("reused: /a", false)).toBe("reused: /a");
  });
});
