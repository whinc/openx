import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  canonicalPath,
  encodeSegment,
  eventFrame,
  entryUrlFor,
  formatEntryLine,
  formatEntryLines,
  id,
  uniqueId,
  parseEnvelopes,
  requestLine,
  RotatingLog,
  writeModeWarning,
} from "../src/shared.ts";

describe("writeModeWarning", () => {
  test("warns only when write mode is on and the bind is not loopback", () => {
    expect(writeModeWarning("127.0.0.1", false)).toBeNull();
    expect(writeModeWarning("127.0.0.1", true)).toBeNull();
    expect(writeModeWarning("0.0.0.0", false)).toBeNull();
    const warning = writeModeWarning("0.0.0.0", true);
    expect(warning).not.toBeNull();
    expect(warning).toContain("warning");
    expect(warning).toContain("write mode");
    expect(warning).toContain("plaintext");
  });
});

describe("encodeSegment", () => {
  test("percent-encodes everything outside the unreserved set", () => {
    expect(encodeSegment("report #3 (final).md")).toBe("report%20%233%20%28final%29.md");
    expect(encodeSegment("日本語")).toBe("%E6%97%A5%E6%9C%AC%E8%AA%9E");
    expect(encodeSegment("a+b&c=d")).toBe("a%2Bb%26c%3Dd");
  });

  test("leaves unreserved bytes alone, tilde included", () => {
    expect(encodeSegment("notes-2026_01.txt")).toBe("notes-2026_01.txt");
    expect(encodeSegment("~draft (v1).md")).toBe("~draft%20%28v1%29.md");
  });
});

describe("canonicalPath", () => {
  test("a file entry serves under /f/<id>/<name relative to its parent", () => {
    expect(canonicalPath("/f/3x7kq9ab", "/Users/me/docs", "/Users/me/docs/a b.md")).toBe(
      "/f/3x7kq9ab/a%20b.md",
    );
  });

  test("a directory entry serves under /d/<id>/", () => {
    expect(canonicalPath("/d/3x7kq9ab", "/Users/me/docs", "/Users/me/docs")).toBe("/d/3x7kq9ab/");
  });

  test("a file deeper in a directory entry keeps its segments", () => {
    expect(canonicalPath("/d/3x7kq9ab", "/Users/me/docs", "/Users/me/docs/sub/x.md")).toBe(
      "/d/3x7kq9ab/sub/x.md",
    );
  });
});

describe("id", () => {
  test("is eight base-36 characters", () => {
    for (let i = 0; i < 50; i++) expect(id()).toMatch(/^[0-9a-z]{8}$/);
  });
});

describe("parseEnvelopes", () => {
  test("splits newline-delimited JSON and keeps a partial tail", () => {
    const frame = '{"v":1,"id":"a","op":"ping","ok":true}\n{"v":1,"id":"b","op":"ping","ok":true}\n{"v":1';
    const { messages, rest } = parseEnvelopes(frame);
    expect(messages.map((m) => m.id)).toEqual(["a", "b"]);
    expect(rest).toBe('{"v":1');
  });
});

describe("requestLine", () => {
  test("records the path without the query string", () => {
    expect(requestLine("GET", "/f/3x7kq9ab/a.md?token=secret")).toBe("GET /f/3x7kq9ab/a.md");
  });
});
describe("entryUrlFor", () => {
  test("an entry's own path composes origin, canonical path and token", () => {
    expect(
      entryUrlFor("http://127.0.0.1:8087", { id: "3x7kq9ab", path: "/a/b.md", root: "/a", kind: "file" }, "/a/b.md", "deadbeef"),
    ).toBe("http://127.0.0.1:8087/3x7kq9ab/b.md?token=deadbeef");
  });

  test("a reused path inside a directory entry keeps the entry's id and prefix", () => {
    expect(
      entryUrlFor("http://127.0.0.1:8087", { id: "3x7kq9ab", path: "/a", root: "/a", kind: "dir" }, "/a/sub/x y.md", "deadbeef"),
    ).toBe("http://127.0.0.1:8087/3x7kq9ab/sub/x%20y.md?token=deadbeef");
  });

  test("both kinds share the same entry prefix", () => {
    expect(
      entryUrlFor("http://127.0.0.1:8087", { id: "3x7kq9ab", path: "/a", root: "/a", kind: "file" }, "/a", "deadbeef"),
    ).toBe("http://127.0.0.1:8087/3x7kq9ab/?token=deadbeef");
  });
});

