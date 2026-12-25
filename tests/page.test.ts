import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FILE_CSP, URL_SCHEMES, pageCsp, safeUrl, sanitizeHtml } from "../src/content-safety.ts";
import { baseHeaders, contentDisposition } from "../src/http.ts";
import { markdownBoot, markdownChunks, markdownTitle, renderMarkdown } from "../src/markdown.ts";
import { generatedPage } from "../src/page-shell.ts";
import { streamScript } from "../src/stream-script.ts";
import { REPO_URL, landingPage, releasedPage } from "../src/system-pages.ts";
import { SESSION_MENU_SCRIPT, sessionMenuHtml } from "../src/ui/sessions.tsx";
import { browserTree, directoryView } from "../src/ui/browser.tsx";
import { ASSET_BUILD } from "../src/assets.generated.ts";

describe("contentDisposition", () => {
  test("an inline non-ASCII name survives as an RFC 5987 filename*", () => {
    expect(contentDisposition(true, "报告 1.pdf")).toBe(
      'inline; filename="__ 1.pdf"; filename*=UTF-8\'\'%E6%8A%A5%E5%91%8A%201.pdf',
    );
  });

  test("an attachment says so", () => {
    expect(contentDisposition(false, "a b.bin")).toBe(
      'attachment; filename="a b.bin"; filename*=UTF-8\'\'a%20b.bin',
    );
  });

  test("a client that only knows filename= still gets an ASCII name", () => {
    expect(contentDisposition(true, "a\"b\\c.txt")).toBe(
      'inline; filename="a_b_c.txt"; filename*=UTF-8\'\'a%22b%5Cc.txt',
    );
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
    expect(safeUrl("href", "&#106;avascript:alert(1)")).toBe("#");
    expect(safeUrl("href", "&#x6a;avascript:alert(1)")).toBe("#");
    expect(safeUrl("src", "&#106;avascript:alert(1)")).toBe("#");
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

  test("script elements and event handler attributes never survive", () => {
    const html =
      '<p onclick="steal()">a</p><script>alert(1)</script><img src="https://x/i.png" onerror=alert(2)><iframe src="https://x">frame</iframe>';
    expect(sanitizeHtml(html)).toBe('<p>a</p><img src="https://x/i.png">');
  });

  // The patterns used to run over the whole string, so prose that merely names
  // an attribute lost the words around it: "<p>check the onerror=1</p>" came
  // back as "<p>check the>". A text node is content, not markup.
  test("text that names an attribute keeps every word", () => {
    expect(sanitizeHtml("<p>check the onerror=1</p>")).toBe("<p>check the onerror=1</p>");
    expect(sanitizeHtml("<p>the onclick= handler and href= value stay words</p>")).toBe(
      "<p>the onclick= handler and href= value stay words</p>",
    );
  });

  test("an event handler inside a tag still goes, whatever its quoting", () => {
    expect(sanitizeHtml('<p onerror="x" class="a">t</p>')).toBe('<p class="a">t</p>');
    expect(sanitizeHtml("<p/onclick=steal()>t</p>")).toBe("<p>t</p>");
    expect(sanitizeHtml('<img src="a.png" ONERROR=alert(1)>')).toBe('<img src="a.png">');
    // A value that only contains the name is not an attribute of its own.
    expect(sanitizeHtml('<a title="see onerror=x" href="/y">z</a>')).toBe(
      '<a title="see onerror=x" href="/y">z</a>',
    );
  });

  test("style, base, meta and link elements never survive", () => {
    // A style block or attribute can hide the change banner, a meta refresh can
    // navigate the reader away, and a base tag rewrites relative URLs; none is
    // part of any markup this daemon emits.
    const html =
      '<style>#openx-banner{display:none}</style><meta http-equiv="refresh" content="0;url=https://x"><link rel="stylesheet" href="https://x/a.css"><base href="https://evil.example/"><p style="position:fixed">a</p>';
    expect(sanitizeHtml(html)).toBe("<p>a</p>");
  });

  test("an unclosed script takes its body with it rather than leaving it as text", () => {
    expect(sanitizeHtml("<div>a</div><script>alert(1)")).toBe("<div>a</div>");
  });
  test("a quote style or an attribute the parser could emit is filtered too", () => {
    const html =
      "<img src='javascript:alert(1)'><a href=javascript:x>y</a><image xlink:href=\"javascript:z\" poster='javascript:p' background=\"javascript:q\">";
    expect(sanitizeHtml(html)).toBe(
      "<img src='#'><a href=\"#\">y</a><image xlink:href=\"#\" poster='#' background=\"#\">",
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

describe("markdown rendering", () => {
  let seq = 0;
  const render = async (source: string, name = "doc.md") => {
    const dir = mkdtempSync(join(tmpdir(), "openx-md-"));
    try {
      const file = join(dir, `${seq++}-${name}`);
      writeFileSync(file, source);
      const title = await markdownTitle(file, name);
      let html = "";
      for await (const chunk of markdownChunks(file)) html += chunk;
      const page = generatedPage({ title, body: html, nonce: "abc123", script: markdownBoot(), assets: ["pele.js"] });
      return { title, html, page };
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  test("the title is the first ATX heading, escaped while inline HTML renders", async () => {
    const { html, page } = await render("# Hello <world>\n\n## Second\n");
    expect(page).toContain("<title>Hello &lt;world&gt;</title>");
    expect(html).toContain("<h1>Hello <world></h1>");
  });

  test("without a heading the title is the file name", async () => {
    expect((await render("no heading here\n", "Report 1.md")).title).toBe("Report 1.md");
  });

  test("lists, tables and fenced code keep their structure", async () => {
    const { html } = await render("- one\n- two\n\n| a | b |\n| - | - |\n| 1 | 2 |\n\n```js\nlet x = 1;\n```\n");
    expect(html).toContain("<ul>");
    expect(html).toContain("<table>");
    expect(html).toContain("<th>a</th>");
    expect(html).toContain('<pre><code class="language-js">');
  });

  test("raw html renders after tagfilter and the sanitizer", async () => {
    const { html } = await render('<script>alert(1)</script>\n\n<b onclick="x()">bold</b>\n');
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).not.toContain("onclick");
    expect(html).toContain("&lt;script>alert(1)&lt;/script>");
    expect(html).toContain("<b>bold</b>");
  });

  test("javascript: links are neutralised, ordinary links pass", async () => {
    const { html } = await render("[bad](javascript:alert(1)) [good](https://example.com/x)\n");
    expect(html).toContain('href="#"');
    expect(html).toContain('href="https://example.com/x"');
  });

  test("the csp nonce is the nonce on the inline script", () => {
    const page = generatedPage({ title: "doc.md", body: "", nonce: "nonce-under-test" });
    const scriptNonce = /<script nonce="([^"]+)">/.exec(page)?.[1];
    expect(scriptNonce).toBe("nonce-under-test");
    expect(pageCsp({ nonce: scriptNonce!, images: true })).toContain(`'nonce-${scriptNonce}'`);
  });

  test("the configured theme is written on the html element", () => {
    expect(generatedPage({ title: "doc.md", body: "", nonce: "n1" })).toContain('<html lang="en" data-theme="auto">');
    expect(generatedPage({ title: "doc.md", body: "", nonce: "n1", theme: "dark" })).toContain(
      '<html lang="en" data-theme="dark">',
    );
  });

  test("a page with an entry boots the change stream for its own document", () => {
    const script = markdownBoot() + "\n" + streamScript({ id: "abc12345", path: "docs/a%20b.md", index: false });
    const page = generatedPage({ title: "doc.md", body: "# hi\n", nonce: "n1", script, assets: ["pele.js"] });
    expect(page).toContain('"/__events/"');
    expect(page).toContain('var ID = "abc12345",');
    expect(page).toContain(', DOC = "docs/a%20b.md",');
    expect(page).toContain(", INDEX = false;");
    expect(page).toContain('setAttribute("role", "status")');
    expect(page).toContain("File changed");
  });

  test("a page rendered without an entry carries no stream", () => {
    expect(generatedPage({ title: "doc.md", body: "# hi\n", nonce: "n1" })).not.toContain("__events");
  });

  // The probe and the poll used to read 403/404/other three times each; one
  // verdict function is the only place those statuses are interpreted.
  test("the probe and the poll read a response through one verdict", () => {
    const body = streamScript({ id: "abc12345", path: "a.md", index: false });
    expect(body.match(/function verdict\(/g)).toHaveLength(1);
    expect(body.match(/"URL expired/g)).toHaveLength(1);
    expect(body.match(/"no longer served"/g)).toHaveLength(1);
  });

  test("the emitted client source parses as javascript", () => {
    const body = streamScript({ id: "abc12345", path: "a.md", index: false });
    expect(body).toBeTruthy();
    expect(() => new Function(body)).not.toThrow();
    // The first connection carries no counter, so a freshly rendered page
    // cannot be told about a change it already reflects.
    expect(body).toContain("seen ?");
  });

  test("the banner is fixed to the top and never pushes the content down", () => {
    const page = generatedPage({ title: "doc.md", body: "", nonce: "n1" });
    expect(page).toContain("#openx-banner");
    expect(page).toMatch(/#openx-banner \{[^}]*position: fixed/);
  });

  test("the page references no external script or stylesheet", async () => {
    const { page } = await render("# hi\n\n```js\nlet x = 1;\n```\n");
    // The diagram renderer is the daemon's own bytes: every script tag must be
    // same-origin, and there is no stylesheet tag at all.
    expect(page).not.toMatch(/<script[^>]*src="(?:[a-z]+:)?\/\//i);
    expect(page).not.toMatch(/<script[^>]*src="http/i);
    // The only <link> is the icon, which is a data: URI; no stylesheet loads.
    expect(page).not.toMatch(/<link\b(?![^>]*rel="icon")/i);
    expect(page).not.toContain("@import");
    expect(page).toContain("<style>");
  });

  test("frontmatter is shown as highlighted YAML on any Markdown file", async () => {
    const { html, page } = await render(
      '---\nname: demo-skill\ndescription: "Line one\\nline two"\ntriggers:\n  - one\n---\n\n# Demo\n',
      "notes.md",
    );
    expect(html).toContain('<pre><code class="language-yaml">');
    // The block reaches the page as it was written, list items and all, with
    // its own delimiters and no key dropped.
    expect(html).toContain('<span class="token punctuation">---</span>');
    expect(html).toContain('<span class="token key atrule">name</span>');
    expect(html).toContain("Line one\\nline two");
    expect(html).toContain('<span class="token punctuation">-</span> one');
    expect(html).toContain('<span class="token key atrule">triggers</span>');
    // It is a code block, not a setext heading, and the body keeps its own.
    expect(html).not.toMatch(/<h2[^>]*>/);
    expect(html).toContain("<h1>Demo</h1>");
    expect(page).toContain("<title>Demo</title>");
  });

  test("a +++ block is TOML frontmatter, highlighted as toml", async () => {
    const { html } = await render('+++\ntitle = "Demo"\ntags = ["a", "b"]\n+++\n\n# Demo\n', "post.md");
    expect(html).toContain('<pre><code class="language-toml">');
    expect(html).toContain('<span class="token key property">title</span>');
    expect(html).toContain("+++");
    expect(html).not.toMatch(/<h2[^>]*>/);
    expect(html).toContain("<h1>Demo</h1>");
  });

  test("the file name no longer decides, and a body without a heading falls back to it", async () => {
    const source = "---\nname: demo-skill\n---\n\nProse.\n";
    const skill = await render(source, "SKILL.md");
    expect(skill.html).toContain('<pre><code class="language-yaml">');
    expect(skill.html).toContain("<p>Prose.</p>");
    expect(skill.page).toContain("<title>SKILL.md</title>");
    // A file without frontmatter is untouched.
    const plain = await render("# Plain\n", "SKILL.md");
    expect(plain.html).not.toContain("language-yaml");
    expect(plain.page).toContain("<title>Plain</title>");
  });

  test("a mermaid fence stays a language-mermaid block for the renderer", async () => {
    const { html } = await render("```mermaid\ngraph TD; A-->B;\n```\n");
    expect(html).toContain('<code class="language-mermaid">');
  });

  test("a fence is coloured in the daemon; an unknown grammar keeps its escaped text", async () => {
    const js = (await render("```js\nconst a = \"<b>\" && x;\n```\n")).html;
    expect(js).toContain('<span class="token keyword">const</span>');
    // The source survives the decode-and-rehighlight round trip.
    expect(js).toContain('<span class="token string">"&lt;b>"</span>');
    const unknown = (await render("```notagrammar\nif (a < b) return;\n```\n")).html;
    expect(unknown).toContain("if (a &lt; b) return;");
    expect(unknown).not.toContain('class="token');
  });
});

describe("FILE_CSP", () => {
  // A generated page may not reach the network for a script; a served file may,
  // because a single-file report pulls its library from a CDN while the page
  // loads. Only script-src is widened — everything else stays locked down.
  test("a served html file keeps its own inline and https scripts", () => {
    expect(FILE_CSP).toBe(
      "script-src 'self' 'unsafe-inline' https:; object-src 'none'; base-uri 'self'; form-action 'self'",
    );
  });

  test("the widening stops at script-src: the other three directives are unchanged", () => {
    for (const exact of ["object-src 'none'", "base-uri 'self'", "form-action 'self'"]) {
      expect(FILE_CSP).toContain(`; ${exact}`);
    }
    expect(FILE_CSP.split("; ").map((directive) => directive.split(" ")[0])).toEqual([
      "script-src",
      "object-src",
      "base-uri",
      "form-action",
    ]);
    // https: is a source for scripts alone; it must not leak into any other slot.
    expect(FILE_CSP.match(/https:/g)).toHaveLength(1);
  });
});

describe("the page's embedded assets", () => {
  const html = generatedPage({
    title: "d",
    body: renderMarkdown(
      "# d\n\n```js\nlet x = 1;\n```\n\n```mermaid\ngraph TD; A-->B;\n```\n\n```mermaid\ngraph LR; C-->D;\n```\n",
    ),
    nonce: "n1",
    script: markdownBoot(),
    assets: ["pele.js"],
  });

  test("loads only the diagram renderer from its own build hash, same-origin", () => {
    expect(html).toContain(`<script src="/__assets/${ASSET_BUILD}/pele.js" defer></script>`);
    expect(html).not.toContain("prism.js");
    const sources = [...html.matchAll(/<script[^>]*\bsrc="([^"]+)"/g)].map((match) => match[1]!);
    expect(sources).toEqual([`/__assets/${ASSET_BUILD}/pele.js`]);
  });

  test("the fenced block arrives already highlighted, and the page ships no highlighter", () => {
    // The daemon runs the bundle the browser used to load, so the token spans
    // are in the response bytes and the page carries no Prism of its own.
    expect(html).toContain('<span class="token keyword">let</span>');
    expect(html).not.toContain("window.Prism");
  });

  test("every mermaid fence is drawn under its own id prefix", () => {
    expect(html).toContain('querySelectorAll("pre > code.language-mermaid")');
    expect(html).toContain('idPrefix: "md" + index');
  });

  test("the renderer measures labels in the fonts the page draws with", () => {
    const font = /--pele-font: ([^;]+);/.exec(html)?.[1];
    const mono = /--pele-font-mono: ([^;]+);/.exec(html)?.[1];
    expect(font).toBeDefined();
    expect(mono).toBeDefined();
    expect(html).toContain(`fontFamily: ${JSON.stringify(font)}`);
    expect(html).toContain(`fontFamilyMono: ${JSON.stringify(mono)}`);
  });

  test("a broken diagram keeps its source and says which line failed", () => {
    expect(html).toContain('"Mermaid render failed"');
    expect(html).toContain('" (line "');
    expect(html).toContain("note.textContent");
    // The block is only removed once its svg is in the page.
    expect(html).toContain("pre.remove()");
  });

  test("a mermaid fence keeps its raw source for the renderer to read", () => {
    // pele reads textContent, so a token span would still work, but the fence
    // has no grammar worth colouring and the boot is what turns it into a
    // diagram: the source must arrive untouched.
    expect(html).toContain('<code class="language-mermaid">graph TD; A--&gt;B;');
  });

  test("the inline script is syntactically valid JavaScript", () => {
    const body = /<script nonce="[^"]+">([\s\S]*?)<\/script>/.exec(html)?.[1];
    expect(body).toBeDefined();
    expect(() => new Function(body!)).not.toThrow();
  });

  test("the rendered svg passes the url allowlist before it becomes DOM", () => {
    expect(html).toContain('querySelectorAll("[href],[src]")');
    expect(html).toContain("removeAttribute(attr)");
    for (const scheme of ['"http:"', '"https:"', '"data:"', '"mailto:"', '"tel:"']) {
      expect(html).toContain(scheme);
    }
  });

  // The client filters the svg through the same table safeUrl filters the
  // Markdown source with, so a scheme admitted on one side cannot be missing on
  // the other.
  test("the client allowlist is the server's table, verbatim", () => {
    expect(html).toContain(`? ${JSON.stringify(URL_SCHEMES.src)}`);
    expect(html).toContain(`: ${JSON.stringify(URL_SCHEMES.href)}`);
    expect(JSON.stringify(URL_SCHEMES.src)).not.toContain("javascript:");
    expect(safeUrl("src", "javascript:alert(1)")).toBe("#");
  });
});

describe("a directory index", () => {
  test("ships the tree's own bundle and neither diagram nor highlighter", () => {
    const dir = mkdtempSync(join(tmpdir(), "openx-index-"));
    try {
      writeFileSync(join(dir, "a.txt"), "a\n");
      const tree = browserTree({ entryId: "abcd1234", root: dir, selected: null, query: null });
      const html = generatedPage({
        title: "index",
        body: directoryView({ id: "abcd1234", dir, dirRel: "", folder: "index", query: null }),
        nonce: "n1",
        assets: ["directory.js"],
        tree,
      });
      const sources = [...html.matchAll(/<script src="([^"]+)"/g)].map((match) => match[1]);
      expect(sources).toEqual([`/__assets/${ASSET_BUILD}/directory.js`]);
      expect(html).not.toContain("language-mermaid");
      expect(html).not.toContain("Prism.manual");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("SessionMenu", () => {
  const items = [
    { id: "abcd1234", kind: "file" as const, name: "a.md", path: "~/a.md", href: "/abcd1234/a.md", current: true, missing: false, released: false },
    { id: "efgh5678", kind: "dir" as const, name: "docs", path: "~/docs", href: "/efgh5678/", current: false, missing: false, released: true },
  ];

  test("active rows offer release, released rows link to the session and the top button closes released sessions", () => {
    const html = sessionMenuHtml(items);
    expect(html).toContain('data-session-release="abcd1234"');
    expect(html).not.toContain("data-session-restore");
    expect(html).toContain('href="/efgh5678/"');
    expect(html).toContain("Close all released sessions (1)");
    expect(html).toContain("Released");
    expect(() => new Function(SESSION_MENU_SCRIPT)).not.toThrow();
  });
});

describe("landingPage", () => {
  test("a visitor who lands on the daemon gets the install line, a usage line and the repository", () => {
    const html = landingPage({ kind: "home", nonce: "n1" });
    expect(html).toContain("bun install -g github:whinc/openx");
    expect(html).toContain("openx README.md");
    expect(html).toContain(REPO_URL);
  });

  test("a missed path is shown back, escaped, above the guidance", () => {
    const html = landingPage({ kind: "not-found", nonce: "n1", path: "/a/<script>" });
    expect(html).toContain("Path not found");
    expect(html).toContain("Requested: <code>/a/&lt;script&gt;</code>");
    expect(html).not.toContain("<script>");
    const banner = html.indexOf('<section class="notice"');
    expect(banner).toBeGreaterThan(-1);
    expect(banner).toBeLessThan(html.indexOf("<h1>"));
    expect(banner).toBeLessThan(html.indexOf("<h2>Install</h2>"));
  });

  test("releasedPage shows the notice, the path and one restore button whose script parses", () => {
    const html = releasedPage({ id: "abcd1234", name: "notes.md", path: "~/notes.md", nonce: "n1" });
    expect(html).toContain("Session released");
    expect(html).toContain("<code>~/notes.md</code>");
    expect(html).toContain('data-released-restore="abcd1234"');
    expect(html).toContain('data-released-error');
    const script = /<script nonce="n1">([\s\S]*?)<\/script>/.exec(html)?.[1];
    expect(script).toBeDefined();
    expect(() => new Function(script!)).not.toThrow();
  });

  test("each reason says something different, and only the miss echoes a path", () => {
    const pages = (["home", "not-found", "bad-token", "revoked"] as const).map((kind) =>
      landingPage({ kind, nonce: "n1", path: "/x" }),
    );
    expect(new Set(pages).size).toBe(4);
    expect(pages[0]).not.toContain("Requested path");
  });
});
