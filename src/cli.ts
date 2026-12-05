// The CLI: argument parsing, the daemon bootstrap, and the thin subcommands.
// It prints one bare URL per registered path and returns; the daemon lives on.

import { closeSync, openSync, readFileSync, realpathSync, renameSync, statSync } from "node:fs";
import { join, resolve as resolvePath } from "node:path";
import {
  DEFAULT_IDLE,
  DEFAULT_PORT,
  LOCK_WAIT_MS,
  PROTOCOL_VERSION,
  READY_TIMEOUT_MS,
  REGISTRATION_RESERVE_MS,
  START_BUDGET_MS,
  VERSION,
  Deadline,
  bindWarning,
  callDaemon,
  encodePath,
  formatEntryLines,
  isLoopbackAddress,
  isProcessAlive,
  isWildcardAddress,
  lanDiscovery,
  prepareRuntimeDir,
  procStartTime,
  readServerRecord,
  runtimePaths,
  tryAcquireLock,
  type LanDiscovery,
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
  // Only an explicit flag may conflict with a reachable daemon; the environment
  // supplies defaults, which yield to whatever is already listening.
  const explicit: ExplicitStart = {};
  if (parsed.port !== undefined) explicit.port = parsed.port;
  if (parsed.host !== undefined) explicit.host = parsed.host;
  else if (parsed.lan) explicit.host = "0.0.0.0";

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

  const deadline = new Deadline(START_BUDGET_MS);
  const record = await ensureDaemon(paths, { port, host, idle, explicit }, deadline);
  if (!record) return 1;

  // Registration gets whatever the start path left, never more than 10 s: the
  // reserve kept by the start path is exactly this step's floor.
  const registerBudget = deadline.slice(10_000, 0);
  if (registerBudget === null) {
    console.error("openx: start budget exhausted");
    printTail(paths.log);
    return 1;
  }
  const reply = await callDaemon(paths.socket, "register", {
    data: { paths: absolute },
    timeoutMs: Math.max(1, registerBudget),
  }).catch((error: Error) => ({ ok: false, error: error.message } as const));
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

  // A file that lands on a listener others can reach must say so, and a URL
  // chosen without a default route names the candidates that did not make it.
  const discovery: LanDiscovery = isWildcardAddress(record.bind)
    ? lanDiscovery()
    : { primary: null, extras: [] };
  for (const line of registrationNotes(record, discovery)) console.error(line);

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

/** The start-up flags the caller supplied itself, as opposed to a default. */
export interface ExplicitStart {
  port?: number;
  host?: string;
}

interface Wanted {
  port: number;
  host: string;
  idle: number;
  explicit: ExplicitStart;
}

/**
 * A reachable daemon owns the listener, so an explicit start-up flag it cannot
 * honour is an error naming what is actually listening. Defaults never conflict:
 * server.json is the only record of the port a reused daemon holds.
 */
export function startConflict(record: ServerRecord, explicit: ExplicitStart): string | null {
  const portDiffers = explicit.port !== undefined && explicit.port !== record.port;
  const hostDiffers = explicit.host !== undefined && explicit.host !== record.bind;
  if (!portDiffers && !hostDiffers) return null;
  return `openx: the running daemon listens on ${record.bind}:${record.port}; run 'openx stop' to change it`;
}

/** stderr lines for a registration, so a LAN listener is never silent. */
export function registrationNotes(record: ServerRecord, discovery: LanDiscovery): string[] {
  // A wildcard bind on a machine with no other IPv4 address advertises loopback,
  // and nothing outside this host can reach it: say nothing rather than lie.
  if (isLoopbackAddress(record.bind) || isLoopbackAddress(originHost(record.origin))) return [];
  const lines = [`openx: serving over LAN at ${record.origin}`];
  for (const extra of discovery.extras) lines.push(`openx: also reachable at http://${extra}:${record.port}`);
  return lines;
}

function originHost(origin: string): string {
  try {
    return new URL(origin).hostname;
  } catch {
    return "";
  }
}

/**
 * Returns the server record of a daemon that answers, starting one when none
 * does. Every step takes min(its own timeout, what the deadline leaves after
 * the registration reserve), so a slow lock wait cannot push the total past
 * the 15 s budget.
 */
async function ensureDaemon(paths: RuntimePaths, wanted: Wanted, deadline: Deadline): Promise<ServerRecord | null> {
  const existing = readServerRecord(paths);
  if (existing && isProcessAlive(existing.pid) && (await ping(paths))) {
    return acceptRecord(existing, wanted);
  }

  let waited = false;
  for (let step = 0; step < 3; step++) {
    if (deadline.remaining() <= 0) {
      console.error("openx: start budget exhausted");
      printTail(paths.log);
      return null;
    }
    const attempt = tryAcquireLock(paths);
    if (attempt.kind === "acquired") {
      return startDaemon(paths, wanted, attempt.nonce, deadline);
    }
    if (attempt.kind === "raced") {
      // Another waiter judged the same lock dead and moved it first: retry the
      // acquisition, it either finds the fresh lock busy or takes it over.
      await Bun.sleep(20);
      continue;
    }
    if (waited) {
      console.error("openx: another openx is starting, retry in a moment");
      return null;
    }
    const waitBudget = deadline.slice(LOCK_WAIT_MS, REGISTRATION_RESERVE_MS);
    if (waitBudget === null) {
      console.error("openx: start budget exhausted");
      printTail(paths.log);
      return null;
    }
    waited = true;
    const record = await waitForDaemon(paths, waitBudget);
    if (record) return acceptRecord(record, wanted);
    // Re-read the lock once: a starter that vanished is taken over above.
  }
  console.error("openx: another openx is starting, retry in a moment");
  return null;
}

/** A running daemon must match the requested port, and must speak our protocol. */
function acceptRecord(record: ServerRecord, wanted: Wanted): ServerRecord | null {
  if (record.protocol !== PROTOCOL_VERSION) {
    console.error("openx: daemon is from another version, run `openx stop`");
    return null;
  }
  const conflict = startConflict(record, wanted.explicit);
  if (conflict !== null) {
    console.error(conflict);
    return null;
  }
  return record;
}

async function startDaemon(
  paths: RuntimePaths,
  wanted: Wanted,
  nonce: string,
  deadline: Deadline,
): Promise<ServerRecord | null> {
  const readiness = deadline.slice(READY_TIMEOUT_MS, REGISTRATION_RESERVE_MS);
  if (readiness === null) {
    console.error("openx: start budget exhausted");
    printTail(paths.log);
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
    OPENX_LOCK_NONCE: nonce,
  };
  const child = Bun.spawn({
    cmd: daemonCommand(),
    env,
    stdio: ["ignore", logFd, logFd],
    detached: true,
  });
  child.unref();
  closeSync(logFd);

  const startedAt = Date.now();
  let diagnosed = false;
  while (Date.now() < startedAt + readiness) {
    if (child.exitCode !== null) break;
    if (await ping(paths, Math.min(1_000, Math.max(100, startedAt + readiness - Date.now())))) {
      const started = readServerRecord(paths);
      if (started && started.protocol === PROTOCOL_VERSION) {
        const warning = bindWarning(started.bind, originHost(started.origin));
        if (warning !== null) console.error(warning);
        return started;
      }
    }
    // A port held by someone else is visible before this child gives up, so the
    // diagnosis does not have to wait for the bind retries to run out.
    if (!diagnosed && Date.now() - startedAt >= 400) {
      const probe = await probeOpenx(wanted.host, wanted.port);
      if (portTakenByOther(probe, child.pid)) {
        diagnosed = true;
        return reportPortCollision(paths, wanted.port, probe);
      }
    }
    await Bun.sleep(50);
  }

  if (!diagnosed) {
    const probe = await probeOpenx(wanted.host, wanted.port);
    if (portTakenByOther(probe, child.pid)) return reportPortCollision(paths, wanted.port, probe);
  }
  console.error(`openx: the daemon did not start within ${START_BUDGET_MS / 1000} s`);
  printTail(paths.log);
  return null;
}

function portTakenByOther(probe: Probe, childPid: number | undefined): boolean {
  if (probe.kind === "other") return true;
  return probe.kind === "openx" && probe.identity.pid !== childPid;
}

/** In dev runs the same script again; a compiled binary re-runs itself. */
function daemonCommand(): string[] {
  const entry = process.argv[1];
  if (entry && resolvePath(entry) === Bun.main) return [process.execPath, entry];
  return [process.execPath];
}

async function ping(paths: RuntimePaths, timeoutMs = 1_000): Promise<boolean> {
  try {
    const reply = await callDaemon(paths.socket, "ping", { timeoutMs });
    return reply.ok === true;
  } catch {
    return false;
  }
}

async function waitForDaemon(paths: RuntimePaths, milliseconds: number): Promise<ServerRecord | null> {
  const until = Date.now() + milliseconds;
  while (Date.now() < until) {
    const timeout = Math.min(1_000, Math.max(100, until - Date.now()));
    if (await ping(paths, timeout)) {
      const record = readServerRecord(paths);
      if (record) return record;
    }
    await Bun.sleep(50);
  }
  return null;
}

// --- port-collision diagnosis --------------------------------------------
//
// Facts the caller actually has: its own server.json, whether that pid is
// alive, and what GET /__openx says on the port. Nothing here reaches into the
// other daemon's files.

export interface Identity {
  app: string;
  uid: number;
  pid: number;
  version: string;
}

export type Probe =
  | { kind: "openx"; identity: Identity }
  | { kind: "other" }
  | { kind: "none" };

export interface PortFacts {
  port: number;
  runtimeDir: string;
  record: ServerRecord | null;
  recordAlive: boolean;
  probe: Probe;
  uid: number;
}

export function diagnosePort(facts: PortFacts): string {
  if (facts.probe.kind === "openx") {
    const identity = facts.probe.identity;
    if (identity.uid !== facts.uid) {
      return `openx: port ${facts.port} is held by an openx daemon of uid ${identity.uid} (pid ${identity.pid}); pass --port or stop it as that user`;
    }
    if (facts.record && facts.recordAlive && facts.record.pid === identity.pid) {
      return `openx: port ${facts.port} is held by this runtime directory's own daemon (pid ${identity.pid}) but its socket does not answer; run 'openx stop' and retry`;
    }
    if (facts.record && facts.recordAlive && facts.record.pid !== identity.pid) {
      return `openx: port ${facts.port} is held by another openx daemon (pid ${identity.pid}) from a different runtime directory; align OPENX_RUNTIME_DIR or pass --port`;
    }
    return `openx: port ${facts.port} is held by an openx daemon (pid ${identity.pid}) whose runtime directory is gone; stop it with 'kill ${identity.pid}' or pass --port`;
  }
  if (facts.probe.kind === "other") {
    return `openx: port ${facts.port} is in use by a program that is not openx; pass --port`;
  }
  return `openx: the daemon could not start on port ${facts.port}; pass --port or check ${join(facts.runtimeDir, "openx.log")}`;
}

/** GET /__openx is the only identity a peer can report: no token, no entry. */
export async function probeOpenx(host: string, port: number, timeoutMs = 1_000): Promise<Probe> {
  const target = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`http://${target}:${port}/__openx`, {
      signal: controller.signal,
      redirect: "manual",
      proxy: "",
    } as RequestInit);
    const body = (await response.json().catch(() => null)) as Partial<Identity> | null;
    if (body && body.app === "openx" && typeof body.pid === "number" && typeof body.uid === "number") {
      return {
        kind: "openx",
        identity: { app: "openx", uid: body.uid, pid: body.pid, version: String(body.version ?? "") },
      };
    }
    return { kind: "other" };
  } catch {
    return { kind: "none" };
  } finally {
    clearTimeout(timer);
  }
}

