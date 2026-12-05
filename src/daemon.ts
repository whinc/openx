// The daemon: HTTP surface, entry registry, IPC socket and the idle clock.
// Every request path goes through resolvePath, and only regular files are read,
// so no request can block the event loop.

import { closeSync, openSync, readFileSync, readSync, realpathSync, statSync, unlinkSync } from "node:fs";
import { basename, dirname, join, sep } from "node:path";
import { ASSET_BUILD, loadAsset } from "./assets.ts";
import {
  baseHeaders,
  contentDisposition,
  directoryPage,
  fileCsp,
  markdownPage,
  pageCsp,
} from "./page.ts";
import { decide, isMarkdownPath } from "./render-policy.ts";
import {
  APP,
  FORBIDDEN_LINE,
  PROTOCOL_VERSION,
  RotatingLog,
  VERSION,
  bindWarning,
  encodeSegment,
  entryUrlFor,
  isWildcardAddress,
  lanDiscovery,
  mintNonce,
  uniqueId,
  parseEnvelopes,
  prepareRuntimeDir,
  procStartTime,
  readLockHolder,
  readServerRecord,
  releaseLock,
  removeServerRecord,
  requestLine,
  rewriteLockHolder,
  runtimePaths,
  unixSocketAnswers,
  writeServerRecord,
  type Envelope,
  type Entry,
  type RuntimePaths,
} from "./shared.ts";

export interface DaemonOptions {
  paths: RuntimePaths;
  port: number;
  host: string;
  idle: number;
}

interface RegistryEntry extends Entry {
  /** RFC 3339 UTC. */
  registeredAt: string;
  /** Paths folded into this directory entry by later registrations. */
  reused: string[];
}

interface State {
  startedAt: number;
  token: string;
  /** The lock generation this process owns; server.json carries the same value. */
  nonce: string;
  bind: string;
  origin: string;
  port: number;
  entries: Map<string, RegistryEntry>;
  idleSeconds: number;
  lastActivity: number;
  server: ReturnType<typeof Bun.serve> | null;
  listener: ReturnType<typeof Bun.listen> | null;
  log: RotatingLog;
  /** Held `attach` connections: each one keeps the daemon from idling out. */
  attached: Set<unknown>;
}

const SAMPLE_BYTES = 8192;

export async function runDaemon(options: DaemonOptions): Promise<never> {
  process.umask(0o77);
  prepareRuntimeDir(options.paths);

  const logFile = new RotatingLog(options.paths.log);
  // The starter's nonce is the lock generation identity; the daemon echoes it
  // into server.json so a waiter can tell this daemon from a stranger.
  const nonce = readLockHolder(options.paths.lock)?.nonce ?? process.env.OPENX_LOCK_NONCE ?? mintNonce();
  const state: State = {
    startedAt: Date.now(),
    token: mintToken(),
    nonce,
    bind: options.host,
    origin: "",
    port: options.port,
    entries: new Map(),
    idleSeconds: options.idle,
    lastActivity: Date.now(),
    server: null,
    listener: null,
    log: logFile,
    attached: new Set(),
  };

  log(state, `listening attempt on ${state.bind}:${state.port}`);

  state.server = await bindWithRetry(state);
  state.port = state.server.port ?? state.port;
  const advertised = advertisedHost(state);
  state.origin = `http://${advertised}:${state.port}`;
  log(state, `serving ${state.origin}`);
  const warning = bindWarning(state.bind, advertised);
  if (warning !== null) log(state, warning);

  // A socket that still answers belongs to a daemon that never exited: this
  // generation lost the port and must not unlink a live path.
  if (await unixSocketAnswers(options.paths.socket)) {
    log(state, "another daemon answers on the socket; exiting");
    logFile.close();
    process.exit(1);
  }
  unlinkStaleSocket(options.paths.socket);

  // The lock names a live process from here until exit, so a waiter can tell a
  // starting daemon from a dead starter.
  rewriteLockHolder(options.paths, state.nonce, process.pid, procStartTime(process.pid));
  writeServerRecord(options.paths, {
    app: APP,
    version: VERSION,
    protocol: PROTOCOL_VERSION,
    pid: process.pid,
    startedAt: procStartTime(process.pid),
    bind: state.bind,
    origin: state.origin,
    port: state.port,
    token: state.token,
    nonce: state.nonce,
  });

  try {
    state.listener = listenIpc(state, options);
  } catch (error) {
    log(state, `could not listen on the socket: ${error instanceof Error ? error.message : String(error)}`);
    state.log.close();
    process.exit(1);
  }

  const timer = setInterval(() => tickIdle(state, options), 500);
  timer.unref?.();

  const shutdown = () => stop(state, options);
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);

  return new Promise<never>(() => {});
}

