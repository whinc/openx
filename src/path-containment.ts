// One place that answers "is this path inside the served root, and how".
// Two named policies share it: reads follow symlinks that stay inside the root;
// writes refuse any symlink component and prove every parent is a real directory.
// No i18n and no HTTP here: callers map a PathViolation to their own error.

import { lstatSync, realpathSync, statSync } from "node:fs";
import type { Dirent, Stats } from "node:fs";
import { join, sep } from "node:path";

/** True when `path` is `root` or below it; a root of "/" needs no doubled separator. */
export function insideRoot(root: string, path: string): boolean {
  if (path === root) return true;
  return path.startsWith(root.endsWith(sep) ? root : root + sep);
}

/**
 * The request path is split before anything is decoded, each segment is decoded
 * on its own, and the joined result is realpath'd and must stay inside root:
 * a symlink pointing out of the tree is a 404.
 */
export function resolveRequestPath(root: string, rawRest: string): string | null {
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
  return resolveReadPath(root, parts);
}

/**
 * A tree path resolved under `dir`. The value arrives decoded (it came from a
 * query parameter), so it is validated the same way a request path is and never
 * handed to a decoder again.
 */
export function resolveTreePath(dir: string, rel: string): string | null {
  const parts: string[] = [];
  for (const part of rel.split("/")) {
    if (part === "") continue;
    if (part === "." || part === ".." || part.includes("\u0000")) return null;
    parts.push(part);
  }
  return resolveReadPath(dir, parts);
}

function resolveReadPath(base: string, parts: string[]): string | null {
  let real: string;
  try {
    real = realpathSync(join(base, ...parts));
  } catch {
    return null;
  }
  return insideRoot(base, real) ? real : null;
}

/**
 * One listing entry as the tree shows it: a symlink whose target leaves the
 * served root is skipped, and a broken link is skipped too.
 */
export function visibleEntryRead(
  dir: string,
  entry: Dirent,
  rootReal: string,
): { name: string; dir: boolean } | null {
  if (!entry.isSymbolicLink()) return { name: entry.name, dir: entry.isDirectory() };
  let real: string;
  try {
    real = realpathSync(join(dir, entry.name));
  } catch {
    return null;
  }
  if (!insideRoot(rootReal, real)) return null;
  try {
    return { name: entry.name, dir: statSync(real).isDirectory() };
  } catch {
    return null;
  }
}

/** Why the write policy refused a path; callers map each reason to their own message. */
export type WritePathReason =
  | "relative-root"
  | "segments"
  | "invalid-name"
  | "invalid-chars"
  | "empty-path"
  | "parent-missing"
  | "parent-not-dir"
  | "parent-io"
  | "symlink-write"
  | "outside-root"
  | "missing"
  | "io"
  | "symlink-entry";

export class PathViolation extends Error {
  constructor(readonly reason: WritePathReason, readonly cause?: unknown) {
    super(reason);
    this.name = "PathViolation";
  }
}

function errno(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException | undefined)?.code;
}

/** A path relative to the served root, split into segments; `""` is the root itself. */
export function parseRelativeParts(value: unknown): string[] {
  if (value === undefined || value === "") return [];
  if (typeof value !== "string" || value.includes("\0") || value.includes("\\") || value.startsWith("/")) {
    throw new PathViolation("relative-root");
  }
  const parts = value.split("/");
  for (const part of parts) {
    if (part === "" || part === "." || part === "..") throw new PathViolation("segments");
  }
  return parts;
}

/** Like parseRelativeParts, but one trailing slash on a folder path is allowed. */
export function parseRelativeDirParts(value: unknown): string[] {
  let candidate = value;
  if (typeof candidate === "string" && candidate.endsWith("/") && candidate.length > 1) {
    candidate = candidate.slice(0, -1);
  }
  return parseRelativeParts(candidate);
}

export function validateWriteName(value: unknown): string {
  if (typeof value !== "string" || value === "" || value === "." || value === "..") {
    throw new PathViolation("invalid-name");
  }
  if (/[\u0000-\u001f\u007f/\\]/.test(value)) throw new PathViolation("invalid-chars");
  return value;
}

/**
 * The existing parent directory for a create, with every component checked as
 * a real directory and not a symlink. A symlink anywhere on the way is refused
 * outright, whether it points out of the root or not.
 */
export function resolveWriteParent(realRoot: string, parent: unknown): { dir: string; parts: string[] } {
  const parts = parseRelativeParts(parent);
  let current = realRoot;
  for (const part of parts) {
    const next = join(current, part);
    let stat;
    try {
      stat = lstatSync(next);
    } catch (error) {
      throw new PathViolation(errno(error) === "ENOENT" ? "parent-missing" : "parent-io", error);
    }
    if (stat.isSymbolicLink()) throw new PathViolation("symlink-write");
    if (!stat.isDirectory()) throw new PathViolation("parent-not-dir");
    current = next;
  }
  let real: string;
  try {
    real = realpathSync(current);
  } catch (error) {
    throw new PathViolation("parent-io", error);
  }
  if (real !== current || !insideRoot(realRoot, real)) throw new PathViolation("outside-root");
  return { dir: current, parts };
}

/**
 * A write target relative to the root. Parents are resolved by the write
 * policy; a symlink at the target itself is refused for edits and allowed for
 * rename/move/delete so the caller can decide what to do with it.
 */
export function resolveWriteEntry(
  realRoot: string,
  value: unknown,
  options: { symlinkEntry: "refuse" | "allow" },
): { name: string; dir: string; target: string; parts: string[]; stat: Stats } {
  const parts = parseRelativeParts(value);
  if (parts.length === 0) throw new PathViolation("empty-path");
  const parent = resolveWriteParent(realRoot, parts.slice(0, -1).join("/"));
  const name = parts[parts.length - 1]!;
  const target = join(parent.dir, name);
  let stat: Stats;
  try {
    stat = lstatSync(target);
  } catch (error) {
    throw new PathViolation(errno(error) === "ENOENT" ? "missing" : "io", error);
  }
  if (stat.isSymbolicLink() && options.symlinkEntry === "refuse") throw new PathViolation("symlink-entry");
  return { name, dir: parent.dir, target, parts: [...parent.parts, name], stat };
}
