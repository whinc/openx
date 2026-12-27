// The CLI: argument parsing, the daemon bootstrap, and the thin subcommands.
// It prints one bare URL per registered path and returns; the daemon lives on.

import {
  closeSync,
  fstatSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  statSync,
} from "node:fs";
import { dirname, join, resolve as resolvePath } from "node:path";
import {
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
  entryUrlFor,
  formatEntryLines,
  type EntryLinesStyle,
  isIpv4Literal,
  isLoopbackAddress,
  isProcessAlive,
  isWildcardAddress,
  lanDiscovery,
  writeModeWarning,
  parseEnvelopes,
  prepareRuntimeDir,
  procStartTime,
  readServerRecord,
  runtimePaths,
  tryAcquireLock,
  type Envelope,
  type LanDiscovery,
  type RuntimePaths,
  type ServerRecord,
  type StatusEntry,
} from "./shared.ts";
import {
  STATE_FORMAT,
  readPersistedState,
  removePersistedState,
  stateFileFor,
  stateMatches,
  toPersistedEntry,
  writePersistedState,
  type PersistedState,
} from "./state.ts";
import { loadConfig } from "./config.ts";
import { runPreOpenHooks, startPostOpenHooks } from "./hooks.ts";
import { installChannel, installedMatchesTag, isNewer, tagFromLocation } from "./upgrade.ts";

export interface Parsed {
  paths: string[];
  idle?: number;
  port?: number;
  host?: string;
  lan: boolean;
  noOpen: boolean;
  open: boolean;
  disableWrite: boolean;
  attach: boolean;
  all: boolean;
  version: boolean;
  help: boolean;
  subcommand?: "stop" | "status" | "ls" | "url" | "close" | "restart" | "upgrade";
  ids: string[];
}

const SUBCOMMANDS = ["stop", "status", "ls", "url", "close", "restart", "upgrade"] as const;
type Subcommand = (typeof SUBCOMMANDS)[number];

function isSubcommand(arg: string): arg is Subcommand {
  return (SUBCOMMANDS as readonly string[]).includes(arg);
}

const USAGE = `Usage: openx [options] <path...>
       openx status | ls | url <id> | close <id...|--all> | stop | restart | upgrade

Turn a local file or directory into a temporary local URL and print it.
An http:, https: or file: URL skips the daemon and opens directly in the browser.
One daemon serves every path; a session is released after --idle seconds without
activity and opening its link restores it automatically.

Options:
  --idle <seconds>  release sessions after this long with no activity (0 disables; default 600)
  --port <port>     daemon port (default 8087)
  --host <addr>     bind address (default 127.0.0.1)
  --lan             shorthand for --host 0.0.0.0
  --no-open         print the URL without opening a browser
  --open            open a browser even when OPENX_NO_OPEN is set
  --disable-write   register the paths read-only even when write mode is on
  -f, --attach      follow the daemon log instead of opening a browser
  --version         print the version
  --help            print this help

Config (~/.openx/config.toml, read at daemon start; edits need openx restart; [hooks] is read on each open):
  idle = 600        release sessions after this long with no activity (0 disables)
  theme = "auto"    light, dark or auto
  language = "en"   interface language: en or zh-CN
  write = false       enable file-tree writes on directory entries
  gitignore = false   hide entries matched by .gitignore rules
  hide_hidden = false hide dotfiles and dotfolders
  [hooks]             optional pre_open / post_open commands run around opening a path:
                      [[hooks.pre_open]]
                      command = "script $OPENX_PATH"   # run through /bin/sh -c
                      match = "*.md"                  # optional file-name glob
                      timeout = 10                    # optional seconds (pre_open)

Subcommands:
  status            daemon state plus one line per entry
  ls                just the entry lines
  url <id>          the entry's canonical URL, token included
  close <id...>     revoke entries; a path another entry covers stays served
  close --all       revoke every entry; the daemon and its token stay up
  stop              shut the daemon down and revoke every saved link
  restart           restart the daemon, keeping ids, tokens and links
  upgrade           install the latest release, then restart the daemon

Only a generated page keeps its session active while it is visible: Markdown, a
directory page, a code or text file, a csv table, an svg wrapper or a notebook.
A PDF, an image or a video does not. Opening a released session's link restores
it (or shows the release page if its path is gone); a closed link is permanently
revoked.
A file entry serves its parent directory by name (unlistable) so a document's
sibling images resolve. Ctrl-C during --attach only detaches.

Four open pages share the daemon's four change streams; a fifth page polls every
5 s instead. An occluded window still counts as visible: only a hidden tab or a
minimised window releases its stream, which is what lets the session release.
Binding belongs to the daemon: --host and --lan decide it when this command
starts one, and a later registration inherits the listener it finds.

Write mode is off by default. With write = true, directory entries become
writable; file entries and entries registered with --disable-write stay
read-only (re-running plain openx on a path keeps the marker; close it first to
lift it). Writes are confined to the registered directory root: realpath checks,
no symlink following, edits through a temp file plus rename, and deletes go to
the system trash. A writable daemon bound to a non-loopback address warns at
start-up: anyone on the network can modify files over plaintext HTTP, and a
served HTML page shares the origin token and can call the write endpoints.`;

