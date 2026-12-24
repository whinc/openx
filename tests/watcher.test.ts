import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createEntryWatcher, type WatchBackend, type WatchHandle } from "../src/daemon.ts";

interface Seen {
  dir: string;
  recursive: boolean;
  listener: (filename: string | null) => void;
  closed: boolean;
}

/** A backend whose events and scans the test drives by hand. */
class FakeBackend implements WatchBackend {
  seen: Seen[] = [];
  files = new Map<string, string>();
  failWatch = false;
  failScan = false;

  watch(dir: string, recursive: boolean, listener: (filename: string | null) => void): WatchHandle {
    if (this.failWatch) throw new Error("recursive watching is unavailable");
    const entry: Seen = { dir, recursive, listener, closed: false };
    this.seen.push(entry);
    return {
      close: () => {
        entry.closed = true;
      },
      onError: () => {},
    };
  }

  scan(_root: string, skip?: (rel: string, isDir: boolean) => boolean): Map<string, string> {
    if (this.failScan) throw new Error("readdir failed");
    if (skip === undefined) return new Map(this.files);
    const kept = new Map<string, string>();
    for (const [rel, signature] of this.files) {
      if (!skip(rel, signature === "d")) kept.set(rel, signature);
    }
    return kept;
  }
}

const live: { close(): void }[] = [];
const roots: string[] = [];
afterEach(() => {
  for (const watcher of live.splice(0)) watcher.close();
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "openx-watch-"));
  roots.push(dir);
  return dir;
}

function watcher(
  backend: FakeBackend,
  options: { root?: string; path?: string; kind?: "file" | "dir"; exists?: (rel: string) => boolean } = {},
) {
  const changes: string[][] = [];
  const created = createEntryWatcher({
    root: options.root ?? "/r",
    kind: options.kind ?? "dir",
    path: options.path ?? options.root ?? "/r",
    onChange: (paths) => changes.push(paths),
    backend,
    debounceMs: 10,
    pollMs: 20,
    exists: options.exists,
  });
  live.push(created);
  return { created, changes };
}

const tick = (ms = 40) => Bun.sleep(ms);

