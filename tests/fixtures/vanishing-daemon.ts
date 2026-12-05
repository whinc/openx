// A daemon that answers the readiness probe and then goes away instead of
// answering `register`: from the CLI that is a daemon which reached its idle
// window between the probe and the request. The retry must probe, start a real
// daemon and register again inside the same deadline.

import { appendFileSync, chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.env.VANISH_RUNTIME_DIR!;
const port = Number(process.env.VANISH_PORT!);
const log = process.env.VANISH_LOG!;
mkdirSync(dir, { recursive: true, mode: 0o700 });
chmodSync(dir, 0o700);

const server = Bun.serve({
  hostname: "127.0.0.1",
  port,
  fetch(req) {
    if (new URL(req.url).pathname !== "/__openx") return new Response("nope", { status: 404 });
    return Response.json({ app: "openx", uid: process.getuid?.() ?? 0, pid: process.pid, version: "0.1.0" });
  },
});

const listener = Bun.listen<{ buffer: string }>({
  unix: join(dir, "openx.sock"),
  socket: {
    open(socket) {
      socket.data = { buffer: "" };
    },
    data(socket, chunk) {
      socket.data.buffer += chunk.toString();
      const nl = socket.data.buffer.indexOf("\n");
      if (nl === -1) return;
      const request = JSON.parse(socket.data.buffer.slice(0, nl));
      if (request.op === "ping") {
        const reply = { v: 1, id: request.id, op: "ping", ok: true, data: { app: "openx", pid: process.pid, version: "0.1.0" } };
        socket.write(JSON.stringify(reply) + "\n");
        return;
      }
      // Record what was asked, drop the connection unanswered, and leave. Both
      // listeners go first, so the retry's probe cannot reach this process
      // again: from the CLI the daemon is simply gone.
      appendFileSync(log, request.op + "\n");
      try {
        socket.end();
      } catch {}
      listener.stop(true);
      server.stop(true);
      setTimeout(() => process.exit(0), 100);
    },
  },
});

writeFileSync(
  join(dir, "server.json"),
  JSON.stringify({
    app: "openx",
    version: "0.1.0",
    protocol: 1,
    pid: process.pid,
    startedAt: "",
    bind: "127.0.0.1",
    origin: `http://127.0.0.1:${port}`,
    port,
    token: "vanish-token",
    nonce: "vanish",
  }) + "\n",
  { mode: 0o600 },
);
