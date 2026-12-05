// Owned by both sides: the runtime directory layout, server.json, the IPC
// envelope and URL composition. Nothing here knows about HTTP or rendering.

import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import pkg from "../package.json";

export const APP = "openx";
export const VERSION: string = pkg.version;
export const PROTOCOL_VERSION = 1;
export const DEFAULT_PORT = 8087;
export const DEFAULT_IDLE = 600;
export const FORBIDDEN_LINE = "openx: token missing or expired — re-run the command that printed this URL";

export interface Envelope {
  v: number;
  id: string;
  op: string;
  ok: boolean;
  error?: string;
  data?: unknown;
}

export interface ServerRecord {
  app: typeof APP;
  version: string;
  protocol: number;
  pid: number;
  startedAt: string;
  bind: string;
  origin: string;
  port: number;
  token: string;
}

export interface Entry {
  id: string;
  /** The absolute real path that was registered. */
  path: string;
  /** The directory requests resolve against. */
  root: string;
}

export interface RuntimePaths {
  dir: string;
  socket: string;
  log: string;
  serverJson: string;
  lock: string;
  /** True when OPENX_RUNTIME_DIR supplied the directory, which changes the advice. */
  fromEnv: boolean;
}

// The unix socket path has a platform length limit (104 bytes on darwin), and a
// long runtime directory must not turn into an unexplained start-up failure.
const SOCKET_PATH_LIMIT = 100;

function fallbackDir(): string {
  return `/tmp/openx-${process.getuid?.() ?? 0}`;
}

export function runtimePaths(env: NodeJS.ProcessEnv = process.env, platform = process.platform): RuntimePaths {
  let dir = "";
  let fromEnv = false;
  const fromVariable = env.OPENX_RUNTIME_DIR?.trim();
  if (fromVariable) {
    if (isAbsolute(fromVariable)) {
      dir = fromVariable;
      fromEnv = true;
    } else {
      console.error(`openx: ignoring OPENX_RUNTIME_DIR=${fromVariable}: not an absolute path`);
    }
  }
  if (!dir && env.XDG_RUNTIME_DIR?.trim()) dir = join(env.XDG_RUNTIME_DIR.trim(), "openx");
  if (!dir && platform === "darwin") dir = join(homedir(), "Library", "Caches", "openx");
  if (!dir) dir = fallbackDir();

  const at = (base: string): RuntimePaths => ({
    dir: base,
    socket: join(base, "openx.sock"),
    log: join(base, "openx.log"),
    serverJson: join(base, "server.json"),
    lock: join(base, "lock"),
    fromEnv,
  });
  const paths = at(dir);
  if (Buffer.byteLength(paths.socket) > SOCKET_PATH_LIMIT) {
    return { ...at(fallbackDir()), fromEnv };
  }
  return paths;
}

/**
 * Creates the runtime directory when missing and refuses one that is not a real
 * directory owned by this user with mode 0700: the token lives inside it.
 */
export function prepareRuntimeDir(paths: RuntimePaths): void {
  try {
    mkdirSync(paths.dir, { recursive: true, mode: 0o700 });
  } catch {
    // a concurrent start may have created it; validation below decides
  }
  let stat;
  try {
    stat = lstatSync(paths.dir);
  } catch {
    fail(`cannot create the runtime directory ${paths.dir}`);
  }
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    fail(`${paths.dir} is not a real directory`);
  }
  if (stat.uid !== process.getuid?.()) {
    fail(`${paths.dir} is not owned by the current user`);
  }
  if ((stat.mode & 0o777) !== 0o700) {
    fail(`${paths.dir} must have mode 0700 (found ${(stat.mode & 0o777).toString(8)})`);
  }
}

function fail(message: string): never {
  if (process.env.OPENX_RUNTIME_DIR) {
    console.error(
      `openx: ${message}\nopenx: fix or remove that directory; do not point OPENX_RUNTIME_DIR at itself`,
    );
  } else {
    console.error(`openx: ${message}`);
  }
  process.exit(1);
}

export function readServerRecord(paths: RuntimePaths): ServerRecord | null {
  try {
    const parsed = JSON.parse(readFileSync(paths.serverJson, "utf8"));
    if (parsed && parsed.app === APP && typeof parsed.token === "string") return parsed as ServerRecord;
  } catch {
    // missing or torn: treated as no daemon
  }
  return null;
}