describe("id uniqueness", () => {
  test("consecutive ids are not sequential", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 20; i++) seen.add(id());
    expect(seen.size).toBeGreaterThan(18);
  });

  test("the allocator draws again when an id is already live", () => {
    const draws = ["aaaaaaaa", "aaaaaaaa", "bbbbbbbb"];
    const taken = (candidate: string) => candidate === "aaaaaaaa";
    expect(uniqueId(taken, () => draws.shift()!)).toBe("bbbbbbbb");
  });
});

describe("status entry lines", () => {
  const entry = {
    id: "3x7kq9ab",
    path: "/Users/me/report #1\t(final).md",
    root: "/Users/me/my docs",
    kind: "file" as const,
    watcher: "watching" as const,
    missing: false,
    registeredAt: "2026-12-05T10:00:00.000Z",
    reused: ["/Users/me/my docs/sub/line\nbreak.md"],
    readOnly: true,
  };

  test("an entry line has seven tab-separated columns with encoded paths", () => {
    const line = formatEntryLine(entry);
    const columns = line.split("\t");
    expect(columns).toHaveLength(7);
    expect(columns[0]).toBe("3x7kq9ab");
    expect(columns[1]).toBe("/Users/me/report%20%231%09%28final%29.md");
    expect(columns[2]).toBe("/Users/me/my%20docs");
    expect(columns[3]).toBe("watching");
    expect(columns[4]).toBe("0");
    expect(columns[5]).toBe("2026-12-05T10:00:00.000Z");
    expect(columns[6]).toBe("1");
    expect(line).not.toContain("\n");
  });

  test("the read-only column distinguishes writable entries", () => {
    const dir = { ...entry, kind: "dir" as const, readOnly: false };
    expect(formatEntryLine(dir).split("\t")[6]).toBe("0");
  });

  test("a reused path follows its entry as a + line", () => {
    expect(formatEntryLines([entry])).toEqual([
      formatEntryLine(entry),
      "+\t/Users/me/my%20docs/sub/line%0Abreak.md",
    ]);
  });

  test("a missing path flips only the flag", () => {
    expect(formatEntryLine({ ...entry, missing: true }).split("\t")[4]).toBe("1");
  });

  test("a released entry prints released in the watcher column, keeping seven columns", () => {
    const line = formatEntryLine({ ...entry, released: true });
    const columns = line.split("\t");
    expect(columns).toHaveLength(7);
    expect(columns[3]).toBe("released");
    const pretty = formatEntryLines([{ ...entry, released: true }], { pretty: true, width: 100 });
    expect(pretty[1]).toContain("○");
    expect(pretty[1]).toContain("released");
  });

  test("a released entry whose path vanished keeps the missing marker", () => {
    const pretty = formatEntryLines([{ ...entry, released: true, missing: true }], {
      pretty: true,
      width: 100,
    });
    expect(pretty[1]).toContain("!");
    expect(pretty[1]).toContain("released");
  });
});

