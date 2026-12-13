import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { callDaemon } from "../src/shared.ts";

// The daemon speaks newline-delimited JSON over a unix socket. A reply is one
// frame, so a registry large enough to overrun the socket's send buffer is the
// only way to see whether the frame arrives whole.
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

describe("ipc replies", () => {
  test("a status reply larger than the socket buffer arrives whole", async () => {
    const runtime = join(root, "rt");
    mkdirSync(runtime, { mode: 0o700 });
    const work = join(root, "work");
    mkdirSync(work);
    const paths: string[] = [];
    for (let i = 0; i < 60; i++) {
      const dir = join(work, `entry-${String(i).padStart(2, "0")}-${"x".repeat(24)}`);
      mkdirSync(dir);
      paths.push(dir);
    }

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
    try {
      const socket = join(runtime, "openx.sock");
      const until = Date.now() + 5_000;
      while (!(await ping(socket)) && Date.now() < until) await Bun.sleep(50);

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
});
