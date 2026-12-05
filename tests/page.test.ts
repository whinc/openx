import { describe, expect, test } from "bun:test";
import { baseHeaders, contentDisposition, fileCsp, markdownPage, pageCsp, safeUrl, sanitizeHtml } from "../src/page.ts";

describe("contentDisposition", () => {
  test("an inline non-ASCII name survives as an RFC 5987 filename*", () => {
    expect(contentDisposition(true, "报告 1.pdf")).toBe(
      "inline; filename*=UTF-8''%E6%8A%A5%E5%91%8A%201.pdf",
    );
  });

  test("an attachment says so", () => {
    expect(contentDisposition(false, "a b.bin")).toBe("attachment; filename*=UTF-8''a%20b.bin");
  });
});

describe("safeUrl", () => {
  test("a value with no scheme passes unchanged, so relative links still work", () => {
    for (const raw of ["relative/pic.png", "../up.md", "#section", "?q=1", "//example.com/x"]) {
      expect(safeUrl("href", raw)).toBe(raw);
      expect(safeUrl("src", raw)).toBe(raw);
    }
  });

  test("links allow http, https, mailto and tel", () => {
    for (const raw of ["http://x/y", "https://x/y", "mailto:a@b", "tel:+123"]) {
      expect(safeUrl("href", raw)).toBe(raw);
    }
  });

  test("sources allow http, https and data", () => {
    for (const raw of ["http://x/y.png", "https://x/y.png", "data:image/png;base64,AA"]) {
      expect(safeUrl("src", raw)).toBe(raw);
    }
    expect(safeUrl("src", "mailto:a@b")).toBe("#");
  });

  test("any other scheme becomes # rather than disappearing", () => {
    expect(safeUrl("href", "javascript:alert(1)")).toBe("#");
    expect(safeUrl("href", "JAVASCRIPT:alert(1)")).toBe("#");
    expect(safeUrl("href", "ftp://example.com/x")).toBe("#");
    expect(safeUrl("src", "javascript:alert(1)")).toBe("#");
  });

  test("entities and control characters are normalised before the scheme is read", () => {
    expect(safeUrl("href", "java&Tab;script:alert(1)")).toBe("#");
    expect(safeUrl("href", "javascript&colon;alert(1)")).toBe("#");
    expect(safeUrl("href", "java&#9;script:alert(1)")).toBe("#");
    expect(safeUrl("href", " java\tscript:alert(1)")).toBe("#");
    expect(safeUrl("href", "java\nscript:alert(1)")).toBe("#");
    expect(safeUrl("href", "https&colon;//x/y")).toBe("https&colon;//x/y");
  });

  test("action and formaction fall back to the link rules", () => {
    expect(safeUrl("action", "javascript:x")).toBe("#");
    expect(safeUrl("formaction", "https://x/y")).toBe("https://x/y");
  });
});

describe("sanitizeHtml", () => {
  test("every url attribute is rewritten and the rest of the markup is untouched", () => {
    const html =
      '<a href="javascript:alert(1)" title="t">x</a><img src="https://x/i.png"><form action="javascript:y"><button formaction="ftp://x">b</button></form>';
    expect(sanitizeHtml(html)).toBe(
      '<a href="#" title="t">x</a><img src="https://x/i.png"><form action="#"><button formaction="#">b</button></form>',
    );
  });
});

describe("baseHeaders", () => {
  test("every response is uncached, unsniffed and referrer-free", () => {
    const headers = baseHeaders();
    expect(headers.get("Cache-Control")).toBe("no-store");
    expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(headers.get("Referrer-Policy")).toBe("no-referrer");
  });
});

describe("pageCsp", () => {
  test("a markdown page allows images from anywhere and its own nonced script", () => {
    expect(pageCsp({ nonce: "n1", images: true })).toBe(
      "default-src 'none'; img-src 'self' data: https: http:; media-src 'self' data:; style-src 'unsafe-inline'; script-src 'self' 'nonce-n1'; connect-src 'self'; base-uri 'none'; form-action 'none'",
    );
  });

  test("without remote images the image list stays same-origin", () => {
    expect(pageCsp({ nonce: "n1" })).toBe(
      "default-src 'none'; img-src 'self' data:; media-src 'self' data:; style-src 'unsafe-inline'; script-src 'self' 'nonce-n1'; connect-src 'self'; base-uri 'none'; form-action 'none'",
    );
  });
});

