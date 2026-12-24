import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { MARKDOWN_OPTIONS, markdownChunks, markdownTitle, renderMarkdown } from "../src/markdown.ts";

const examples = join(import.meta.dir, "..", "examples");
const fixture = join(examples, "gfm.md");
const source = readFileSync(fixture, "utf8");

async function streamed(file: string): Promise<string> {
  let html = "";
  for await (const chunk of markdownChunks(file)) html += chunk;
  return html;
}

const view = { title: await markdownTitle(fixture, "gfm.md"), html: await streamed(fixture) };

describe("the GFM example fixture", () => {
  test("names the specification in its frontmatter and renders it as YAML", () => {
    expect(source.startsWith("---\nspec: https://github.github.com/gfm/\n---\n")).toBe(true);
    expect(view.title).toBe("GitHub Flavored Markdown");
    expect(view.html).toContain('<pre><code class="language-yaml">');
    expect(view.html).toContain("github.github.com/gfm/");
  });

  test("both root READMEs link gfm.md", () => {
    for (const name of ["README.md", "README.en.md"]) {
      const readme = readFileSync(join(examples, "..", name), "utf8");
      expect(readme).toContain("[gfm.md](examples/gfm.md)");
      expect(readme).toContain("examples/gfm.md");
    }
  });

  test("the handler-text prose and a mermaid fence survive as regression fixtures", () => {
    expect(view.html).toContain("The onerror= handler and the onclick= attribute must stay readable.");
    expect(view.html).toContain('<code class="language-mermaid">');
  });

  test("the parser options keep GFM raw HTML, autolinks and tagfilter together", () => {
    expect(MARKDOWN_OPTIONS).toEqual({ autolinks: true, tagFilter: true });
  });

  test("preliminaries render escapes, entities, tabs and insecure characters", () => {
    expect(view.html).toContain(
      "<p>Backslash escapes turn markup characters into text: *not emphasis*, # not a\nheading.</p>",
    );
    expect(view.html).toContain("<p>Entity and numeric character references decode: &amp; © © 😀.</p>");
    expect(view.html).toContain("<pre><code>const tabbed = true;\n</code></pre>");
    expect(renderMarkdown("a\u0000b\n")).toContain("a\uFFFDb");
  });

  test("leaf blocks render thematic breaks, ATX, setext, code, HTML and paragraphs", () => {
    expect(view.html.match(/<hr\/>/g)).toHaveLength(3);
    expect(view.html).toContain("<h4>ATX heading level four</h4>");
    expect(view.html).toContain("<h1>Setext heading level one</h1>");
    expect(view.html).toContain("<h2>Setext heading level two</h2>");
    expect(view.html).toContain("<pre><code>const indented = true;\n</code></pre>");
    expect(view.html).toContain('<pre><code class="language-js">');
    expect(view.html).toContain('<span class="token keyword">const</span> fenced');
    expect(view.html).toContain('<pre><code class="language-ts">');
    expect(view.html).toContain('<div class="html-block">A raw HTML block</div>');
    expect(view.html).toContain('<pre class="html-pre">\nfirst line\n\nsecond line\n</pre>');
    expect(view.html).toContain("<!--\na comment across\n\na blank line\n-->");
    expect(view.html).toContain(
      '<a href="https://example.com/leaf" title="Leaf reference">reference link</a>',
    );
    expect(view.html).toContain(
      "<p>A paragraph of text with a soft break\nthat stays in the paragraph.</p>",
    );
    expect(view.html).toContain("<p>Blank lines separate blocks.</p>");
    expect(view.html).toContain("<p>Next paragraph after a blank line.</p>");
  });

  test("container blocks keep nested and loose structure", () => {
    expect(view.html).toContain(
      "<blockquote>\n<p>A block quote with <strong>inline markup</strong>.</p>\n<blockquote>\n<p>A nested block quote.</p>\n</blockquote>\n</blockquote>",
    );
    expect(view.html).toContain("<p>Lazy continuation\nstays in the quote.</p>");
    expect(view.html).toContain("<li>\n<p>First item</p>\n</li>");
    expect(view.html).toContain("<p>Its second paragraph.</p>");
    expect(view.html).toContain("<li>Ordered one</li>");
    expect(view.html).toContain('<ol start="3">');
    expect(view.html).toContain("<li>Nested</li>");
    expect(view.html).toContain("<li>\n<p>Loose one</p>\n</li>");
  });

  test("inline syntax renders code spans, emphasis, links, images and breaks", () => {
    expect(view.html).toContain("<code>inline code</code>");
    expect(view.html).toContain("<code>code with a ` backtick</code>");
    expect(view.html).toContain("<em>asterisks</em> and <em>underscores</em>");
    expect(view.html).toContain("<strong>strong</strong> and <strong>strong underscores</strong>");
    expect(view.html).toContain("<em><strong>both</strong></em>; a_b_c stays literal.");
    expect(view.html).toContain('<a href="https://example.com/gfm" title="GFM title">GFM link</a>');
    expect(view.html).toContain(
      '<a href="https://example.com/reference" title="Reference title">full</a>',
    );
    expect(view.html).toContain('<a href="https://example.com/collapsed">collapsed</a>');
    expect(view.html).toContain('<a href="https://example.com/shortcut">shortcut</a>');
    expect(view.html).toContain('<img src="chart.png" alt="Chart" title="Chart image"/>');
    expect(view.html).toContain(
      '<a href="https://example.com/autolink">https://example.com/autolink</a>',
    );
    expect(view.html).toContain('<a href="mailto:user@example.com">user@example.com</a>');
    expect(view.html).toContain("<sub>subscript</sub>");
    expect(view.html).toContain("<p>Hard break with two spaces<br/>\nnext line, and a backslash<br/>\nnext line too.</p>");
    expect(view.html).toContain("<p>Soft break\nstays a newline in the source.</p>");
    expect(view.html).toContain("2 &lt; 3 and &amp; as text, and &lt; decodes to a less-than sign.");
  });

  test("GFM tables, task lists, strikethrough and extended autolinks render", () => {
    expect(view.html).toContain(
      '<th align="left">Left</th><th align="center">Center</th><th align="right">Right</th>',
    );
    expect(view.html).toContain('<td align="left">escaped | pipe</td>');
    expect(view.html).toContain('<td align="left"><strong>bold</strong></td><td align="center"><code>code</code></td><td align="right"><a href="https://example.com/table">link</a></td>');
    expect(view.html).toContain(
      '<li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" disabled>Unchecked task</li>',
    );
    expect(view.html).toContain(
      '<li class="task-list-item"><input type="checkbox" class="task-list-item-checkbox" disabled checked>Checked task',
    );
    expect(view.html).toContain("Nested unchecked task</li>");
    expect(view.html).toContain("<del>Struck out</del> and <del>single tilde struck</del>");
    expect(view.html).toContain('<a href="https://example.com/bare">https://example.com/bare</a>');
    expect(view.html).toContain('<a href="http://www.example.com">www.example.com</a>');
    expect(view.html).toContain(
      '<a href="https://example.com/end">https://example.com/end</a>. is not part of the',
    );
  });

  test("disallowed raw HTML is escaped and allowed raw HTML is sanitized", () => {
    expect(view.html).toContain("&lt;script>alert(1)&lt;/script>");
    expect(view.html).toContain('&lt;iframe src="https://example.com">&lt;/iframe>');
    expect(view.html).toContain("&lt;plaintext> into visible text");
    expect(view.html).not.toContain("<script>");
    expect(view.html).not.toContain("<iframe");
    expect(view.html).toContain('<span class="inline-raw">inline raw HTML</span>');
    expect(view.html).toContain('<span class="event-demo">event handlers are\nstripped</span>');
    expect(view.html).not.toMatch(/<[^>]*\sonclick=/i);
    expect(view.html).toContain('<a href="#">this one</a>');
  });

  test("the deviations table marks the sanitization as intentional", () => {
    expect(view.html).toContain("<td>intentional</td>");
    expect(view.html).toContain("<code>sanitizeHtml</code>");
    expect(view.html).toContain("Active elements, void elements and inline styles in raw HTML");
    expect(source).toContain("No `unsupported` constructs are known");
  });

  test("streaming a file matches the whole-document render for the fixture", async () => {
    expect(await streamed(fixture)).toBe(view.html);
  });
});
