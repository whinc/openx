// Sends one raw IPC envelope to a daemon socket and prints the reply. The e2e
// suite uses it to ask what the daemon does with a peer from another protocol
// version, without the CLI answering on the caller's behalf.

const socketPath = process.env.IPC_SOCKET;
const op = process.env.IPC_OP ?? "ping";
const version = Number(process.env.IPC_VERSION ?? 1);
if (!socketPath) {
  console.error("IPC_SOCKET is required");
  process.exit(2);
}

const id = crypto.randomUUID();
const reply = await new Promise<string>((resolve, reject) => {
  let buffer = "";
  let settled = false;
  const finish = (error: Error | null, text?: string) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    if (error) reject(error);
    else resolve(text!);
  };
  const timer = setTimeout(() => finish(new Error("timeout")), 3000);
  Bun.connect({
    unix: socketPath,
    socket: {
      open(peer) {
        peer.write(JSON.stringify({ v: version, id, op }) + "\n");
      },
      data(_peer, chunk) {
        buffer += chunk.toString();
        const nl = buffer.indexOf("\n");
        if (nl !== -1) finish(null, buffer.slice(0, nl));
      },
      error(_peer, error) {
        finish(error instanceof Error ? error : new Error(String(error)));
      },
      close() {
        finish(new Error("the daemon closed the connection"));
      },
    },
  }).catch((error: unknown) => finish(error instanceof Error ? error : new Error(String(error))));
});

console.log(reply);
process.exit(0);
