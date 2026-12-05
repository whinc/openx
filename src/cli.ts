// The CLI: argument parsing, the daemon bootstrap, and the thin subcommands.
// It prints one bare URL per registered path and returns; the daemon lives on.

import { closeSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve as resolvePath } from "node:path";
import {
  DEFAULT_IDLE,
  DEFAULT_PORT,
  VERSION,
  callDaemon,
  encodePath,
  formatEntryLines,
  isProcessAlive,
  prepareRuntimeDir,
  procStartTime,
  readServerRecord,
  runtimePaths,
  type RuntimePaths,
  type ServerRecord,
  type StatusEntry,
} from "./shared.ts";

export interface Parsed {
  paths: string[];
  idle?: number;
  port?: number;
  host?: string;
  lan: boolean;
  noOpen: boolean;
  open: boolean;
  attach: boolean;
  version: boolean;
  help: boolean;
  subcommand?: "stop" | "status" | "close";
  ids: string[];
}

const USAGE = `Usage: openx [options] <path...>
       openx status
       openx close <id...>
       openx stop

Turn a local file or directory into a temporary local URL.

Options:
  --idle <seconds>  exit after this long with no activity (0 disables; default 600)
  --port <port>     daemon port (default 8087)
  --host <addr>     bind address (default 127.0.0.1)
  --lan             shorthand for --host 0.0.0.0
  --no-open         print the URL without opening a browser
  --open            open a browser even when OPENX_NO_OPEN is set
  -f, --attach      stay and follow the daemon log
  --version         print the version
  --help            print this help`;

export async function main(argv: string[]): Promise<number> {
  const parsed = parseArguments(argv);
  if (parsed.version) {
    console.log(VERSION);
    return 0;
  }
  if (parsed.help) {
    console.log(USAGE);
    return 0;
  }
  if (parsed.subcommand === "stop") return stopDaemon();
  if (parsed.subcommand === "status") return statusCommand();
  if (parsed.subcommand === "close") return closeCommand(parsed.ids);
  if (parsed.paths.length === 0) {
    console.error(USAGE);
    return 2;
  }

  const runtimeEnv = process.env;
  const paths = runtimePaths(runtimeEnv);
  prepareRuntimeDir(paths);

  const port = parsed.port ?? envPort(runtimeEnv) ?? DEFAULT_PORT;
  const host = parsed.host ?? (parsed.lan ? "0.0.0.0" : envHost(runtimeEnv) ?? "127.0.0.1");
  const idle = parsed.idle ?? envIdle(runtimeEnv) ?? DEFAULT_IDLE;

  // Validate every path before anything is registered: one bad path registers
  // nothing, because a FIFO or a device read would stall the whole daemon.
  const absolute: string[] = [];
  for (const given of parsed.paths) {
    let real: string;
    try {
      real = realpathSync(given);
    } catch {
      console.error(`openx: no such file or directory: ${given}`);
      return 1;
    }
    let stat;
    try {
      stat = statSync(real);
    } catch {
      console.error(`openx: cannot read: ${given}`);
      return 1;
    }
    if (!stat.isFile() && !stat.isDirectory()) {
      console.error(`openx: not a regular file or directory: ${given}`);
      return 1;
    }
    absolute.push(real);
  }

  const record = await ensureDaemon(paths, { port, host, idle, explicitPort: parsed.port });
  if (!record) return 1;

  const reply = await callDaemon(paths.socket, "register", { data: { paths: absolute }, timeoutMs: 10_000 }).catch(
    (error: Error) => ({ ok: false, error: error.message } as const),
  );
  if (!reply.ok) {
    console.error(`openx: ${reply.error ?? "registration failed"}`);
    return 1;
  }
  const entries = (reply.data as { entries: { url: string; path: string; reused?: boolean }[] }).entries;
  for (const entry of entries) {
    console.log(entry.url);
    // A path folded into a directory entry is not a new entry of its own.
    if (entry.reused) console.error(`reused: ${entry.path}`);
  }

  if (!parsed.noOpen && (parsed.open || !noOpenEnv(runtimeEnv))) handoff(entries[0]!.url);
  if (parsed.attach) return followLog(paths);
  return 0;
}

