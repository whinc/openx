// Persistent state: the registry and token a daemon can resume from. The file
// lives in the runtime directory for a one-off restart, and in ~/.openx when
// that directory exists: a URL then outlives the daemon instead of the session.

import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { persistedMarker } from "./entry-access.ts";
import type { EntryKind } from "./shared.ts";

/** The shape this build reads and writes; a future change bumps it. */
export const STATE_FORMAT = 1;

export interface PersistedEntry {
  id: string;
  path: string;
  root: string;
  kind: EntryKind;
  reused: string[];
  registeredAt: string;
  /** The last change id a page may have seen; keeps reconnects monotonic. */
  counter: number;
  /** The --disable-write marker; only directory entries carry one; survives restart. */
  readOnly: boolean;
  /** True after the idle window released the session; the entry stays restorable. */
  released: boolean;
}

/** The entry fields a state file keeps, from a live entry or a status line. */
export function toPersistedEntry(entry: {
  id: string;
  path: string;
  root: string;
  kind: EntryKind;
  reused?: string[];
  registeredAt?: string;
  counter?: number;
  readOnly?: boolean;
  released?: boolean;
}): PersistedEntry {
  return {
    id: entry.id,
    path: entry.path,
    root: entry.root,
    kind: entry.kind,
    reused: Array.isArray(entry.reused) ? [...entry.reused] : [],
    registeredAt: entry.registeredAt ?? new Date().toISOString(),
    counter: typeof entry.counter === "number" ? entry.counter : 0,
    readOnly: persistedMarker({ kind: entry.kind, readOnly: entry.readOnly === true }),
    released: entry.released === true,
  };
}

export interface PersistedState {
  format: number;
  version: string;
  protocol: number;
  runtimeDir: string;
  token: string;
  origin: string;
  bind: string;
  port: number;
  idle: number;
  entries: PersistedEntry[];
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Where the daemon may keep a state file, or null for no persistence. An
 * explicit OPENX_STATE_DIR wins so a test or a second profile can move it; a
 * custom runtime directory otherwise owns nothing persistent, because two
 * daemons sharing one state file would overwrite each other's URLs.
 */
export function stateFileFor(env: NodeJS.ProcessEnv = process.env): string | null {
  const explicit = env.OPENX_STATE_DIR?.trim();
  if (explicit) {
    if (isAbsolute(explicit)) return join(explicit, "state.json");
    console.error(`openx: ignoring OPENX_STATE_DIR=${explicit}: not an absolute path`);
  }
  if (env.OPENX_RUNTIME_DIR?.trim()) return null;
  const home = env.HOME?.trim();
  if (!home) return null;
  const dir = join(home, ".openx");
  return isDirectory(dir) ? join(dir, "state.json") : null;
}

/**
 * Reads a state file, dropping entries it cannot trust. A torn or foreign file
 * is simply absent: the daemon must never fail to start because of it.
 */
export function readPersistedState(file: string): PersistedState | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
  const state = parsed as Partial<PersistedState>;
  if (!state || state.format !== STATE_FORMAT) return null;
  if (typeof state.token !== "string" || state.token === "") return null;
  if (typeof state.version !== "string" || typeof state.protocol !== "number") return null;
  if (typeof state.runtimeDir !== "string" || typeof state.origin !== "string") return null;
  if (typeof state.bind !== "string" || typeof state.port !== "number") return null;
  if (typeof state.idle !== "number" || !Array.isArray(state.entries)) return null;
  const entries: PersistedEntry[] = [];
  for (const raw of state.entries) {
    const entry = raw as Partial<PersistedEntry>;
    if (!entry || typeof entry.id !== "string" || !/^[0-9a-z]{8}$/.test(entry.id)) continue;
    if (typeof entry.path !== "string" || typeof entry.root !== "string") continue;
    if (entry.kind !== "file" && entry.kind !== "dir") continue;
    entries.push({
      id: entry.id,
      path: entry.path,
      root: entry.root,
      kind: entry.kind,
      reused: Array.isArray(entry.reused) ? entry.reused.filter((p) => typeof p === "string") : [],
      registeredAt:
        typeof entry.registeredAt === "string" ? entry.registeredAt : new Date(0).toISOString(),
      counter: typeof entry.counter === "number" ? entry.counter : 0,
      readOnly: persistedMarker({ kind: entry.kind!, readOnly: entry.readOnly === true }),
      released: entry.released === true,
    });
  }
  return { ...(state as PersistedState), entries };
}

/** True when a saved state describes this daemon's runtime directory and listener. */
export function stateMatches(
  state: PersistedState,
  daemon: { runtimeDir: string; bind: string; port: number },
): boolean {
  return (
    state.runtimeDir === daemon.runtimeDir && state.bind === daemon.bind && state.port === daemon.port
  );
}

/** Atomic 0600 write: a torn state file would look like no state at all. */
export function writePersistedState(file: string, state: PersistedState): void {
  const dir = dirname(file);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${Date.now()}`;
  writeFileSync(tmp, JSON.stringify(state) + "\n", { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, file);
}

export function removePersistedState(file: string | null): void {
  if (file === null) return;
  try {
    rmSync(file);
  } catch {
    // absent already: nothing to revoke
  }
}
