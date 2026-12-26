import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The parity ledger is data: tests/parity-map.md says where every assertion of
// the yazi-serve suite went, and this file keeps that claim honest. It fails
// when a row disappears, is counted wrong, or points at an assertion the
// end-to-end script no longer prints — the three ways a parity table rots.

const repo = join(import.meta.dir, "..");
const map = readFileSync(join(repo, "tests/parity-map.md"), "utf8");
const e2e = readFileSync(join(repo, "tests/e2e.sh"), "utf8");

// The 93 labels the baseline prints, transcribed from
// .chezmoiscripts/.lib/tests/yazi-serve_test.sh. Independent of the map, so a
// row cannot be dropped and a name cannot be invented.
const baseline = [
  "no args fails",
  "missing file fails",
  "starts and prints url",
  "no token 403",
  "no token message",
  "token 200",
  "serves body",
  "referrer-policy",
  "inline html csp",
  "subresource via cookie",
  "traversal blocked",
  "symlink escape blocked",
  "cookie attributes",
  "POST 405",
  "health needs token",
  "health with token",
  "root listing 200",
  "HEAD 200",
  "range request",
  "clipboard via ya",
  "notify via ya",
  "link copied with token",
  "md 200",
  "md content-type html",
  "md heading",
  "md list",
  "md table",
  "md code class",
  "md raw html escaped",
  "md javascript link neutralised",
  "md csp",
  "prism core cdn",
  "prism autoloader cdn",
  "pele pinned with sri",
  "md mermaid class",
  "md mermaid mount selector",
  "md nonce matches csp",
  "md diagram icon csp",
  "github light token css",
  "light only, no dark mode",
  "uppercase .MD 200",
  "uppercase .MD renders",
  ".markdown renders",
  "md HEAD 200",
  "css subresource untouched",
  "directory arg starts",
  "directory url targets root",
  "listing has $needle",
  "listing shows dir mode",
  "listing shows file mode",
  "listing has no pele",
  "dir redirects to slash",
  "subdir listing",
  "empty dir notice",
  "pdf content-type",
  "pdf inline",
  "pdf HEAD content-type",
  "png content-type",
  "png inline",
  "svg content-type",
  "svg downloads",
  "mp4 content-type",
  "mp4 range 206",
  "md inline",
  "txt as plain text",
  "txt inline",
  "txt body raw",
  "unknown ext text sniffed",
  "binary sniff falls back",
  "binary downloads",
  "zip downloads",
  "non-ascii href encoded",
  "non-ascii filename header",
  "css top-level is text",
  "site-absolute path resolves",
  "site-absolute css type",
  "foreign prefix still 404",
  "stripped prefix stays in root",
  "headerless css keeps type",
  "headerless js keeps type",
  "html accept is a navigation",
  "watched server starts",
  "exits when watched pid dies",
  "no watch without yazi parent",
  "old link invalid after restart",
  "new link works",
  "port holder starts",
  "port increments by one",
  "idle exit",
  "opens http url",
  "no clipboard when browser works",
  "fallback to xdg-open",
  "crash exits without hang",
];

interface Row {
  name: string;
  cells: string[];
}

/** Rows of the table under one heading, split into cells. */
function section(heading: string): Row[] {
  const start = map.indexOf(heading);
  if (start < 0) throw new Error(`missing section: ${heading}`);
  const rest = map.slice(start + heading.length);
  const end = rest.search(/^## /m);
  const body = end < 0 ? rest : rest.slice(0, end);
  const rows: Row[] = [];
  for (const line of body.split("\n")) {
    const m = /^\| `([^`]+)` \|(.*)$/.exec(line);
    if (!m) continue;
    // m[2] starts after the name cell, so cells[0] is the next column.
    const cells = m[2]!.split("|").map((c) => c.trim()).slice(0, -1);
    rows.push({ name: m[1]!, cells });
  }
  return rows;
}

const carried = section("## Carried unchanged (59)");
const reworded = section("## Reworded (14)");
const retired = section("## Retired (20)");

/** Backticked assertion labels in a cell. */
function labelsOf(cell: string): string[] {
  return [...cell.matchAll(/`([^`]+)`/g)].map((m) => m[1]!);
}

/** The end-to-end suite prints this label on its pass path. */
function holds(label: string): boolean {
  return e2e.includes(`pass "${label}"`) || e2e.includes(`pass '${label}'`);
}

