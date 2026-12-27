// Open hooks: optional user commands run by the CLI around opening paths.
// Declared under [hooks] in ~/.openx/config.toml. Hooks fail open: a failing or
// slow hook is reported on stderr and never blocks, aborts or dirties stdout.

import { basename } from "node:path";

export const DEFAULT_HOOK_TIMEOUT = 10;

export interface Hook {
  /** Shell command run through /bin/sh -c; the target path is in $OPENX_PATH. */
  command: string;
  /** Glob matched against the file name, or the whole path when it contains "/". */
  match?: string;
  /** Seconds a pre_open hook may run before it is killed. */
  timeout: number;
}

export interface Hooks {
  preOpen: Hook[];
  postOpen: Hook[];
}

export const DEFAULT_HOOKS: Hooks = { preOpen: [], postOpen: [] };

const PHASES: readonly [keyof Hooks, string][] = [
  ["preOpen", "pre_open"],
  ["postOpen", "post_open"],
];

/**
 * Reads the [hooks] table. Each phase is a list of command strings or tables
 * ({ command, match?, timeout? }); a bad entry is skipped with a warning and the
 * rest stay in force.
 */
export function parseHooks(raw: unknown, file: string): { hooks: Hooks; warnings: string[] } {
  const hooks: Hooks = { preOpen: [], postOpen: [] };
  const warnings: string[] = [];
  if (raw === undefined) return { hooks, warnings };
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    warnings.push(`openx: ignoring hooks in ${file}: expected a table`);
    return { hooks, warnings };
  }

  const table = raw as Record<string, unknown>;
  for (const [field, name] of PHASES) {
    if (!(name in table)) continue;
    const list = table[name];
    if (!Array.isArray(list)) {
      warnings.push(`openx: ignoring hooks.${name} in ${file}: expected a list`);
      continue;
    }
    list.forEach((item, index) => {
      const where = `hooks.${name}[${index}]`;
      if (typeof item === "string") {
        const command = item.trim();
        if (command === "") {
          warnings.push(`openx: ignoring ${where} in ${file}: command is empty`);
          return;
        }
        hooks[field].push({ command, timeout: DEFAULT_HOOK_TIMEOUT });
        return;
      }
      if (item === null || typeof item !== "object" || Array.isArray(item)) {
        warnings.push(`openx: ignoring ${where} in ${file}: expected a command string or table`);
        return;
      }
      const entry = item as Record<string, unknown>;
      const command = typeof entry.command === "string" ? entry.command.trim() : "";
      if (command === "") {
        warnings.push(`openx: ignoring ${where} in ${file}: command must be a non-empty string`);
        return;
      }
      let match: string | undefined;
      if ("match" in entry) {
        if (typeof entry.match !== "string" || entry.match.trim() === "") {
          warnings.push(`openx: ignoring ${where} in ${file}: match must be a non-empty glob`);
          return;
        }
        match = entry.match;
      }
      let timeout = DEFAULT_HOOK_TIMEOUT;
      if ("timeout" in entry) {
        if (field !== "preOpen") {
          warnings.push(`openx: ignoring timeout in ${where} in ${file}: timeout only applies to pre_open`);
        } else {
          const value = entry.timeout;
          if (typeof value === "number" && Number.isFinite(value) && value > 0) {
            timeout = value;
          } else {
            warnings.push(`openx: ignoring timeout in ${where} in ${file}: expected a positive number of seconds`);
          }
        }
      }
      hooks[field].push(match === undefined ? { command, timeout } : { command, match, timeout });
    });
  }
  return { hooks, warnings };
}

/** A pattern without "/" matches the file name; with "/" it matches the full path. */
export function hookMatches(hook: Hook, path: string): boolean {
  if (hook.match === undefined) return true;
  const target = hook.match.includes("/") ? path : basename(path);
  return new Bun.Glob(hook.match).match(target);
}

/**
 * Runs the matching pre_open hooks for one path in declaration order. Waits for
 * each hook up to its timeout; failures and timeouts are reported and skipped.
 */
export async function runPreOpenHooks(
  hooks: Hooks,
  path: string,
  report: (line: string) => void = () => {},
  env: Record<string, string | undefined> = process.env,
): Promise<void> {
  for (const hook of hooks.preOpen) {
    if (!hookMatches(hook, path)) continue;
    const failure = await runPreOpenHook(hook, path, env);
    if (failure !== null) report(`openx: pre_open hook ${failure} for ${path}: ${hook.command}`);
  }
}

function hookEnv(path: string, env: Record<string, string | undefined>): Record<string, string | undefined> {
  return { ...env, OPENX_PATH: path };
}

function killGroup(child: Bun.Subprocess): void {
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {}
  }
}

async function runPreOpenHook(
  hook: Hook,
  path: string,
  env: Record<string, string | undefined>,
): Promise<string | null> {
  const running: { child?: Bun.Subprocess } = {};
  const onSignal = (signal: NodeJS.Signals): void => {
    if (running.child) killGroup(running.child);
    process.exit(signal === "SIGINT" ? 130 : 143);
  };
  const stopSignals = (): void => {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  let child: Bun.Subprocess;
  try {
    child = Bun.spawn(["/bin/sh", "-c", hook.command], {
      env: hookEnv(path, env),
      // A hook's output goes to stderr so stdout stays one bare URL per line.
      stdio: ["ignore", 2, 2],
      detached: true,
    });
  } catch (error) {
    stopSignals();
    return `could not start: ${error instanceof Error ? error.message : String(error)}`;
  }
  running.child = child;

  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    killGroup(child);
  }, hook.timeout * 1000);
  const code = await child.exited;
  clearTimeout(timer);
  stopSignals();
  if (timedOut) return `timed out after ${hook.timeout}s`;
  if (code !== 0) return `exited with code ${code}`;
  return null;
}

/**
 * Starts the matching post_open hooks for one path without waiting: each child
 * is detached with every stream ignored, so the CLI returns immediately and its
 * stdout stays clean.
 */
export function startPostOpenHooks(
  hooks: Hooks,
  path: string,
  env: Record<string, string | undefined> = process.env,
): void {
  for (const hook of hooks.postOpen) {
    if (!hookMatches(hook, path)) continue;
    try {
      const child = Bun.spawn(["/bin/sh", "-c", hook.command], {
        env: hookEnv(path, env),
        stdio: ["ignore", "ignore", "ignore"],
        detached: true,
      });
      child.unref();
    } catch {
      // Fire-and-forget: a hook that cannot start never changes the CLI result.
    }
  }
}
