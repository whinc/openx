import { describe, expect, test } from "bun:test";
import { codePage, notebookPage } from "../src/viewers.ts";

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

  test("a markdown cell's raw html is escaped and an unknown cell type is skipped", () => {
    const html = nbPage(
      notebook([
        { cell_type: "markdown", source: "<script>alert(1)</script>\n" },
        { cell_type: "mystery", source: "x" },
      ]),
    );
    expect(html).not.toContain("<script>alert(1)");
    expect(html).toContain("&lt;script&gt;");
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
    expect(html).not.toContain("download");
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
