import { describe, expect, test } from "bun:test";
import { CSV_ROW_LIMIT, codePage, csvPage, svgPage } from "../src/viewers.ts";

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

describe("csvPage", () => {
  const table = (source: string, name = "data.csv", delimiter = ","): string =>
    csvPage({ source, name, nonce: "n1", delimiter, id: "abc12345", path: "data.csv" });

  test("the first row is the header and the rest are body rows", () => {
    const html = table("name,age\nAda,36\nBo,41\n");
    expect(html).toContain("<thead><tr><th>name</th><th>age</th></tr></thead>");
    expect(html).toContain("<tbody><tr><td>Ada</td><td>36</td></tr><tr><td>Bo</td><td>41</td></tr></tbody>");
  });

  test("a quoted comma stays inside its cell", () => {
    expect(table('city,note\nParis,"tight, small"\n')).toContain("<td>tight, small</td>");
  });

  test("a doubled quote renders as one quote", () => {
    expect(table('a,b\n1,"say ""hi"""\n')).toContain("<td>say &quot;hi&quot;</td>");
  });

  test("a newline inside quotes keeps the row whole", () => {
    const html = table('a,b\n"one\ntwo",next\n');
    expect(html).toContain("<td>one\ntwo</td>");
    expect(html).toContain("<td>next</td>");
    expect(html.match(/<tr>/g)?.length).toBe(2);
  });

  test("CRLF is the line ending, not part of a cell", () => {
    const html = table("a,b\r\n1,2\r\n");
    expect(html).not.toContain("\r");
    expect(html).toContain("<td>2</td>");
    expect(html.match(/<tr>/g)?.length).toBe(2);
  });

  test("a last line without a newline is still a row", () => {
    expect(table("a,b\n1,2")).toContain("<td>1</td><td>2</td>");
  });

  test("a short row is padded so the columns stay aligned", () => {
    expect(table("a,b,c\n1,2\n")).toContain("<tr><td>1</td><td>2</td><td></td></tr>");
  });

  test("a tab file splits on its delimiter", () => {
    expect(table("a\tb\n1\t2\n", "data.tsv", "\t")).toContain("<td>1</td><td>2</td>");
  });

  test("a cell's own markup never becomes markup", () => {
    const html = table("a,b\n<script>alert(1)</script>,2\n");
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  test("a file with no bytes says it is empty", () => {
    const html = table("");
    expect(html).toContain("This table is empty.");
    expect(html).not.toContain("<table>");
  });

  test("past the row cap the page shows the first rows and counts the rest", () => {
    const rows = Array.from({ length: CSV_ROW_LIMIT + 3 }, (_, i) => `r${i},v${i}`);
    const html = table(["a,b", ...rows].join("\n") + "\n");
    expect(html).toContain(`Showing ${CSV_ROW_LIMIT} of ${CSV_ROW_LIMIT + 3} rows; 3 are not shown.`);
    expect(html).toContain("<td>r1</td>");
    expect(html).not.toContain(`<td>r${CSV_ROW_LIMIT + 2}</td>`);
  });

  test("an entry gets the change banner and the stream", () => {
    const html = table("a\n1\n");
    expect(html).toContain('"/__events/"');
    expect(html).toContain('var ID = "abc12345",');
    expect(html).toContain("File changed");
  });

  test("the file name is escaped in the title and the heading", () => {
    const html = table("a\n1\n", "a<b>.csv");
    expect(html).toContain("<title>a&lt;b&gt;.csv</title>");
    expect(html).toContain('<h1 class="path">a&lt;b&gt;.csv</h1>');
  });
});

describe("svgPage", () => {
  function svg(name = "icon.svg", extra: { id?: string; path?: string } = {}): string {
    return svgPage({ name, nonce: "n1", id: "abc12345", path: "art/icon.svg", ...extra });
  }

  test("the file is referenced once, as an image", () => {
    const html = svg("icon.svg", { path: "art/icon.svg" });
    expect(html).toContain('<img src="icon.svg"');
    // The wrapper carries no second URL to the file: no link, no script, no object.
    expect(html.match(/<img\b/g)).toHaveLength(1);
    expect(html.match(/\b(?:src|href)=/g)).toHaveLength(1);
  });

  test("a percent-encoded path only contributes its last segment", () => {
    expect(svg("图标 一.svg", { path: "art/%E5%9B%BE%E6%A0%87%20%E4%B8%80.svg" })).toContain(
      '<img src="%E5%9B%BE%E6%A0%87%20%E4%B8%80.svg"',
    );
  });

  test("the name is escaped in the title, the heading, the alt text and the reference", () => {
    const html = svgPage({ name: "a<b>.svg", nonce: "n1" });
    expect(html).toContain("<title>a&lt;b&gt;.svg</title>");
    expect(html).toContain('<h1 class="path">a&lt;b&gt;.svg</h1>');
    expect(html).toContain('alt="a&lt;b&gt;.svg"');
    expect(html).toContain('<img src="a%3Cb%3E.svg"');
    expect(html).not.toContain("<b>");
  });

  test("the page says it is an svg shown as an image", () => {
    expect(svg()).toContain("SVG");
  });

  test("an entry gets the change banner, and a page without one does not", () => {
    expect(svg()).toContain('"/__events/"');
    expect(svg()).toContain(", INDEX = false;");
    expect(svg("icon.svg", { id: undefined })).not.toContain("__events");
  });

  test("no client bundle and no svg source are shipped", () => {
    const html = svg();
    expect(html).not.toContain("/__assets/");
    expect(html).not.toContain("<svg");
  });
});

