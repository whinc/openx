// Owned by both sides: the runtime directory layout, server.json, the IPC
// envelope and URL composition. Nothing here knows about HTTP or rendering.

import {
  chmodSync,
  closeSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import type { Stats } from "node:fs";
import { homedir, networkInterfaces } from "node:os";
import { isAbsolute, join, sep } from "node:path";
import pkg from "../package.json";

export const APP = "openx";
export const VERSION: string = pkg.version;
export const PROTOCOL_VERSION = 1;
export const DEFAULT_PORT = 8087;
export const DEFAULT_IDLE = 600;
export const FORBIDDEN_LINE = "openx: token missing or expired — re-run the command that printed this URL";

/** True when `path` is `root` or below it; a root of "/" needs no doubled separator. */
export function insideRoot(root: string, path: string): boolean {
  if (path === root) return true;
  return path.startsWith(root.endsWith(sep) ? root : root + sep);
}

/** The whole cold-start path is one deadline; nothing inside it extends it. */
export const START_BUDGET_MS = 15_000;
/** How long a waiter gives the winner's socket, and how long it waits before re-reading the lock. */
export const LOCK_WAIT_MS = 5_000;
/** Reserved at the tail of the budget for the registration that follows readiness. */
export const REGISTRATION_RESERVE_MS = 2_000;
export const READY_TIMEOUT_MS = 10_000;
/** A lock this young may still be mid-write: do not judge it unreadable yet. */
const LOCK_SETTLE_MS = 1_000;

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
  /** Minted by the starter, echoed by the daemon: identifies one lock generation. */
  nonce: string;
}

export type EntryKind = "file" | "dir";

export interface Entry {
  id: string;
  /** The absolute real path that was registered. */
  path: string;
  /** The directory requests resolve against. */
  root: string;
  /**
   * What was registered, decided once when the entry is built. A directory
   * entry defaults to its own root and may be writable; a file entry defaults
   * to the file itself and is always read-only. Both answer under /<id>/ and
   * may browse everything below their served root. Nothing derives this from
   * path and root: their equality is an accident of construction.
   */
  kind: EntryKind;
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
    // The variable did not supply the directory that is used, so it must not be
    // blamed for it either.
    return { ...at(fallbackDir()), fromEnv: false };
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
  let stat: Stats;
  try {
    stat = lstatSync(paths.dir);
  } catch {
    fail(paths, `cannot create the runtime directory ${paths.dir}`);
  }
  if (!stat.isDirectory() || stat.isSymbolicLink()) {
    fail(paths, `${paths.dir} is not a real directory`);
  }
  if (stat.uid !== process.getuid?.()) {
    fail(paths, `${paths.dir} is not owned by the current user`);
  }
  if ((stat.mode & 0o777) !== 0o700) {
    fail(paths, `${paths.dir} must have mode 0700 (found ${(stat.mode & 0o777).toString(8)})`);
  }
}

/**
 * Names the directory that is actually in use, and blames OPENX_RUNTIME_DIR
 * only when that variable is what chose it: a relative or unusable value is
 * ignored earlier, so pointing the reader at it would be advice they cannot act
 * on.
 */