function reportPortCollision(paths: RuntimePaths, port: number, probe: Probe): null {
  const record = readServerRecord(paths);
  console.error(
    diagnosePort({
      port,
      runtimeDir: paths.dir,
      record,
      recordAlive: record ? isProcessAlive(record.pid) : false,
      probe,
      uid: process.getuid?.() ?? 0,
    }),
  );
  printTail(paths.log);
  return null;
}

function rotateLog(logPath: string): void {
  try {
    renameSync(logPath, logPath + ".1");
  } catch {
    // no previous log
  }
}

function printTail(logPath: string): void {
  for (const line of logTail(logPath, 5)) console.error(line);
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

// --- stop -----------------------------------------------------------------

/**
 * IPC first; when the daemon cannot answer (a protocol mismatch, a dead
 * socket, a stalled render) the recorded pid is the fallback. A pid is only
 * signalled when it is provably still that daemon — /__openx must report the
 * same pid, or ps must still report the recorded start stamp.
 */
async function stopDaemon(): Promise<number> {
  const paths = runtimePaths(process.env);
  const record = readServerRecord(paths);
  if (!record) {
    console.log("openx: not running");
    return 0;
  }
  try {
    const reply = await callDaemon(paths.socket, "stop", { timeoutMs: 2_000 });
    if (reply.ok) {
      await waitGone(record.pid, 2_000);
      return 0;
    }
  } catch {
    // escalate to the recorded pid below
  }
  return stopByPid(record);
}

async function stopByPid(record: ServerRecord): Promise<number> {
  if (!isProcessAlive(record.pid)) return 0;
  if (!(await stillThatDaemon(record))) {
    console.error(
      `openx: cannot verify that pid ${record.pid} is still the openx daemon; run: kill ${record.pid}`,
    );
    return 1;
  }
  try {
    process.kill(record.pid, "SIGTERM");
  } catch {
    return 0;
  }
  if (await waitGone(record.pid, 5_000)) return 0;
  try {
    process.kill(record.pid, "SIGKILL");
  } catch {}
  if (await waitGone(record.pid, 1_000)) return 0;
  console.error(`openx: daemon ${record.pid} did not exit`);
  return 1;
}

async function stillThatDaemon(record: ServerRecord): Promise<boolean> {
  const probe = await probeOpenx(record.bind, record.port);
  if (
    probe.kind === "openx" &&
    probe.identity.pid === record.pid &&
    probe.identity.uid === (process.getuid?.() ?? 0)
  ) {
    return true;
  }
  if (record.startedAt === "") return false;
  const current = procStartTime(record.pid);
  return current !== "" && current === record.startedAt;
}

async function waitGone(pid: number, milliseconds: number): Promise<boolean> {
  const until = Date.now() + milliseconds;
  while (Date.now() < until) {
    if (!isProcessAlive(pid)) return true;
    await Bun.sleep(50);
  }
  return !isProcessAlive(pid);
}