async function bindWithRetry(state: State): Promise<ReturnType<typeof Bun.serve>> {
  const delays = [0, 100, 200, 400];
  for (const delay of delays) {
    if (delay) await Bun.sleep(delay);
    try {
      return Bun.serve({
        hostname: state.bind,
        port: state.port,
        fetch: (req) => handleRequest(req, state),
      });
    } catch (error) {
      log(state, `bind ${state.bind}:${state.port} failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  log(state, "could not bind the port; exiting");
  state.log.close();
  process.exit(1);
}

function mintToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * The origin is the address the caller can reach. A wildcard bind advertises the
 * default route interface rather than 0.0.0.0, falling back to loopback only when
 * this machine has no other IPv4 address at all.
 */
function advertisedHost(state: State): string {
  if (!isWildcardAddress(state.bind)) return state.bind;
  return lanDiscovery().primary ?? "127.0.0.1";
}

function log(state: State, message: string): void {
  state.log.write(`[openx ${new Date().toISOString()}] ${message}\n`);
}

function unlinkStaleSocket(socketPath: string): void {
  try {
    unlinkSync(socketPath);
  } catch {
    // nothing there
  }
}

function handleRequest(req: Request, state: State): Response {
  try {
    const url = new URL(req.url);
    if (req.method !== "GET" && req.method !== "HEAD") return plain("Method Not Allowed", 405);
    if (url.pathname === "/__openx") {
      if (req.method !== "GET") return plain("Method Not Allowed", 405);
      return json({ app: APP, uid: process.getuid?.() ?? 0, pid: process.pid, version: VERSION });
    }
    const byToken = url.searchParams.get("token") === state.token;
    if (!byToken && !hasCookie(req, state)) return plain(FORBIDDEN_LINE, 403);
    state.lastActivity = Date.now();
    log(state, requestLine(req.method, url.pathname));

    if (url.pathname.startsWith("/__assets/")) return serveAsset(req, byToken, state, url.pathname);
    if (url.pathname === "/") return plain("Not Found", 404);

    const match = /^\/(f|d)\/([0-9a-z]{8})(\/.*)?$/.exec(url.pathname);
    if (!match) return plain("Not Found", 404);
    const [, , entryId, rest] = match;
    const entry = state.entries.get(entryId!);
    if (!entry) return plain("Not Found", 404);

    const headers = baseHeaders();
    const navigation = isNavigation(req);

    // The prefix redirect comes first and keeps the query, so a token is never
    // dropped on the way to the canonical path; only then is it stripped.
    if (rest === undefined && !isHead(req)) {
      return redirect(entryCanonicalUrl(entry, url), headers);
    }
    if (byToken && navigation && !isHead(req)) {
      headers.set("Set-Cookie", cookieFor(state));
      return redirect(stripToken(url), headers);
    }
    // A HEAD never sets a cookie: only a GET may turn a token into a session.
    if (byToken && !isHead(req)) headers.set("Set-Cookie", cookieFor(state));

    if (rest === undefined) {
      const target = entry.path === entry.root ? "/" : "/" + encodeSegment(basename(entry.path));
      return serveResource(req, headers, entry, target, navigation);
    }
    return serveResource(req, headers, entry, rest, navigation);
  } catch (error) {
    log(state, `request failed: ${error instanceof Error ? error.message : String(error)}`);
    return plain("Internal Error", 500);
  }
}

function isHead(req: Request): boolean {
  return req.method === "HEAD";
}

const ASSET_PATH = /^\/__assets\/([^/]+)\/([^/]+)$/;

/**
 * The one route that is cacheable, and the only reason a generated page can
 * carry script tags at all. The build segment is a content hash, so a year of
 * immutable caching cannot pin a stale bundle across an upgrade; nameless or
 * stale paths are 404, and the route is behind the same authorisation as
 * everything else.
 */
function serveAsset(req: Request, byToken: boolean, state: State, pathname: string): Response {
  const headers = baseHeaders();
  // An asset carrying a token is a subresource request: it may set the cookie
  // but must never redirect, or a page still loading would lose the response.
  if (byToken && !isHead(req)) headers.set("Set-Cookie", cookieFor(state));
  const match = ASSET_PATH.exec(pathname);
  if (!match || match[1] !== ASSET_BUILD) return plain("Not Found", 404);
  const asset = loadAsset(match[2]!);
  if (!asset) return plain("Not Found", 404);
  headers.set("Content-Type", asset.mediaType);
  headers.set("Content-Length", String(asset.body.byteLength));
  headers.set("Cache-Control", "public, max-age=31536000, immutable");
  return new Response(isHead(req) ? null : asset.body, { status: 200, headers });
}

function entryCanonicalUrl(entry: Entry, url: URL): URL {
  const prefix =
    entry.path === entry.root
      ? `/d/${entry.id}/`
      : `/f/${entry.id}/${encodeSegment(basename(entry.path))}`;
  const next = new URL(url.toString());
  next.pathname = prefix;
  return next;
}

function stripToken(url: URL): URL {
  const next = new URL(url.toString());
  next.searchParams.delete("token");
  return next;
}

function cookieFor(state: State): string {
  return `openx_${state.port}=${state.token}; Path=/; HttpOnly; SameSite=Lax`;
}

function hasCookie(req: Request, state: State): boolean {
  const raw = req.headers.get("cookie") ?? "";
  const want = `openx_${state.port}=${state.token}`;
  return raw.split(/;\s*/).includes(want);
}

/**
 * Navigation detection has two branches, matching the ported server: a present
 * Sec-Fetch-Dest decides alone; without one, the Accept header decides.
 */
function isNavigation(req: Request): boolean {
  const dest = req.headers.get("sec-fetch-dest");
  if (dest) return dest === "document";
  return /(^|,)\s*text\/html\b/i.test(req.headers.get("accept") ?? "");
}

function serveResource(
  req: Request,
  headers: Headers,
  entry: Entry,
  rawRest: string,
  navigation: boolean,
): Response {
  const file = resolvePath(entry.root, rawRest);
  if (!file) return plain("Not Found", 404);
  let stat;
  try {
    stat = statSync(file);
  } catch {
    return plain("Not Found", 404);
  }
  if (stat.isDirectory()) return serveIndex(req, headers, entry, file);
  // Registering a path accepts only a regular file or a directory, so
  // anything else here — a FIFO, a device, a socket — is not served.
  if (!stat.isFile()) return plain("Not Found", 404);

  const name = basename(file);
  // Markdown is chosen by extension before the type table and before the
  // navigation test: platforms disagree about its MIME type, and a HEAD on a
  // .md must answer the generated page's headers rather than a file's.
  if (isMarkdownPath(file)) return serveMarkdown(req, headers, file, name);

  const reported = Bun.file(file).type || "";
  const bare = reported.split(";")[0]!.trim().toLowerCase();
  const decision = navigation
    ? decide({
        type: reported,
        navigation: true,
        sample: !bare || bare === "application/octet-stream" ? readSample(file) : undefined,
      })
    : { inline: true, type: reported || "application/octet-stream" };

  headers.set("Content-Type", decision.type);
  headers.set("Content-Disposition", contentDisposition(decision.inline, name));
  // Bun answers a Range request against a file body with 206; advertising the
  // capability up front lets a media player or PDF viewer seek instead of
  // downloading the whole file first, and HEAD reports it with the same headers.
  headers.set("Accept-Ranges", "bytes");
  if (decision.type.toLowerCase().startsWith("text/html")) headers.set("Content-Security-Policy", fileCsp());

  if (isHead(req)) {
    headers.set("Content-Length", String(stat.size));
    return new Response(null, { status: 200, headers });
  }
  return new Response(Bun.file(file), { status: 200, headers });
}

/**
 * A file entry's served root is its parent directory; the directory itself is
 * there only so relative subresources resolve. It stays unlistable.
 */
function serveIndex(req: Request, headers: Headers, entry: Entry, dir: string): Response {
  if (entry.path !== entry.root) return plain("Not Found", 404);

  // Only a GET moves a pointer; HEAD answers the resolved resource, so it
  // reports the index's headers without a redirect (a 302 cannot carry them).
  if (!isHead(req)) {
    const url = new URL(req.url);
    if (!url.pathname.endsWith("/")) {
      url.pathname += "/";
      return redirect(url, headers);
    }
  }

  const nonce = crypto.randomUUID();
  const html = directoryPage({ id: entry.id, root: entry.root, dir, nonce });
  if (html === null) return plain("Not Found", 404);

  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Content-Security-Policy", pageCsp({ nonce }));
  // A generated page has a known length, and HEAD must report what GET would.
  headers.set("Content-Length", String(Buffer.byteLength(html)));
  return new Response(isHead(req) ? null : html, { status: 200, headers });
}

/**
 * A Markdown document is rendered into the same generated page shape as the
 * directory index: one nonced inline script slot, the shared generated-page
 * CSP, a known length and a body only on GET.
 */
function serveMarkdown(req: Request, headers: Headers, file: string, name: string): Response {
  const nonce = crypto.randomUUID();
  const html = markdownPage({ source: readFileSync(file, "utf8"), name, nonce });
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Content-Security-Policy", pageCsp({ nonce, images: true }));
  headers.set("Content-Disposition", contentDisposition(true, name));
  headers.set("Content-Length", String(Buffer.byteLength(html)));
  return new Response(isHead(req) ? null : html, { status: 200, headers });
}

function readSample(file: string): Uint8Array {
  let fd: number | undefined;
  try {
    fd = openSync(file, "r");
    const buffer = new Uint8Array(SAMPLE_BYTES);
    const read = readSync(fd, buffer, 0, SAMPLE_BYTES, 0);
    return buffer.subarray(0, read);
  } catch {
    return new Uint8Array();
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * The request path is split before anything is decoded, each segment is decoded
 * on its own, and the joined result is realpath'd and must stay inside root:
 * a symlink pointing out of the tree is a 404.
 */
export function resolvePath(root: string, rawRest: string): string | null {
  const parts: string[] = [];
  for (const segment of rawRest.split("/")) {
    if (!segment) continue;
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return null;
    }
    if (decoded === "." || decoded === ".." || decoded.includes("/") || decoded.includes("\0")) return null;
    parts.push(decoded);
  }
  let real: string;
  try {
    real = realpathSync(join(root, ...parts));
  } catch {
    return null;
  }
  if (real !== root && !real.startsWith(root + sep)) return null;
  return real;
}

function plain(body: string, status: number): Response {
  const headers = baseHeaders();
  headers.set("Content-Type", "text/plain; charset=utf-8");
  return new Response(body, { status, headers });
}

function json(value: unknown): Response {
  const headers = baseHeaders();
  headers.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(value), { status: 200, headers });
}

function redirect(url: URL, headers: Headers): Response {
  headers.set("Location", url.toString());
  return new Response(null, { status: 302, headers });
}

// --- IPC ------------------------------------------------------------------

function listenIpc(state: State, options: DaemonOptions) {
  return Bun.listen<{ buffer: string }>({
    unix: options.paths.socket,
    socket: {
      data(socket, chunk) {
        try {
          const peer = socket.data;
          peer.buffer += chunk.toString();
          const parsed = parseEnvelopes(peer.buffer);
          peer.buffer = parsed.rest;
          for (const envelope of parsed.messages) {
            void handleOp(envelope, state, options, socket)
              .then((reply) => {
                try {
                  socket.write(JSON.stringify(reply) + "\n");
                } catch {
                  // the client went away
                }
              })
              .catch((error) => log(state, `op failed: ${error instanceof Error ? error.message : String(error)}`));
          }
        } catch (error) {
          log(state, `ipc failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      },
      open(socket) {
        socket.data = { buffer: "" };
      },
      error() {},
      close(socket) {
        // A follower that goes away stops counting as activity, and the idle
        // window then starts from that moment rather than the last byte served.
        if (state.attached.delete(socket)) state.lastActivity = Date.now();
      },
    },
  });
}

