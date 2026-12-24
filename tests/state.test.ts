import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  STATE_FORMAT,
  readPersistedState,
  removePersistedState,
  stateFileFor,
  toPersistedEntry,
  writePersistedState,
  type PersistedState,
} from "../src/state.ts";

const dirs: string[] = [];
function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), "openx-state-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function sample(over: Partial<PersistedState> = {}): PersistedState {
  return {
    format: STATE_FORMAT,
    version: "0.4.0",
    protocol: 1,
    runtimeDir: "/run/openx",
    token: "token-value",
    origin: "http://127.0.0.1:8087",
    bind: "127.0.0.1",
    port: 8087,
    idle: 600,
    entries: [
      {
        id: "abcd1234",
        path: "/tmp/a.md",
        root: "/tmp",
        kind: "file",
        reused: [],
        registeredAt: "2026-01-01T00:00:00.000Z",
        counter: 3,
        readOnly: false,
        released: false,
      },
    ],
    ...over,
  };
}

describe("stateFileFor", () => {
  test("an absolute OPENX_STATE_DIR wins", () => {
    const dir = temp();
    expect(stateFileFor({ OPENX_STATE_DIR: dir })).toBe(join(dir, "state.json"));
  });

  test("a relative OPENX_STATE_DIR is ignored", () => {
    expect(stateFileFor({ OPENX_STATE_DIR: "state", HOME: temp() })).toBeNull();
  });

  test("a custom runtime directory owns no persistent links", () => {
    const home = temp();
    mkdirSync(join(home, ".openx"));
    expect(stateFileFor({ HOME: home, OPENX_RUNTIME_DIR: join(home, "rt") })).toBeNull();
  });

  test("~/.openx enables persistence only when the directory exists", () => {
    const home = temp();
    expect(stateFileFor({ HOME: home })).toBeNull();
    mkdirSync(join(home, ".openx"));
    expect(stateFileFor({ HOME: home })).toBe(join(home, ".openx", "state.json"));
  });

  test("no HOME means no state", () => {
    expect(stateFileFor({})).toBeNull();
  });
});

describe("readPersistedState", () => {
  test("round-trips an atomic 0600 write", () => {
    const file = join(temp(), "state.json");
    const state = sample();
    writePersistedState(file, state);
    expect(readPersistedState(file)).toEqual(state);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file, "utf8").endsWith("\n")).toBe(true);
  });

  test("a missing or torn file is simply no state", () => {
    const dir = temp();
    expect(readPersistedState(join(dir, "absent.json"))).toBeNull();
    const torn = join(dir, "torn.json");
    writeFileSync(torn, '{"format":1,"token":');
    expect(readPersistedState(torn)).toBeNull();
  });

  test("a foreign format or a tokenless file is refused", () => {
    const dir = temp();
    const wrong = join(dir, "wrong.json");
    writeFileSync(wrong, JSON.stringify(sample({ format: 99 })));
    expect(readPersistedState(wrong)).toBeNull();
    const tokenless = join(dir, "tokenless.json");
    writeFileSync(tokenless, JSON.stringify(sample({ token: "" })));
    expect(readPersistedState(tokenless)).toBeNull();
  });

  test("entries a build cannot trust are dropped, the rest survive", () => {
    const file = join(temp(), "state.json");
    // No counter: a state file written before that field existed still reads.
    writeFileSync(
      file,
      JSON.stringify({
        ...sample(),
        entries: [
          { id: "badid", path: "/x", root: "/", kind: "file", reused: [], registeredAt: "" },
          { id: "abcd1234", path: "/tmp/a.md", root: "/tmp", kind: "file", reused: ["/tmp/b"], registeredAt: "2026-01-01T00:00:00.000Z" },
        ],
      }),
    );
    const state = readPersistedState(file);
    expect(state?.entries).toHaveLength(1);
    expect(state?.entries[0]!.id).toBe("abcd1234");
    expect(state?.entries[0]!.reused).toEqual(["/tmp/b"]);
    expect(state?.entries[0]!.counter).toBe(0);
    expect(state?.entries[0]!.readOnly).toBe(false);
  });

  test("a released entry keeps its flag across a saved-state round trip and older files default to active", () => {
    const file = join(temp(), "state.json");
    const base = sample();
    const released: PersistedState = {
      ...base,
      entries: [{ ...base.entries[0]!, released: true }],
    };
    writePersistedState(file, released);
    expect(readPersistedState(file)?.entries[0]!.released).toBe(true);
    writeFileSync(
      file,
      JSON.stringify({ ...base, entries: [{ ...base.entries[0]!, released: undefined }] }),
    );
    expect(readPersistedState(file)?.entries[0]!.released).toBe(false);
  });

  test("a read-only directory keeps its flag across a saved-state round trip", () => {
    const file = join(temp(), "state.json");
    const base = sample();
    const state: PersistedState = {
      ...base,
      entries: [{ ...base.entries[0]!, kind: "dir", readOnly: true }],
    };
    writePersistedState(file, state);
    expect(readPersistedState(file)?.entries[0]!.readOnly).toBe(true);
  });

  test("a file entry dropped from the read-only column never persists a marker", () => {
    const file = join(temp(), "state.json");
    const base = sample();
    writeFileSync(
      file,
      JSON.stringify({ ...base, entries: [{ ...base.entries[0]!, readOnly: true }] }),
    );
    expect(readPersistedState(file)?.entries[0]!.readOnly).toBe(false);
  });
});

describe("toPersistedEntry", () => {
  test("carries the read-only flag and defaults absent flags to false", () => {
    const base = {
      id: "abcd1234",
      path: "/tmp/dir",
      root: "/tmp/dir",
      kind: "dir" as const,
    };
    expect(toPersistedEntry({ ...base, readOnly: true }).readOnly).toBe(true);
    expect(toPersistedEntry(base).readOnly).toBe(false);
    // Status folds kind === "file" into the read-only column; the persisted marker stays dir-only.
    expect(
      toPersistedEntry({ ...base, kind: "file", readOnly: true }).readOnly,
    ).toBe(false);
    expect(toPersistedEntry({ ...base, released: true }).released).toBe(true);
    expect(toPersistedEntry(base).released).toBe(false);
  });
});

describe("removePersistedState", () => {
  test("removes the file and tolerates an absent one", () => {
    const file = join(temp(), "state.json");
    writePersistedState(file, sample());
    removePersistedState(file);
    expect(readPersistedState(file)).toBeNull();
    removePersistedState(file);
    removePersistedState(null);
  });
});