describe("markdownPage", () => {
  const page = (source: string, name = "doc.md", nonce = "abc123") =>
    markdownPage({ source, name, nonce });

  test("the title is the first ATX heading, escaped", () => {
    const html = page("# Hello <world>\n\n## Second\n");
    expect(html).toContain("<title>Hello &lt;world&gt;</title>");
    expect(html).toContain("<h1>Hello &lt;world&gt;</h1>");
  });

  test("without a heading the title is the file name", () => {
    expect(page("no heading here\n", "Report 1.md")).toContain("<title>Report 1.md</title>");
  });

  test("lists, tables and fenced code keep their structure", () => {
    const html = page("- one\n- two\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n```js\nlet x = 1;\n```\n");
    expect(html).toContain("<ul>");
    expect(html).toContain("<table>");
    expect(html).toContain("<th>a</th>");
    expect(html).toContain('<pre><code class="language-js">');
  });

  test("raw html in the source stays text", () => {
    const html = page("<script>alert(1)</script>\n\n<b>bold</b>\n");
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).toContain("&lt;b&gt;bold&lt;/b&gt;");
  });

  test("javascript: links are neutralised, ordinary links pass", () => {
    const html = page("[bad](javascript:alert(1)) [good](https://example.com/x)\n");
    expect(html).toContain('href="#"');
    expect(html).toContain('href="https://example.com/x"');
  });

  test("the csp nonce is the nonce on the inline script", () => {
    const html = page("# hi\n", "doc.md", "nonce-under-test");
    const scriptNonce = /<script nonce="([^"]+)">[^<]*<\/script>/.exec(html)?.[1];
    expect(scriptNonce).toBe("nonce-under-test");
    expect(pageCsp({ nonce: scriptNonce!, images: true })).toContain(`'nonce-${scriptNonce}'`);
  });

  test("a page with an entry boots the change stream for its own document", () => {
    const html = markdownPage({
      source: "# hi\n",
      name: "doc.md",
      nonce: "n1",
      id: "abc12345",
      path: "docs/a%20b.md",
    });
    expect(html).toContain('"/__events/"');
    expect(html).toContain('var ID = "abc12345",');
    expect(html).toContain(', DOC = "docs/a%20b.md",');
    expect(html).toContain(", INDEX = false;");
    expect(html).toContain('setAttribute("role", "status")');
    expect(html).toContain("File changed");
  });

  test("a page rendered without an entry carries no stream", () => {
    expect(page("# hi\n")).not.toContain("__events");
  });

  test("the emitted client source parses as javascript", () => {
    const html = markdownPage({ source: "# hi\n", name: "doc.md", nonce: "n1", id: "abc12345", path: "a.md" });
    const body = /<script nonce="n1">([\s\S]*)<\/script>/.exec(html)?.[1];
    expect(body).toBeTruthy();
    expect(() => new Function(body!)).not.toThrow();
    // The first connection carries no counter, so a freshly rendered page
    // cannot be told about a change it already reflects.
    expect(body).toContain("seen ?");
  });

  test("the banner is fixed to the top and never pushes the content down", () => {
    expect(page("# hi\n")).toContain("#openx-banner");
    expect(page("# hi\n")).toMatch(/#openx-banner \{[^}]*position: fixed/);
  });

  test("the page references no external script or stylesheet", () => {
    const html = page("# hi\n\n```js\nlet x = 1;\n```\n");
    expect(html).not.toMatch(/<script[^>]*\bsrc=/i);
    expect(html).not.toMatch(/<link\b/i);
    expect(html).not.toContain("@import");
    expect(html).toContain("<style>");
  });

  test("a mermaid fence stays a language-mermaid block for the renderer", () => {
    expect(page("```mermaid\ngraph TD; A-->B;\n```\n")).toContain(
      '<code class="language-mermaid">',
    );
  });
});

describe("fileCsp", () => {
  test("a served html file keeps its own inline and external scripts", () => {
    expect(fileCsp()).toBe(
      "script-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'self'; form-action 'self'",
    );
  });
});