async function handleOp(
  envelope: Envelope,
  state: State,
  options: DaemonOptions,
  socket?: unknown,
): Promise<Envelope> {
  const reply = (ok: boolean, extra: Partial<Envelope> = {}): Envelope => ({
    v: PROTOCOL_VERSION,
    id: envelope.id,
    op: envelope.op,
    ok,
    ...extra,
  });
  // ping is the readiness probe and must work across versions.
  if (envelope.op !== "ping" && envelope.v !== PROTOCOL_VERSION) {
    return reply(false, { error: "daemon is from another version, run `openx stop`" });
  }
  switch (envelope.op) {
    case "ping":
      return reply(true, { data: { app: APP, pid: process.pid, version: VERSION } });
    case "register": {
      const wanted = (envelope.data as { paths?: unknown } | undefined)?.paths;
      if (!Array.isArray(wanted) || wanted.some((p) => typeof p !== "string")) {
        return reply(false, { error: "register needs a paths array" });
      }
      return register(state, wanted as string[], reply);
    }
    case "status": {
      const now = Date.now();
      const remaining =
        state.idleSeconds > 0
          ? Math.max(0, Math.ceil((state.lastActivity + state.idleSeconds * 1000 - now) / 1000))
          : null;
      const entries = [...state.entries.values()].map((entry) => ({
        id: entry.id,
        path: entry.path,
        root: entry.root,
        // Watchers arrive with ticket 08; until then an entry is unwatched.
        watcher: "off" as const,
        missing: pathMissing(entry.path),
        registeredAt: entry.registeredAt,
        reused: [...entry.reused],
      }));
      return reply(true, {
        data: {
          app: APP,
          version: VERSION,
          pid: process.pid,
          origin: state.origin,
          bind: state.bind,
          port: state.port,
          uptime: Math.floor((now - state.startedAt) / 1000),
          idle: state.idleSeconds,
          remaining,
          entries,
        },
      });
    }
    case "close": {
      const wanted = (envelope.data as { ids?: unknown } | undefined)?.ids;
      if (!Array.isArray(wanted) || wanted.some((candidate) => typeof candidate !== "string")) {
        return reply(false, { error: "close needs an ids array" });
      }
      const closed: { id: string; path: string }[] = [];
      const unknown: string[] = [];
      for (const wantedId of wanted as string[]) {
        const entry = state.entries.get(wantedId);
        if (!entry) {
          unknown.push(wantedId);
          continue;
        }
        state.entries.delete(wantedId);
        closed.push({ id: entry.id, path: entry.path });
      }
      // A path another entry still covers is not gone; say so instead of
      // implying the close revoked it everywhere.
      const stillServed = closed
        .map(({ id, path }) => ({ id, path, by: idsCovering(state, path) }))
        .filter(({ by }) => by.length > 0);
      state.lastActivity = Date.now();
      return reply(true, { data: { closed, unknown, stillServed } });
    }
    case "set-idle": {
      const seconds = (envelope.data as { seconds?: unknown } | undefined)?.seconds;
      if (typeof seconds !== "number" || !Number.isInteger(seconds) || seconds < 0) {
        return reply(false, { error: "set-idle needs a non-negative integer" });
      }
      state.idleSeconds = seconds;
      state.lastActivity = Date.now();
      return reply(true);
    }
    case "attach":
      // The reply is the ordinary envelope and the connection is then simply
      // held: its existence is what keeps the daemon alive for the follower.
      if (socket !== undefined) state.attached.add(socket);
      state.lastActivity = Date.now();
      return reply(true, { data: { app: APP, pid: process.pid } });
    case "stop":
      setTimeout(() => stop(state, options), 10);
      return reply(true);
    default:
      return reply(false, { error: `unknown op: ${envelope.op}` });
  }
}

