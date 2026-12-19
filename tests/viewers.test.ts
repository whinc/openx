import { describe, expect, test } from "bun:test";
import { codePage, csvPage, downloadPage, notebookPage, svgPage } from "../src/viewers.ts";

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

  test("a blank line at the end is the last row's newline, not a row", () => {
    const html = table("name,age\nAda,36\n\n");
    expect(html.match(/<tr>/g)?.length).toBe(2);
    expect(html).not.toContain("Showing");
    expect(html).not.toContain("<td></td>");
  });

  test("a file of nothing but blank lines is an empty table", () => {
    for (const source of ["\n", "\n\n", "\r\n\r\n", "\n\n\n"]) {
      expect(table(source)).toContain("This table is empty.");
      expect(table(source)).not.toContain("<table>");
    }
  });

  test("a blank line between rows stays a row; only the tail goes", () => {
    const html = table("a\n1\n\n2\n");
    expect(html.match(/<tr>/g)?.length).toBe(4);
  });

  test("there is no row cap: every row is shown", () => {
    const limit = 2000;
    const rows = Array.from({ length: limit + 3 }, (_, i) => `r${i},v${i}`);
    const html = table(["a,b", ...rows].join("\n") + "\n");
    expect(html).not.toContain("Showing");
    expect(html).toContain("<td>r1</td>");
    expect(html).toContain(`<td>r${limit + 2}</td>`);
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
    // The page's own icon is a data: URI, so it is not a second reference to the file.
    expect(html.match(/\b(?:src|href)="(?!data:)/g)).toHaveLength(1);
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

describe("downloadPage", () => {
  test("shows the icon badge, readable size and an attachment link", () => {
    const html = downloadPage({
      name: "report.docx",
      size: 2 * 1024,
      nonce: "n1",
      id: "abc12345",
      path: "docs/report.docx",
    });
    expect(html).toContain("<title>report.docx</title>");
    expect(html).toContain('<h1 class="path">report.docx</h1>');
    expect(html).toContain('<span class="download-ext">DOCX</span>');
    expect(html).toContain('<p class="download-size">2.0 KB</p>');
    expect(html).toContain('<a class="download-button" href="report.docx?download=1">Download</a>');
  });

  test("a name without an extension gets the FILE badge", () => {
    const html = downloadPage({ name: "blob", size: 3, nonce: "n1" });
    expect(html).toContain('<span class="download-ext">FILE</span>');
    expect(html).toContain("3 B");
  });

  test("escapes the name, and a page without an entry has no stream banner", () => {
    const html = downloadPage({ name: "a<b>.zip", size: 10, nonce: "n1" });
    expect(html).toContain("<title>a&lt;b&gt;.zip</title>");
    expect(html).toContain('<h1 class="path">a&lt;b&gt;.zip</h1>');
    expect(html).toContain("ZIP");
    expect(html).not.toContain("__events");
  });
});

function notebook(cells: unknown[], metadata: unknown = {}): string {
  return JSON.stringify({ nbformat: 4, nbformat_minor: 5, metadata, cells });
}

function nbPage(source: string, name = "analysis.ipynb"): string {
  return notebookPage({ source, name, nonce: "n1", id: "abc12345", path: "analysis.ipynb" });
}

describe("notebookPage", () => {
  test("an empty notebook says so instead of showing a blank page", () => {
    const html = nbPage(notebook([]));
    expect(html).toContain("This notebook has no cells.");
  });

  test("a notebook that is not readable JSON says so in one line", () => {
    for (const source of ["{oops", "[]", '{"cells":"x"}', "", "null"]) {
      expect(nbPage(source)).toContain("This notebook could not be read.");
    }
  });

  test("the file name is escaped in the title and the heading", () => {
    const html = nbPage(notebook([]), "a<b>.ipynb");
    expect(html).toContain("<title>a&lt;b&gt;.ipynb</title>");
    expect(html).toContain('<h1 class="path">a&lt;b&gt;.ipynb</h1>');
  });

  test("the cells keep the author's order and each takes its own form", () => {
    const html = nbPage(
      notebook([
        { cell_type: "markdown", metadata: {}, source: ["# Heading\n", "\n", "- item\n"] },
        { cell_type: "code", metadata: {}, execution_count: 1, source: ["print('hi')\n"], outputs: [] },
        { cell_type: "raw", metadata: {}, source: ["raw <b>text</b>\n"] },
      ]),
    );
    const markdown = html.indexOf("<h1>Heading</h1>");
    const code = html.indexOf('<pre class="source">');
    const raw = html.indexOf("raw &lt;b&gt;text&lt;/b&gt;");
    expect(markdown).toBeGreaterThan(0);
    expect(code).toBeGreaterThan(markdown);
    expect(raw).toBeGreaterThan(code);
    expect(html).toContain("<li>item</li>");
  });

  test("a code cell is highlighted in the notebook's language", () => {
    const html = nbPage(
      notebook([{ cell_type: "code", source: "import os\n", outputs: [] }], {
        language_info: { name: "python" },
      }),
    );
    expect(html).toContain('class="language-python"');
    expect(html).toContain('<span class="token keyword">import</span>');
  });

  test("the kernel names the language when language_info is missing, and python is the default", () => {
    const kernel = nbPage(
      notebook([{ cell_type: "code", source: "x = 1\n" }], {
        kernelspec: { name: "python3", display_name: "Python 3" },
      }),
    );
    expect(kernel).toContain('class="language-python"');
    expect(nbPage(notebook([{ cell_type: "code", source: "x = 1\n" }]))).toContain(
      'class="language-python"',
    );
  });

  test("a fenced block in a markdown cell is highlighted like one in a document", () => {
    const html = nbPage(
      notebook([{ cell_type: "markdown", source: "```ts\nconst a = 1;\n```\n" }]),
    );
    expect(html).toContain('<pre><code class="language-ts">');
    expect(html).toContain('<span class="token keyword">const</span>');
  });

  test("a markdown cell renders raw html through tagfilter and skips an unknown cell type", () => {
    const html = nbPage(
      notebook([
        { cell_type: "markdown", source: "<script>alert(1)</script>\n\n<b>bold</b>\n" },
        { cell_type: "mystery", source: "x" },
      ]),
    );
    expect(html).not.toContain("<script>alert(1)");
    expect(html).toContain("&lt;script>alert(1)&lt;/script>");
    expect(html).toContain("<b>bold</b>");
    expect(html).not.toContain("mystery");
  });
  test("a stream output keeps its text and stderr is marked", () => {
    const html = nbPage(
      notebook([
        {
          cell_type: "code",
          source: "print('hi')\n",
          outputs: [
            { output_type: "stream", name: "stdout", text: ["hi\n"] },
            { output_type: "stream", name: "stderr", text: "warning\n" },
          ],
        },
      ]),
    );
    expect(html).toContain('<pre class="output stream stdout">hi</pre>');
    expect(html).toContain('<pre class="output stream stderr">warning</pre>');
  });

  test("a result with text/plain is a pre and text/html becomes markup", () => {
    const html = nbPage(
      notebook([
        {
          cell_type: "code",
          source: "1 + 1\n",
          outputs: [
            { output_type: "execute_result", data: { "text/plain": ["2"] } },
            {
              output_type: "display_data",
              data: { "text/html": ["<table><tr><td>7</td></tr></table>"], "text/plain": ["7"] },
            },
          ],
        },
      ]),
    );
    expect(html).toContain('<pre class="output">2</pre>');
    expect(html).toContain("<td>7</td>");
    expect(html).not.toContain("&lt;table&gt;");
    expect(html).not.toContain('<pre class="output">7</pre>');
  });

  test("a png or jpeg payload is inlined as a data url", () => {
    const html = nbPage(
      notebook([
        {
          cell_type: "code",
          source: "fig\n",
          outputs: [
            {
              output_type: "display_data",
              data: { "image/png": "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "text/plain": ["<Figure>"] },
            },
            { output_type: "display_data", data: { "image/jpeg": "/9j/4AAQSkZJRg==" } },
          ],
        },
      ]),
    );
    expect(html).toContain('src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="');
    expect(html).toContain('src="data:image/jpeg;base64,/9j/4AAQSkZJRg=="');
    expect(html).not.toContain("<Figure>");
  });

  test("a payload that is not clean base64 is not inlined", () => {
    const html = nbPage(
      notebook([
        {
          cell_type: "code",
          source: "x\n",
          outputs: [
            {
              output_type: "display_data",
              data: { "image/png": "not base64!!", "text/plain": "fallback" },
            },
          ],
        },
      ]),
    );
    expect(html).not.toContain("data:image/png");
    expect(html).toContain("fallback");
  });

  test("an error output shows its traceback without ansi escapes", () => {
    const html = nbPage(
      notebook([
        {
          cell_type: "code",
          source: "boom()\n",
          outputs: [
            {
              output_type: "error",
              ename: "ValueError",
              evalue: "boom",
              traceback: ["Traceback (most recent call last):", "\u001b[0;31mValueError\u001b[0m: boom"],
            },
            { output_type: "error", ename: "KeyError", evalue: "k" },
          ],
        },
      ]),
    );
    expect(html).toContain('class="output error"');
    expect(html).toContain("ValueError: boom");
    expect(html).not.toContain("\u001b");
    expect(html).toContain("KeyError: k");
  });
  test("an html output is sanitized: no script and no event handler survives", () => {
    const html = nbPage(
      notebook([
        {
          cell_type: "code",
          source: "x\n",
          outputs: [
            {
              output_type: "display_data",
              data: {
                "text/html": [
                  '<div onclick="steal()">a</div>',
                  '<script>alert(1)</script>',
                  '<img src="data:image/png;base64,AAAA" onerror=alert(2)>',
                ],
              },
            },
          ],
        },
      ]),
    );
    expect(html).not.toContain("<script>alert(1)");
    expect(html).not.toContain("alert(1)");
    expect(html).not.toContain("onclick");
    expect(html).not.toContain("onerror");
    expect(html).toContain("<div>a</div>");
    expect(html).toContain('src="data:image/png;base64,AAAA"');
  });

  test("an html output cannot hide the banner or navigate the page away", () => {
    const html = nbPage(
      notebook([
        {
          cell_type: "code",
          source: "x\n",
          outputs: [
            {
              output_type: "display_data",
              data: {
                "text/html": [
                  "<style>#openx-banner{display:none}</style>",
                  '<meta http-equiv="refresh" content="0;url=https://x">',
                  "<p>ok</p>",
                ],
              },
            },
          ],
        },
      ]),
    );
    expect(html).not.toContain("#openx-banner{display:none}");
    expect(html).not.toContain("http-equiv");
    expect(html).toContain("<p>ok</p>");
  });

  test("an output with only formats no page can show is dropped, not linked", () => {
    const html = nbPage(
      notebook([
        {
          cell_type: "code",
          source: "plot\n",
          outputs: [
            {
              output_type: "display_data",
              data: { "application/vnd.plotly.v1+json": { data: [] }, "text/latex": "$$x$$" },
            },
          ],
        },
      ]),
    );
    expect(html).not.toContain("plotly");
    expect(html).not.toContain("$$x$$");
    expect(html).not.toContain('class="download-button"');
    expect(html).not.toContain('class="output');
  });
  test("a long output folds behind a details element and a short one does not", () => {
    const many = Array.from({ length: 30 }, (_, index) => "line " + index).join("\n");
    const long = nbPage(
      notebook([
        { cell_type: "code", source: "run()\n", outputs: [{ output_type: "stream", name: "stdout", text: many }] },
      ]),
    );
    expect(long).toContain('<details class="fold">');
    expect(long).toContain("Output (30 lines)");
    expect(long).toContain("line 29");

    const short = nbPage(
      notebook([
        { cell_type: "code", source: "run()\n", outputs: [{ output_type: "stream", name: "stdout", text: "one\ntwo\n" }] },
      ]),
    );
    expect(short).not.toContain("<details");

    const wide = nbPage(
      notebook([
        { cell_type: "code", source: "run()\n", outputs: [{ output_type: "stream", name: "stdout", text: "x".repeat(5000) }] },
      ]),
    );
    expect(wide).toContain('<details class="fold">');
  });
});