describe("parity map", () => {
  test("carried, reworded and retired add up to the baseline", () => {
    expect(carried.length).toBe(59);
    expect(reworded.length).toBe(14);
    expect(retired.length).toBe(20);
    expect(carried.length + reworded.length + retired.length).toBe(baseline.length);
    expect(baseline.length).toBe(93);
  });

  test("every baseline label appears exactly once", () => {
    const seen = [...carried, ...reworded, ...retired].map((r) => r.name);
    expect(seen.sort()).toEqual([...baseline].sort());
    expect(new Set(seen).size).toBe(seen.length);
  });

  test("every carried and reworded row names an assertion the suite prints", () => {
    const missing: string[] = [];
    for (const row of carried) {
      const labels = labelsOf(row.cells[0] ?? "");
      expect(labels.length).toBeGreaterThan(0);
      for (const label of labels) if (!holds(label)) missing.push(`${row.name} -> ${label}`);
    }
    for (const row of reworded) {
      const labels = labelsOf(row.cells[1] ?? "");
      expect(labels.length).toBeGreaterThan(0);
      for (const label of labels) if (!holds(label)) missing.push(`${row.name} -> ${label}`);
    }
    expect(missing).toEqual([]);
  });

  test("the loop label keeps its four filenames on one row", () => {
    const row = carried.find((r) => r.name === "listing has $needle");
    expect(row).toBeDefined();
    const note = row!.cells[1] ?? "";
    for (const name of ["notes.md", "sub/", "index.html", "doc.pdf"]) {
      expect(note).toContain(name);
    }
    expect(labelsOf(row!.cells[0] ?? "")).toEqual(["listing has $p_name"]);
  });

  test("every retired row carries a reason", () => {
    for (const row of retired) {
      expect((row.cells[0] ?? "").length).toBeGreaterThan(20);
    }
  });
});

describe("e2e.sh conditions", () => {
  const lines = e2e.split("\n");

  test("no request can reach the local proxy", () => {
    const offenders = lines
      .filter((line) => !line.trimStart().startsWith("#"))
      .filter((line) => /(^|[^A-Za-z0-9_])curl\s/.test(line))
      .filter((line) => !line.includes("--noproxy"));
    expect(offenders).toEqual([]);
  });

  test("every redirect-following request is a document navigation", () => {
    const followers = lines.filter((line) => line.includes("-L -c"));
    expect(followers.length).toBeGreaterThan(3);
    expect(followers.filter((line) => !line.includes("Sec-Fetch-Dest: document"))).toEqual([]);
  });

  test("navigations are declared throughout the suite", () => {
    const count = (e2e.match(/Sec-Fetch-Dest: document/g) ?? []).length;
    expect(count).toBeGreaterThanOrEqual(40);
  });

  test("the CLI under test is a single executable path", () => {
    // One reference, the shim that stands in for the working tree; every other
    // invocation goes through $cli_bin so the packaged channels can be run.
    const code = lines.filter((line) => !line.trimStart().startsWith("#"));
    expect(code.join("\n").match(/src\/main\.ts/g) ?? []).toHaveLength(1);
    expect(e2e).toContain("OPENX_E2E_CLI");
  });

  test("curl output is read to the end before matching", () => {
    // grep -q closes the pipe as soon as it matches; curl then dies on the
    // closed stdout before writing the body file (headers or a body file).
    // Join backslash continuations so a piped read split across lines is
    // still caught.
    const commands: string[] = [];
    let current = "";
    for (const line of lines) {
      if (line.trimStart().startsWith("#")) continue;
      current += current ? " " + line.trimStart() : line;
      if (!current.trimEnd().endsWith("\\")) {
        commands.push(current);
        current = "";
      } else {
        current = current.trimEnd().slice(0, -1);
      }
    }
    const offenders = commands.flatMap((command) =>
      command
        .split(/&&|\|\||;/)
        .map((part) => part.trim())
        .filter((pipeline) => /\b(?:req|curl)\s/.test(pipeline) && pipeline.includes("|"))
        .filter((pipeline) =>
          pipeline.split("|").some((stage) => {
            const stageText = stage.trim();
            if (!/^grep\b/.test(stageText)) return false;
            return stageText.split(/\s+/).some((token) => /^-[A-Za-z]*q[A-Za-z]*$/.test(token));
          }),
        ),
    );
    expect(offenders).toEqual([]);
  });

  test("free_port claims ports so shards and channel suites never share one", () => {
    // free_port closes the socket it bound before the CLI binds the port, so
    // an unclaimed port can be handed to a second shard that then collides.
    const channels = readFileSync(join(repo, "tests/channels.sh"), "utf8");
    for (const source of [e2e, channels]) {
      expect(source).toMatch(/free_port\(\) \{[\s\S]*?mkdir "\$OPENX_E2E_PORT_CLAIMS\/\$p" 2>\/dev\/null/);
    }
    expect(e2e).toContain("export OPENX_E2E_PORT_CLAIMS");
    expect(channels).toContain('export OPENX_E2E_PORT_CLAIMS="$tmp/port-claims"');
  });
});
