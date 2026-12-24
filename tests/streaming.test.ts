import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { markdownChunks, markdownTitle, renderMarkdown } from "../src/markdown.ts";
import { collect, textLines } from "../src/stream.ts";
import { codeViewStream, csvViewStream, notebookViewStream } from "../src/viewers.ts";

let root = "";
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "openx-stream-"));
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

function put(name: string, body: string): string {
  const file = join(root, name);
  writeFileSync(file, body);
  return file;
}

describe("codeViewStream", () => {
  test("numbers every line and highlights known grammars", async () => {
    const file = put("a.ts", "const a = 1;\nconst b = 2;\n");
    const html = await collect(codeViewStream(file, "a.ts"));
    expect(html).toContain('class="code"');
    expect(html).toContain('class="language-typescript"');
    expect(html).toContain('<span class="token keyword">const</span>');
    expect(html).toContain('<pre class="gutter" aria-hidden="true">1\n2</pre>');
  });

  test("normalises CRLF and drops the trailing newline from the count", async () => {
    const file = put("crlf.ts", "one\r\ntwo\r\n");
    const html = await collect(codeViewStream(file, "crlf.ts"));
    expect(html).toContain("1\n2");
    expect(html).not.toContain("\r");
  });

  test("an empty file says so", async () => {
    const file = put("empty.ts", "");
    expect(await collect(codeViewStream(file, "empty.ts"))).toContain("This file is empty.");
  });

  test("a very long line is split into bounded highlight chunks", async () => {
    const long = "const value = " + "1 + ".repeat(16 * 1024) + "1;";
    const file = put("long.ts", long + "\n");
    let chunks = 0;
    let html = "";
    for await (const chunk of codeViewStream(file, "long.ts")) {
      chunks++;
      html += chunk;
    }
    expect(chunks).toBeGreaterThan(10);
    expect(html).toContain('<span class="token keyword">const</span>');
    expect(html).toContain('<pre class="gutter" aria-hidden="true">1</pre>');
    expect(html.length).toBeGreaterThan(long.length);
  });

  test("a chunk boundary never splits a surrogate pair", async () => {
    const line = "a".repeat(2047) + "😀" + "b".repeat(10);
    const file = put("emoji.txt", line + "\n");
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    let decoded = "";
    for await (const chunk of codeViewStream(file, "emoji.txt")) {
      decoded += decoder.decode(encoder.encode(chunk));
    }
    expect(decoded).toContain("😀");
    expect(decoded).not.toContain("\uFFFD");
  });
});

describe("textLines", () => {
  test("a limited line is split into bounded pieces", async () => {
    const chunks = (async function* () {
      yield "a".repeat(25);
    })();
    const lines: string[] = [];
    for await (const line of textLines(chunks, 10)) lines.push(line);
    expect(lines).toEqual(["aaaaaaaaaa", "aaaaaaaaaa", "aaaaa"]);
  });
});

describe("csvViewStream", () => {
  test("parses quotes, CRLF, blank rows and pads short rows", async () => {
    const file = put("data.csv", 'a,b,c\r\n1,"x,y"\r\n\r\n2,3\r\n');
    const html = await collect(csvViewStream(file, ","));
    expect(html).toContain("<thead><tr><th>a</th><th>b</th><th>c</th></tr></thead>");
    expect(html).toContain("<td>x,y</td>");
    expect(html).toContain("<tr><td>2</td><td>3</td><td></td></tr>");
    expect(html.match(/<tr>/g)?.length).toBe(4);
  });

  test("a quoted newline stays in its cell", async () => {
    const file = put("nl.csv", 'a,b\n"one\ntwo",next\n');
    const html = await collect(csvViewStream(file, ","));
    expect(html).toContain("<td>one\ntwo</td>");
    expect(html.match(/<tr>/g)?.length).toBe(2);
  });

  test("a file of blank lines is an empty table", async () => {
    const file = put("blank.csv", "\n\n");
    expect(await collect(csvViewStream(file, ","))).toContain("This table is empty.");
  });

  test("shows more than 2000 rows with no cap", async () => {
    const rows = Array.from({ length: 2005 }, (_, i) => `r${i},v${i}`);
    const file = put("many.csv", ["a,b", ...rows].join("\n") + "\n");
    const html = await collect(csvViewStream(file, ","));
    expect(html).not.toContain("Showing");
    expect(html).toContain("<td>r2004</td>");
  });
});

