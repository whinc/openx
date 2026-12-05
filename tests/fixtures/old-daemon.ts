// A fake daemon from "another version": it answers /__openx and ping, rejects
// every other op with a protocol mismatch, and writes a v99 server.json. The CLI
// must refuse to talk to it and `openx stop` must fall back to its pid.

import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.env.FAKE_RUNTIME_DIR!;
const port = Number(process.env.FAKE_PORT!);
mkdirSync(dir, { recursive: true, mode: 0o700 });
chmodSync(dir, 0o700);

const server = Bun.serve({
  hostname: "127.0.0.1",
  port,
  fetch(req) {
    if (new URL(req.url).pathname !== "/__openx") return new Response("nope", { status: 404 });
    return Response.json({ app: "openx", uid: process.getuid?.() ?? 0, pid: process.pid, version: "9.9.9" });
  },
});

Bun.listen<{ buffer: string }>({
  unix: join(dir, "openx.sock"),
  socket: {
    open(socket) {
      socket.data = { buffer: "" };
    },
    data(socket, chunk) {
      socket.data.buffer += chunk.toString();
      const nl = socket.data.buffer.indexOf("\n");
      if (nl === -1) return;
      const line = socket.data.buffer.slice(0, nl);
      socket.data.buffer = socket.data.buffer.slice(nl + 1);
      const request = JSON.parse(line);
      const ok = request.op === "ping";
      const reply = ok
        ? { v: 99, id: request.id, op: request.op, ok: true, data: { app: "openx", pid: process.pid, version: "9.9.9" } }
        : { v: 99, id: request.id, op: request.op, ok: false, error: "daemon is from another version, run `openx stop`" };
      socket.write(JSON.stringify(reply) + "\n");
    },
  },
});

writeFileSync(
  join(dir, "server.json"),
  JSON.stringify({
    app: "openx",
    version: "9.9.9",
    protocol: 99,
    pid: process.pid,
    startedAt: "",
    bind: "127.0.0.1",
    origin: `http://127.0.0.1:${port}`,
    port,
    token: "fake-token",
    nonce: "fake-nonce",
  }) + "\n",
  { mode: 0o600 },
);
console.log(`fake daemon ${process.pid} on ${port} in ${dir} (http ${server.port})`);
