import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { paneFor, paneStreamChunks, type PaneView } from "../src/pane.ts";
import { collect } from "../src/stream.ts";
import { treePath } from "../src/tree.ts";

let root = "";
let out = "";

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "openx-pane-"));
  out = mkdtempSync(join(tmpdir(), "openx-outside-"));
  writeFileSync(join(root, "note.md"), "# Title\n");
  writeFileSync(join(root, "app.ts"), "const x = 1;\n");
  writeFileSync(join(root, "data.tsv"), "a\tb\n1\t2\n");
  writeFileSync(join(root, "icon.svg"), '<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>');
  writeFileSync(join(root, "blob"), "binary\n");
  writeFileSync(join(out, "secret.txt"), "secret\n");
  symlinkSync(join(out, "secret.txt"), join(root, "link.txt"));
  mkdirSync(join(root, "dir"));
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(out, { recursive: true, force: true });
});

function pane(file: string, type: string, size?: number, url = file): PaneView {
  return paneFor({
    file: join(root, file),
    path: file,
    url,
    type,
    size: size ?? Bun.file(join(root, file)).size,
  });
}

async function content(view: PaneView): Promise<string> {
  return view.stream === undefined ? view.content : collect(paneStreamChunks(view.stream));
}

describe("paneFor", () => {
  test("markdown is the document's own markup, with its diagram boot", async () => {
    const view = pane("note.md", "text/plain");
    expect(view.kind).toBe("html");
    expect(await content(view)).toContain("<h2>Title</h2>");
    expect(view.script).toContain("pele");
    expect(view.assets).toEqual(["pele.js"]);
  });

  test("a nested document's relative links are resolved against its own directory", async () => {
    writeFileSync(
      join(root, "links.md"),
      "# Links\n\n[other](other.md) ![pic](pic.png) [top](#top) [abs](/root) [web](https://x.test/)\n",
    );
    const html = await content(pane("links.md", "text/plain", undefined, "docs/links.md"));
    expect(html).toContain('href="docs/other.md"');
    expect(html).toContain('src="docs/pic.png"');
    expect(html).toContain('href="#top"');
    expect(html).toContain('href="/root"');
    expect(html).toContain('href="https://x.test/"');
  });

  test("a source file is the text viewer's markup", async () => {
    const view = pane("app.ts", "application/x-typescript");
    expect(view.kind).toBe("html");
    const html = await content(view);
    expect(html).toContain('class="code"');
    expect(html).toContain("language-typescript");
  });

  test("a tsv is a table with tabs as separators", async () => {
    const view = pane("data.tsv", "text/tab-separated-values");
    const html = await content(view);
    expect(html).toContain("<th>a</th>");
    expect(html).toContain("<td>2</td>");
  });

  test("an svg is referenced as an image, never inlined", () => {
    const view = pane("icon.svg", "image/svg+xml");
    expect(view.kind).toBe("html");
    expect(view.content).toContain('<img src="icon.svg"');
    expect(view.content).not.toContain("<rect/>");
  });

  test("an image, a video and an audio file are the browser's own viewer", () => {
    expect(pane("blob", "image/png").kind).toBe("image");
    expect(pane("blob", "video/mp4").kind).toBe("video");
    expect(pane("blob", "audio/mpeg").kind).toBe("audio");
  });

  test("a pdf and a served html get a frame of their own", () => {
    expect(pane("blob", "application/pdf").kind).toBe("frame");
    expect(pane("blob", "text/html").kind).toBe("frame");
  });

  test("a type nothing can show says so instead of failing", () => {
    const view = pane("blob", "application/zip");
    expect(view.kind).toBe("note");
    expect(view.content).toContain("no preview");
  });

  test("a Chinese document marks the pane for a Chinese page", () => {
    const view = paneFor({
      file: join(root, "note.md"),
      path: "note.md",
      url: "note.md",
      type: "text/markdown",
      size: 20,
      sample: new TextEncoder().encode("# 标题\n"),
    });
    expect(view.cjk).toBe(true);
  });

  test("size never turns a previewable type away", async () => {
    const huge = 10 * 1024 * 1024 * 1024;
    const video = pane("blob", "video/mp4", huge);
    expect(video.kind).toBe("video");
    expect(video.content).toBe("blob");

    const markdown = pane("note.md", "text/markdown", huge);
    expect(markdown.kind).toBe("html");
    expect(markdown.stream?.kind).toBe("markdown");
    expect(await content(markdown)).toContain("<h2>Title</h2>");
  });
});

describe("treePath", () => {
  test("resolves a decoded path inside the directory", () => {
    const base = realpathSync(root);
    expect(treePath(base, "dir")).toBe(join(base, "dir"));
    expect(treePath(base, "note.md")).toBe(join(base, "note.md"));
  });

  test("refuses a segment that climbs out or a link that leaves", () => {
    const base = realpathSync(root);
    expect(treePath(base, "../outside.txt")).toBeNull();
    expect(treePath(base, "dir/../../x")).toBeNull();
    // The link exists and is readable, but it points outside the page's root.
    expect(treePath(base, "link.txt")).toBeNull();
  });
});
