import { afterAll, describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  Deadline,
  holderLive,
  readLockHolder,
  releaseLock,
  rewriteLockHolder,
  tryAcquireLock,
  type RuntimePaths,
  type ServerRecord,
} from "../src/shared.ts";
import { diagnosePort, type PortFacts, type Probe } from "../src/cli.ts";

const root = mkdtempSync(join(import.meta.dir, ".tmp-startup-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

let seq = 0;
function runtime(): RuntimePaths {
  const dir = join(root, `r${seq++}`);
  mkdirSync(dir, { mode: 0o700 });
  chmodSync(dir, 0o700);
  return {
    dir,
    socket: join(dir, "openx.sock"),
    log: join(dir, "openx.log"),
    serverJson: join(dir, "server.json"),
    lock: join(dir, "lock"),
    fromEnv: true,
  };
}

describe("Deadline", () => {
  test("clamps every phase to what the budget leaves after its reserve", () => {
    const deadline = new Deadline(15_000, 1_000);
    expect(deadline.remaining(1_000)).toBe(15_000);
    expect(deadline.slice(10_000, 2_000, 1_000)).toBe(10_000);
    expect(deadline.slice(10_000, 2_000, 13_000)).toBe(1_000);
    expect(deadline.slice(10_000, 2_000, 14_000)).toBeNull();
    expect(deadline.slice(10_000, 2_000, 20_000)).toBeNull();
  });
});

describe("holderLive", () => {
  test("a gone pid is dead whatever it recorded", () => {
    expect(holderLive("A", "A", false)).toBe(false);
  });
  test("a matching start stamp on a live pid is alive", () => {
    expect(holderLive("A", "A", true)).toBe(true);
  });
  test("a different start stamp means the pid was recycled", () => {
    expect(holderLive("A", "B", true)).toBe(false);
  });
  test("an unavailable stamp cannot disprove liveness", () => {
    expect(holderLive("", "B", true)).toBe(true);
    expect(holderLive("A", "", true)).toBe(true);
  });
});

describe("tryAcquireLock", () => {
  test("creates the lock directory with pid, start stamp and nonce", () => {
    const paths = runtime();
    const attempt = tryAcquireLock(paths, { pid: 4242, alive: () => true, startOf: () => "STAMP" });
    expect(attempt.kind).toBe("acquired");
    const holder = readLockHolder(paths.lock)!;
    expect(holder.pid).toBe(4242);
    expect(holder.start).toBe("STAMP");
    if (attempt.kind === "acquired") expect(holder.nonce).toBe(attempt.nonce);
  });

  test("a live holder is reported busy, never displaced", () => {
    const paths = runtime();
    const first = tryAcquireLock(paths, { pid: 4242, alive: () => true, startOf: () => "STAMP" });
    expect(first.kind).toBe("acquired");
    const second = tryAcquireLock(paths, { pid: 4343, alive: () => true, startOf: () => "STAMP" });
    expect(second.kind).toBe("busy");
    if (second.kind === "busy") expect(second.holder?.pid).toBe(4242);
    expect(readLockHolder(paths.lock)?.pid).toBe(4242);
  });

  test("a dead holder is taken over and the stale directory is removed", () => {
    const paths = runtime();
    tryAcquireLock(paths, { pid: 4242, alive: () => true, startOf: () => "STAMP" });
    const attempt = tryAcquireLock(paths, { pid: 4343, alive: () => false, startOf: () => "STAMP" });
    expect(attempt.kind).toBe("acquired");
    expect(readLockHolder(paths.lock)?.pid).toBe(4343);
    expect(readdirSync(paths.dir).filter((name) => name.startsWith("lock.stale."))).toEqual([]);
  });

  test("a recycled pid (stamp mismatch) is taken over", () => {
    const paths = runtime();
    tryAcquireLock(paths, { pid: 4242, alive: () => true, startOf: () => "OLD" });
    const attempt = tryAcquireLock(paths, { pid: 4343, alive: () => true, startOf: () => "NEW" });
    expect(attempt.kind).toBe("acquired");
    expect(readLockHolder(paths.lock)?.pid).toBe(4343);
  });

  test("an old unreadable lock directory is taken over", () => {
    const paths = runtime();
    mkdirSync(paths.lock, { mode: 0o700 });
    writeFileSync(join(paths.lock, "pid"), "4242");
    const old = new Date(Date.now() - 10_000);
    utimesSync(paths.lock, old, old);
    const attempt = tryAcquireLock(paths, { pid: 4343, alive: () => true, startOf: () => "STAMP" });
    expect(attempt.kind).toBe("acquired");
    expect(readLockHolder(paths.lock)?.pid).toBe(4343);
  });

  test("a just-created unreadable lock is still being written, not stale", () => {
    const paths = runtime();
    mkdirSync(paths.lock, { mode: 0o700 });
    const attempt = tryAcquireLock(paths, { pid: 4343, alive: () => true, startOf: () => "STAMP" });
    expect(attempt.kind).toBe("busy");
    expect(readdirSync(paths.dir).filter((name) => name.startsWith("lock.stale."))).toEqual([]);
  });
});

describe("lock ownership", () => {
  test("only the matching nonce releases the lock", () => {
    const paths = runtime();
    const attempt = tryAcquireLock(paths, { pid: 4242, alive: () => true, startOf: () => "STAMP" });
    const nonce = attempt.kind === "acquired" ? attempt.nonce : "";
    releaseLock(paths, "someone-else");
    expect(readLockHolder(paths.lock)).not.toBeNull();
    releaseLock(paths, nonce);
    expect(readLockHolder(paths.lock)).toBeNull();
  });

  test("the daemon rewrites pid and start only under its own nonce", () => {
    const paths = runtime();
    const attempt = tryAcquireLock(paths, { pid: 4242, alive: () => true, startOf: () => "STARTER" });
    const nonce = attempt.kind === "acquired" ? attempt.nonce : "";
    expect(rewriteLockHolder(paths, "not-mine", 9999, "DAEMON")).toBe(false);
    expect(readLockHolder(paths.lock)?.pid).toBe(4242);
    expect(rewriteLockHolder(paths, nonce, 9999, "DAEMON")).toBe(true);
    const holder = readLockHolder(paths.lock)!;
    expect(holder.pid).toBe(9999);
    expect(holder.start).toBe("DAEMON");
    expect(holder.nonce).toBe(nonce);
  });
});

function record(overrides: Partial<ServerRecord> = {}): ServerRecord {
  return {
    app: "openx",
    version: "0.1.0",
    protocol: 1,
    pid: 100,
    startedAt: "",
    bind: "127.0.0.1",
    origin: "http://127.0.0.1:8087",
    port: 8087,
    token: "t",
    nonce: "n",
    ...overrides,
  };
}

const openxProbe = (pid: number, uid = 501): Probe => ({
  kind: "openx",
  identity: { app: "openx", uid, pid, version: "0.1.0" },
});

function facts(overrides: Partial<PortFacts> = {}): PortFacts {
  return {
    port: 8087,
    runtimeDir: "/run/openx",
    record: null,
    recordAlive: false,
    probe: { kind: "none" },
    uid: 501,
    ...overrides,
  };
}

describe("diagnosePort", () => {
  test("our own recorded daemon holding the port points at openx stop", () => {
    const message = diagnosePort(facts({ record: record({ pid: 100 }), recordAlive: true, probe: openxProbe(100) }));
    expect(message).toContain("own");
    expect(message).toContain("openx stop");
  });

  test("an orphan of a cleaned directory names its pid and what to do", () => {
    const message = diagnosePort(facts({ probe: openxProbe(777) }));
    expect(message).toContain("777");
    expect(message).toContain("gone");
    expect(message).toContain("kill 777");
  });

  test("a different runtime directory says to align the variable or pass --port", () => {
    const message = diagnosePort(
      facts({ record: record({ pid: 100 }), recordAlive: true, probe: openxProbe(777) }),
    );
    expect(message).toContain("different runtime directory");
    expect(message).toContain("OPENX_RUNTIME_DIR");
    expect(message).toContain("--port");
    expect(message).not.toContain("kill");
  });

  test("a daemon of another uid is named, not compared", () => {
    const message = diagnosePort(facts({ probe: openxProbe(777, 502) }));
    expect(message).toContain("uid 502");
    expect(message).toContain("--port");
  });

  test("a program that is not openx gets the --port advice", () => {
    const message = diagnosePort(facts({ probe: { kind: "other" } }));
    expect(message).toContain("not openx");
    expect(message).toContain("--port");
  });

  test("no answer at all falls back to the ordinary --port advice", () => {
    const message = diagnosePort(facts({ probe: { kind: "none" } }));
    expect(message).toContain("--port");
  });
});