/**
 * Six registration rules, first match wins: an exact entry path returns that
 * entry; a path inside an existing directory entry's tree is folded into it
 * (and listed as a reused path) without becoming an entry; everything else —
 * a sibling of a file entry, a directory inside a file entry's tree, a parent
 * of existing entries — gets an entry of its own. File entries never absorb.
 */
function register(state: State, wanted: string[], reply: (ok: boolean, extra?: Partial<Envelope>) => Envelope): Envelope {
  // Validate the whole batch and arm nothing until every path is acceptable: a
  // half-registered batch must never be observable.
  const resolved: { path: string; dir: boolean }[] = [];
  for (const given of wanted) {
    let real: string;
    try {
      real = realpathSync(given);
    } catch {
      return reply(false, { error: `no such file or directory: ${given}` });
    }
    let stat;
    try {
      stat = statSync(real);
    } catch {
      return reply(false, { error: `cannot read: ${given}` });
    }
    if (!stat.isFile() && !stat.isDirectory()) {
      return reply(false, { error: `not a regular file or directory: ${given}` });
    }
    resolved.push({ path: real, dir: stat.isDirectory() });
  }

  const replied = resolved.map(({ path, dir }) => {
    const existing = [...state.entries.values()].find((entry) => entry.path === path);
    if (existing) return describe(state, existing, path, false, dir);

    const container = directoryEntryContaining(state, path);
    if (container) {
      if (!container.reused.includes(path)) container.reused.push(path);
      return describe(state, container, path, true, dir);
    }

    const entry: RegistryEntry = {
      id: uniqueId((candidate) => state.entries.has(candidate)),
      path,
      root: dir ? path : dirname(path),
      registeredAt: new Date().toISOString(),
      reused: [],
    };
    state.entries.set(entry.id, entry);
    return describe(state, entry, path, false, dir);
  });

  state.lastActivity = Date.now();
  return reply(true, { data: { entries: replied } });
}