/** Atomic 0600 write: a torn server.json would look like a dead daemon. */
export function writeServerRecord(paths: RuntimePaths, record: ServerRecord): void {
  const tmp = join(paths.dir, `.server.json.${process.pid}.${Date.now()}`);
  writeFileSync(tmp, JSON.stringify(record) + "\n", { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, paths.serverJson);
}

export function removeServerRecord(paths: RuntimePaths): void {
  rmSync(paths.serverJson, { force: true });
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The pid's start stamp, which is what makes a recycled pid distinguishable. */
export function procStartTime(pid: number): string {
  try {
    const proc = Bun.spawnSync(["ps", "-o", "lstart=", "-p", String(pid)], { stdout: "pipe", stderr: "ignore" });
    return proc.stdout.toString().trim();
  } catch {
    return "";
  }
}

/** Eight base-36 characters: 41 bits of randomness, short enough to type. */
export function id(): string {
  const draw = crypto.getRandomValues(new Uint32Array(2));
  // 32 bits shifted by 9 plus 9 more: 41 bits, which is the whole space eight
  // base-36 characters can hold without leaning on a per-daemon sequence.
  const value = draw[0]! * 512 + (draw[1]! & 0x1ff);
  return value.toString(36).padStart(8, "0");
}

/** The allocator draws until the candidate is not already live. */
export function uniqueId(taken: (candidate: string) => boolean, draw: () => string = id): string {
  for (let attempt = 0; attempt < 1000; attempt++) {
    const candidate = draw();
    if (!taken(candidate)) return candidate;
  }
  throw new Error("could not allocate an entry id");
}

/** encodeURIComponent leaves characters the unreserved set excludes. */
export function encodeSegment(segment: string): string {
  return encodeURIComponent(segment).replace(/[!'()*~]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
}

/** The URL path of `target` under an entry's served root and prefix. */
export function canonicalPath(prefix: string, root: string, target: string): string {
  if (target === root) return prefix + "/";
  const rel = target.slice(root.length + 1);
  return prefix + "/" + rel.split("/").map(encodeSegment).join("/");
}

export function entryPrefix(entry: Entry): string {
  return (entry.path === entry.root ? "/d/" : "/f/") + entry.id;
}

/** Composes the canonical, token-bearing URL of an entry's own path. */
export function entryUrl(origin: string, entry: Entry, token: string): string {
  return entryUrlFor(origin, entry, entry.path, token);
}

/** Composes the URL of any path served by an entry, reused paths included. */
export function entryUrlFor(origin: string, entry: Entry, target: string, token: string): string {
  return `${origin}${canonicalPath(entryPrefix(entry), entry.root, target)}?token=${token}`;
}

export type WatcherState = "watching" | "polling" | "off";

/** What the daemon reports for one entry, and what `status`/`ls` print. */
export interface StatusEntry {
  id: string;
  /** The absolute registered path. */
  path: string;
  /** The directory requests resolve against. */
  root: string;
  watcher: WatcherState;
  missing: boolean;
  /** RFC 3339 UTC. */
  registeredAt: string;
  /** Paths folded into this directory entry by later registrations. */
  reused: string[];
}

/** Percent-encodes every segment but keeps the separators a path needs. */
export function encodePath(value: string): string {
  return value.split("/").map(encodeSegment).join("/");
}

/** `<id>\t<path>\t<root>\t<watcher>\t<missing>\t<registered>`, tab-separated. */
export function formatEntryLine(entry: StatusEntry): string {
  return [
    entry.id,
    encodePath(entry.path),
    encodePath(entry.root),
    entry.watcher,
    entry.missing ? "1" : "0",
    entry.registeredAt,
  ].join("\t");
}

/** One entry line followed by its `+\t<path>` reused lines. */
export function formatEntryLines(entries: StatusEntry[]): string[] {
  const lines: string[] = [];
  for (const entry of entries) {
    lines.push(formatEntryLine(entry));
    for (const path of entry.reused) lines.push(`+\t${encodePath(path)}`);
  }
  return lines;
}

export interface ParsedEnvelopes {
  messages: Envelope[];
  rest: string;
}

export function parseEnvelopes(buffer: string): ParsedEnvelopes {
  const messages: Envelope[] = [];
  let rest = buffer;
  for (;;) {
    const nl = rest.indexOf("\n");
    if (nl === -1) break;
    const line = rest.slice(0, nl).trim();
    rest = rest.slice(nl + 1);
    if (!line) continue;
    try {
      messages.push(JSON.parse(line) as Envelope);
    } catch {
      // a torn line is dropped rather than killing the connection
    }
  }
  return { messages, rest };
}

export interface CallOptions {
  data?: unknown;
  timeoutMs?: number;
  /** Held open after the reply, for `attach`. The caller closes the socket. */
  keepOpen?: boolean;
}

export type DaemonCall = (op: string, options?: CallOptions) => Promise<Envelope>;

/**
 * One newline-delimited JSON request/response over the unix socket. A connect
 * failure is the only signal that means "no daemon".
 */
export async function callDaemon(socketPath: string, op: string, options: CallOptions = {}): Promise<Envelope> {
  const timeoutMs = options.timeoutMs ?? 2000;
  return new Promise<Envelope>((resolve, reject) => {
    const requestId = crypto.randomUUID();
    let buffer = "";
    let settled = false;
    let socket: { end(): void; write(data: string): void } | null = null;

    const finish = (error: Error | null, envelope?: Envelope) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (!options.keepOpen) {
        try {
          socket?.end();
        } catch {}
      }
      if (error) reject(error);
      else resolve(envelope!);
    };
    const timer = setTimeout(() => finish(new Error("timeout")), timeoutMs);

    Bun.connect({
      unix: socketPath,
      socket: {
        open(peer) {
          socket = peer;
          peer.write(
            JSON.stringify({ v: PROTOCOL_VERSION, id: requestId, op, data: options.data }) + "\n",
          );
        },
        data(_peer, chunk) {
          buffer += chunk.toString();
          const parsed = parseEnvelopes(buffer);
          buffer = parsed.rest;
          const hit = parsed.messages.find((m) => m.id === requestId);
          if (hit) finish(null, hit);
        },
        error(_peer, error) {
          finish(error instanceof Error ? error : new Error(String(error)));
        },
        close() {
          finish(new Error("daemon closed the connection"));
        },
      },
    }).catch((error) => finish(error instanceof Error ? error : new Error(String(error))));
  });
}

/** A log line never carries the query string, so a ?token= cannot reach disk. */
export function requestLine(method: string, rawPath: string): string {
  const q = rawPath.indexOf("?");
  return `${method} ${q === -1 ? rawPath : rawPath.slice(0, q)}`;
}