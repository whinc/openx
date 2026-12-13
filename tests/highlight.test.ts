import { describe, expect, test } from "bun:test";
import { highlight } from "../src/highlight.ts";

describe("highlight", () => {
  test("a known grammar produces token spans", () => {
    const html = highlight("const x: number = 1;", "typescript");
    expect(html).toContain('<span class="token keyword">const</span>');
    expect(html).toContain("token builtin");
  });

  test("the diff grammar marks the added line", () => {
    expect(highlight("+added\n-removed", "diff")).toContain("token inserted-sign");
  });

  test("an unknown language is escaped text", () => {
    expect(highlight("<script>alert(1)</script>", "no-such-language")).toBe(
      "&lt;script&gt;alert(1)&lt;/script&gt;",
    );
  });

  test("no language is escaped text", () => {
    expect(highlight("a & b < c", null)).toBe("a &amp; b &lt; c");
  });

  test("the source's own tags are escaped before they become markup", () => {
    expect(highlight("const s = '<b>';", "typescript")).not.toContain("<b>");
  });

  test("an empty source stays empty", () => {
    expect(highlight("", "typescript")).toBe("");
  });
});
