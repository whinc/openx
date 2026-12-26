// The daemon: HTTP surface, entry registry, IPC socket and the idle clock.
// Every request path goes through resolvePath, and only regular files are read,
// so no request can block the event loop.

import {
  closeSync,
  openSync,
  readSync,
  readdirSync,
  realpathSync,
  statSync,
  unlinkSync,
  watch,
} from "node:fs";
import type { Dirent, Stats } from "node:fs";
import { basename, dirname, join, relative, sep } from "node:path";
import { ASSET_BUILD, loadAsset } from "./assets.ts";
import {
  entryDirHref as contractEntryDirHref,
  entryFileHref,
  withToken,
} from "./browser-contract.ts";
import {
  isReadOnlyEntry,
  markerAfterDisableWrite,
  markerForNewEntry,
  persistedMarker,
  writeAccess,
} from "./entry-access.ts";
import { ListingPolicy } from "./listing-policy.ts";
import type { Language, Theme } from "./config.ts";
import { setLanguage, t } from "./i18n.ts";
import { insideRoot, resolveRequestPath } from "./path-containment.ts";
import { FILE_CSP, pageCsp } from "./content-safety.ts";
import { baseHeaders, contentDisposition } from "./http.ts";
import { markdownBoot, markdownChunks, markdownTitle } from "./markdown.ts";
import { generatedPage, generatedPageParts } from "./page-shell.ts";
import { streamScript } from "./stream-script.ts";
import { landingPage, releasedPage, type LandingKind } from "./system-pages.ts";
import { describe as describeFile, prefixRelativeUrls } from "./describe.ts";
import {
  completeDirectories,
  createEntry,
  deleteEntry,
  describeEntry,
  duplicateEntry,
  editabilityForListing,
  editabilityOfServedPath,
  FsError,
  fsStatusForError,
  moveEntry,
  readForEdit,
  renameEntry,
  saveForEdit,
  type EditBaseline,
} from "./fs-ops.ts";
import { childListing, findListing, readmePath } from "./tree.ts";
import {
  defaultTreeView,
  filtersFromCookie,
  filtersFromQuery,
  treeViewFromCookie,
  type TreeFilterPrefs,
  type TreeViewState,
} from "./tree-prefs.ts";
import {
  browserEditNote,
  browserHeader,
  browserTree,
  copyScript,
  directoryView,
  type BrowserTreeShell,
} from "./ui/browser.tsx";
import { sessionMenuHtml, type SessionItem } from "./ui/sessions.tsx";
import {
  codeViewStream,
  csvViewStream,
  downloadHref,
  downloadView,
  DOWNLOAD_PARAM,
  DOWNLOAD_VALUE,
  imageNavScript,
  imageNavView,
  type ImageNavInput,
  type ImageNavLink,
  nativeView,
  notebookViewStream,
  svgView,
} from "./viewers.ts";
import { decide, normalizeType, needsSample } from "./render-policy.ts";
import { streamResponse } from "./stream.ts";
import {
  STATE_FORMAT,
  readPersistedState,
  removePersistedState,
  stateMatches,
  toPersistedEntry,
  writePersistedState,
  type PersistedState,
} from "./state.ts";
import {
  APP,
  FORBIDDEN_LINE,
  MAX_STREAMS,
  PROTOCOL_VERSION,
  RotatingLog,
  VERSION,
  bindWarning,
  encodePath,
  eventFrame,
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
  unixSocketAnswers,
  writeAvailable,
  writeModeWarning,
  writeServerRecord,
  type Envelope,
  type Entry,
  type EntryKind,
  type RuntimePaths,
  type WatcherState,
} from "./shared.ts";

export interface DaemonOptions {
  paths: RuntimePaths;
  port: number;
  host: string;
  idle: number;
  theme: Theme;
  language: Language;
  write: boolean;
  gitignore: boolean;
  hideHidden: boolean;
}

interface RegistryEntry extends Entry {
  /** RFC 3339 UTC. */
  registeredAt: string;
  /** Paths folded into this directory entry by later registrations. */
  reused: string[];
  /** Per-entry change counter; every stream frame carries it as its id. */
  counter: number;
  /** Recent change frames, so a reconnect can tell whether what it missed concerns the page. */
  recent: { counter: number; path: string }[];
  /** Per-entry read-only marker; file entries are read-only regardless. */
  readOnly: boolean;
  /** True after the idle window released the session; restorable until closed. */
  released: boolean;
  /** Last authorised request or stream end for this entry's idle window. */
  lastActive: number;
  /** Absent only while a registration is being assembled or the entry is released. */
  watcher?: EntryWatcher;
}

/** One held `/__events` connection. Four at most, across every entry. */
interface StreamSlot {
  entryId: string;
  /** False means the peer is gone and the slot must be dropped. */
  send(frame: string): boolean;
  close(): void;
}

interface State {
  startedAt: number;
  token: string;
  /** The state file this daemon keeps current, or null when nothing persists. */
  stateFile: string | null;
  /** The runtime directory, recorded in state so another one cannot adopt it. */
  runtimeDir: string;
  /** The lock generation this process owns; server.json carries the same value. */
  nonce: string;
  bind: string;
  origin: string;
  port: number;
  entries: Map<string, RegistryEntry>;
  /** Held change streams, capped at MAX_STREAMS. */
  streams: Set<StreamSlot>;
  /** Held attach connections (ticket 09); they keep the daemon alive. */
  held: number;
  idleSeconds: number;
  theme: Theme;
  write: boolean;
  gitignore: boolean;
  hideHidden: boolean;
  server: ReturnType<typeof Bun.serve> | null;
  listener: ReturnType<typeof Bun.listen> | null;
  log: RotatingLog;
}

const SAMPLE_BYTES = 8192;
/** One IPC frame. A peer that never sends a newline must not grow the buffer. */
const MAX_IPC_FRAME_CHARS = 1024 * 1024;