/** The deepest directory entry whose tree strictly contains `path`. */
function directoryEntryContaining(state: State, path: string): RegistryEntry | undefined {
  let best: RegistryEntry | undefined;
  for (const entry of state.entries.values()) {
    if (entry.path !== entry.root) continue;
    if (!path.startsWith(entry.root + sep)) continue;
    if (!best || entry.root.length > best.root.length) best = entry;
  }
  return best;
}

function describe(state: State, entry: RegistryEntry, target: string, reused: boolean, dir: boolean) {
  let url = entryUrlFor(state.origin, entry, target, state.token);
  // A directory is always linked with a trailing slash, reused paths included.
  if (dir && !url.includes("/?token=")) url = url.replace("?token=", "/?token=");
  return { id: entry.id, path: target, url, ...(reused ? { reused: true } : {}) };
}

/** A vanished or unreadable path sets the flag; the watcher stays as it was. */
function pathMissing(path: string): boolean {
  try {
    statSync(path);
    return false;
  } catch {
    return true;
  }
}

/** The ids of the entries that still serve `path`, directly or via a tree. */
function idsCovering(state: State, path: string): string[] {
  const ids: string[] = [];
  for (const entry of state.entries.values()) {
    const direct = entry.path === path;
    const inTree = entry.path === entry.root && path.startsWith(entry.root + sep);
    if (direct || inTree) ids.push(entry.id);
  }
  return ids;
}

// --- lifetime -------------------------------------------------------------

function tickIdle(state: State, options: DaemonOptions): void {
  if (state.idleSeconds <= 0) return;
  // An attached follower is activity for as long as it is attached.
  if (state.attached.size > 0) return;
  if (Date.now() - state.lastActivity < state.idleSeconds * 1000) return;
  log(state, "idle window elapsed; exiting");
  stop(state, options);
}

function stop(state: State, options: DaemonOptions): void {
  try {
    state.listener?.stop(true);
  } catch {}
  try {
    unlinkSync(options.paths.socket);
  } catch {}
  // Only clear state this generation still owns: a successor's lock and record
  // must survive an older daemon's exit.
  try {
    if (readServerRecord(options.paths)?.nonce === state.nonce) removeServerRecord(options.paths);
  } catch {}
  releaseLock(options.paths, state.nonce);
  try {
    state.server?.stop(true);
  } catch {}
  state.log.close();
  process.exit(0);
}