function fail(paths: RuntimePaths, message: string): never {
  const source = paths.fromEnv ? " (from OPENX_RUNTIME_DIR)" : "";
  console.error(`openx: ${message}\nopenx: using the runtime directory ${paths.dir}${source}`);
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


/**
 * One cold-start deadline. Each phase asks for its own timeout and gets
 * `min(that, what is left after the phase's reserve)`, so a slow lock wait
 * shrinks the readiness wait rather than pushing the total past the budget.
 */
export class Deadline {
  readonly end: number;

  constructor(budgetMs: number = START_BUDGET_MS, now: number = Date.now()) {
    this.end = now + budgetMs;
  }

  remaining(now: number = Date.now()): number {
    return Math.max(0, this.end - now);
  }

  /** The slice a phase may use, or null when its reserve has already been eaten. */
  slice(desiredMs: number, reserveMs: number, now: number = Date.now()): number | null {
    const left = this.end - now - reserveMs;
    if (left <= 0) return null;
    return Math.min(desiredMs, left);
  }
}

// --- start-up lock --------------------------------------------------------
//
// The lock is a directory: mkdir is the atomic primitive that decides which
// caller becomes the starter. The daemon rewrites pid/start to its own once it
// owns the socket, so from then on the lock names a live process.

export interface LockHolder {
  pid: number;
  start: string;
  nonce: string;
}

export type LockAttempt =
  | { kind: "acquired"; nonce: string }
  | { kind: "busy"; holder: LockHolder | null }
  /** We lost a takeover rename; the directory changed under us. Retry. */
  | { kind: "raced" };

export interface LockContext {
  pid?: number;
  alive?: (pid: number) => boolean;
  startOf?: (pid: number) => string;
  nonce?: string;
}

/**
 * A recorded start stamp that differs from the current one means the pid was
 * recycled. When either stamp is unavailable the check cannot be performed, and
 * a live pid is then treated as live: refusing to displace a possible daemon is
 * the safer failure.
 */
export function holderLive(recordedStart: string, currentStart: string, alive: boolean): boolean {
  if (!alive) return false;
  if (recordedStart === "" || currentStart === "") return true;
  return recordedStart === currentStart;
}

export function mintNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function readLockHolder(lockDir: string): LockHolder | null {
  try {
    const pid = Number(readFileSync(join(lockDir, "pid"), "utf8").trim());
    const start = readFileSync(join(lockDir, "start"), "utf8").trim();
    const nonce = readFileSync(join(lockDir, "nonce"), "utf8").trim();
    if (!Number.isInteger(pid) || pid <= 0 || nonce === "") return null;
    return { pid, start, nonce };
  } catch {
    return null;
  }
}

function writeLockHolder(lockDir: string, holder: LockHolder): void {
  writeFileSync(join(lockDir, "pid"), String(holder.pid), { mode: 0o600 });
  writeFileSync(join(lockDir, "start"), holder.start, { mode: 0o600 });
  writeFileSync(join(lockDir, "nonce"), holder.nonce, { mode: 0o600 });
}

/**
 * One attempt at becoming the starter. Never deletes a lock it did not judge
 * dead, and never displaces a live holder: that caller is the winner and the
 * loser must wait for its socket instead.
 */
export function tryAcquireLock(paths: RuntimePaths, context: LockContext = {}): LockAttempt {
  const pid = context.pid ?? process.pid;
  const alive = context.alive ?? isProcessAlive;
  const startOf = context.startOf ?? procStartTime;
  const nonce = context.nonce ?? mintNonce();
  const holder: LockHolder = { pid, start: startOf(pid), nonce };

  try {
    mkdirSync(paths.lock, { mode: 0o700 });
    writeLockHolder(paths.lock, holder);
    return { kind: "acquired", nonce };
  } catch {
    // the directory already exists; decide below whether its holder is dead
  }

  const current = readLockHolder(paths.lock);
  if (current && holderLive(current.start, startOf(current.pid), alive(current.pid))) {
    return { kind: "busy", holder: current };
  }
  // mkdir and the first write are not atomic: a lock that is unreadable but
  // only milliseconds old is still being written, not left over.
  if (!current && lockSettling(paths.lock)) {
    return { kind: "busy", holder: null };
  }
  return takeOverLock(paths, current, holder);
}

function lockSettling(lockDir: string, now: number = Date.now()): boolean {
  try {
    return now - statSync(lockDir).mtimeMs < LOCK_SETTLE_MS;
  } catch {
    return false;
  }
}

function sameHolder(a: LockHolder | null, b: LockHolder | null): boolean {
  if (a === null || b === null) return a === b;
  return a.pid === b.pid && a.start === b.start && a.nonce === b.nonce;
}

/**
 * Takes over a lock judged dead by moving it aside with rename, re-checking the
 * holder it was judged on, and only then creating a fresh directory. A second
 * waiter that judged the same lock dead loses the rename and goes back to
 * waiting, so two callers cannot both become the starter.
 */
function takeOverLock(paths: RuntimePaths, judged: LockHolder | null, holder: LockHolder): LockAttempt {
  const stale = join(paths.dir, `lock.stale.${holder.pid}-${holder.nonce}`);
  try {
    renameSync(paths.lock, stale);
  } catch {
    return { kind: "raced" };
  }

  if (!sameHolder(judged, readLockHolder(stale))) {
    // Something rewrote the lock between the read and the rename: put it back.
    try {
      renameSync(stale, paths.lock);
    } catch {
      rmSync(stale, { recursive: true, force: true });
    }
    return { kind: "busy", holder: readLockHolder(paths.lock) };
  }

  try {
    mkdirSync(paths.lock, { mode: 0o700 });
  } catch {
    rmSync(stale, { recursive: true, force: true });
    return { kind: "raced" };
  }
  writeLockHolder(paths.lock, holder);
  rmSync(stale, { recursive: true, force: true });
  return { kind: "acquired", nonce: holder.nonce };
}

/** The daemon only releases a lock that still carries its own nonce. */
export function releaseLock(paths: RuntimePaths, nonce: string): boolean {
  const holder = readLockHolder(paths.lock);
  if (!holder || holder.nonce !== nonce) return false;
  try {
    rmSync(paths.lock, { recursive: true, force: true });
    return true;
  } catch {
    return false;
  }
}

/** Rewrites pid/start to the daemon's own, but only while it still owns the lock. */
export function rewriteLockHolder(paths: RuntimePaths, nonce: string, pid: number, start: string): boolean {
  const holder = readLockHolder(paths.lock);
  if (!holder || holder.nonce !== nonce) return false;
  try {
    writeLockHolder(paths.lock, { pid, start, nonce });
    return true;
  } catch {
    return false;
  }
}

/** True when a daemon answers on the socket, so a leftover file must not be unlinked. */
export async function unixSocketAnswers(socketPath: string, timeoutMs = 300): Promise<boolean> {
  try {
    const reply = await callDaemon(socketPath, "ping", { timeoutMs });
    return reply.ok === true;
  } catch {
    return false;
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
  // encodeURIComponent already leaves the unreserved set (A-Z a-z 0-9 - _ . ~)
  // alone; these five are the extra bytes it keeps and a path segment cannot.
  return encodeURIComponent(segment).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());
}

/** The URL path of `target` under an entry's served root and prefix. */
export function canonicalPath(prefix: string, root: string, target: string): string {
  if (target === root) return prefix + "/";
  const rel = target.slice(root.length + 1);
  return prefix + "/" + rel.split("/").map(encodeSegment).join("/");
}

export function entryPrefix(entry: Entry): string {
  return "/" + entry.id;
}

/** Composes the URL of any path served by an entry, reused paths included. */
export function entryUrlFor(origin: string, entry: Entry, target: string, token: string): string {
  return `${origin}${canonicalPath(entryPrefix(entry), entry.root, target)}?token=${token}`;
}

/**
 * A page holds at most this many change streams at once. A browser keeps about
 * six connections per origin, so capping at four leaves room for documents and
 * assets; a page that cannot get a stream polls instead.
 */
export const MAX_STREAMS = 4;

export type EventName = "sync" | "change" | "replay" | "closed" | "poll";

/**
 * One server-sent event. Every frame carries the entry's change counter as its
 * id, so a reconnect can say how far it got. Only a change names a path, and
 * that path is already percent-encoded for comparison with the page's own.
 */
export function eventFrame(event: EventName, counter: number, path?: string): string {
  const data = path === undefined ? "{}" : JSON.stringify({ path });
  return `id: ${counter}\nevent: ${event}\ndata: ${data}\n\n`;
}

export type WatcherState = "watching" | "polling" | "off";

/** What the daemon reports for one entry, and what `status`/`ls` print. */
export interface StatusEntry {
  id: string;
  /** The absolute registered path. */
  path: string;
  /** The directory requests resolve against. */
  root: string;
  /** See Entry.kind; `url` needs it to compose the canonical prefix. */
  kind: EntryKind;
  watcher: WatcherState;
  missing: boolean;
  /** RFC 3339 UTC. */
  registeredAt: string;
  /** Paths folded into this directory entry by later registrations. */
  reused: string[];
  /** True for file entries and entries registered with --disable-write. */
  readOnly: boolean;
  /** True after the idle window released the session; the URL stays restorable. */
  released?: boolean;
}

/** Percent-encodes every segment but keeps the separators a path needs. */
export function encodePath(value: string): string {
  return value.split("/").map(encodeSegment).join("/");
}

/** `<id>\t<path>\t<root>\t<watcher>\t<missing>\t<registered>\t<read-only>`, tab-separated. */
export function formatEntryLine(entry: StatusEntry): string {
  return [
    entry.id,
    encodePath(entry.path),
    encodePath(entry.root),
    entry.released === true ? "released" : entry.watcher,
    entry.missing ? "1" : "0",
    entry.registeredAt,
    entry.readOnly ? "1" : "0",
  ].join("\t");
}

/**
 * How `status` and `ls` lay their lines out. The tab shape stays the default and
 * the parsing contract; `pretty` is the terminal view and is never piped.
 */
export interface EntryLinesStyle {
  pretty?: boolean;
  /** Terminal width the pretty layout must fit; 0 or undefined means no truncation. */
  width?: number;
  /** ANSI color; the caller decides whether this is a terminal that wants it. */
  color?: boolean;
}

const MUTED = "38;5;244";
const ANSI = {
  id: "38;5;44",
  healthy: "38;5;40",
  watching: "38;5;40",
  polling: "38;5;214",
  off: MUTED,
  released: "38;5;39",
  missing: "38;5;203",
  muted: MUTED,
} as const;

/** Columns of the pretty view: id, marker, mode, path, watcher, age. */
const ID_WIDTH = 8;
const STATE_WIDTH = 5;
const MODE_WIDTH = 4;
const GAP = "  ";
const MIN_PATH_WIDTH = 16;

function paint(text: string, code: string, color: boolean): string {
  return color ? `\x1b[${code}m${text}\x1b[0m` : text;
}

/** Pads on the right by display width, so a CJK path still lines up. */
function pad(text: string, width: number): string {
  return text + " ".repeat(Math.max(0, width - Bun.stringWidth(text)));
}

/** The longest prefix of `text` that fits `width` columns. */
function fitStart(text: string, width: number): string {
  let out = "";
  let used = 0;
  for (const char of text) {
    const size = Bun.stringWidth(char);
    if (used + size > width) break;
    out += char;
    used += size;
  }
  return out;
}

/** The longest suffix of `text` that fits `width` columns; the filename survives. */
function fitEnd(text: string, width: number): string {
  const chars = [...text];
  let out = "";
  let used = 0;
  for (let i = chars.length - 1; i >= 0; i--) {
    const size = Bun.stringWidth(chars[i]!);
    if (used + size > width) break;
    out = chars[i]! + out;
    used += size;
  }
  return out;
}

function truncateMiddle(text: string, width: number): string {
  if (width <= 0 || Bun.stringWidth(text) <= width) return text;
  if (width <= 1) return "…";
  // A quarter of the room for the head keeps the prefix recognizable and leaves
  // the tail, which is the part that names the file.
  const head = Math.max(1, Math.floor((width - 1) / 4));
  return fitStart(text, head) + "…" + fitEnd(text, width - 1 - head);
}

/** A percent-encoded path as a person reads it: decoded, `$HOME` shortened. */
function displayPath(encoded: string): string {
  const decoded = encoded
    .split("/")
    .map((segment) => {
      try {
        return decodeURIComponent(segment);
      } catch {
        return segment;
      }
    })
    .join("/");
  const home = process.env.HOME;
  const short = home && (decoded === home || decoded.startsWith(home + "/"))
    ? "~" + decoded.slice(home.length)
    : decoded;
  // A newline or tab in a filename would break the table it sits in.
  return short.replace(/[\x00-\x1f\x7f]/g, (char) =>
    char === "\n" ? "\\n" : char === "\t" ? "\\t" : char === "\r" ? "\\r" : `\\x${char.charCodeAt(0).toString(16).padStart(2, "0")}`,
  );
}

/** Age of an entry, coarse enough to fit a column and precise enough to matter. */
function formatAge(registeredAt: string, now: number = Date.now()): string {
  const at = Date.parse(registeredAt);
  if (Number.isNaN(at)) return "?";
  const seconds = Math.max(0, Math.floor((now - at) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d`;
  const date = new Date(at);
  const stamp = `${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  return date.getFullYear() === new Date(now).getFullYear() ? stamp : `${date.getFullYear()}-${stamp}`;
}

/**
 * The human view: aligned columns, one line per entry, its reused paths beneath
 * in the path column. The root column is gone because it is always either the
 * path itself or its parent, which the path already shows.
 */
function prettyEntryLines(entries: StatusEntry[], style: EntryLinesStyle): string[] {
  // A header with no rows under it would be the only output of an empty daemon.
  if (entries.length === 0) return [];
  const color = style.color === true;
  const now = Date.now();
  const rows = entries.map((entry) => ({
    id: entry.id,
    marker: entry.missing ? "!" : entry.released === true ? "○" : "●",
    markerCode: entry.missing ? ANSI.missing : entry.released === true ? ANSI.released : ANSI.healthy,
    mode: entry.readOnly ? "ro" : "rw",
    path: displayPath(entry.path),
    watcher: (entry.released === true ? "released" : entry.watcher) as keyof typeof ANSI,
    age: formatAge(entry.registeredAt, now),
    reused: entry.reused.map(displayPath),
  }));
  const watcherWidth = Math.max("WATCHER".length, ...rows.map((row) => Bun.stringWidth(row.watcher)));
  const ageWidth = Math.max("AGE".length, ...rows.map((row) => Bun.stringWidth(row.age)));
  // The path column is as wide as its content, and only grows or shrinks to fit
  // a known terminal width: a narrow one truncates, a wide one stays compact.
  const natural =
    Math.max(
      "PATH".length,
      ...rows.flatMap((row) => [
        Bun.stringWidth(row.path),
        ...row.reused.map((path) => Bun.stringWidth(path) + 2),
      ]),
    );
  const available =
    style.width && style.width > 0
      ? style.width - (ID_WIDTH + STATE_WIDTH + MODE_WIDTH + watcherWidth + ageWidth + GAP.length * 5)
      : natural;
  const pathWidth = Math.min(natural, Math.max(MIN_PATH_WIDTH, available));

  const lines = [
    [
      pad("ID", ID_WIDTH),
      pad("STATE", STATE_WIDTH),
      pad("MODE", MODE_WIDTH),
      pad("PATH", pathWidth),
      pad("WATCHER", watcherWidth),
      "AGE".padStart(ageWidth),
    ].join(GAP),
  ].map((line) => paint(line, ANSI.muted, color));

  for (const row of rows) {
    lines.push(
      [
        paint(pad(row.id, ID_WIDTH), ANSI.id, color),
        paint(pad(row.marker, STATE_WIDTH), row.markerCode, color),
        paint(pad(row.mode, MODE_WIDTH), row.mode === "ro" ? ANSI.missing : ANSI.healthy, color),
        pad(truncateMiddle(row.path, pathWidth), pathWidth),
        paint(pad(row.watcher, watcherWidth), ANSI[row.watcher], color),
        row.age.padStart(ageWidth),
      ].join(GAP),
    );
    for (const path of row.reused) {
      lines.push(
        paint(
          `${" ".repeat(ID_WIDTH + STATE_WIDTH + MODE_WIDTH + GAP.length * 3)}+ ${truncateMiddle(path, pathWidth - 2)}`,
          ANSI.muted,
          color,
        ),
      );
    }
  }
  return lines;
}

/** One entry line followed by its `+\t<path>` reused lines, or the terminal view. */
export function formatEntryLines(entries: StatusEntry[], style: EntryLinesStyle = {}): string[] {
  if (style.pretty) return prettyEntryLines(entries, style);
  const lines: string[] = [];
  for (const entry of entries) {
    lines.push(formatEntryLine(entry));
    for (const path of entry.reused) lines.push(`+\t${encodePath(path)}`);
  }
  return lines;
}

// --- network scope --------------------------------------------------------
//
// Binding is IPv4-only in this version, and the advertised origin has to name an
// address a caller can actually reach: for a wildcard bind that is the default
// route interface's own address, never 0.0.0.0.

export function isIpv4Literal(host: string): boolean {
  const parts = host.split(".");
  return parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255);
}

export function isLoopbackAddress(host: string): boolean {
  return host === "::1" || (isIpv4Literal(host) && host.startsWith("127."));
}

export function isWildcardAddress(host: string): boolean {
  return host === "0.0.0.0" || host === "::";
}

export function isPrivateOrLinkLocal(host: string): boolean {
  if (!isIpv4Literal(host)) return false;
  const [a, b] = host.split(".").map(Number) as [number, number];
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

/**
 * The one warning a routable bind deserves. A wildcard is the explicit --lan
 * request and is announced per registration instead, so it stays silent here.
 */
export function addressWarning(host: string): string | null {
  if (!isIpv4Literal(host) || isLoopbackAddress(host) || isWildcardAddress(host) || isPrivateOrLinkLocal(host)) {
    return null;
  }
  return `openx: warning: ${host} is neither loopback nor a private or link-local address; the token is sent in cleartext over that interface`;
}

/**
 * The warning a listener deserves. A concrete bind is judged by itself; a
 * wildcard is judged by the address it advertises, since 0.0.0.0 names no
 * interface and the caller is reachable at the address the URL carries.
 */
export function bindWarning(bind: string, advertised: string): string | null {
  if (!isWildcardAddress(bind)) return addressWarning(bind);
  return addressWarning(advertised);
}

/**
 * A writable listener that anyone on the network can reach must say so at
 * start-up: the token travels in cleartext and write mode can change files.
 */
export function writeModeWarning(bind: string, write: boolean): string | null {
  if (!write || isLoopbackAddress(bind)) return null;
  return `openx: warning: write mode is on and the daemon is bound to ${bind}; anyone who can reach it can modify files over plaintext HTTP`;
}

/** Runs one discovery command and returns its stdout, or null when it fails. */
export type CommandRunner = (argv: string[]) => string | null;

export function defaultCommandRunner(argv: string[]): string | null {
  try {
    const proc = Bun.spawnSync(argv, { stdout: "pipe", stderr: "ignore" });
    if (proc.exitCode !== 0) return null;
    return proc.stdout.toString();
  } catch {
    return null;
  }
}

export function localIpv4s(): string[] {
  const found: string[] = [];
  for (const list of Object.values(networkInterfaces())) {
    for (const address of list ?? []) {
      if (address.family === "IPv4" && !address.internal) found.push(address.address);
    }
  }
  return found;
}

export function parseDefaultRouteInterface(output: string): string | null {
  const match = /^\s*interface:\s*(\S+)\s*$/m.exec(output);
  return match?.[1] ?? null;
}

export function parseRouteSource(output: string): string | null {
  const match = /\bsrc\s+(\d{1,3}(?:\.\d{1,3}){3})\b/.exec(output);
  return match?.[1] ?? null;
}

export interface LanDiscovery {
  /** The address the advertised origin uses; null when nothing is reachable. */
  primary: string | null;
  /** Further candidates, only for the no-default-route note on stderr. */
  extras: string[];
}

export function chooseLanAddress(candidates: string[]): LanDiscovery {
  const usable = [...new Set(candidates.filter((c) => isIpv4Literal(c) && !isLoopbackAddress(c)))];
  return { primary: usable[0] ?? null, extras: usable.slice(1) };
}

/**
 * The address a wildcard bind advertises: the default route's own interface,
 * because that is the one a caller on the same network reaches. Without a
 * default route the first non-loopback IPv4 stands in and the rest come back as
 * extras, so the one-URL-per-path contract on stdout is never broken.
 */
export function lanDiscovery(
  run: CommandRunner = defaultCommandRunner,
  platform: string = process.platform,
  addresses: () => string[] = localIpv4s,
): LanDiscovery {
  if (platform === "darwin") {
    const iface = parseDefaultRouteInterface(run(["route", "-n", "get", "default"]) ?? "");
    if (iface) {
      const host = (run(["ipconfig", "getifaddr", iface]) ?? "").trim().split("\n")[0]?.trim() ?? "";
      if (isIpv4Literal(host) && !isLoopbackAddress(host)) return { primary: host, extras: [] };
    }
  } else {
    const host = parseRouteSource(run(["ip", "route", "get", "1.1.1.1"]) ?? "");
    if (host !== null && !isLoopbackAddress(host)) return { primary: host, extras: [] };
  }
  return chooseLanAddress(addresses());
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
}

/** Anything a frame can be handed to, as Bun's socket write reports it. */
export interface WriteSink {
  /** Bytes taken, fewer than offered when the buffer is full, -1 when gone. */
  write(data: Uint8Array): number;
}

/**
 * Bun's socket write is non-blocking: it takes what the send buffer holds and
 * returns that count. Hand over what fits and give the rest back, so the caller
 * can finish it on drain rather than lose the tail of a large frame.
 */
export function writeAvailable(sink: WriteSink, data: Uint8Array): Uint8Array {
  let sent = 0;
  while (sent < data.length) {
    const written = sink.write(data.subarray(sent));
    if (written < 0) return new Uint8Array(0);
    if (written === 0) break;
    sent += written;
  }
  return data.subarray(sent);
}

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
    let socket: { end(): void } | null = null;
    // A register batch can exceed the socket buffer; the rest goes on drain.
    let pending: Uint8Array = new Uint8Array(0);

    const flush = (peer: WriteSink) => {
      pending = writeAvailable(peer, pending);
    };

    const finish = (error: Error | null, envelope?: Envelope) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      // One request per connection: `attach` is a protocol of its own and does
      // not come through here.
      try {
        socket?.end();
      } catch {}
      if (error) reject(error);
      else resolve(envelope!);
    };
    const timer = setTimeout(() => finish(new Error("timeout")), timeoutMs);

    Bun.connect({
      unix: socketPath,
      socket: {
        open(peer) {
          socket = peer;
          pending = Buffer.from(
            JSON.stringify({ v: PROTOCOL_VERSION, id: requestId, op, data: options.data }) + "\n",
          );
          flush(peer);
        },
        drain(peer) {
          flush(peer);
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

/** Inside the process the log rotates at 5 MB; a start keeps the last one as .1. */
export const LOG_LIMIT_BYTES = 5 * 1024 * 1024;

/**
 * The daemon log: one file, appended, rotated to `<path>.1` when the next line
 * would push it past the limit. Rotation is a rename plus a fresh file rather
 * than a truncation, because the follower finds the new file by name and the
 * old one by the descriptor it already holds.
 */
export class RotatingLog {
  private fd: number;
  private written: number;
  /** Set when a rotation could not open its replacement: logging stops rather
   * than taking the daemon down on a full disk. */
  private broken = false;

  constructor(
    readonly path: string,
    private readonly limit: number = LOG_LIMIT_BYTES,
  ) {
    this.fd = openSync(path, "a", 0o600);
    this.written = fileSize(path);
  }

  write(line: string): void {
    if (this.broken) return;
    const bytes = Buffer.byteLength(line);
    // Only a non-empty file rotates: a single line longer than the limit must
    // still land somewhere instead of spinning through rotation forever.
    if (this.written > 0 && this.written + bytes > this.limit) this.rotate();
    try {
      writeFileSync(this.fd, line);
    } catch {
      // a full disk must not take the daemon down
    }
    this.written += bytes;
  }

  close(): void {
    try {
      closeSync(this.fd);
    } catch {}
  }

  private rotate(): void {
    try {
      renameSync(this.path, this.path + ".1");
    } catch {}
    try {
      closeSync(this.fd);
    } catch {}
    try {
      this.fd = openSync(this.path, "w", 0o600);
      this.written = 0;
    } catch {
      // The replacement file could not be created (a full disk, no free fds).
      // Dropping the log is recoverable; throwing here would kill the daemon at
      // the moment its log matters most.
      this.broken = true;
      this.fd = -1;
    }
  }
}

function fileSize(path: string): number {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
}

/** A log line never carries the query string, so a ?token= cannot reach disk. */
export function requestLine(method: string, rawPath: string): string {
  const q = rawPath.indexOf("?");
  return `${method} ${q === -1 ? rawPath : rawPath.slice(0, q)}`;
}