function parseArguments(argv: string[]): Parsed {
  const parsed: Parsed = {
    paths: [],
    lan: false,
    noOpen: false,
    open: false,
    attach: false,
    version: false,
    help: false,
    ids: [],
  };
  let positionalOnly = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (positionalOnly) {
      if (parsed.subcommand === "close") parsed.ids.push(arg);
      else parsed.paths.push(arg);
      continue;
    }
    if (arg === "--") {
      positionalOnly = true;
      continue;
    }
    if (!arg.startsWith("-") || arg === "-") {
      if (
        parsed.paths.length === 0 &&
        parsed.subcommand === undefined &&
        (arg === "stop" || arg === "status" || arg === "close")
      ) {
        parsed.subcommand = arg;
      } else if (parsed.subcommand === "close") {
        parsed.ids.push(arg);
      } else {
        parsed.paths.push(arg);
      }
      continue;
    }
    switch (arg) {
      case "--no-open":
        parsed.noOpen = true;
        break;
      case "--open":
        parsed.open = true;
        break;
      case "--lan":
        parsed.lan = true;
        break;
      case "-f":
      case "--attach":
        parsed.attach = true;
        break;
      case "--version":
        parsed.version = true;
        break;
      case "--help":
        parsed.help = true;
        break;
      case "--idle": {
        const value = argv[++i];
        const seconds = Number(value);
        if (value === undefined || !/^\d+$/.test(value) || !Number.isSafeInteger(seconds)) {
          usageError(`invalid --idle value: ${value ?? "(missing)"}`);
        }
        parsed.idle = seconds;
        break;
      }
      case "--port": {
        const value = argv[++i];
        const number = Number(value);
        if (value === undefined || !/^\d+$/.test(value) || number < 1 || number > 65535) {
          usageError(`invalid --port value: ${value ?? "(missing)"}`);
        }
        parsed.port = number;
        break;
      }
      case "--host": {
        const value = argv[++i];
        if (value === undefined || !isIpv4(value)) usageError(`invalid --host value: ${value ?? "(missing)"}`);
        parsed.host = value;
        break;
      }
      default:
        usageError(`unknown option: ${arg}`);
    }
  }
  if (parsed.subcommand !== undefined && parsed.paths.length > 0) {
    usageError(`${parsed.subcommand} does not take paths`);
  }
  if (parsed.paths.length === 0 && parsed.subcommand === undefined && (parsed.lan || parsed.port !== undefined || parsed.host !== undefined)) {
    usageError("--lan, --host and --port need at least one path to register");
  }
  if (parsed.paths.length === 0 && (parsed.noOpen || parsed.open)) {
    usageError("--open and --no-open only modify the default command");
  }
  return parsed;
}

function usageError(message: string): never {
  console.error(`openx: ${message}`);
  console.error(USAGE);
  process.exit(2);
}

function isIpv4(value: string): boolean {
  const parts = value.split(".");
  return parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255);
}

function envPort(env: NodeJS.ProcessEnv): number | undefined {
  const raw = env.OPENX_PORT?.trim();
  if (!raw) return undefined;
  if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 65535) {
    console.error(`openx: ignoring OPENX_PORT=${raw}: not a port`);
    return undefined;
  }
  return Number(raw);
}

function envHost(env: NodeJS.ProcessEnv): string | undefined {
  const raw = env.OPENX_HOST?.trim();
  if (!raw) return undefined;
  if (!isIpv4(raw)) {
    console.error(`openx: ignoring OPENX_HOST=${raw}: not an IPv4 address`);
    return undefined;
  }
  return raw;
}

function envIdle(env: NodeJS.ProcessEnv): number | undefined {
  const raw = env.OPENX_IDLE?.trim();
  if (!raw) return undefined;
  if (!/^\d+$/.test(raw)) {
    console.error(`openx: ignoring OPENX_IDLE=${raw}: not a whole number of seconds`);
    return undefined;
  }
  return Number(raw);
}

function noOpenEnv(env: NodeJS.ProcessEnv): boolean {
  const raw = (env.OPENX_NO_OPEN ?? "").trim().toLowerCase();
  return raw === "1" || raw === "true";
}

