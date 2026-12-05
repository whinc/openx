// A daemon that answers ping at once and stalls every other op, so the CLI's
// timeout wording can be asserted without a slow render on a real daemon.

import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.env.SLOW_RUNTIME_DIR!;
const port = Number(process.env.SLOW_PORT!);
const delayMs = Number(process.env.SLOW_MS ?? "12000");
mkdirSync(dir, { recursive: true, mode: 0o700 });
chmodSync(dir, 0o700);

Bun.listen<{ buffer: string }>({
  unix: join(dir, "openx.sock"),
  socket: {
    open(socket) {
      socket.data = { buffer: "" };
    },
    data(socket, chunk) {
      socket.data.buffer += chunk.toString();
      for (;;) {
        const nl = socket.data.buffer.indexOf("\n");
        if (nl === -1) break;
        const line = socket.data.buffer.slice(0, nl);
        socket.data.buffer = socket.data.buffer.slice(nl + 1);
        const request = JSON.parse(line);
        const send = (data: unknown) => {
          socket.write(JSON.stringify({ v: 1, id: request.id, op: request.op, ok: true, data }) + "\n");
        };
        if (request.op === "ping") send({ app: "openx", pid: process.pid, version: "0.1.0" });
        else setTimeout(() => send({}), delayMs);
      }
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
    token: "slow-token",
    nonce: "slow",
  }) + "\n",
  { mode: 0o600 },
);
console.log(`slow daemon ${process.pid} in ${dir}, stalling ${delayMs} ms`);