/**
 * Orange on a terminal so a warning reads as a warning. A redirected stderr, a
 * dumb terminal or NO_COLOR keeps the plain line that scripts and tests match
 * on. `colored` is a parameter so a test can check both forms without a pty.
 */
export function warningLine(text: string, colored: boolean = colorWarnings()): string {
  return colored ? `\x1b[38;5;208m${text}\x1b[0m` : text;
}

/**
 * A note is not a failure. The runtime paints every `console.error` red on a
 * terminal, so a note goes straight to stderr and only dims itself, and a
 * reachability remark never reads as an error.
 */
export function noteLine(text: string, colored: boolean = colorWarnings()): string {
  return colored ? `\x1b[38;5;244m${text}\x1b[0m` : text;
}

function note(text: string): void {
  process.stderr.write(noteLine(text) + "\n");
}

function colorWarnings(): boolean {
  return process.stderr.isTTY === true && process.env.TERM !== "dumb" && !process.env.NO_COLOR;
}

/**
 * The entry lines a terminal gets: aligned columns, colored unless NO_COLOR is
 * set. A pipe or a file keeps the tab shape that scripts and the tests parse.
 */
function entryLinesStyle(): EntryLinesStyle {
  if (process.stdout.isTTY !== true || process.env.TERM === "dumb") return {};
  return { pretty: true, width: process.stdout.columns ?? 0, color: !process.env.NO_COLOR };
}

export async function main(argv: string[]): Promise<number> {
  let parsed: Parsed;
  try {
    parsed = parseArguments(argv);
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    console.error(`openx: ${error.message}`);
    console.error(USAGE);
    return 2;
  }
  if (parsed.version) {
    printVersion();
    return 0;
  }
  if (parsed.help) {
    console.log(USAGE);
    return 0;
  }
  // A subcommand ignores every start-up flag: it talks to whichever daemon the
  // runtime directory holds, and an exported OPENX_PORT must not reach it.
  if (parsed.subcommand === "stop") return stopDaemon();
  if (parsed.subcommand === "status") return statusCommand();
  if (parsed.subcommand === "ls") return lsCommand();
  if (parsed.subcommand === "url") return urlCommand(parsed.ids[0]!);
  if (parsed.subcommand === "close") return closeCommand(parsed.ids, parsed.all);
  if (parsed.subcommand === "restart") return restartCommand();
  if (parsed.subcommand === "upgrade") return upgradeCommand();
  // A URL is not a path to register: hand it straight to the browser and skip
  // the daemon entirely, so nothing is served or stored for it.
  const targets = parsed.paths.filter(isBrowsableUrl);
  const localPaths = parsed.paths.filter((path) => !isBrowsableUrl(path));
  if (targets.length > 0 && localPaths.length === 0) {
    await openTargets(targets, parsed);
    return 0;
  }
  parsed.paths = localPaths;
  if (parsed.paths.length === 0) {
    // An empty daemon is a listener with no purpose, so neither of these starts
    // one: they either apply to a daemon that exists or they fail.
    if (parsed.attach) return attachOnly();
    if (parsed.idle !== undefined) return setIdleOnly(parsed.idle);
    // Asking for nothing is a usage error, but the help is not an error message.
    console.log(USAGE);
    return 2;
  }

  const runtimeEnv = process.env;
  const preferences = loadConfig(runtimeEnv);
  for (const warning of preferences.warnings) note(warning);
  const paths = runtimePaths(runtimeEnv);
  prepareRuntimeDir(paths);

  const port = parsed.port ?? envPort(runtimeEnv) ?? DEFAULT_PORT;
  const host = parsed.host ?? (parsed.lan ? "0.0.0.0" : envHost(runtimeEnv) ?? "127.0.0.1");
  const idle = parsed.idle ?? envIdle(runtimeEnv) ?? preferences.config.idle;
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

  // pre_open hooks run after every path validated and before anything is
  // registered, so a script can rewrite the file the URL will serve. A failure
  // is reported on stderr and never stops the open.
  for (const path of absolute) {
    await runPreOpenHooks(preferences.config.hooks, path, note, runtimeEnv);
  }

  // Mixed targets open only after every local path validated, so one bad path
  // still aborts without any side effect.
  if (targets.length > 0) await openTargets(targets, parsed);

  const deadline = new Deadline(START_BUDGET_MS);
  const wanted: Wanted = { port, host, idle, write: preferences.config.write, explicit };
  let started = await ensureDaemon(paths, wanted, deadline);
  if (!started) return 1;

  // An explicit --idle applies to whatever daemon answers, not only to one this
  // invocation spawns: on a cold start it is already the spawn default, and the
  // op only restarts the window, which the table asks for either way.
  if (parsed.idle !== undefined) {
    const applied = await applyIdle(paths, parsed.idle);
    if (applied !== 0) return applied;
  }

  let reply: Envelope | null = null;
  for (let attempt = 0; attempt < 2 && reply === null; attempt++) {
    // Registration gets whatever the start path left, never more than 10 s: the
    // reserve kept by the start path is exactly this step's floor.
    const registerBudget = deadline.slice(10_000, 0);
    if (registerBudget === null) {
      console.error("openx: start budget exhausted");
      printTail(paths.log);
      return 1;
    }
    try {
      reply = await callDaemon(paths.socket, "register", {
        data: { paths: absolute, disableWrite: parsed.disableWrite },
        timeoutMs: Math.max(1, registerBudget),
      });
    } catch (error) {
      // A register is slow for a reason of its own — arming a recursive watcher
      // — so a timeout says so instead of borrowing the "busy" wording.
      const message = error instanceof Error ? error.message : String(error);
      if (message === "timeout") {
        console.error(
          "openx: the daemon did not answer the registration in time; the entry may exist, check `openx status`",
        );
        return 1;
      }
      // A connect failure also covers a daemon that reached its idle window
      // between the probe and this request. Probe and start once more inside
      // what the deadline has left; with nothing left, the original failure is
      // reported rather than retried.
      if (attempt > 0 || deadline.remaining() <= 0) {
        console.error(`openx: ${message}`);
        return 1;
      }
      const again = await ensureDaemon(paths, wanted, deadline);
      if (!again) {
        console.error(`openx: ${message}`);
        return 1;
      }
      started = again;
    }
  }
  if (reply === null) {
    console.error("openx: registration failed");
    return 1;
  }
  const record = started.record;
  if (!reply.ok) {
    console.error(`openx: ${reply.error ?? "registration failed"}`);
    return 1;
  }
  const entries = (reply.data as { entries: { url: string; path: string; reused?: boolean }[] }).entries;
  for (const entry of entries) {
    console.log(entry.url);
    // A path folded into a directory entry is not a new entry of its own.
    if (entry.reused) note(`reused: ${entry.path}`);
  }

  // A file that lands on a listener others can reach must say so, and a URL
  // chosen without a default route names the candidates that did not make it.
  const discovery: LanDiscovery = isWildcardAddress(record.bind)
    ? lanDiscovery()
    : { primary: null, extras: [] };
  for (const line of registrationNotes(record, discovery)) note(line);

  // A follower is watching the log, not the page, so --attach takes the place
  // of the browser handoff rather than adding to it.
  const openBrowser =
    !parsed.attach && !parsed.noOpen && (parsed.open || !noOpenEnv(runtimeEnv));
  if (openBrowser) await Promise.all(entries.map((entry) => handoff(entry.url)));
  for (const path of absolute) startPostOpenHooks(preferences.config.hooks, path, runtimeEnv);
  if (parsed.attach) return followLog(paths, started.started);
  return 0;
}