describe("pretty entry lines", () => {
  const entry = {
    id: "3x7kq9ab",
    path: `${process.env.HOME}/my docs/report #1.md`,
    root: `${process.env.HOME}/my docs`,
    kind: "file" as const,
    watcher: "watching" as const,
    missing: false,
    registeredAt: new Date(Date.now() - 180_000).toISOString(),
    reused: [`${process.env.HOME}/my docs/sub/line\nbreak.md`],
    readOnly: false,
  };

  test("an empty list prints nothing, not a lone header", () => {
    expect(formatEntryLines([], { pretty: true, width: 100 })).toEqual([]);
    expect(formatEntryLines([], { pretty: true, width: 100, color: true })).toEqual([]);
  });

  test("the terminal view decodes a path, shortens home and escapes control bytes", () => {
    const [header, row, reused] = formatEntryLines([entry], { pretty: true, width: 0 });
    expect(header!.startsWith("ID")).toBe(true);
    expect(row).toContain("~/my docs/report #1.md");
    expect(reused).toContain("~/my docs/sub/line\\nbreak.md");
    expect(reused).not.toContain("\n");
  });

  test("every column lines up and nothing passes the terminal width", () => {
    const lines = formatEntryLines(
      [
        entry,
        { ...entry, id: "qwrzoohy", path: "/tmp/a 中文.md", reused: [] },
        { ...entry, id: "asl9o97x", path: "/tmp/old.md", registeredAt: "2025-01-02T03:04:05.000Z", reused: [] },
      ],
      { pretty: true, width: 100 },
    );
    // The watcher column starts at the same offset in the header and in each row,
    // and a reused line is indented to the path column.
    const starts = lines
      .filter((line) => line.includes("watching"))
      .map((line) => Bun.stringWidth(line.slice(0, line.indexOf("watching"))));
    expect(new Set(starts).size).toBe(1);
    // The age is right-aligned, so every full row ends at the same column.
    const widths = lines.filter((line) => !line.startsWith(" ")).map((line) => Bun.stringWidth(line));
    expect(new Set(widths).size).toBe(1);
    expect(lines[2]!.startsWith(" ".repeat(23) + "+ ")).toBe(true);
    expect(Math.max(...lines.map((line) => Bun.stringWidth(line)))).toBeLessThanOrEqual(100);
  });

  test("a read-only entry shows ro and a writable one shows rw", () => {
    const ro = formatEntryLines([{ ...entry, readOnly: true }], { pretty: true, width: 100 });
    const rw = formatEntryLines([{ ...entry, readOnly: false }], { pretty: true, width: 100 });
    expect(ro[0]).toContain("MODE");
    expect(ro[1]).toContain("ro");
    expect(rw[1]).toContain("rw");
  });

  test("a long path is cut in the middle and keeps its name", () => {
    const long = { ...entry, path: `${process.env.HOME}/${"deep/".repeat(30)}note.md`, reused: [] };
    const row = formatEntryLines([long], { pretty: true, width: 60 })[1]!;
    expect(row).toContain("note.md");
    expect(row).toContain("…");
    expect(Bun.stringWidth(row)).toBeLessThanOrEqual(60);
  });

  test("color is opt-in and only adds escape codes", () => {
    const plain = formatEntryLines([entry], { pretty: true, width: 100 });
    const colored = formatEntryLines([entry], { pretty: true, width: 100, color: true });
    expect(colored[1]).toContain("\x1b[38;5;44m");
    expect(colored.map((line) => line.replace(/\x1b\[[0-9;]+m/g, ""))).toEqual(plain);
  });

  test("a missing entry marks its state and an old one shows its age", () => {
    const old = { ...entry, missing: true, registeredAt: "2025-01-02T03:04:05.000Z", reused: [] };
    const row = formatEntryLines([old], { pretty: true, width: 100 })[1]!;
    expect(row).toContain("!");
    expect(row).toContain("2025-01-02");
  });
});

describe("event frames", () => {
  test("a change names its entry-relative, already encoded path", () => {
    expect(eventFrame("change", 7, "notes/a%20b.md")).toBe(
      'id: 7\nevent: change\ndata: {"path":"notes/a%20b.md"}\n\n',
    );
  });

  test("sync, replay and poll carry no path", () => {
    for (const event of ["sync", "replay", "poll"] as const) {
      expect(eventFrame(event, 0)).toBe('id: 0\nevent: ' + event + "\ndata: {}\n\n");
    }
  });

  test("closed names the entry, not a path", () => {
    expect(eventFrame("closed", 3)).toBe("id: 3\nevent: closed\ndata: {}\n\n");
  });
});

describe("RotatingLog", () => {
  const withLog = (limit: number, seed: string, lines: string[]): { path: string; dir: string } => {
    const dir = mkdtempSync(join(import.meta.dir, ".tmp-log-"));
    const path = join(dir, "openx.log");
    if (seed) writeFileSync(path, seed, { mode: 0o600 });
    const log = new RotatingLog(path, limit);
    for (const line of lines) log.write(line);
    log.close();
    return { path, dir };
  };

  test("rotates to .1 when the next line would pass the limit, and keeps writing", () => {
    const { path, dir } = withLog(40, "", ["aaaaaaaaaa\n", "bbbbbbbbbb\n", "cccccccccc\n", "dddddddddd\n"]);
    try {
      expect(readFileSync(path, "utf8")).toBe("dddddddddd\n");
      expect(readFileSync(path + ".1", "utf8")).toBe("aaaaaaaaaa\nbbbbbbbbbb\ncccccccccc\n");
      expect(statSync(path).mode & 0o777).toBe(0o600);
      expect(statSync(path + ".1").mode & 0o777).toBe(0o600);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("counts the bytes already in the file, so a reused file rotates again", () => {
    const seed = "x".repeat(30) + "\n";
    const { path, dir } = withLog(40, seed, ["yyyyyyyyyy\n"]);
    try {
      expect(readFileSync(path, "utf8")).toBe("yyyyyyyyyy\n");
      expect(readFileSync(path + ".1", "utf8")).toBe(seed);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("a line below the limit is appended, not rotated", () => {
    const { path, dir } = withLog(40, "", ["aaaaaaaaaa\n"]);
    try {
      expect(readFileSync(path, "utf8")).toBe("aaaaaaaaaa\n");
      expect(() => readFileSync(path + ".1")).toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});