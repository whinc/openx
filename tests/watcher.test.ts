import { afterEach, describe, expect, test } from "bun:test";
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

  scan(): Map<string, string> {
    if (this.failScan) throw new Error("readdir failed");
    return new Map(this.files);
  }
}

const live: { close(): void }[] = [];
afterEach(() => {
  for (const watcher of live.splice(0)) watcher.close();
});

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
});