function parseArguments(argv: string[]): Parsed {
  const parsed: Parsed = {
    paths: [],
    lan: false,
    noOpen: false,
    open: false,
    disableWrite: false,
    attach: false,
    all: false,
    version: false,
    help: false,
    ids: [],
  };
  let positionalOnly = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (positionalOnly) {
      if (takesIds(parsed.subcommand)) parsed.ids.push(arg);
      else parsed.paths.push(arg);
      continue;
    }
    if (arg === "--") {
      positionalOnly = true;
      continue;
    }
    if (!arg.startsWith("-") || arg === "-") {
      if (parsed.paths.length === 0 && parsed.subcommand === undefined && isSubcommand(arg)) {
        parsed.subcommand = arg;
      } else if (takesIds(parsed.subcommand)) {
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
      case "--all":
        parsed.all = true;
        break;
      case "--disable-write":
        parsed.disableWrite = true;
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
        if (value === undefined || !isIpv4Literal(value)) {
          usageError(`invalid --host value: ${value ?? "(missing)"}`);
        }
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
  if (parsed.subcommand === "url" && parsed.ids.length !== 1) {
    usageError("url needs exactly one entry id");
  }
  if (parsed.all && parsed.subcommand !== "close") {
    usageError("--all only applies to close");
  }
  if (parsed.all && parsed.ids.length > 0) {
    usageError("close --all takes no entry ids");
  }
  if (parsed.subcommand === "close" && !parsed.all && parsed.ids.length === 0) {
    usageError("close needs at least one entry id, or --all");
  }
  const registersPaths = parsed.paths.some((path) => !isBrowsableUrl(path));
  if (!registersPaths && parsed.subcommand === undefined && (parsed.lan || parsed.port !== undefined || parsed.host !== undefined)) {
    usageError("--lan, --host and --port need at least one path to register");
  }
  if (parsed.disableWrite && parsed.subcommand !== undefined) {
    usageError("--disable-write only applies to registering paths");
  }
  if (parsed.disableWrite && !registersPaths) {
    usageError("--disable-write needs at least one path to register");
  }
  if (parsed.paths.length === 0 && (parsed.noOpen || parsed.open)) {
    usageError("--open and --no-open only modify the default command");
  }
  return parsed;
}

function takesIds(subcommand: Subcommand | undefined): boolean {
  return subcommand === "url" || subcommand === "close";
}

/**
 * A usage error is thrown, not printed and exited: the parser has no business
 * ending the process, and main() is the one place that owns the exit code.
 */
class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

function usageError(message: string): never {
  throw new UsageError(message);
}

function envPort(env: NodeJS.ProcessEnv): number | undefined {
  const raw = env.OPENX_PORT?.trim();
  if (!raw) return undefined;
  if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 65535) {
    note(`openx: ignoring OPENX_PORT=${raw}: not a port`);
    return undefined;
  }
  return Number(raw);
}

function envHost(env: NodeJS.ProcessEnv): string | undefined {
  const raw = env.OPENX_HOST?.trim();
  if (!raw) return undefined;
  if (!isIpv4Literal(raw)) {
    note(`openx: ignoring OPENX_HOST=${raw}: not an IPv4 address`);
    return undefined;
  }
  return raw;
}

function envIdle(env: NodeJS.ProcessEnv): number | undefined {
  const raw = env.OPENX_IDLE?.trim();
  if (!raw) return undefined;
  const seconds = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(seconds)) {
    note(`openx: ignoring OPENX_IDLE=${raw}: not a whole number of seconds`);
    return undefined;
  }
  return seconds;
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
  write: boolean;
  explicit: ExplicitStart;
  /** A restart hands the daemon the state file to resume from. */
  restore?: string;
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

interface Started {
  record: ServerRecord;
  /** True when this invocation spawned it, which is what the log tail needs. */
  started: boolean;
}

/** How many times the start path may look at the lock before giving up. */
const START_ROUNDS = 3;

/**
 * Returns the record of a daemon that answers, starting one when none does.
 * Every step takes min(its own timeout, what the deadline leaves after the
 * registration reserve), so a slow lock wait cannot push the total past the
 * 15 s budget.
 */
async function ensureDaemon(paths: RuntimePaths, wanted: Wanted, deadline: Deadline): Promise<Started | null> {
  const existing = readServerRecord(paths);
  if (existing && isProcessAlive(existing.pid) && (await ping(paths))) {
    return reuse(acceptRecord(existing, wanted));
  }

  let waited = false;
  for (let round = 0; round < START_ROUNDS; round++) {
    if (deadline.remaining() <= 0) {
      console.error("openx: start budget exhausted");
      printTail(paths.log);
      return null;
    }
    const attempt = tryAcquireLock(paths);
    if (attempt.kind === "acquired") {
      const record = await startDaemon(paths, wanted, attempt.nonce, deadline);
      return record ? { record, started: true } : null;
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
    if (record) return reuse(acceptRecord(record, wanted));
    // Re-read the lock once: a starter that vanished is taken over above.
  }
  console.error("openx: another openx is starting, retry in a moment");
  return null;
}

function reuse(record: ServerRecord | null): Started | null {
  return record ? { record, started: false } : null;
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
  const stateFile = stateFileFor();
  if (stateFile) {
    env.OPENX_STATE_FILE = stateFile;
    const saved = readPersistedState(stateFile);
    if (saved && !stateMatches(saved, { runtimeDir: paths.dir, bind: wanted.host, port: wanted.port })) {
      console.error(
        warningLine(
          `openx: saved links belong to ${saved.bind}:${saved.port}; this daemon starts without them`,
        ),
      );
    }
  }
  if (wanted.restore) env.OPENX_RESTORE = wanted.restore;
  // A restart's new daemon may speak a newer protocol than this CLI (the
  // upgrade that replaced it): the token it was told to resume is the proof
  // that this is the process we started for that state.
  const restoreToken = wanted.restore ? readPersistedState(wanted.restore)?.token ?? null : null;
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
      if (
        started &&
        (started.protocol === PROTOCOL_VERSION ||
          (restoreToken !== null && started.token === restoreToken))
      ) {
        const warning = bindWarning(started.bind, originHost(started.origin));
        if (warning !== null) console.error(warning);
        const writeWarning = writeModeWarning(started.bind, wanted.write);
        if (writeWarning !== null) console.error(writeWarning);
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

async function openTargets(targets: string[], parsed: Parsed): Promise<void> {
  for (const target of targets) {
    console.log(target);
    const openBrowser =
      !parsed.attach && !parsed.noOpen && (parsed.open || !noOpenEnv(process.env));
    if (openBrowser) await handoff(target);
  }
}

function isBrowsableUrl(arg: string): boolean {
  try {
    const { protocol } = new URL(arg);
    return protocol === "http:" || protocol === "https:" || protocol === "file:";
  } catch {
    return false;
  }
}

/** The opener normally exits at once; a child still running after this has launched. */
const OPENER_SETTLE_MS = 750;

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

async function handoff(url: string): Promise<void> {
  const opener = process.platform === "darwin" ? "open" : "xdg-open";
  let child: Bun.Subprocess<"ignore", "ignore", "pipe">;
  try {
    child = Bun.spawn({
      cmd: [opener, url],
      stdio: ["ignore", "ignore", "pipe"],
      detached: true,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    note(`openx: could not open the browser: ${oneLine(message) || "opener not found"}`);
    return;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const code = await Promise.race([
    child.exited,
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), OPENER_SETTLE_MS);
    }),
  ]);
  if (timer !== undefined) clearTimeout(timer);
  if (code === null) {
    child.unref();
    void child.stderr.cancel().catch(() => {});
    return;
  }
  if (code === 0) {
    void child.stderr.cancel().catch(() => {});
    return;
  }
  const raw = await new Response(child.stderr).text().catch(() => "");
  const reason = oneLine(raw);
  note(`openx: could not open the browser: ${reason || `${opener} exited with code ${code}`}`);
}

// --- following the log ----------------------------------------------------

/**
 * The follower holds an `attach` connection, which the daemon counts as
 * activity, and reads the log by name: a rotation renames the file we hold, so
 * the name's inode is what says 'reopen', and a truncation is a size below the
 * offset already consumed.
 */
export class LogTail {
  private fd: number | null = null;
  private ino = -1;
  private offset = 0;

  constructor(private readonly path: string, fromStart: boolean) {
    this.open(fromStart ? 0 : this.size());
  }

  /** Everything appended since the last call, as zero or more chunks. */
  poll(): string[] {
    const chunks: string[] = [];
    const stat = this.statByName();
    if (stat === null) return chunks;
    if (this.fd === null) {
      this.open(0);
    } else if (stat.ino !== this.ino) {
      // The rotation renamed our file and opened a new one: drain the old
      // descriptor first so its last lines are not lost.
      const rest = this.readAvailable();
      if (rest) chunks.push(rest);
      this.close();
      this.open(0);
    } else if (stat.size < this.offset) {
      this.offset = 0;
    }
    const fresh = this.readAvailable();
    if (fresh) chunks.push(fresh);
    return chunks;
  }

  close(): void {
    if (this.fd === null) return;
    try {
      closeSync(this.fd);
    } catch {}
    this.fd = null;
  }

  private open(offset: number): void {
    try {
      this.fd = openSync(this.path, "r");
      this.ino = fstatSync(this.fd).ino;
      this.offset = offset;
    } catch {
      this.fd = null;
      this.ino = -1;
      this.offset = 0;
    }
  }

  private statByName(): { ino: number; size: number } | null {
    try {
      const stat = statSync(this.path);
      return { ino: stat.ino, size: stat.size };
    } catch {
      return null;
    }
  }

  private size(): number {
    return this.statByName()?.size ?? 0;
  }

  private readAvailable(): string {
    if (this.fd === null) return "";
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let text = "";
    for (;;) {
      let read: number;
      try {
        read = readSync(this.fd, buffer, 0, buffer.length, this.offset);
      } catch {
        return text;
      }
      if (read <= 0) break;
      text += buffer.toString("utf8", 0, read);
      this.offset += read;
    }
    return text;
  }
}

interface Attachment {
  /** Resolves when the daemon drops the connection, which means it exited. */
  closed: Promise<void>;
  detach(): void;
}

/** One held `attach` connection: the daemon counts it as activity. */
function holdAttach(socketPath: string, timeoutMs = 2_000): Promise<Attachment> {
  return new Promise<Attachment>((resolve, reject) => {
    const requestId = crypto.randomUUID();
    let buffer = "";
    let settled = false;
    let peer: { write(data: string): void; end(): void } | null = null;
    let onClosed: () => void = () => {};
    const closed = new Promise<void>((done) => {
      onClosed = done;
    });

    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        peer?.end();
      } catch {}
      onClosed();
      reject(error);
    };
    const timer = setTimeout(() => fail(new Error("timeout")), timeoutMs);

    Bun.connect({
      unix: socketPath,
      socket: {
        open(socket) {
          peer = socket;
          socket.write(JSON.stringify({ v: PROTOCOL_VERSION, id: requestId, op: "attach" }) + "\n");
        },
        data(socket, chunk) {
          buffer += chunk.toString();
          const parsed = parseEnvelopes(buffer);
          buffer = parsed.rest;
          const hit = parsed.messages.find((message) => message.id === requestId);
          if (!hit || settled) return;
          if (!hit.ok) {
            fail(new Error(hit.error ?? "the daemon refused the attach"));
            return;
          }
          settled = true;
          clearTimeout(timer);
          resolve({
            closed,
            detach() {
              try {
                socket.end();
              } catch {}
            },
          });
        },
        error(_socket, error) {
          fail(error instanceof Error ? error : new Error(String(error)));
        },
        close() {
          if (!settled) fail(new Error("the daemon closed the connection"));
          else onClosed();
        },
      },
    }).catch((error: unknown) => fail(error instanceof Error ? error : new Error(String(error))));
  });
}

/**
 * Follows the log to stderr until Ctrl-C detaches (0) or the daemon exits (0).
 * The held attach connection is what keeps the daemon from idling out.
 */
async function followLog(paths: RuntimePaths, fromStart: boolean): Promise<number> {
  let attachment: Attachment;
  try {
    attachment = await holdAttach(paths.socket);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (message === "timeout") {
      console.error("openx: daemon is busy or not responding");
      return 1;
    }
    console.error(`openx: ${message}`);
    return 1;
  }
  let stop = false;
  let gone = false;
  const onSignal = () => {
    stop = true;
  };
  process.on('SIGINT', onSignal);
  process.on('SIGTERM', onSignal);
  void attachment.closed.then(() => {
    gone = true;
  });
  const tail = new LogTail(paths.log, fromStart);
  try {
    while (!stop && !gone) {
      await Bun.sleep(120);
      for (const chunk of tail.poll()) process.stderr.write(chunk);
    }
    for (const chunk of tail.poll()) process.stderr.write(chunk);
  } finally {
    tail.close();
    attachment.detach();
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
  }
  if (!stop) process.stderr.write("\nopenx: the daemon exited; stopped following\n");
  return 0;
}

/** --attach with no paths: follow whatever daemon already answers, never start one. */
async function attachOnly(): Promise<number> {
  const paths = runtimePaths(process.env);
  const record = readServerRecord(paths);
  if (!record || !(await ping(paths))) {
    console.error("openx: no daemon is running — --attach needs one to follow");
    return 1;
  }
  return followLog(paths, false);
}

/** --idle with no paths: apply the window to the daemon that is already up. */
async function setIdleOnly(seconds: number): Promise<number> {
  const paths = runtimePaths(process.env);
  if (!readServerRecord(paths)) return noDaemon("nothing to apply --idle to");
  return applyIdle(paths, seconds);
}

/** The set-idle op restarts the window from the moment it is applied. */
async function applyIdle(paths: RuntimePaths, seconds: number): Promise<number> {
  try {
    const reply = await callDaemon(paths.socket, "set-idle", { data: { seconds }, timeoutMs: 2_000 });
    if (reply.ok) return 0;
    console.error(`openx: ${reply.error ?? "set-idle failed"}`);
    return 1;
  } catch (error) {
    return daemonCallFailed(error);
  }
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
  /** Present on daemons that know about persistence; null means runtime only. */
  state?: string | null;
  /** Daemon-wide write mode; absent on older daemons (effectively off). */
  write?: boolean;
  entries: StatusEntry[];
}

interface CloseData {
  closed: { id: string; path: string }[];
  unknown: string[];
  stillServed: { id: string; path: string; by: string[] }[];
}

type StatusLookup =
  | { kind: "ok"; record: ServerRecord; data: StatusData }
  | { kind: "fail"; code: number };

/**
 * The status call every query subcommand starts from: it confirms the daemon
 * answers and gives the entry lines, so status, ls and url cannot disagree.
 * A read-only subcommand never prepares the runtime directory.
 */
async function fetchStatus(): Promise<StatusLookup> {
  const paths = runtimePaths(process.env);
  const record = readServerRecord(paths);
  if (!record) return { kind: "fail", code: noDaemon() };
  let reply: Envelope;
  try {
    reply = await callDaemon(paths.socket, "status", { timeoutMs: 2_000 });
  } catch (error) {
    return { kind: "fail", code: daemonCallFailed(error) };
  }
  if (!reply.ok) {
    console.error(`openx: ${reply.error ?? "status failed"}`);
    return { kind: "fail", code: 1 };
  }
  const data = reply.data as StatusData;
  // The record was read before the call. A daemon that exited and was replaced
  // in between answers with a new pid and a new token, and a URL built from the
  // old record would carry an expired token; take the record that matches what
  // actually answered, or say so.
  if (data.pid !== record.pid) {
    const fresh = readServerRecord(paths);
    if (!fresh || fresh.pid !== data.pid) {
      console.error("openx: the daemon restarted; retry the command");
      return { kind: "fail", code: 1 };
    }
    return { kind: "ok", record: fresh, data };
  }
  return { kind: "ok", record, data };
}

/**
 * Restarting keeps what the daemon was serving: the CLI snapshots the registry
 * and token, stops the old process, and starts the new one with OPENX_RESTORE.
 * The old URLs keep working because ids, token and origin all survive.
 */
async function restartCommand(): Promise<number> {
  const preferences = loadConfig(process.env);
  for (const warning of preferences.warnings) note(warning);
  const paths = runtimePaths(process.env);
  const record = readServerRecord(paths);
  if (!record || !recordAlive(record)) {
    console.log("openx: not running");
    return 0;
  }
  const status = await fetchStatus();
  if (status.kind === "fail") return status.code;
  const data = status.data;
  const stateFile = stateFileFor();
  const transient = stateFile === null;
  const target = stateFile ?? join(paths.dir, "restore.json");
  const snapshot: PersistedState = {
    format: STATE_FORMAT,
    version: VERSION,
    protocol: PROTOCOL_VERSION,
    runtimeDir: paths.dir,
    token: status.record.token,
    origin: data.origin,
    bind: data.bind,
    port: data.port,
    idle: data.idle,
    // An older daemon may predate a field; a missing one has a safe default.
    entries: data.entries.map(toPersistedEntry),
  };
  for (const entry of data.entries) {
    if (entry.missing) {
      console.error(warningLine(`openx: ${entry.path} is gone; its link will answer 404`));
    }
  }

  const stopped = await stopDaemon(true);
  if (stopped !== 0) return stopped;
  // Written after the stop: an explicit stop deletes the persistent state, so
  // the snapshot has to be the thing the new daemon resumes from.
  try {
    writePersistedState(target, snapshot);
  } catch (error) {
    console.error(
      `openx: could not save the state to restart from: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  }

  const deadline = new Deadline(START_BUDGET_MS);
  const idle = envIdle(process.env) ?? preferences.config.idle;
  const started = await ensureDaemon(
    paths,
    { port: data.port, host: data.bind, idle, write: preferences.config.write, explicit: {}, restore: target },
    deadline,
  );
  if (!started) {
    if (transient) removePersistedState(target);
    console.error(
      transient
        ? "openx: restart failed; the previous links were revoked"
        : "openx: restart failed; the saved state is kept and the next start restores it",
    );
    return 1;
  }
  if (transient) removePersistedState(target);
  if (!started.started) {
    console.error(warningLine("openx: another daemon answered the port; the links were not restored"));
    return 1;
  }
  if (started.record.token !== status.record.token) {
    console.error("openx: the new daemon did not resume the saved links; they were revoked");
    return 1;
  }
  const count = data.entries.length;
  console.log(
    `openx ${started.record.version} · restarted ${count} ${count === 1 ? "entry" : "entries"} on ${started.record.origin}`,
  );
  return 0;
}

async function upgradeCommand(): Promise<number> {
  const channel = installChannel(import.meta.dir, realpathSync(process.execPath));
  if (channel.kind === "homebrew") {
    console.error("openx: this copy is managed by Homebrew; upgrade with brew upgrade openx");
    return 1;
  }
  if (channel.kind === "unsupported") {
    console.error(`openx: ${channel.detail}`);
    console.error(
      "openx: upgrade by hand with bun install -g github:whinc/openx, or install.sh from the latest release",
    );
    return 1;
  }

  let tag: string | null;
  try {
    const latest = await fetch("https://github.com/whinc/openx/releases/latest", {
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    });
    tag = tagFromLocation(latest.headers.get("location"));
  } catch {
    console.error("openx: could not reach GitHub; check the network and retry");
    return 1;
  }
  if (tag === null) {
    console.error("openx: could not read the latest release tag from GitHub");
    return 1;
  }

  if (tag.replace(/^v/, "") === VERSION) {
    console.log(`openx ${VERSION} is the latest (${tag})`);
    return alignDaemon(VERSION);
  }
  if (!isNewer(tag, VERSION)) {
    console.log(`openx ${VERSION} is newer than the latest release (${tag})`);
    return alignDaemon(VERSION);
  }

  const installed =
    channel.kind === "bun-global"
      ? await installFromBun(tag)
      : await installBinary(tag, channel.dir);
  if (installed === null) return 1;
  console.log(`openx ${VERSION} → ${installed}`);
  return alignDaemon(installed);
}

/** Restart a running daemon that is older than the copy just installed. */
async function alignDaemon(target: string): Promise<number> {
  const paths = runtimePaths(process.env);
  const record = readServerRecord(paths);
  if (!record || !isProcessAlive(record.pid)) return 0;
  const status = await fetchStatus();
  if (status.kind === "fail") {
    // The install succeeded; a daemon that cannot answer yet is reported, not
    // turned into an upgrade failure.
    console.error("openx: installed, but the running daemon did not answer; run openx restart");
    return 0;
  }
  const daemon = status.data.version;
  if (daemon === target || !isNewer(target, daemon)) return 0;
  return restartCommand();
}

async function installFromBun(tag: string): Promise<string | null> {
  const spec = `github:whinc/openx#${tag}`;
  // --force makes bun replace an existing global install; a plain
  // `bun install -g` kept the old locked commit in our manual test.
  const child = Bun.spawn({
    cmd: [process.execPath, "install", "-g", "--force", spec],
    stdio: ["ignore", "inherit", "inherit"],
  });
  if ((await child.exited) !== 0) {
    console.error("openx: bun install failed; the installed copy is unchanged");
    return null;
  }
  // The package directory is the same path, now holding the new tree.
  let installed: unknown;
  try {
    const pkg = JSON.parse(readFileSync(join(dirname(import.meta.dir), "package.json"), "utf8")) as {
      version?: unknown;
    };
    installed = pkg.version;
  } catch {
    installed = undefined;
  }
  if (!installedMatchesTag(installed, tag)) {
    console.error(
      `openx: bun left the installed version at ${String(installed ?? "unknown")}; expected ${tag.replace(/^v/, "")}`,
    );
    return null;
  }
  return installed as string;
}

async function installBinary(tag: string, dir: string): Promise<string | null> {
  const url = `https://github.com/whinc/openx/releases/download/${tag}/install.sh`;
  const child = Bun.spawn({
    cmd: ["sh", "-c", `curl -fsSL ${url} | sh`],
    env: {
      ...(process.env as Record<string, string>),
      OPENX_VERSION: tag.replace(/^v/, ""),
      OPENX_INSTALL_DIR: dir,
    },
    stdio: ["ignore", "inherit", "inherit"],
  });
  if ((await child.exited) !== 0) {
    console.error("openx: installer failed; the installed copy is unchanged");
    return null;
  }
  const probe = Bun.spawnSync([join(dir, "openx"), "--version"]);
  if (probe.exitCode !== 0) {
    console.error(`openx: installed ${join(dir, "openx")} but it does not run`);
    return null;
  }
  return probe.stdout.toString().trim().split("\n")[0] || null;
}

/**
 * A record with a live pid is not enough: the pid may have been recycled. The
 * start stamp catches that where the platform can report it, and is treated as
 * unavailable — not as a mismatch — where it cannot.
 */
function recordAlive(record: ServerRecord): boolean {
  if (!isProcessAlive(record.pid)) return false;
  if (record.startedAt === "") return true;
  const started = procStartTime(record.pid);
  return started === "" || started === record.startedAt;
}

/**
 * Two lines, because the pair is the point: a daemon left over from an older
 * install answers with the code it was started from. The first line stays the
 * bare version every script and installer already compares against.
 */
function printVersion(): void {
  const paths = runtimePaths(process.env);
  const record = readServerRecord(paths);
  const running = record !== null && recordAlive(record);
  console.log(VERSION);
  console.log(`daemon ${running ? record!.version : "not running"}`);
  if (running && record!.version !== VERSION) {
    console.error(`openx: daemon is ${record!.version}, run openx restart`);
  }
}

async function statusCommand(): Promise<number> {
  const status = await fetchStatus();
  if (status.kind === "fail") return status.code;
  const data = status.data;
  // The header is human-readable; only the origin and the remaining budget are
  // read by anything mechanical. A null remaining means no window is running.
  const remaining = data.remaining === null ? "-" : `${data.remaining}s`;
  console.log(`openx ${data.version} · protocol ${PROTOCOL_VERSION}`);
  if (typeof data.state === "string") console.log(`state ${data.state}`);
  else if (data.state === null) console.log("state runtime only");
  if (typeof data.write === "boolean") console.log(`write ${data.write ? "on" : "off"}`);
  console.log(`pid ${data.pid} · bind ${data.bind}:${data.port}`);
  console.log(
    `origin ${data.origin} · uptime ${data.uptime}s · idle ${data.idle}s · remaining ${remaining}`,
  );
  for (const line of formatEntryLines(data.entries, entryLinesStyle())) console.log(line);
  return 0;
}

/** The entry lines alone: the id column is what a caller acts on. */
async function lsCommand(): Promise<number> {
  const status = await fetchStatus();
  if (status.kind === "fail") return status.code;
  for (const line of formatEntryLines(status.data.entries, entryLinesStyle())) console.log(line);
  return 0;
}

/**
 * The canonical URL of one entry: the origin and the token come from
 * server.json, the id and the paths from the status line that confirmed the
 * entry still exists. A deeper reused URL is a registration-time artefact and
 * is deliberately not offered here.
 */
async function urlCommand(entryId: string): Promise<number> {
  const status = await fetchStatus();
  if (status.kind === "fail") return status.code;
  const entry = status.data.entries.find((candidate) => candidate.id === entryId);
  if (!entry) {
    console.error(`openx: no such entry: ${entryId}`);
    return 1;
  }
  console.log(entryUrlFor(status.record.origin, entry, entry.path, status.record.token));
  // A loopback daemon hands out a URL that only this machine can reach, which a
  // caller about to send it somewhere else has to know. stdout stays bare.
  if (isLoopbackAddress(status.record.bind)) {
    note(
      "openx: this daemon is bound to loopback; the URL works on this machine only (start it with --lan for a LAN address)",
    );
  }
  return 0;
}

async function closeCommand(ids: string[], all = false): Promise<number> {
  const paths = runtimePaths(process.env);
  const record = readServerRecord(paths);
  // With persistence on, a exited daemon's links still exist: close is the one
  // command that must work without it, or the only way out is stop (all of them).
  if (!record || !recordAlive(record)) return closeFromState(ids, all);
  // The protocol closes what it is told to; --all names the entries it listed.
  if (all) {
    const status = await fetchStatus();
    if (status.kind === "fail") return status.code;
    ids = status.data.entries.map((entry) => entry.id);
  }
  let reply: Envelope;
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
    note(`openx: ${encodePath(entry.path)} is still served by ${entry.by.join(",")}`);
  }
  return data.unknown.length > 0 ? 1 : 0;
}

/** close against a saved registry when no daemon is running. */
function closeFromState(ids: string[], all = false): number {
  const stateFile = stateFileFor();
  const state = stateFile ? readPersistedState(stateFile) : null;
  if (stateFile === null || state === null) return noDaemon();
  const wanted = new Set(ids);
  const closed = all ? state.entries : state.entries.filter((entry) => wanted.has(entry.id));
  for (const entry of closed) console.log(`closed ${entry.id}\t${encodePath(entry.path)}`);
  if (closed.length > 0) {
    try {
      writePersistedState(stateFile, {
        ...state,
        entries: all ? [] : state.entries.filter((entry) => !wanted.has(entry.id)),
      });
    } catch (error) {
      console.error(
        `openx: could not update the saved state: ${error instanceof Error ? error.message : String(error)}`,
      );
      return 1;
    }
  }
  const unknown = all ? [] : ids.filter((id) => !state.entries.some((entry) => entry.id === id));
  for (const id of unknown) console.error(`openx: no such entry: ${id}`);
  return unknown.length > 0 ? 1 : 0;
}

function noDaemon(detail?: string): number {
  console.error(`openx: no daemon is running${detail ? ` — ${detail}` : ""}`);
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
async function stopDaemon(preserveState = false): Promise<number> {
  const stopped = await stopDaemonProcess();
  // A daemon that answered deleted its own state, which may live somewhere this
  // shell's environment does not name; only the pid fallback needs the guess.
  if (stopped.code === 0 && !preserveState && !stopped.ipc) {
    removePersistedState(stateFileFor());
  }
  return stopped.code;
}

async function stopDaemonProcess(): Promise<{ code: number; ipc: boolean }> {
  const paths = runtimePaths(process.env);
  const record = readServerRecord(paths);
  if (!record) {
    console.log("openx: not running");
    return { code: 0, ipc: false };
  }
  try {
    const reply = await callDaemon(paths.socket, "stop", { timeoutMs: 2_000 });
    if (reply.ok) {
      await waitGone(record.pid, 2_000);
      return { code: 0, ipc: true };
    }
  } catch {
    // escalate to the recorded pid below
  }
  return { code: await stopByPid(record), ipc: false };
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