describe("notebookViewStream", () => {
  test("renders cells and finds metadata even when it comes after the cells", async () => {
    const source = JSON.stringify({
      cells: [
        { cell_type: "code", source: "import os\n", outputs: [] },
        { cell_type: "markdown", source: "# Hi\n" },
      ],
      metadata: { language_info: { name: "python" } },
      nbformat: 4,
    });
    const html = await collect(notebookViewStream(put("nb.ipynb", source)));
    expect(html).toContain('class="language-python"');
    expect(html).toContain('<span class="token keyword">import</span>');
    expect(html).toContain("<h1>Hi</h1>");
  });

  test("unreadable JSON becomes one line", async () => {
    expect(await collect(notebookViewStream(put("bad.ipynb", "{oops")))).toContain(
      "This notebook could not be read.",
    );
    expect(await collect(notebookViewStream(put("arr.ipynb", "[]")))).toContain(
      "This notebook could not be read.",
    );
  });

  test("an empty cells array says so", async () => {
    expect(await collect(notebookViewStream(put("empty.ipynb", '{"cells":[]}')))).toContain(
      "This notebook has no cells.",
    );
  });

  test("an empty cells array with whitespace is still an empty notebook", async () => {
    expect(await collect(notebookViewStream(put("pretty.ipynb", '{\n  "cells": []\n}')))).toContain(
      "This notebook has no cells.",
    );
  });

  test("a notebook with only a blank cell is not called empty", async () => {
    const html = await collect(
      notebookViewStream(put("blank-cell.ipynb", '{"cells":[{"cell_type":"markdown","source":""}]}')),
    );
    expect(html).not.toContain("This notebook has no cells.");
    expect(html).not.toContain("This notebook could not be read.");
  });
});

describe("markdownChunks", () => {
  test("a huge block with no blank line is flushed in bounded pieces", async () => {
    const lines = Array.from({ length: 30000 }, (_, i) => `- item ${i}`);
    const file = put("long.md", lines.join("\n") + "\n");
    let chunks = 0;
    let html = "";
    for await (const chunk of markdownChunks(file)) {
      chunks++;
      html += chunk;
    }
    expect(chunks).toBeGreaterThan(1);
    expect(html).toContain("<li>item 0</li>");
    expect(html).toContain("<li>item 29999</li>");
  });

  test("a huge fenced code block is closed and reopened across flushes", async () => {
    const body = Array.from({ length: 40000 }, (_, i) => `const v${i} = ${i};`).join("\n");
    const file = put("huge-fence.md", "```ts\n" + body + "\n```\n");
    let chunks = 0;
    let html = "";
    for await (const chunk of markdownChunks(file)) {
      chunks++;
      html += chunk;
    }
    expect(chunks).toBeGreaterThan(1);
    expect(html).toContain('class="language-ts"');
    expect(html).toContain("const");
    expect(html).toContain("v39999");
  });

  test("frontmatter, fences with blank lines and tables survive block streaming", async () => {
    const file = put(
      "doc.md",
      "---\ntitle: x\n---\n\n# Heading One\n\n- a\n- b\n\n```js\nlet x = 1;\n\nlet y = 2;\n```\n\n| a | b |\n| - | - |\n| 1 | 2 |\n",
    );
    expect(await markdownTitle(file, "doc.md")).toBe("Heading One");
    const html = await collect(markdownChunks(file));
    expect(html).toContain('language-yaml');
    expect(html).toContain("<h1>Heading One</h1>");
    expect(html).toContain("<li>a</li>");
    expect(html.replace(/<[^>]+>/g, "")).toContain("let y = 2");
    expect(html).toContain("<th>a</th>");
  });

  test("a loose list and a multi-paragraph item stay one block", async () => {
    const file = put("loose.md", "- one\n\n- two\n\n  second paragraph\n\nAfter the list.\n");
    const html = await collect(markdownChunks(file));
    expect(html.match(/<ul>/g)).toHaveLength(1);
    expect(html).toContain("<li>\n<p>one</p>\n</li>");
    expect(html).toContain("<p>second paragraph</p>");
    expect(html).toContain("<p>After the list.</p>");
  });

  test("a multi-line HTML block and a comment keep their blank lines together", async () => {
    const file = put(
      "block.md",
      "<pre>\nline one\n\nline two\n</pre>\n\n<!--\ncomment\n\n-->\n\nAfter.\n",
    );
    const html = await collect(markdownChunks(file));
    expect(html).toContain("<pre>\nline one\n\nline two\n</pre>");
    expect(html).toContain("<!--\ncomment\n\n-->");
    expect(html).toContain("<p>After.</p>");
  });

  test("consecutive blanks and an HTML block after a paragraph keep streaming parity", async () => {
    const source =
      "<pre>\nline one\n\n\nline two\n</pre>\n\n" +
      "    code one\n\n\n    code two\n\n" +
      "para\n<!--\ncomment\n\n-->\n\n" +
      "para\n<pre>\nraw one\n\nraw two\n</pre>\n";
    const file = put("parity.md", source);
    const html = await collect(markdownChunks(file));
    expect(html).toContain("<pre>\nline one\n\n\nline two\n</pre>");
    expect(html).toContain("<pre><code>code one\n\n\ncode two\n</code></pre>");
    expect(html).toBe(renderMarkdown(source));
  });

  test("an unclosed frontmatter marker leaves the heading as the title", async () => {
    const file = put("unclosed.md", "---\n# Heading\n");
    expect(await markdownTitle(file, "unclosed.md")).toBe("Heading");
  });

  test("a heading past the title scan limit falls back to the file name", async () => {
    const file = put("late.md", ("word ".repeat(2000) + "\n").repeat(30) + "# Late Heading\n");
    expect(await markdownTitle(file, "late.md")).toBe("late.md");
  });
});