export async function runDaemon(options: DaemonOptions): Promise<never> {
  process.umask(0o77);
  setLanguage(options.language);
  prepareRuntimeDir(options.paths);

  const logFile = new RotatingLog(options.paths.log);
  // The starter's nonce is the lock generation identity; the daemon echoes it
  // into server.json so a waiter can tell this daemon from a stranger.
  const nonce = readLockHolder(options.paths.lock)?.nonce ?? process.env.OPENX_LOCK_NONCE ?? mintNonce();
  // The starter resolves the location: this process always sees an
  // OPENX_RUNTIME_DIR, so it cannot tell a default runtime directory from one
  // the user pointed somewhere else.
  const stateFile = process.env.OPENX_STATE_FILE?.trim() || null;
  const restorePath = process.env.OPENX_RESTORE?.trim() || stateFile;
  const saved = restorePath ? readPersistedState(restorePath) : null;
  // State describes the daemon that wrote it: another runtime directory or a
  // different listener would hand out URLs that nothing here answers. The
  // protocol version is not part of the test — the state format is — so an
  // upgrade that bumps the IPC protocol still restores the old links.
  const resume =
    saved && stateMatches(saved, { runtimeDir: options.paths.dir, bind: options.host, port: options.port })
      ? saved
      : null;
  const state: State = {
    startedAt: Date.now(),
    token: resume?.token ?? mintToken(),
    // A state file this daemon refused to resume belongs to another daemon:
    // writing here would revoke those links, so it stays untouched.
    stateFile: saved && !resume ? null : stateFile,
    runtimeDir: options.paths.dir,
    nonce,
    bind: options.host,
    origin: "",
    port: options.port,
    entries: new Map(),
    streams: new Set(),
    held: 0,
    idleSeconds: options.idle,
    theme: options.theme,
    write: options.write,
    gitignore: options.gitignore,
    hideHidden: options.hideHidden,
    server: null,
    listener: null,
    log: logFile,
  };

  log(state, `listening attempt on ${state.bind}:${state.port}`);

  state.server = await bindWithRetry(state);
  state.port = state.server.port ?? state.port;
  const advertised = advertisedHost(state);
  // A resumed daemon keeps the origin it handed out; recomputing it would move
  // a LAN URL to an address the old page was never opened on.
  state.origin =
    resume?.origin.startsWith("http://") === true
      ? resume.origin
      : `http://${advertised}:${state.port}`;
  log(state, `serving ${state.origin}`);
  const warning = bindWarning(state.bind, advertised);
  if (warning !== null) log(state, warning);
  const writeWarning = writeModeWarning(state.bind, state.write);
  if (writeWarning !== null) log(state, writeWarning);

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

  if (resume) {
    resumeEntries(state, resume);
    log(state, `resumed ${state.entries.size} entr${state.entries.size === 1 ? "y" : "ies"}`);
  }
  if (saved && !resume) log(state, "state file ignored: it belongs to another daemon");

  try {
    state.listener = listenIpc(state, options);
  } catch (error) {
    log(state, `could not listen on the socket: ${error instanceof Error ? error.message : String(error)}`);
    state.log.close();
    process.exit(1);
  }
  // A restart's file is consumed by this process; a state file stays, because
  // it is what a later start resumes from.
  if (restorePath && restorePath !== stateFile) removePersistedState(restorePath);
  saveState(state);

  const timer = setInterval(() => tickIdle(state), 500);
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

async function handleRequest(req: Request, state: State): Promise<Response> {
  try {
    const url = new URL(req.url);
    // The write and session-action routes are the POST surfaces; every other
    // route stays GET/HEAD, refused before authorisation.
    const isWrite = url.pathname.startsWith("/__write/");
    const isSessions = url.pathname.startsWith("/__sessions/");
    if (req.method !== "GET" && req.method !== "HEAD" && !((isWrite || isSessions) && req.method === "POST")) {
      return plain("Method Not Allowed", 405);
    }
    if (url.pathname === "/__openx") {
      if (req.method !== "GET") return plain("Method Not Allowed", 405);
      return json({ app: APP, uid: process.getuid?.() ?? 0, pid: process.pid, version: VERSION });
    }
    // The port's own root is public: it says what this daemon is instead of
    // answering a bare 403 the visitor cannot act on.
    if (url.pathname === "/") return landing(req, "home", 200, undefined, state.theme);
    const byToken = url.searchParams.get("token") === state.token;
    if (!byToken && !hasCookie(req, state)) return miss(req, "bad-token", 403, undefined, state.theme);
    log(state, requestLine(req.method, url.pathname));

    if (isSessions) return serveSessions(req, state, url.pathname);
    if (url.pathname.startsWith("/__assets/")) return serveAsset(req, byToken, state, url.pathname);
    if (url.pathname.startsWith("/__tree/")) return serveTree(req, state, url.pathname);
    if (url.pathname.startsWith("/__dirs/")) return serveDirs(req, state, url.pathname, url);
    if (isWrite) return serveWrite(req, state, url.pathname);

    // The change stream sits inside the auth gate like every other route, and
    // answers a method other than GET with 405 rather than pretending to be a
    // resource.
    if (url.pathname.startsWith("/__events/")) {
      if (req.method !== "GET") return plain("Method Not Allowed", 405);
      const streamId = url.pathname.slice("/__events/".length);
      if (!/^[0-9a-z]{8}$/.test(streamId)) return plain("Not Found", 404);
      return serveEvents(req, state, streamId, url);
    }

    const match = /^\/([0-9a-z]{8})(\/.*)?$/.exec(url.pathname);
    if (!match) return miss(req, "not-found", 404, url.pathname, state.theme);
    const [, entryId, rest] = match;
    const entry = state.entries.get(entryId!);
    if (!entry) return miss(req, "revoked", 404, undefined, state.theme);
    if (!entry.released) touchEntry(entry);

    const headers = baseHeaders();
    const navigation = isNavigation(req);

    // The bare entry id is the same page as its slashed form and keeps the
    // query, so a token is never dropped on the way to the canonical path.
    if (rest === undefined) {
      const next = new URL(url.toString());
      next.pathname = `/${entry.id}/`;
      return redirect(next, headers);
    }
    if (byToken && navigation && !isHead(req)) {
      headers.set("Set-Cookie", cookieFor(state));
      return redirect(stripToken(url), headers);
    }
    // A HEAD never sets a cookie: only a GET may turn a token into a session.
    if (byToken && !isHead(req)) headers.set("Set-Cookie", cookieFor(state));

    // A file entry's default URL is the file itself, so the address always
    // points at concrete content.
    if (entry.kind === "file" && rest === "/") {
      const next = new URL(url.toString());
      next.pathname = entryFileHref(entry.id, basename(entry.path));
      return redirect(next, headers);
    }
    if (entry.released) {
      if (!navigation) return plain("Released", 410);
      // Opening a released link restores the session in place; only a path
      // that vanished or changed kind lands on the release page.
      if (!restoreEntry(state, entry)) return releasedResponse(req, headers, state, entry, true);
      saveState(state);
    }
    const writable = writeAccess(entry, state.write).writable;
    return serveResource(req, headers, state, entry, rest, navigation, writable);
  } catch (error) {
    log(state, `request failed: ${error instanceof Error ? error.message : String(error)}`);
    return plain("Internal Error", 500);
  }
}

function isHead(req: Request): boolean {
  return req.method === "HEAD";
}

/** Marks authorised activity on an active entry's own idle clock. */
function touchEntry(entry: RegistryEntry): void {
  if (!entry.released) entry.lastActive = Date.now();
}

function hasStream(state: State, entryId: string): boolean {
  for (const slot of state.streams) if (slot.entryId === entryId) return true;
  return false;
}

function anchorActiveEntries(state: State): void {
  const now = Date.now();
  for (const entry of state.entries.values()) if (!entry.released) entry.lastActive = now;
}

/** Drops an entry's live resources while keeping its link restorable. */
function releaseEntry(state: State, entry: RegistryEntry): boolean {
  if (entry.released) return false;
  entry.released = true;
  entry.lastActive = 0;
  try {
    entry.watcher?.close();
  } catch {}
  delete entry.watcher;
  closeStreamsSilently(state, entry);
  return true;
}

/** A released page keeps its old content, so its streams stop without a frame. */
function closeStreamsSilently(state: State, entry: RegistryEntry): void {
  for (const slot of [...state.streams]) {
    if (slot.entryId !== entry.id) continue;
    state.streams.delete(slot);
    slot.close();
  }
}

/** Re-arms a released entry after checking its path still names the same kind of node. */
function restoreEntry(state: State, entry: RegistryEntry): boolean {
  let real: string;
  let stat: Stats;
  try {
    real = realpathSync(entry.path);
    stat = statSync(real);
  } catch {
    return false;
  }
  if (real !== entry.path) return false;
  if (entry.kind === "dir" ? !stat.isDirectory() : !stat.isFile()) return false;
  entry.released = false;
  entry.lastActive = Date.now();
  if (entry.watcher === undefined && !pathMissing(entry.path)) {
    try {
      watchEntry(state, entry);
    } catch (error) {
      log(state, `could not watch ${entry.path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return true;
}

const SESSION_PATH = /^\/__sessions\/([0-9a-z]{8})\/(release|restore)$/;
const SESSION_CLOSE_RELEASED = "/__sessions/close-released";

/**
 * Session actions from the switcher: release (restorable), restore, and the
 * one-step permanent close of every released entry. A close is the same
 * deletion as the CLI close op; an active entry has to be released first.
 */
async function serveSessions(req: Request, state: State, pathname: string): Promise<Response> {
  if (req.method !== "POST") return json({ ok: false, error: t("daemon.usePost") }, 405);
  if (pathname === SESSION_CLOSE_RELEASED) {
    const closed: { id: string; path: string }[] = [];
    for (const entry of [...state.entries.values()]) {
      if (!entry.released) continue;
      state.entries.delete(entry.id);
      closed.push({ id: entry.id, path: entry.path });
    }
    if (closed.length > 0) saveState(state);
    return json({ ok: true, closed });
  }
  const match = SESSION_PATH.exec(pathname);
  if (!match) return json({ ok: false, error: t("daemon.noEntry") }, 404);
  const entry = state.entries.get(match[1]!);
  if (!entry) return json({ ok: false, error: t("daemon.noEntry") }, 404);
  if (match[2] === "release") {
    if (releaseEntry(state, entry)) saveState(state);
    return json({ ok: true, released: true });
  }
  if (!entry.released) return json({ ok: true, released: false });
  if (!restoreEntry(state, entry)) {
    return json({ ok: false, error: "missing", message: t("released.missing") }, 409);
  }
  saveState(state);
  return json({ ok: true, released: false });
}

/** A navigation that cannot restore lands on the release page with a way back. */
function releasedResponse(req: Request, headers: Headers, state: State, entry: RegistryEntry, failed: boolean): Response {
  const nonce = crypto.randomUUID();
  const html = releasedPage({
    id: entry.id,
    name: basename(entry.path) || entry.path,
    path: shortenHome(entry.path),
    nonce,
    theme: state.theme,
    sessions: sessionsFor(state, entry.id),
    failed,
  });
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Content-Security-Policy", pageCsp({ nonce }));
  headers.set("Content-Length", String(Buffer.byteLength(html)));
  return new Response(isHead(req) ? null : html, { status: 200, headers });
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
  // Bun takes the bytes; the DOM types Response is declared against do not.
  return new Response(isHead(req) ? null : (asset.body as unknown as BodyInit), { status: 200, headers });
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

/** A path as a person reads it in the sessions list: $HOME shortened. */
function shortenHome(path: string): string {
  const home = process.env.HOME;
  if (home && (path === home || path.startsWith(home + "/"))) return "~" + path.slice(home.length);
  return path;
}

/** The daemon's registered entries as the compact sessions sheet lists them. */
function sessionsFor(state: State, currentId: string): string {
  const items: SessionItem[] = [];
  for (const entry of state.entries.values()) {
    const name = basename(entry.path) || entry.path;
    items.push({
      id: entry.id,
      kind: entry.kind,
      name,
      path: shortenHome(entry.path),
      href: entry.kind === "dir" ? contractEntryDirHref(entry.id) : entryFileHref(entry.id, name),
      current: entry.id === currentId,
      missing: pathMissing(entry.path),
      released: entry.released,
    });
  }
  return sessionMenuHtml(items);
}

/** `?shell=0` drops the top bar, tree and sessions: the rendered content alone. */
const SHELL_PARAM = "shell";
const SHELL_VALUE = "0";

/** A path relative to the entry root, decoded, slash-separated. */
function servedRel(entry: Entry, file: string): string {
  return relative(entry.root, file).split(sep).join("/");
}

/** The canonical URL of a directory under an entry, always with a trailing slash. */
function entryDirHref(entry: Entry, rel: string, filter: string | null): string {
  return contractEntryDirHref(entry.id, rel, filter);
}

/** The URL's last segment, already percent-encoded. */
function lastSegment(encoded: string): string {
  return encoded.slice(encoded.lastIndexOf("/") + 1);
}

interface FilePageOptions {
  /** Tree shell already built for a directory README, so the tree matches it. */
  tree?: BrowserTreeShell;
  /** The folder back-link override, for a README rendered at a directory URL. */
  backHref?: string;
  /** Prefix that resolves a Markdown document's relative links under a directory URL. */
  linkBase?: string;
  /** The inline disposition name; omitted when a README keeps the directory URL. */
  dispositionName?: string;
}

interface FileChrome {
  tree: BrowserTreeShell;
  bar: string;
  note: string;
}

/** The drawer choice the browser sent, or null when it has none. */
function requestTreeView(req: Request): TreeViewState | null {
  return treeViewFromCookie(req.headers.get("cookie"));
}

/** The filter choices in force for a page request: the browser's cookies over config defaults. */
function requestFilters(req: Request, state: State): TreeFilterPrefs {
  return filtersFromCookie(req.headers.get("cookie"), {
    gitignore: state.gitignore,
    hideHidden: state.hideHidden,
  });
}

/** The first-paint page class: a pinned open drawer owns the left column. */
function browserBodyClass(view: TreeViewState): string {
  return view.open && view.pinned ? "browser tree-pinned" : "browser";
}

function fileChrome(
  entry: Entry,
  file: string,
  stat: Stats,
  rel: string,
  filter: string | null,
  writable: boolean,
  filters: TreeFilterPrefs,
  treeView: TreeViewState | null,
  options: FilePageOptions,
): FileChrome {
  const name = basename(file);
  const reported = Bun.file(file).type || "";
  const meta = describeFile(file, reported, stat.size);
  const edit = writable ? editabilityOfServedPath(entry.root, entry.root, rel) : null;
  const backDir = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "";
  const back = options.backHref ?? entryDirHref(entry, backDir, filter);
  const bar = browserHeader({
    relativePath: rel,
    absolutePath: file,
    name,
    meta,
    back,
    writable,
    edit,
  });
  const tree =
    options.tree ??
    browserTree({
      entryId: entry.id,
      root: entry.root,
      selected: rel,
      query: filter,
      writable,
      entryKind: entry.kind,
      gitignore: filters.gitignore,
      hideHidden: filters.hideHidden,
      treeView,
    });
  return { tree, bar, note: browserEditNote(edit) };
}

function serveResource(
  req: Request,
  headers: Headers,
  state: State,
  entry: Entry,
  rawRest: string,
  navigation: boolean,
  writable: boolean,
): Response {
  const url = new URL(req.url);
  const theme = state.theme;
  const file = resolvePath(entry.root, rawRest);
  if (!file) return miss(req, "not-found", 404, undefined, theme);
  let stat: Stats;
  try {
    stat = statSync(file);
  } catch {
    return miss(req, "not-found", 404, undefined, theme);
  }
  const rawFilter = (url.searchParams.get("q") ?? "").trim();
  const filter = rawFilter === "" ? null : rawFilter;
  if (stat.isDirectory()) return serveDirectoryTarget(req, headers, state, entry, file, filter, writable);
  // Registering a path accepts only a regular file or a directory, so
  // anything else here — a FIFO, a device, a socket — is not served.
  if (!stat.isFile()) return miss(req, "not-found", 404, undefined, theme);
  const wantsDownload = url.searchParams.get(DOWNLOAD_PARAM) === DOWNLOAD_VALUE;
  return serveFileTarget(req, headers, state, entry, file, stat, filter, writable, navigation, wantsDownload, {
    dispositionName: basename(file),
  });
}

function serveDirectoryTarget(
  req: Request,
  headers: Headers,
  state: State,
  entry: Entry,
  dir: string,
  filter: string | null,
  writable: boolean,
): Response {
  const dirRel = servedRel(entry, dir);
  const readme = readmePath(dir);
  if (readme !== null) {
    let readmeStat: Stats;
    try {
      readmeStat = statSync(readme);
    } catch {
      return serveDirectoryListing(req, headers, state, entry, dir, dirRel, filter, writable);
    }
    const readmeRel = servedRel(entry, readme);
    const treeView = requestTreeView(req);
    const filters = requestFilters(req, state);
    const tree = browserTree({
      entryId: entry.id,
      root: entry.root,
      selected: readmeRel,
      query: filter,
      writable,
      entryKind: entry.kind,
      gitignore: filters.gitignore,
      hideHidden: filters.hideHidden,
      directoryTarget: dirRel,
      treeView,
    });
    const inside = relative(dir, readme).split(sep).join("/");
    const insideBase = inside.includes("/") ? inside.slice(0, inside.lastIndexOf("/") + 1) : "";
    // A slashed directory URL resolves relative links in place; an un-slashed
    // one is read as a file by the browser, so the folder names itself first.
    const slashed = new URL(req.url).pathname.endsWith("/");
    const linkBase = (slashed || dirRel === "" ? "" : encodePath(dirRel) + "/") + insideBase;
    // A framed navigation of a directory README gets the bare page, the same
    // as a framed .md link in a served HTML preview.
    const navigation = req.headers.get("sec-fetch-dest") !== "iframe";
    return serveFileTarget(req, headers, state, entry, readme, readmeStat, filter, writable, navigation, false, {
      tree,
      backHref: entryDirHref(entry, dirRel, filter),
      linkBase,
    });
  }
  return serveDirectoryListing(req, headers, state, entry, dir, dirRel, filter, writable);
}

function serveDirectoryListing(
  req: Request,
  headers: Headers,
  state: State,
  entry: Entry,
  dir: string,
  dirRel: string,
  filter: string | null,
  writable: boolean,
): Response {
  const nonce = crypto.randomUUID();
  const url = new URL(req.url);
  const bare = url.searchParams.get(SHELL_PARAM) === SHELL_VALUE;
  const treeView = requestTreeView(req);
  const view = treeView ?? defaultTreeView(entry.kind);
  const filters = requestFilters(req, state);
  const tree = bare
    ? undefined
    : browserTree({
        entryId: entry.id,
        root: entry.root,
        selected: null,
        treeSelected: dirRel === "" ? null : dirRel + "/",
        query: filter,
        writable,
        entryKind: entry.kind,
        gitignore: filters.gitignore,
        hideHidden: filters.hideHidden,
        directoryTarget: dirRel,
        treeView,
      });
  const folder = basename(dir) || dir;
  const parent = dirRel.slice(0, Math.max(0, dirRel.lastIndexOf("/")));
  const bar = bare
    ? ""
    : browserHeader({
        relativePath: dirRel === "" ? "/" : `${dirRel}/`,
        absolutePath: dir,
        name: folder,
        meta: "",
        back: entryDirHref(entry, parent, filter),
        file: false,
      });
  const body = "<section class=\"pane\">" + directoryView({
    id: entry.id,
    dir,
    root: entry.root,
    dirRel,
    folder,
    query: filter,
    gitignore: filters.gitignore,
    hideHidden: filters.hideHidden,
  }) + "</section>";
  const script = [
    copyScript(),
    streamScript({ id: entry.id, path: encodePath(dirRel), index: true, writable }),
  ].join("\n");
  const html = generatedPage({
    title: folder,
    body,
    nonce,
    script,
    assets: ["directory.js"],
    bodyClass: bare ? "" : browserBodyClass(view),
    theme: state.theme,
    tree,
    bar,
    sessions: bare ? undefined : sessionsFor(state, entry.id),
  });
  return serveGenerated(req, headers, { nonce }, html);
}

function isImageFile(path: string): boolean {
  return normalizeType(Bun.file(path).type || "").startsWith("image/");
}

/** Previous and next image in the same folder, in the tree's name order. */
function imageNavigation(
  entry: Entry,
  file: string,
  rel: string,
  filter: string | null,
  filters: TreeFilterPrefs,
): ImageNavInput | null {
  const dir = dirname(file);
  let paths: string[];
  try {
    paths = childListing(dir, "", {
      root: entry.root,
      gitignore: filters.gitignore,
      hideHidden: filters.hideHidden,
      compactChains: false,
    }).paths;
  } catch {
    return null;
  }
  const images = paths.filter((path) => !path.endsWith("/") && isImageFile(join(dir, path)));
  const prefix = rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/") + 1) : "";
  const current = rel.slice(prefix.length);
  const at = images.indexOf(current);
  if (at === -1 || images.length < 2) return null;
  const link = (name: string): ImageNavLink => ({ name, href: entryFileHref(entry.id, prefix + name, filter) });
  return {
    previous: link(images[(at - 1 + images.length) % images.length]!),
    next: link(images[(at + 1) % images.length]!),
    index: at + 1,
    total: images.length,
  };
}

function serveFileTarget(
  req: Request,
  headers: Headers,
  state: State,
  entry: Entry,
  file: string,
  stat: Stats,
  filter: string | null,
  writable: boolean,
  navigation: boolean,
  wantsDownload: boolean,
  options: FilePageOptions,
): Response {
  const name = basename(file);
  const rel = servedRel(entry, file);
  const theme = state.theme;
  const nonce = crypto.randomUUID();
  const reported = Bun.file(file).type || "";
  const sessions = sessionsFor(state, entry.id);
  const treeView = requestTreeView(req);
  const view = treeView ?? defaultTreeView(entry.kind);
  const filters = requestFilters(req, state);
  const pageClass = browserBodyClass(view);
  const url = new URL(req.url);
  const bare = url.searchParams.get(SHELL_PARAM) === SHELL_VALUE;

  const decision = decide({
    type: reported,
    navigation,
    path: file,
    head: isHead(req),
    framed: req.headers.get("sec-fetch-dest") === "iframe",
    download: wantsDownload,
    sample: navigation && !wantsDownload && needsSample(reported) ? readSample(file) : undefined,
  });
  // A framed markdown GET renders the bare content page instead of nesting a
  // second shell, the same as `?shell=0`.
  const barePage =
    bare || (decision.renderer === "markdown" && !navigation && req.headers.get("sec-fetch-dest") === "iframe");
  const imagePage = !barePage && (decision.nativeKind === "image" || decision.renderer === "svg");
  const imageNav = imagePage ? imageNavigation(entry, file, rel, filter, filters) : null;

  if (decision.renderer !== undefined || (decision.nativeKind !== undefined && !bare)) {
    const chrome = barePage
      ? null
      : fileChrome(entry, file, stat, rel, filter, writable, filters, treeView, options);
    const note = imagePage ? "" : (chrome?.note ?? "");
    const stream = streamScript({
      id: entry.id,
      path: encodePath(rel),
      index: false,
      writable,
    });
    const pageScript = [copyScript(), imageNav ? imageNavScript() : "", stream]
      .filter((part) => part !== "")
      .join("\n");
    const viewer = (content: string): string =>
      imagePage
        ? '<div class="image-viewer">' + content + (imageNav ? imageNavView(imageNav) : "") + "</div>"
        : content;
    const renderStatic = (
      content: string,
      pageOptions: { bodyClass?: string; frame?: boolean } = {},
    ): Response => {
      const html = generatedPage({
        title: name,
        body: "<section class=\"pane\">" + note + content + "</section>",
        nonce,
        script: pageScript,
        assets: ["directory.js"],
        bodyClass: pageOptions.bodyClass ?? (barePage ? "" : pageClass),
        theme,
        tree: chrome?.tree,
        bar: chrome?.bar,
        sessions: barePage ? undefined : sessions,
      });
      return serveGenerated(req, headers, { nonce, name: options.dispositionName, frame: pageOptions.frame }, html);
    };
    const renderStream = (chunks: AsyncIterable<string>, assets: string[]): Response => {
      const parts = generatedPageParts({
        title: name,
        nonce,
        script: pageScript,
        assets: ["directory.js", ...assets],
        bodyClass: barePage ? "" : pageClass,
        theme,
        tree: chrome?.tree,
        bar: chrome?.bar,
        sessions: barePage ? undefined : sessions,
      });
      const body = (async function* () {
        yield parts.head + "<section class=\"pane\">" + note;
        yield* chunks;
        yield "</section>" + parts.tail;
      })();
      return serveGenerated(req, headers, { nonce, name: options.dispositionName }, body);
    };
    switch (decision.renderer) {
      case "markdown": {
        const script = [copyScript(), markdownBoot() + "\n" + stream].join("\n");
        const transform = options.linkBase
          ? (html: string) => prefixRelativeUrls(html, options.linkBase!)
          : undefined;
        const body = (async function* () {
          const title = await markdownTitle(file, name);
          const parts = generatedPageParts({
            title,
            nonce,
            script,
            assets: ["directory.js", "pele.js"],
            bodyClass: barePage ? "" : pageClass,
            theme,
            tree: chrome?.tree,
            bar: chrome?.bar,
            sessions: barePage ? undefined : sessions,
          });
          yield parts.head + "<section class=\"pane\">" + note;
          yield* markdownChunks(file, transform);
          yield "</section>" + parts.tail;
        })();
        return serveGenerated(req, headers, { nonce, images: true, name: options.dispositionName }, body);
      }
      case "code":
        return renderStream(codeViewStream(file, name), []);
      case "csv":
        return renderStream(csvViewStream(file, decision.delimiter ?? ","), []);
      case "notebook":
        return renderStream(notebookViewStream(file), []);
      case "svg": {
        const reference = lastSegment(encodePath(rel));
        return renderStatic(viewer(svgView(reference, name).html));
      }
      case "download": {
        const reference = lastSegment(encodePath(rel));
        return renderStatic(downloadView({ name, size: stat.size, href: downloadHref(reference) }));
      }
    }
    const nativeKind = decision.nativeKind;
    if (nativeKind && !bare) {
      const src = lastSegment(encodePath(rel));
      return renderStatic(viewer(nativeView(nativeKind, src, name)), {
        bodyClass: `${pageClass} ${nativeKind === "frame" ? "native frame" : "native"}`,
        frame: nativeKind === "frame",
      });
    }
  }

  headers.set("Content-Type", decision.type);
  headers.set("Content-Disposition", contentDisposition(decision.inline, name));
  // Bun answers a Range request against a file body with 206; advertising the
  // capability up front lets a media player or PDF viewer seek instead of
  // downloading the whole file first, and HEAD reports it with the same headers.
  headers.set("Accept-Ranges", "bytes");
  if (decision.type.toLowerCase().startsWith("text/html")) headers.set("Content-Security-Policy", FILE_CSP);

  if (isHead(req)) {
    headers.set("Content-Length", String(stat.size));
    return new Response(null, { status: 200, headers });
  }
  return new Response(Bun.file(file), { status: 200, headers });
}

const TREE_PATH = /^\/__tree\/([0-9a-z]{8})(\/.*)?$/;

/**
 * One directory's direct children, for the tree's lazy expansion. The tree
 * addresses its own paths relative to the page, so this answers with names
 * relative to the directory asked for and the client puts the prefix back.
 */
function serveTree(req: Request, state: State, pathname: string): Response {
  if (req.method !== "GET") return plain("Method Not Allowed", 405);
  const match = TREE_PATH.exec(pathname);
  if (match === null) return plain("Not Found", 404);
  const entry = state.entries.get(match[1]!);
  if (entry === undefined) return plain("Not Found", 404);
  if (entry.released) return plain("Released", 410);
  touchEntry(entry);
  const dir = resolvePath(entry.root, match[2] ?? "");
  if (dir === null) return plain("Not Found", 404);
  try {
    if (!statSync(dir).isDirectory()) return plain("Not Found", 404);
  } catch {
    return plain("Not Found", 404);
  }
  // A file entry's tree is read-only: its served root is the file's folder,
  // which the tree may browse, but the entry itself is a single file.
  const writable = writeAccess(entry, state.write).writable;
  // A filter is asked of the daemon because the tree has only loaded the levels
  // the reader opened: a name three folders down is not in its model yet.
  const params = new URL(req.url).searchParams;
  const query = params.get("q");
  // The browser's saved setting travels with each request; without it the
  // daemon answers with the config default it rendered the page from.
  const { gitignore, hideHidden } = filtersFromQuery(params, {
    gitignore: state.gitignore,
    hideHidden: state.hideHidden,
  });
  if (query !== null) {
    const found = findListing(dir, query, { root: entry.root, gitignore, hideHidden });
    return json({
      ...found,
      ...(writable ? { editable: editabilityForListing(entry.root, dir, found.paths).editable } : {}),
    });
  }
  const listing = childListing(dir, "", { root: entry.root, gitignore, hideHidden });
  return json({
    paths: listing.paths,
    unloadedDirectories: listing.unloaded,
    hidden: listing.hidden,
    ignored: listing.ignored,
    ...(writable ? { editable: editabilityForListing(entry.root, dir, listing.paths).editable } : {}),
  });
}

const DIRS_PATH = /^\/__dirs\/([0-9a-z]{8})$/;
const WRITE_PATH = /^\/__write\/([0-9a-z]{8})$/;
/** A save carries a text file up to 2 MiB, with room for JSON escaping. */
const WRITE_BODY_LIMIT = 9 * 1024 * 1024;

function writeError(
  status: number,
  kind: string,
  message: string,
  details?: Record<string, unknown>,
): Response {
  return json({ ...(details ?? {}), ok: false, error: kind, message }, status);
}

function writableEntry(state: State, id: string): RegistryEntry | Response {
  const entry = state.entries.get(id);
  if (entry === undefined) return writeError(404, "not-found", t("daemon.noEntry"));
  if (entry.released) return writeError(410, "released", t("released.title"));
  touchEntry(entry);
  const access = writeAccess(entry, state.write);
  if (access.writable) return entry;
  if (access.denial === "write-mode-off") return writeError(403, "forbidden", t("daemon.writeOff"));
  if (access.denial === "file-entry") return writeError(403, "forbidden", t("daemon.fileEntryReadOnly"));
  return writeError(403, "forbidden", t("daemon.entryReadOnly"));
}

/**
 * Folder suggestions for the Move to dialog: only existing real folders inside
 * a writable directory entry's root, never symlinks. The same write-mode and
 * read-only gates as the write surface apply, so a read-only page cannot use it.
 */
function serveDirs(req: Request, state: State, pathname: string, url: URL): Response {
  if (req.method !== "GET") return writeError(405, "method-not-allowed", t("daemon.useGet"));
  const match = DIRS_PATH.exec(pathname);
  if (match === null) return writeError(404, "not-found", t("daemon.noEntry"));
  const gated = writableEntry(state, match[1]!);
  if (gated instanceof Response) return gated;
  const query = url.searchParams.get("q") ?? "";
  if (query.length > 1024) return writeError(400, "bad-request", t("daemon.queryTooLong"));
  try {
    const result = completeDirectories(gated.root, query);
    return json({ ok: true, ...result });
  } catch (error) {
    if (error instanceof FsError) return writeError(fsStatusForError(error), error.kind, error.message, error.details);
    throw error;
  }
}

function parseBaseline(value: unknown): EditBaseline | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record.mtimeMs !== "number" ||
    !Number.isFinite(record.mtimeMs) ||
    typeof record.size !== "number" ||
    !Number.isInteger(record.size) ||
    record.size < 0
  ) {
    return null;
  }
  return { mtimeMs: record.mtimeMs, size: record.size };
}

type WriteHandler = (entry: RegistryEntry, body: Record<string, unknown>) => Response;

function editLoad(entry: RegistryEntry, body: Record<string, unknown>): Response {
  if (typeof body.path !== "string") {
    return writeError(400, "bad-request", t("daemon.pathRelative"));
  }
  const loaded = readForEdit(entry.root, body.path);
  return json({ ok: true, ...loaded });
}

function editSave(entry: RegistryEntry, body: Record<string, unknown>): Response {
  if (typeof body.path !== "string") {
    return writeError(400, "bad-request", t("daemon.pathRelative"));
  }
  if (typeof body.content !== "string") {
    return writeError(400, "bad-request", t("error.contentText"));
  }
  const baseline = parseBaseline(body.baseline);
  if (baseline === null) {
    return writeError(400, "bad-request", t("daemon.baselineParts"));
  }
  const saved = saveForEdit(entry.root, {
    path: body.path,
    content: body.content,
    baseline,
  });
  return json({ ok: true, ...saved });
}

function writeDelete(entry: RegistryEntry, body: Record<string, unknown>): Response {
  if (typeof body.path !== "string") {
    return writeError(400, "bad-request", t("daemon.pathRelative"));
  }
  if (body.recursive !== undefined && typeof body.recursive !== "boolean") {
    return writeError(400, "bad-request", t("error.recursiveBool"));
  }
  if (body.dryRun !== undefined && typeof body.dryRun !== "boolean") {
    return writeError(400, "bad-request", t("daemon.dryRunBool"));
  }
  if (body.dryRun === true) {
    return json({ ok: true, ...describeEntry(entry.root, body.path) });
  }
  const deleted = deleteEntry(entry.root, {
    path: body.path,
    recursive: body.recursive as boolean | undefined,
  });
  return json({ ok: true, ...deleted });
}

function writeCreate(entry: RegistryEntry, body: Record<string, unknown>): Response {
  if (body.kind !== "file" && body.kind !== "dir") {
    return writeError(400, "bad-request", t("error.createKind"));
  }
  if (body.parent !== undefined && typeof body.parent !== "string") {
    return writeError(400, "bad-request", t("daemon.parentRelative"));
  }
  if (body.name !== undefined && typeof body.name !== "string") {
    return writeError(400, "bad-request", t("daemon.nameString"));
  }
  const created = createEntry(entry.root, {
    kind: body.kind,
    parent: body.parent as string | undefined,
    name: body.name as string | undefined,
  });
  return json({ ok: true, ...created }, 201);
}

function writeMove(entry: RegistryEntry, body: Record<string, unknown>): Response {
  if (typeof body.path !== "string") {
    return writeError(400, "bad-request", t("daemon.pathRelative"));
  }
  if (typeof body.to !== "string") {
    return writeError(400, "bad-request", t("daemon.targetRelative"));
  }
  if (body.replace !== undefined && typeof body.replace !== "boolean") {
    return writeError(400, "bad-request", t("error.replaceBool"));
  }
  const moved = moveEntry(entry.root, {
    path: body.path,
    to: body.to,
    replace: body.replace as boolean | undefined,
  });
  return json({ ok: true, ...moved });
}

function writeDuplicate(entry: RegistryEntry, body: Record<string, unknown>): Response {
  if (typeof body.path !== "string") {
    return writeError(400, "bad-request", t("daemon.pathRelative"));
  }
  const duplicated = duplicateEntry(entry.root, { path: body.path });
  return json({ ok: true, ...duplicated });
}

function writeRename(entry: RegistryEntry, body: Record<string, unknown>): Response {
  if (typeof body.path !== "string") {
    return writeError(400, "bad-request", t("daemon.pathRelative"));
  }
  if (typeof body.name !== "string") {
    return writeError(400, "bad-request", t("daemon.nameString"));
  }
  if (body.replace !== undefined && typeof body.replace !== "boolean") {
    return writeError(400, "bad-request", t("error.replaceBool"));
  }
  const renamed = renameEntry(entry.root, {
    path: body.path,
    name: body.name,
    replace: body.replace as boolean | undefined,
  });
  return json({ ok: true, ...renamed });
}

const WRITE_HANDLERS: Record<string, WriteHandler> = {
  "edit-load": editLoad,
  "edit-save": editSave,
  delete: writeDelete,
  create: writeCreate,
  move: writeMove,
  duplicate: writeDuplicate,
  rename: writeRename,
};

/**
 * The write surface: one JSON endpoint per operation on directory entries.
 * Authentication is the same origin cookie/token as every other route; write
 * mode and the entry's read-only state are checked before the body is read.
 */
/**
 * Reads a request body as UTF-8 text, counting bytes as they arrive so a body
 * without a Content-Length cannot grow memory past the limit. Null means the
 * limit was crossed.
 */
export async function readBodyText(req: Request, limit: number): Promise<string | null> {
  const body = req.body;
  if (body === null) return "";
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks).toString("utf8");
}

async function serveWrite(req: Request, state: State, pathname: string): Promise<Response> {
  if (req.method !== "POST") return writeError(405, "method-not-allowed", t("daemon.usePost"));
  const match = WRITE_PATH.exec(pathname);
  if (match === null) return writeError(404, "not-found", t("daemon.noEntry"));
  const gated = writableEntry(state, match[1]!);
  if (gated instanceof Response) return gated;

  const type = (req.headers.get("content-type") ?? "").toLowerCase();
  if (!type.startsWith("application/json")) {
    return writeError(400, "bad-request", t("daemon.expectedJson"));
  }
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > WRITE_BODY_LIMIT) {
    return writeError(400, "bad-request", t("daemon.bodyTooLarge"));
  }
  const text = await readBodyText(req, WRITE_BODY_LIMIT);
  if (text === null) {
    return writeError(400, "bad-request", t("daemon.bodyTooLarge"));
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return writeError(400, "bad-json", t("daemon.invalidJson"));
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return writeError(400, "bad-request", t("daemon.bodyObject"));
  }
  const body = parsed as Record<string, unknown>;
  const handler = typeof body.op === "string" ? WRITE_HANDLERS[body.op] : undefined;
  if (handler === undefined) return writeError(400, "bad-request", t("daemon.unsupportedOp"));
  try {
    return handler(gated, body);
  } catch (error) {
    if (error instanceof FsError) {
      return writeError(fsStatusForError(error), error.kind, error.message, error.details);
    }
    throw error;
  }
}

interface GeneratedPage {
  /** The page's own nonce: its inline script slot is the only script it runs. */
  nonce: string;
  /** Present when the page is a file's: the response then names that file. */
  name?: string;
  /** Markdown pages may reference remote images, so diagram icons load. */
  images?: boolean;
  /** The directory page frames a pdf or a served html from its own origin. */
  frame?: boolean;
}

/**
 * The one response shape every generated page has: the page's CSP for its
 * nonce and a streamed HTML body. Generated pages are chunked (no Content-Length
 * is known up front); HEAD answers the same headers without buffering a body.
 */
function serveGenerated(
  req: Request,
  headers: Headers,
  page: GeneratedPage,
  body: string | AsyncIterable<string>,
): Response {
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set(
    "Content-Security-Policy",
    pageCsp({ nonce: page.nonce, images: page.images === true, frame: page.frame === true }),
  );
  if (page.name !== undefined) headers.set("Content-Disposition", contentDisposition(true, page.name));
  // A chunked stream carries no Content-Length, so HEAD matches GET's headers
  // without pulling or rendering the body. Without the header Bun would turn
  // the empty body into `content-length: 0`.
  if (isHead(req)) {
    headers.set("Transfer-Encoding", "chunked");
    return new Response(null, { status: 200, headers });
  }
  const chunks: AsyncIterable<string> =
    typeof body === "string"
      ? (async function* () {
          yield body;
        })()
      : body;
  return streamResponse(chunks, headers);
}

// --- change streams -------------------------------------------------------

function sseHeaders(): Headers {
  const headers = baseHeaders();
  headers.set("Content-Type", "text/event-stream; charset=utf-8");
  return headers;
}

/** A complete, closed SSE response: a poll answer or a refused fifth stream. */
function sseOnce(body: string): Response {
  const headers = sseHeaders();
  headers.set("Content-Length", String(Buffer.byteLength(body)));
  return new Response(body, { status: 200, headers });
}

/**
 * The counter a client says it has seen. The query wins over the header because
 * a freshly constructed EventSource cannot send Last-Event-ID, so the page puts
 * the counter in the URL; a client that only follows the SSE specification
 * still reconnects correctly through the header.
 */
function requestedCounter(req: Request, url: URL, current: number): number | null {
  const query = url.searchParams.get("last");
  const raw = query !== null ? query : req.headers.get("last-event-id");
  if (raw === null || raw.trim() === "") return null;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) return null;
  return Math.min(value, current);
}

/**
 * `GET /__events/<id>`: a held stream while a slot is free, the one-shot poll
 * answer when the caller does not ask for SSE, and a `poll` frame followed by a
 * close when four streams are already held.
 */
function serveEvents(req: Request, state: State, entryId: string, url: URL): Response {
  const entry = state.entries.get(entryId);
  if (!entry) return plain("Not Found", 404);
  if (entry.released) return plain("Released", 410);
  touchEntry(entry);
  const last = requestedCounter(req, url, entry.counter);
  const watch = requestedWatch(url);
  // EventSource always asks for text/event-stream; a fetch poll does not, which
  // is how a short request is told apart from a held one.
  const wantsStream = (req.headers.get("accept") ?? "").includes("text/event-stream");

  if (!wantsStream) {
    let body = eventFrame("sync", entry.counter);
    if (shouldReplay(entry, last, watch)) body += eventFrame("replay", entry.counter);
    return sseOnce(body);
  }
  if (state.streams.size >= MAX_STREAMS) return sseOnce(eventFrame("poll", entry.counter));
  return openStream(state, entry, last, watch);
}

/** What a page is showing: its document path, or a directory index of direct children. */
interface WatchScope {
  path: string;
  index: boolean;
}

function requestedWatch(url: URL): WatchScope | null {
  const path = url.searchParams.get("watch");
  if (path === null) return null;
  return { path, index: url.searchParams.get("scope") === "index" };
}

/** Whether a changed path is one the page shows: the document itself, or an index's own entries. */
function watchConcerns(watch: WatchScope, path: string): boolean {
  if (path === watch.path) return true;
  if (!watch.index) return false;
  if (watch.path === "") return path !== "" && !path.includes("/");
  const prefix = watch.path + "/";
  return path.startsWith(prefix) && !path.slice(prefix.length).includes("/");
}

function shouldReplay(entry: RegistryEntry, last: number | null, watch: WatchScope | null): boolean {
  if (last === null || last >= entry.counter) return false;
  // A client without a scope cannot judge relevance, and lost history cannot
  // prove a miss was unrelated, so both keep the conservative banner.
  if (watch === null) return true;
  if (entry.recent.length === 0 || entry.recent[0]!.counter > last + 1) return true;
  return entry.recent.some((change) => change.counter > last && watchConcerns(watch, change.path));
}

function openStream(state: State, entry: RegistryEntry, last: number | null, watch: WatchScope | null): Response {
  const encoder = new TextEncoder();
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  let closed = false;
  let keepalive: ReturnType<typeof setInterval> | null = null;

  const slot: StreamSlot = {
    entryId: entry.id,
    send(frame) {
      if (closed || controller === null) return false;
      try {
        controller.enqueue(encoder.encode(frame));
        return true;
      } catch {
        // A cancelled stream rejects the enqueue: the peer is gone.
        return false;
      }
    },
    close() {
      if (closed) return;
      closed = true;
      if (keepalive !== null) clearInterval(keepalive);
      keepalive = null;
      try {
        controller?.close();
      } catch {}
      controller = null;
    },
  };

  // Counted before the stream starts so a fifth connection sees it, even though
  // this request is still being written.
  state.streams.add(slot);

  const body = new ReadableStream<Uint8Array>({
    start(pipe) {
      controller = pipe;
      // A tab that has seen nothing still needs a number to come back with.
      slot.send(eventFrame("sync", entry.counter));
      if (shouldReplay(entry, last, watch)) slot.send(eventFrame("replay", entry.counter));
      // Bun drops an idle connection after 10 s, and a failed write is itself
      // the signal that the peer went away.
      keepalive = setInterval(() => {
        if (!slot.send(": keepalive\n\n")) dropStream(state, slot);
      }, 5000);
      keepalive.unref?.();
    },
    cancel() {
      dropStream(state, slot);
    },
  });

  return new Response(body, { status: 200, headers: sseHeaders() });
}

function dropStream(state: State, slot: StreamSlot): void {
  if (!state.streams.has(slot)) return;
  state.streams.delete(slot);
  slot.close();
  // The entry's window starts when its last stream stops, whatever stopped it.
  const entry = state.entries.get(slot.entryId);
  if (entry && !entry.released && !hasStream(state, entry.id)) entry.lastActive = Date.now();
}

/** One change frame per changed path; a path the client cannot open is skipped. */
function noteChange(state: State, entry: RegistryEntry, paths: string[]): void {
  for (const rel of paths) {
    entry.counter += 1;
    const encoded = encodePath(rel);
    entry.recent.push({ counter: entry.counter, path: encoded });
    if (entry.recent.length > RECENT_CHANGES) entry.recent.shift();
    const frame = eventFrame("change", entry.counter, encoded);
    for (const slot of [...state.streams]) {
      if (slot.entryId !== entry.id) continue;
      if (!slot.send(frame)) dropStream(state, slot);
    }
  }
}

/** `close`: the entry is gone, so every page on it says so and stops listening. */
function closeStreamsOf(state: State, entry: RegistryEntry): void {
  for (const slot of [...state.streams]) {
    if (slot.entryId !== entry.id) continue;
    slot.send(eventFrame("closed", entry.counter));
    dropStream(state, slot);
  }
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

/** The read policy for a request path; see path-containment.ts. */
export function resolvePath(root: string, rawRest: string): string | null {
  return resolveRequestPath(root, rawRest);
}

/** The landing page as a response, for the root and for any navigation. */
function landing(req: Request, kind: LandingKind, status: number, path: string | undefined, theme: Theme): Response {
  const nonce = crypto.randomUUID();
  const html = landingPage({ kind, nonce, path, theme });
  const headers = baseHeaders();
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Content-Security-Policy", pageCsp({ nonce }));
  headers.set("Content-Length", String(Buffer.byteLength(html)));
  return new Response(isHead(req) ? null : html, { status, headers });
}

/**
 * A miss a browser can act on: the landing page when the request navigates,
 * the short plain line when it does not, so scripts keep a body they can parse.
 */
function miss(req: Request, kind: LandingKind, status: number, path: string | undefined, theme: Theme): Response {
  if (isNavigation(req)) return landing(req, kind, status, path, theme);
  return plain(status === 403 ? FORBIDDEN_LINE : "Not Found", status);
}

function plain(body: string, status: number): Response {
  const headers = baseHeaders();
  headers.set("Content-Type", "text/plain; charset=utf-8");
  return new Response(body, { status, headers });
}

function json(value: unknown, status = 200): Response {
  const headers = baseHeaders();
  headers.set("Content-Type", "application/json; charset=utf-8");
  return new Response(JSON.stringify(value), { status, headers });
}

function redirect(url: URL, headers: Headers): Response {
  headers.set("Location", url.toString());
  return new Response(null, { status: 302, headers });
}

// --- IPC ------------------------------------------------------------------

interface IpcPeer {
  buffer: string;
  attached?: boolean;
  /** Reply bytes the socket buffer did not take; finished when the socket drains. */
  outbox: Uint8Array;
}

/**
 * Bun's socket write is non-blocking and takes only what fits, returning how
 * many bytes it took. A reply bigger than the send buffer — a status over a
 * large registry — has to be finished when the socket drains; writing it once
 * loses the tail and leaves the caller waiting out its timeout.
 */
function sendReply(state: State, socket: Bun.Socket<IpcPeer>, text: string): void {
  const bytes = Buffer.from(text);
  const outbox =
    socket.data.outbox.length > 0 ? Buffer.concat([socket.data.outbox, bytes]) : bytes;
  // One big reply is allowed to stream, but a peer that keeps asking while
  // reading nothing must not grow the backlog without bound.
  if (outbox.length > MAX_IPC_FRAME_CHARS && socket.data.outbox.length > 0) {
    log(state, "ipc peer stopped reading its replies; dropping it");
    socket.data.outbox = new Uint8Array(0);
    socket.end();
    return;
  }
  socket.data.outbox = outbox;
  flushReplies(socket);
}

function flushReplies(socket: Bun.Socket<IpcPeer>): void {
  socket.data.outbox = writeAvailable(socket, socket.data.outbox);
}

function listenIpc(state: State, options: DaemonOptions) {
  return Bun.listen<IpcPeer>({
    unix: options.paths.socket,
    socket: {
      data(socket, chunk) {
        try {
          const peer = socket.data;
          peer.buffer += chunk.toString();
          if (peer.buffer.length > MAX_IPC_FRAME_CHARS) {
            log(state, "ipc peer exceeded the frame limit; dropping it");
            peer.buffer = "";
            socket.end();
            return;
          }
          const parsed = parseEnvelopes(peer.buffer);
          peer.buffer = parsed.rest;
          for (const envelope of parsed.messages) {
            void handleOp(envelope, state, options, socket)
              .then((reply) => {
                try {
                  sendReply(state, socket, JSON.stringify(reply) + "\n");
                } catch (error) {
                  log(state, `ipc reply failed: ${error instanceof Error ? error.message : String(error)}`);
                }
              })
              .catch((error) => log(state, `op failed: ${error instanceof Error ? error.message : String(error)}`));
          }
        } catch (error) {
          log(state, `ipc failed: ${error instanceof Error ? error.message : String(error)}`);
        }
      },
      open(socket) {
        socket.data = { buffer: "", outbox: new Uint8Array(0) };
      },
      drain(socket) {
        flushReplies(socket);
      },
      error() {},
      close(socket) {
        // A follower that goes away stops counting as activity, and the idle
        // window then starts from that moment rather than the last byte served.
        if (socket.data.attached !== true) return;
        socket.data.attached = false;
        state.held -= 1;
        if (state.held === 0) anchorActiveEntries(state);
      },
    },
  });
}

async function handleOp(
  envelope: Envelope,
  state: State,
  options: DaemonOptions,
  socket?: Bun.Socket<IpcPeer>,
): Promise<Envelope> {
  const reply = (ok: boolean, extra: Partial<Envelope> = {}): Envelope => ({
    v: PROTOCOL_VERSION,
    id: envelope.id,
    op: envelope.op,
    ok,
    ...extra,
  });
  // A peer must speak our protocol, except for the two ops that have to work
  // against a daemon of unknown vintage: ping, the readiness probe, and stop,
  // which is the recovery the mismatch message tells the caller to run.
  if (envelope.op !== "ping" && envelope.op !== "stop" && envelope.v !== PROTOCOL_VERSION) {
    return reply(false, { error: "daemon is from another version, run `openx stop`" });
  }
  switch (envelope.op) {
    case "ping":
      return reply(true, { data: { app: APP, pid: process.pid, version: VERSION } });
    case "register": {
      const data = envelope.data as { paths?: unknown; disableWrite?: unknown } | undefined;
      const wanted = data?.paths;
      if (!Array.isArray(wanted) || wanted.some((p) => typeof p !== "string")) {
        return reply(false, { error: "register needs a paths array" });
      }
      if (data?.disableWrite !== undefined && typeof data.disableWrite !== "boolean") {
        return reply(false, { error: "register needs a boolean disableWrite" });
      }
      return register(state, wanted as string[], data?.disableWrite === true, reply);
    }
    case "status": {
      const now = Date.now();
      // Each active entry runs its own release window. An attached follower
      // holds every release; a stream only holds its own entry, so the header
      // reports the shortest window still counting down, or nothing when every
      // active entry is held.
      let remaining: number | null = null;
      if (state.idleSeconds > 0 && state.held === 0) {
        const windows = [...state.entries.values()]
          .filter((entry) => !entry.released && !hasStream(state, entry.id))
          .map((entry) =>
            Math.max(0, Math.ceil((entry.lastActive + state.idleSeconds * 1000 - now) / 1000)),
          );
        if (windows.length > 0) remaining = Math.min(...windows);
      }
      const entries = [...state.entries.values()].map((entry) => ({
        id: entry.id,
        path: entry.path,
        root: entry.root,
        kind: entry.kind,
        watcher: entry.watcher?.state ?? "off",
        missing: pathMissing(entry.path),
        registeredAt: entry.registeredAt,
        reused: [...entry.reused],
        readOnly: isReadOnlyEntry(entry),
        released: entry.released,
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
          state: state.stateFile,
          write: state.write,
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
        // Tell the open pages first: the entry is going away, so a stream has
        // to end with an answer rather than a dropped connection.
        closeStreamsOf(state, entry);
        entry.watcher?.close();
        state.entries.delete(wantedId);
        closed.push({ id: entry.id, path: entry.path });
      }
      // A path another entry still covers is not gone; say so instead of
      // implying the close revoked it everywhere.
      const stillServed = closed
        .map(({ id, path }) => ({ id, path, by: idsCovering(state, path) }))
        .filter(({ by }) => by.length > 0);
      saveState(state);
      // A close is not activity. Closing the last stream does end activity, and
      // dropStream anchors the window at that moment.
      return reply(true, { data: { closed, unknown, stillServed } });
    }
    case "set-idle": {
      const seconds = (envelope.data as { seconds?: unknown } | undefined)?.seconds;
      if (typeof seconds !== "number" || !Number.isInteger(seconds) || seconds < 0) {
        return reply(false, { error: "set-idle needs a non-negative integer" });
      }
      state.idleSeconds = seconds;
      anchorActiveEntries(state);
      saveState(state);
      return reply(true);
    }
    case "attach":
      // The reply is the ordinary envelope and the connection is then held
      // open: `held` counts attached followers, which keep every session from
      // releasing until the socket closes.
      if (socket !== undefined && socket.data.attached !== true) {
        socket.data.attached = true;
        state.held += 1;
      }
      return reply(true, { data: { app: APP, pid: process.pid } });
    case "stop":
      // An explicit stop revokes the saved links; a SIGTERM (shutdown) keeps
      // them, which is why this lives here and not in stop().
      removePersistedState(state.stateFile);
      setTimeout(() => stop(state, options), 10);
      return reply(true);
    default:
      return reply(false, { error: `unknown op: ${envelope.op}` });
  }
}

/** A directory entry watches its subtree, a file entry its parent. */
function watchEntry(state: State, entry: RegistryEntry): void {
  entry.watcher = createEntryWatcher({
    root: entry.root,
    kind: entry.kind,
    path: entry.path,
    onChange: (paths) => noteChange(state, entry, paths),
  });
}

/** Restores the saved registry with the ids and reuse its URLs depend on. */
function resumeEntries(state: State, saved: PersistedState): void {
  for (const persisted of saved.entries) {
    const entry: RegistryEntry = {
      id: persisted.id,
      path: persisted.path,
      root: persisted.root,
      kind: persisted.kind,
      registeredAt: persisted.registeredAt,
      reused: [...persisted.reused],
      counter: persisted.counter,
      recent: [],
      readOnly: persistedMarker(persisted),
      released: persisted.released === true,
      lastActive: Date.now(),
    };
    // A path that vanished while the daemon was down keeps its entry (status
    // says missing); there is simply nothing to watch.
    if (!entry.released && !pathMissing(entry.path)) {
      try {
        watchEntry(state, entry);
      } catch (error) {
        log(
          state,
          `could not watch ${entry.path}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    state.entries.set(entry.id, entry);
  }
}

/** The state file is a convenience: a failed write must not fail a request. */
function saveState(state: State): void {
  if (state.stateFile === null) return;
  const entries = [...state.entries.values()].map(toPersistedEntry);
  try {
    writePersistedState(state.stateFile, {
      format: STATE_FORMAT,
      version: VERSION,
      protocol: PROTOCOL_VERSION,
      runtimeDir: state.runtimeDir,
      token: state.token,
      origin: state.origin,
      bind: state.bind,
      port: state.port,
      idle: state.idleSeconds,
      entries,
    });
  } catch (error) {
    log(
      state,
      `could not save state: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Six registration rules, first match wins: an exact entry path returns that
 * entry; a path inside an existing directory entry's tree is folded into it
 * (and listed as a reused path) without becoming an entry; everything else —
 * a sibling of a file entry, a directory inside a file entry's tree, a parent
 * of existing entries — gets an entry of its own. File entries never absorb.
 */
function register(
  state: State,
  wanted: string[],
  disableWrite: boolean,
  reply: (ok: boolean, extra?: Partial<Envelope>) => Envelope,
): Envelope {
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
    let stat: Stats;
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
    let existing = [...state.entries.values()].find((entry) => entry.path === path);
    if (existing?.released && !restoreEntry(state, existing)) {
      // The path changed kind while released, so the old entry can never serve
      // it again; replace it with a fresh entry instead of returning a broken link.
      state.entries.delete(existing.id);
      existing = undefined;
    }
    if (existing) {
      // A plain re-registration never lifts an existing marker; the flag can
      // only tighten an entry, and restoring writes means closing it first.
      if (disableWrite) existing.readOnly = markerAfterDisableWrite(existing);
      return describe(state, existing, path, false, dir);
    }

    const container = directoryEntryContaining(state, path);
    if (container && (!container.released || restoreEntry(state, container))) {
      if (disableWrite) container.readOnly = markerAfterDisableWrite(container);
      if (!container.reused.includes(path)) container.reused.push(path);
      return describe(state, container, path, true, dir);
    }

    const entry: RegistryEntry = {
      id: uniqueId((candidate) => state.entries.has(candidate)),
      path,
      root: dir ? path : dirname(path),
      kind: dir ? "dir" : "file",
      registeredAt: new Date().toISOString(),
      reused: [],
      counter: 0,
      recent: [],
      readOnly: markerForNewEntry(dir ? "dir" : "file", disableWrite),
      released: false,
      lastActive: Date.now(),
    };
    watchEntry(state, entry);
    state.entries.set(entry.id, entry);
    return describe(state, entry, path, false, dir);
  });

  saveState(state);
  return reply(true, { data: { entries: replied } });
}

/** The deepest directory entry whose tree strictly contains `path`. */
function directoryEntryContaining(state: State, path: string): RegistryEntry | undefined {
  let best: RegistryEntry | undefined;
  for (const entry of state.entries.values()) {
    if (entry.kind !== "dir") continue;
    if (!insideRoot(entry.root, path) || path === entry.root) continue;
    if (!best || entry.root.length > best.root.length) best = entry;
  }
  return best;
}

function describe(state: State, entry: RegistryEntry, target: string, reused: boolean, dir: boolean) {
  const rel = target === entry.root ? "" : target.slice(entry.root.length + 1);
  const href = dir ? contractEntryDirHref(entry.id, rel) : entryFileHref(entry.id, rel);
  const url = withToken(state.origin, href, state.token);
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
    const inTree = entry.kind === "dir" && path !== entry.root && insideRoot(entry.root, path);
    if (direct || inTree) ids.push(entry.id);
  }
  return ids;
}

// --- watchers -------------------------------------------------------------
//
// A watcher watches a directory, never a file inode: an editor that saves by
// writing a temporary file and renaming it over the target never touches the
// old inode. A directory entry watches its own subtree recursively; a file
// entry watches its parent and keeps the one name it serves. Where recursive
// watching is unavailable the entry degrades to a scan of the tree every two
// seconds, and where even that fails it is left `off`.

export interface WatchHandle {
  close(): void;
  onError?(handler: () => void): void;
}

/** The two capabilities a watcher needs, so both failure branches are testable. */
export interface WatchBackend {
  watch(dir: string, recursive: boolean, listener: (filename: string | null) => void): WatchHandle;
  /**
   * Relative path to a change signature for everything under `root`. An optional
   * predicate lets a scan skip ignored entries before descending into them.
   */
  scan(root: string, skip?: (rel: string, isDir: boolean) => boolean): Map<string, string>;
}

export interface EntryWatcher {
  readonly state: WatcherState;
  close(): void;
}

export interface WatcherOptions {
  /** The entry's served root. */
  root: string;
  /** A directory entry watches the whole subtree; a file entry one name in it. */
  kind: EntryKind;
  /** The registered path: only a file entry's name is filtered out. */
  path: string;
  onChange: (paths: string[]) => void;
  backend?: WatchBackend;
  debounceMs?: number;
  pollMs?: number;
  /** Existence check used to drop a temporary name that a rename already replaced. */
  exists?: (rel: string) => boolean;
}

/** Change frames kept per entry so a reconnect can match missed changes to its page. */
const RECENT_CHANGES = 512;

const WATCH_DEBOUNCE_MS = 250;
const WATCH_POLL_MS = 2_000;
/** The openx save/move temp names: `.openx-tmp-` or `.openx-move-` plus 12 hex digits. */
const OPENX_TEMP_NAME = /^\.openx-(?:tmp|move)-[0-9a-f]{12}$/;
/** Names that editors create and rename away during an atomic save. */
function isTemporaryName(rel: string): boolean {
  const name = rel.slice(rel.lastIndexOf("/") + 1);
  return (
    name.startsWith(".") ||
    name.endsWith("~") ||
    /\.(?:tmp|swp|swx)$/i.test(name) ||
    OPENX_TEMP_NAME.test(name)
  );
}

const fsBackend: WatchBackend = {
  watch(dir, recursive, listener) {
    const watcher = watch(dir, { recursive }, (_event, filename) =>
      listener(typeof filename === "string" ? filename : null),
    );
    return {
      close: () => watcher.close(),
      onError: (handler) => {
        watcher.on("error", handler);
      },
    };
  },
  scan(root, skip) {
    const signatures = new Map<string, string>();
    const walk = (dir: string, prefix: string): void => {
      let entries: Dirent[];
      try {
        entries = readdirSync(dir, { withFileTypes: true });
      } catch (error) {
        // A deleted root is not a failure: polling must survive it so a
        // recreated root is noticed again.
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw error;
      }
      for (const entry of entries) {
        const rel = prefix ? prefix + "/" + entry.name : entry.name;
        const full = join(dir, entry.name);
        if (entry.isDirectory()) {
          if (skip?.(rel, true)) continue;
          signatures.set(rel, "d");
          walk(full, rel);
          continue;
        }
        if (OPENX_TEMP_NAME.test(entry.name)) continue;
        if (skip?.(rel, false)) continue;
        try {
          const stat = statSync(full);
          signatures.set(rel, `f:${stat.size}:${stat.mtimeMs}`);
        } catch {
          signatures.set(rel, "f:?");
        }
      }
    };
    walk(root, "");
    return signatures;
  },
};

/**
 * Watches one entry and calls `onChange` with paths relative to the served
 * root. Events are debounced per entry; a temporary name that no longer exists
 * when the burst is flushed is dropped, so an atomic save reports only the file
 * a reader can actually open.
 */
export function createEntryWatcher(options: WatcherOptions): EntryWatcher {
  const backend = options.backend ?? fsBackend;
  const isFile = options.kind === "file";
  const only = isFile ? basename(options.path) : null;
  const debounceMs = options.debounceMs ?? WATCH_DEBOUNCE_MS;
  const pollMs = options.pollMs ?? WATCH_POLL_MS;
  const exists =
    options.exists ??
    ((rel: string) => {
      try {
        statSync(rel ? join(options.root, rel) : options.root);
        return true;
      } catch {
        return false;
      }
    });

  let current: WatcherState = "off";
  let handle: WatchHandle | null = null;
  let parentHandle: WatchHandle | null = null;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let lastScan: Map<string, string> | null = null;
  const pending = new Set<string>();
  // Recently seen kinds, so deleting a file whose name is also a directory-only
  // pattern does not read as deleting a directory.
  const kinds = new Map<string, boolean>();
  let closed = false;

  const relevant = (rel: string): boolean => only === null || rel === only;
  // The watcher always ignores .gitignore-matched paths, regardless of the listing filter.
  const rules = new ListingPolicy({ root: options.root });
  const isGitignore = (rel: string): boolean => rel === ".gitignore" || rel.endsWith("/.gitignore");
  const skipPredicate = (rel: string, isDir: boolean): boolean => rules.ignores(rel, isDir);

  function queue(rel: string, knownDir?: boolean): void {
    if (closed) return;
    const normalized = rel.split("\\").join("/");
    const name = normalized.slice(normalized.lastIndexOf("/") + 1);
    if (OPENX_TEMP_NAME.test(name)) return;
    if (normalized === "" || isGitignore(normalized)) rules.invalidate();
    if (!relevant(normalized)) return;
    if (normalized !== "") {
      let dir = knownDir;
      if (dir === undefined) {
        try {
          dir = statSync(join(options.root, normalized)).isDirectory();
          kinds.delete(normalized);
          kinds.set(normalized, dir);
          if (kinds.size > 512) {
            const oldest = kinds.keys().next().value;
            if (oldest !== undefined) kinds.delete(oldest);
          }
        } catch {
          const remembered = kinds.get(normalized);
          if (remembered !== undefined) {
            dir = remembered;
            kinds.delete(normalized);
          }
        }
      }
      // Check ignored before invalidating: churn inside an ignored directory
      // must not clear the rule cache for every directory event.
      const ignored =
        dir === undefined
          ? rules.ignores(normalized, false) || rules.ignores(normalized, true)
          : rules.ignores(normalized, dir);
      if (ignored) return;
      // A directory event can add or remove a nested .gitignore.
      if (dir === true) rules.invalidate();
    }
    pending.add(normalized);
    if (flushTimer === null) flushTimer = setTimeout(flush, debounceMs);
  }

  function flush(): void {
    flushTimer = null;
    if (pending.size === 0) return;
    const paths = [...pending];
    pending.clear();
    const kept = new Set(paths.filter((rel) => exists(rel)));
    // Nothing in the burst survived: it was a deletion, and that still matters.
    // Otherwise a vanished name is dropped only when it looks like an editor's
    // temporary name, so a rename reports both the old and the new path.
    const report =
      kept.size > 0 ? paths.filter((rel) => kept.has(rel) || !isTemporaryName(rel)) : paths;
    if (report.length > 0) options.onChange(report);
  }

  function stopWatching(): void {
    for (const watcher of [handle, parentHandle]) {
      try {
        watcher?.close();
      } catch {}
    }
    handle = null;
    parentHandle = null;
  }

  function stopPolling(): void {
    if (pollTimer !== null) clearInterval(pollTimer);
    pollTimer = null;
  }

  function startPolling(): void {
    stopWatching();
    stopPolling();
    lastScan = null;
    try {
      lastScan = backend.scan(options.root, skipPredicate);
    } catch {
      current = "off";
      return;
    }
    current = "polling";
    pollTimer = setInterval(pollOnce, pollMs);
    pollTimer.unref?.();
  }

  function pollOnce(): void {
    let next: Map<string, string>;
    try {
      next = backend.scan(options.root, skipPredicate);
    } catch {
      stopPolling();
      current = "off";
      return;
    }
    const previous = lastScan;
    lastScan = next;
    if (!previous) return;
    for (const [rel, signature] of next) {
      if (previous.get(rel) !== signature) queue(rel, signature === "d");
    }
    for (const [rel, signature] of previous) {
      if (!next.has(rel)) queue(rel, signature === "d");
    }
  }

  function armSubtree(): boolean {
    try {
      handle = backend.watch(options.root, true, (filename) => queue(filename ?? ""));
      handle.onError?.(() => startPolling());
      current = "watching";
      return true;
    } catch {
      return false;
    }
  }

  if (isFile) {
    stopWatching();
    try {
      handle = backend.watch(options.root, false, (filename) => queue(filename ?? ""));
      handle.onError?.(() => startPolling());
      current = "watching";
    } catch {
      startPolling();
    }
  } else if (!armSubtree()) {
    startPolling();
  } else {
    // A directory entry also watches its parent: inotify loses the watch with
    // the directory itself, so only the parent can report a recreated root.
    const parent = dirname(options.root);
    if (parent !== options.root) {
      try {
        parentHandle = backend.watch(parent, false, (filename) => {
          if (filename !== null && filename !== basename(options.root)) return;
          // The root moved or came back: a fresh recursive watch is the only
          // way to follow the new inode.
          stopWatching();
          if (!armSubtree()) startPolling();
          queue("");
        });
      } catch {
        // Losing the parent watch costs crash recovery, not the subtree watch.
      }
    }
  }

  return {
    get state() {
      return current;
    },
    close() {
      closed = true;
      stopWatching();
      stopPolling();
      if (flushTimer !== null) clearTimeout(flushTimer);
      flushTimer = null;
      pending.clear();
    },
  };
}

// --- lifetime -------------------------------------------------------------

function tickIdle(state: State): void {
  if (state.idleSeconds <= 0) return;
  // An attached follower holds every window.
  if (state.held > 0) return;
  // Open SSE streams are counted in pendingRequests too, but each holds only
  // its own entry. A non-stream response still being written refreshes every
  // active clock, so a long download is neither cut off nor mistaken for idleness.
  const writing = state.server === null ? 0 : state.server.pendingRequests - state.streams.size;
  if (writing > 0) {
    anchorActiveEntries(state);
    return;
  }
  const now = Date.now();
  let changed = false;
  for (const entry of state.entries.values()) {
    if (entry.released) continue;
    // An open page stream holds its own entry's window.
    if (hasStream(state, entry.id)) continue;
    if (now - entry.lastActive < state.idleSeconds * 1000) continue;
    releaseEntry(state, entry);
    log(state, `released ${entry.id} after idle`);
    changed = true;
  }
  if (changed) saveState(state);
}

function stop(state: State, options: DaemonOptions): void {
  for (const entry of state.entries.values()) entry.watcher?.close();
  for (const slot of [...state.streams]) dropStream(state, slot);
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