/**
 * Returns the server record of a daemon that answers, starting one when none
 * does. A start-up flag that the running daemon cannot honour is an error: the
 * port never drifts, so a different explicit port means another daemon.
 */
async function ensureDaemon(
  paths: RuntimePaths,
  wanted: { port: number; host: string; idle: number; explicitPort?: number },
): Promise<ServerRecord | null> {
  const existing = readServerRecord(paths);
  if (existing && isProcessAlive(existing.pid) && (await ping(paths))) {
    if (wanted.explicitPort !== undefined && wanted.explicitPort !== existing.port) {
      console.error(
        `openx: the running daemon listens on ${existing.bind}:${existing.port}; run 'openx stop' to change it`,
      );
      return null;
    }
    return existing;
  }

  if (!acquireLock(paths)) {
    if (await waitForPing(paths, 5_000)) return readServerRecord(paths);
    console.error("openx: another openx is starting, retry in a moment");
    return null;
  }

  rotateLog(paths.log);
  const logFd = openSync(paths.log, "a", 0o600);
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    OPENX_RUNTIME_DIR: paths.dir,
    OPENX_DAEMON: "1",
    OPENX_PORT: String(wanted.port),
    OPENX_HOST: wanted.host,
    OPENX_IDLE: String(wanted.idle),
  };
  const child = Bun.spawn({
    cmd: daemonCommand(),
    env,
    stdio: ["ignore", logFd, logFd],
    detached: true,
  });
  child.unref();
  closeSync(logFd);

  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) break;
    if (await ping(paths)) {
      const started = readServerRecord(paths);
      if (started) return started;
    }
    await Bun.sleep(50);
  }
  console.error("openx: the daemon did not start");
  for (const line of logTail(paths.log, 5)) console.error(line);
  return null;
}

/** In dev runs the same script again; a compiled binary re-runs itself. */
function daemonCommand(): string[] {
  const entry = process.argv[1];
  if (entry && resolvePath(entry) === Bun.main) return [process.execPath, entry];
  return [process.execPath];
}

async function ping(paths: RuntimePaths): Promise<boolean> {
  try {
    const reply = await callDaemon(paths.socket, "ping", { timeoutMs: 1_000 });
    return reply.ok === true;
  } catch {
    return false;
  }
}

async function waitForPing(paths: RuntimePaths, milliseconds: number): Promise<boolean> {
  const deadline = Date.now() + milliseconds;
  while (Date.now() < deadline) {
    if (await ping(paths)) return true;
    await Bun.sleep(50);
  }
  return false;
}

function acquireLock(paths: RuntimePaths): boolean {
  try {
    mkdirSync(paths.lock, { mode: 0o700 });
  } catch {
    if (lockIsLive(paths.lock)) return false;
    // The starter is gone; a leftover lock must not block every later start.
    rmSync(paths.lock, { recursive: true, force: true });
    try {
      mkdirSync(paths.lock, { mode: 0o700 });
    } catch {
      return false;
    }
  }
  writeFileSync(join(paths.lock, "pid"), String(process.pid), { mode: 0o600 });
  writeFileSync(join(paths.lock, "start"), procStartTime(process.pid), { mode: 0o600 });
  return true;
}

function lockIsLive(lock: string): boolean {
  try {
    const pid = Number(readFileSync(join(lock, "pid"), "utf8").trim());
    if (!Number.isInteger(pid) || !isProcessAlive(pid)) return false;
    const recorded = readFileSync(join(lock, "start"), "utf8").trim();
    return recorded === "" || recorded === procStartTime(pid);
  } catch {
    return false;
  }
}

function rotateLog(logPath: string): void {
  try {
    renameSync(logPath, logPath + ".1");
  } catch {
    // no previous log
  }
}

function logTail(logPath: string, lines: number): string[] {
  try {
    return readFileSync(logPath, "utf8").trimEnd().split("\n").slice(-lines);
  } catch {
    return [];
  }
}

function handoff(url: string): void {
  const opener = process.platform === "darwin" ? "open" : "xdg-open";
  try {
    Bun.spawn({ cmd: [opener, url], stdio: ["ignore", "ignore", "ignore"], detached: true }).unref();
  } catch {
    // The URL is already on stdout; a missing opener is not an error.
  }
}

