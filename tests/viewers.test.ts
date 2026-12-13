import { describe, expect, test } from "bun:test";
import { codePage } from "../src/viewers.ts";

function page(source: string, name = "app.ts", extra: { id?: string; path?: string } = {}): string {
  return codePage({ source, name, nonce: "n1", id: "abc12345", path: "src/app.ts", ...extra });
}

describe("codePage", () => {
  test("every line carries its number and the code is highlighted", () => {
    const html = page("const a = 1;\nconst b = 2;\nconst c = 3;\n");
    expect(html).toContain('<pre class="gutter" aria-hidden="true">1\n2\n3</pre>');
    expect(html).toContain('<span class="token keyword">const</span>');
    expect(html).toContain('class="language-typescript"');
  });

  test("a trailing newline does not add a number for a line that is not there", () => {
    expect(page("one\ntwo\n")).toContain('<pre class="gutter" aria-hidden="true">1\n2</pre>');
  });

  test("CRLF is normalised, so the split counts lines the same way", () => {
    const html = page("one\r\ntwo\r\n");
    expect(html).toContain('<pre class="gutter" aria-hidden="true">1\n2</pre>');
    expect(html).not.toContain("\r");
  });

  test("an unclaimed extension is escaped text with line numbers and no grammar", () => {
    const html = page("hello <b>world</b>\n", "notes.zzz");
    expect(html).toContain("&lt;b&gt;world&lt;/b&gt;");
    expect(html).not.toContain("language-");
    expect(html).toContain('<pre class="gutter" aria-hidden="true">1</pre>');
  });

  test("a file's own markup never becomes markup", () => {
    // A grammar may split the escaping across token spans, so the invariant is
    // that no tag from the file survives as a tag.
    const html = page("<script>alert(1)</script>\n", "run.py");
    expect(html).not.toContain("<script>alert(1)");
    expect(html).toContain("&lt;");
  });

  test("the file name is escaped in the title and the heading", () => {
    const html = page("x\n", "a<b>.ts");
    expect(html).toContain("<title>a&lt;b&gt;.ts</title>");
    expect(html).toContain('<h1 class="path">a&lt;b&gt;.ts</h1>');
  });

  test("an empty file says so instead of showing a blank page", () => {
    const html = page("");
    expect(html).toContain("This file is empty.");
    expect(html).not.toContain('class="gutter"');
  });

  test("an entry gets the change banner and the stream, and no client bundle", () => {
    const html = page("x\n");
    expect(html).toContain('"/__events/"');
    expect(html).toContain('var ID = "abc12345",');
    expect(html).toContain(", INDEX = false;");
    expect(html).toContain("File changed");
    expect(html).not.toContain("/__assets/");
  });

  test("a page built without an entry carries no stream", () => {
    expect(page("x\n", "app.ts", { id: undefined })).not.toContain("__events");
  });
});
