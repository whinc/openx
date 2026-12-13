import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { callDaemon } from "../src/shared.ts";

// The daemon speaks newline-delimited JSON over a unix socket, one frame per
// message, and the socket buffer on macOS holds 8 KiB. Only traffic larger than
// that shows whether a frame is handed over whole or lost at the buffer edge.
const root = mkdtempSync("/tmp/openx-ipc-");
afterAll(() => rmSync(root, { recursive: true, force: true }));

function freePort(): number {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("x") });
  const port = server.port!;
  server.stop(true);
  return port;
}

async function ping(socket: string, timeoutMs = 200): Promise<boolean> {
  try {
    return (await callDaemon(socket, "ping", { timeoutMs })).ok === true;
  } catch {
    return false;
  }
}

let seq = 0;
/** A real daemon in its own runtime directory, with its socket ready to use. */
async function start(): Promise<{ socket: string; child: Bun.Subprocess }> {
  const runtime = join(root, `rt${seq++}`);
  mkdirSync(runtime, { mode: 0o700 });
  const child = Bun.spawn([process.execPath, join(import.meta.dir, "..", "src", "main.ts")], {
    env: {
      ...process.env,
      OPENX_DAEMON: "1",
      OPENX_RUNTIME_DIR: runtime,
      OPENX_PORT: String(freePort()),
      OPENX_HOST: "127.0.0.1",
      OPENX_IDLE: "0",
    },
    stdio: ["ignore", "ignore", "pipe"],
  });
  const socket = join(runtime, "openx.sock");
  const until = Date.now() + 5_000;
  while (!(await ping(socket)) && Date.now() < until) await Bun.sleep(50);
  return { socket, child };
}

function entryDirs(work: string, count: number): string[] {
  mkdirSync(work, { recursive: true });
  const paths: string[] = [];
  for (let i = 0; i < count; i++) {
    const dir = join(work, `entry-${String(i).padStart(3, "0")}-${"x".repeat(40)}`);
    mkdirSync(dir);
    paths.push(dir);
  }
  return paths;
}

describe("ipc frames", () => {
  test("a status reply larger than the socket buffer arrives whole", async () => {
    const { socket, child } = await start();
    try {
      const paths = entryDirs(join(root, `work-${seq}`), 60);
      // Two batches keep the register request itself below the buffer.
      for (const batch of [paths.slice(0, 30), paths.slice(30)]) {
        const reply = await callDaemon(socket, "register", { data: { paths: batch }, timeoutMs: 10_000 });
        expect(reply.ok).toBe(true);
      }

      const status = await callDaemon(socket, "status", { timeoutMs: 2_000 });
      expect((status.data as { entries: unknown[] }).entries).toHaveLength(paths.length);
    } finally {
      child.kill();
      await child.exited;
    }
  }, 20_000);

  test("a register request larger than the socket buffer reaches the daemon", async () => {
    const { socket, child } = await start();
    try {
      const work = join(root, `work-${seq}`);
      mkdirSync(work);
      const paths = entryDirs(work, 120);
      expect(JSON.stringify({ paths }).length).toBeGreaterThan(8_192);

      const reply = await callDaemon(socket, "register", { data: { paths }, timeoutMs: 10_000 });
      expect(reply.ok).toBe(true);
      expect((reply.data as { entries: unknown[] }).entries).toHaveLength(paths.length);
    } finally {
      child.kill();
      await child.exited;
    }
  }, 20_000);
});