async function followLog(paths: RuntimePaths): Promise<number> {
  // Ticket 09 owns the full follower; this minimal tail keeps --attach honest.
  let offset = 0;
  const timer = setInterval(() => {
    try {
      const text = readFileSync(paths.log, "utf8");
      process.stderr.write(text.slice(offset));
      offset = text.length;
    } catch {}
  }, 250);
  return await new Promise<number>((resolve) => {
    process.on("SIGINT", () => {
      clearInterval(timer);
      resolve(0);
    });
  });
}

interface StatusData {
  app: string;
  version: string;
  pid: number;
  origin: string;
  bind: string;
  port: number;
  uptime: number;
  idle: number;
  remaining: number | null;
  entries: StatusEntry[];
}

interface CloseData {
  closed: { id: string; path: string }[];
  unknown: string[];
  stillServed: { id: string; path: string; by: string[] }[];
}

/** A read-only subcommand never prepares the runtime directory. */
async function statusCommand(): Promise<number> {
  const paths = runtimePaths(process.env);
  if (!readServerRecord(paths)) return noDaemon();
  let reply;
  try {
    reply = await callDaemon(paths.socket, "status", { timeoutMs: 2_000 });
  } catch (error) {
    return daemonCallFailed(error);
  }
  if (!reply.ok) {
    console.error(`openx: ${reply.error ?? "status failed"}`);
    return 1;
  }
  const data = reply.data as StatusData;
  // The header is human-readable; only the origin and the remaining budget are
  // read by anything mechanical. A null remaining means no window is running.
  const remaining = data.remaining === null ? "-" : `${data.remaining}s`;
  console.log(`openx ${data.version} · protocol ${reply.v}`);
  console.log(`pid ${data.pid} · bind ${data.bind}:${data.port}`);
  console.log(
    `origin ${data.origin} · uptime ${data.uptime}s · idle ${data.idle}s · remaining ${remaining}`,
  );
  for (const line of formatEntryLines(data.entries)) console.log(line);
  return 0;
}

async function closeCommand(ids: string[]): Promise<number> {
  if (ids.length === 0) usageError("close needs at least one entry id");
  const paths = runtimePaths(process.env);
  if (!readServerRecord(paths)) return noDaemon();
  let reply;
  try {
    reply = await callDaemon(paths.socket, "close", { data: { ids }, timeoutMs: 2_000 });
  } catch (error) {
    return daemonCallFailed(error);
  }
  if (!reply.ok) {
    console.error(`openx: ${reply.error ?? "close failed"}`);
    return 1;
  }
  const data = reply.data as CloseData;
  for (const entry of data.closed) console.log(`closed ${entry.id}\t${encodePath(entry.path)}`);
  for (const unknown of data.unknown) console.error(`openx: no such entry: ${unknown}`);
  // The token is not rotated, so a covered path survives under its other id.
  for (const entry of data.stillServed) {
    console.error(`openx: ${encodePath(entry.path)} is still served by ${entry.by.join(",")}`);
  }
  return data.unknown.length > 0 ? 1 : 0;
}

function noDaemon(): number {
  console.error("openx: no daemon is running");
  return 1;
}

function daemonCallFailed(error: unknown): number {
  const message = error instanceof Error ? error.message : String(error);
  if (message === "timeout") {
    console.error("openx: daemon is busy or not responding");
    return 1;
  }
  return noDaemon();
}

async function stopDaemon(): Promise<number> {
  const paths = runtimePaths(process.env);
  const record = readServerRecord(paths);
  if (!record) {
    console.log("openx: not running");
    return 0;
  }
  try {
    const reply = await callDaemon(paths.socket, "stop", { timeoutMs: 2_000 });
    if (reply.ok) return 0;
  } catch {
    // escalate to the recorded pid below
  }
  if (isProcessAlive(record.pid)) {
    try {
      process.kill(record.pid, "SIGTERM");
    } catch {}
  }
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    if (!isProcessAlive(record.pid)) return 0;
    await Bun.sleep(50);
  }
  console.error(`openx: daemon ${record.pid} did not exit`);
  return 1;
}