describe("createEntryWatcher", () => {
  test("a directory entry is watched recursively and reports a relative path once per burst", async () => {
    const backend = new FakeBackend();
    const { created, changes } = watcher(backend);

    expect(created.state).toBe("watching");
    expect(backend.seen[0]!.dir).toBe("/r");
    expect(backend.seen[0]!.recursive).toBe(true);
    // The entry's parent is watched too, so a deleted root can be noticed.
    expect(backend.seen[1]!.dir).toBe("/");
    expect(backend.seen[1]!.recursive).toBe(false);

    backend.seen[0]!.listener("sub/a.txt");
    backend.seen[0]!.listener("sub/a.txt");
    await tick();
    expect(changes).toEqual([["sub/a.txt"]]);
  });

  test("a file entry watches its parent, filters to the file and never watches recursively", async () => {
    const backend = new FakeBackend();
    const { created, changes } = watcher(backend, { root: "/docs", path: "/docs/notes.md", kind: "file" });

    expect(created.state).toBe("watching");
    expect(backend.seen).toHaveLength(1);
    expect(backend.seen[0]!.dir).toBe("/docs");
    expect(backend.seen[0]!.recursive).toBe(false);

    backend.seen[0]!.listener("other.md");
    await tick();
    expect(changes).toEqual([]);

    backend.seen[0]!.listener("notes.md");
    await tick();
    expect(changes).toEqual([["notes.md"]]);
  });

  test("an atomic save reports the file that exists, not the temporary name", async () => {
    const backend = new FakeBackend();
    const { changes } = watcher(backend, {
      root: "/docs",
      path: "/docs/notes.md",
      kind: "file",
      exists: (rel) => rel === "notes.md",
    });

    backend.seen[0]!.listener("notes.md.tmp");
    backend.seen[0]!.listener("notes.md");
    await tick();
    expect(changes).toEqual([["notes.md"]]);
  });

  test("atomic-save temp names are ignored by both watching and polling", async () => {
    const backend = new FakeBackend();
    const { changes } = watcher(backend, { root: "/docs", path: "/docs", kind: "dir", exists: () => true });
    backend.seen[0]!.listener(".openx-tmp-abc123def456");
    backend.seen[0]!.listener("sub/.openx-tmp-def456abc123");
    backend.seen[0]!.listener("real.txt");
    await tick();
    expect(changes).toEqual([["real.txt"]]);

    backend.failWatch = true;
    const polled = new FakeBackend();
    polled.failWatch = true;
    const { changes: pollChanges } = watcher(polled, { root: "/docs", path: "/docs", kind: "dir" });
    await tick(30);
    polled.files.set(".openx-tmp-abc123def456", "f:1:1");
    await tick(40);
    expect(pollChanges).toEqual([]);
  });

  test("a file merely named like the temp prefix is not ignored", async () => {
    const backend = new FakeBackend();
    const { changes } = watcher(backend, { root: "/docs", path: "/docs", kind: "dir", exists: () => true });
    backend.seen[0]!.listener(".openx-tmp-notes.md");
    await tick();
    expect(changes).toEqual([[".openx-tmp-notes.md"]]);
  });

  test("a burst with a rename reports the vanished path beside the surviving one", async () => {
    const backend = new FakeBackend();
    const { changes } = watcher(backend, {
      root: "/docs",
      path: "/docs",
      kind: "dir",
      exists: (rel) => rel === "notes.md",
    });
    backend.seen[0]!.listener("README.md");
    backend.seen[0]!.listener("notes.md");
    await tick();
    expect(changes).toEqual([["README.md", "notes.md"]]);
  });

  test("a deletion is still reported when nothing in the burst exists", async () => {
    const backend = new FakeBackend();
    const { changes } = watcher(backend, { root: "/docs", path: "/docs/notes.md", kind: "file", exists: () => false });

    backend.seen[0]!.listener("notes.md");
    await tick();
    expect(changes).toEqual([["notes.md"]]);
  });

  test("an unavailable recursive watch degrades to polling and still reports changes", async () => {
    const backend = new FakeBackend();
    backend.failWatch = true;
    const { created, changes } = watcher(backend);

    expect(created.state).toBe("polling");
    await tick(30); // first scan is the baseline
    expect(changes).toEqual([]);

    backend.files.set("new.txt", "f:1:1");
    await tick(40);
    expect(changes).toEqual([["new.txt"]]);
  });

  test("a scan that cannot read the tree leaves the entry off", async () => {
    const backend = new FakeBackend();
    backend.failWatch = true;
    backend.failScan = true;
    const { created } = watcher(backend);

    expect(created.state).toBe("off");
  });

  test("paths ignored by .gitignore are dropped while a negated match still reports", async () => {
    const root = tempRoot();
    writeFileSync(join(root, ".gitignore"), "dist/\n*.log\n!keep.log\n");
    mkdirSync(join(root, "src"));
    const backend = new FakeBackend();
    const { changes } = watcher(backend, { root });

    backend.seen[0]!.listener("dist/app.js");
    backend.seen[0]!.listener("app.log");
    backend.seen[0]!.listener("keep.log");
    await tick();
    expect(changes).toEqual([["keep.log"]]);

    backend.seen[0]!.listener("src/app.ts");
    await tick();
    expect(changes).toEqual([["keep.log"], ["src/app.ts"]]);
  });

  test("a nested .gitignore applies to its own subtree", async () => {
    const root = tempRoot();
    writeFileSync(join(root, ".gitignore"), "*.tmp\n");
    mkdirSync(join(root, "sub"));
    writeFileSync(join(root, "sub", ".gitignore"), "!keep.tmp\n");
    const backend = new FakeBackend();
    const { changes } = watcher(backend, { root });

    backend.seen[0]!.listener("other.tmp");
    backend.seen[0]!.listener("sub/keep.tmp");
    await tick();
    expect(changes).toEqual([["sub/keep.tmp"]]);
  });

  test("editing a .gitignore refreshes the rules the watcher applies", async () => {
    const root = tempRoot();
    writeFileSync(join(root, ".gitignore"), "");
    const backend = new FakeBackend();
    const { changes } = watcher(backend, { root });

    backend.seen[0]!.listener("build/out.js");
    await tick();
    expect(changes).toEqual([["build/out.js"]]);

    writeFileSync(join(root, ".gitignore"), "build/\n");
    backend.seen[0]!.listener(".gitignore");
    await tick();
    expect(changes).toEqual([["build/out.js"], [".gitignore"]]);

    backend.seen[0]!.listener("build/out.js");
    await tick();
    expect(changes).toEqual([["build/out.js"], [".gitignore"]]);
  });

  test("a file entry also follows its directory's .gitignore", async () => {
    const root = tempRoot();
    writeFileSync(join(root, ".gitignore"), "secret.md\n");
    const backend = new FakeBackend();
    const ignored = watcher(backend, { root, path: join(root, "secret.md"), kind: "file" });
    const kept = watcher(backend, { root, path: join(root, "note.md"), kind: "file" });

    backend.seen[0]!.listener("secret.md");
    backend.seen[1]!.listener("note.md");
    await tick();
    expect(ignored.changes).toEqual([]);
    expect(kept.changes).toEqual([["note.md"]]);
  });

  test("deleting a file named like a directory-only pattern still reports", async () => {
    const root = tempRoot();
    writeFileSync(join(root, ".gitignore"), "build/\n");
    const backend = new FakeBackend();
    const { changes } = watcher(backend, { root });

    writeFileSync(join(root, "build"), "x");
    backend.seen[0]!.listener("build");
    await tick();
    expect(changes).toEqual([["build"]]);

    rmSync(join(root, "build"));
    backend.seen[0]!.listener("build");
    await tick();
    expect(changes).toEqual([["build"], ["build"]]);
  });

  test("a directory event for an ignored folder is dropped", async () => {
    const root = tempRoot();
    writeFileSync(join(root, ".gitignore"), "dist/\n");
    mkdirSync(join(root, "dist"));
    const backend = new FakeBackend();
    const { changes } = watcher(backend, { root });

    backend.seen[0]!.listener("dist");
    await tick();
    expect(changes).toEqual([]);
  });

  test("polling skips ignored entries and reports only the rest", async () => {
    const root = tempRoot();
    writeFileSync(join(root, ".gitignore"), "dist/\n*.log\n");
    const backend = new FakeBackend();
    backend.files.set("src/a.ts", "f:1:1");
    backend.files.set("dist", "d");
    backend.files.set("dist/bundle.js", "f:2:2");
    backend.files.set("app.log", "f:3:3");
    backend.failWatch = true;
    const { created, changes } = watcher(backend, { root });

    expect(created.state).toBe("polling");
    await tick(30);
    backend.files.set("src/a.ts", "f:1:2");
    backend.files.set("dist/bundle.js", "f:2:3");
    backend.files.set("app.log", "f:3:4");
    backend.files.set("src/b.ts", "f:4:4");
    await tick(40);
    expect(changes).toEqual([["src/a.ts", "src/b.ts"]]);
  });

  test("polling reports a removed file but not a removed ignored directory", async () => {
    const root = tempRoot();
    writeFileSync(join(root, ".gitignore"), "dist/\n");
    const backend = new FakeBackend();
    backend.files.set("dist", "d");
    backend.files.set("dist/a.js", "f:1:1");
    backend.files.set("src/a.ts", "f:1:1");
    backend.failWatch = true;
    const { changes } = watcher(backend, { root });

    await tick(30);
    backend.files.delete("dist");
    backend.files.delete("dist/a.js");
    backend.files.delete("src/a.ts");
    await tick(40);
    expect(changes).toEqual([["src/a.ts"]]);
  });

  test(".git is ignored even when no .gitignore mentions it", async () => {
    const root = tempRoot();
    mkdirSync(join(root, ".git"));
    writeFileSync(join(root, ".git", "config"), "x");
    const backend = new FakeBackend();
    const { changes } = watcher(backend, { root });

    backend.seen[0]!.listener(".git");
    backend.seen[0]!.listener(".git/config");
    await tick();
    expect(changes).toEqual([]);
  });

  test("a .gitignore added in a subdirectory takes effect for later events", async () => {
    const root = tempRoot();
    writeFileSync(join(root, ".gitignore"), "*.tmp\n");
    mkdirSync(join(root, "sub"));
    const backend = new FakeBackend();
    const { changes } = watcher(backend, { root });

    backend.seen[0]!.listener("sub/x.tmp");
    await tick();
    expect(changes).toEqual([]);

    writeFileSync(join(root, "sub", ".gitignore"), "!x.tmp\n");
    backend.seen[0]!.listener("sub/.gitignore");
    await tick();
    expect(changes).toEqual([["sub/.gitignore"]]);

    backend.seen[0]!.listener("sub/x.tmp");
    await tick();
    expect(changes).toEqual([["sub/.gitignore"], ["sub/x.tmp"]]);
  });

  test("removing a .gitignore stops ignoring the paths it covered", async () => {
    const root = tempRoot();
    const ignoreFile = join(root, ".gitignore");
    writeFileSync(ignoreFile, "build/\n");
    mkdirSync(join(root, "build"));
    writeFileSync(join(root, "build", "out.js"), "x");
    const backend = new FakeBackend();
    const { changes } = watcher(backend, { root });

    backend.seen[0]!.listener("build/out.js");
    await tick();
    expect(changes).toEqual([]);

    rmSync(ignoreFile);
    backend.seen[0]!.listener(".gitignore");
    await tick();
    expect(changes).toEqual([[".gitignore"]]);

    backend.seen[0]!.listener("build/out.js");
    await tick();
    expect(changes).toEqual([[".gitignore"], ["build/out.js"]]);
  });
});
