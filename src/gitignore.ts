// The .gitignore rules under a watched root. Each directory's file applies to
// the paths below it, and a deeper file's matching rule overrides a shallower
// one; an ignored directory hides everything inside it, as git does.

import ignore, { type Ignore } from "ignore";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export class GitIgnore {
  private readonly dirs = new Map<string, Ignore | null>();

  constructor(private readonly root: string) {}

  /** Drop cached rules after a .gitignore or a directory changed on disk. */
  invalidate(): void {
    this.dirs.clear();
  }

  /**
   * Whether `rel` (relative to the root, "/" separated, no trailing slash) is
   * ignored. `isDir` is needed because a trailing-slash pattern only matches
   * directories.
   */
  ignores(rel: string, isDir: boolean): boolean {
    const parts = rel.split("/").filter(Boolean);
    if (parts.length === 0) return false;
    // Git never tracks its own directory, whether or not a .gitignore says so.
    if (parts.includes(".git")) return true;
    for (let index = 0; index < parts.length - 1; index++) {
      if (this.match(parts.slice(0, index + 1).join("/"), true)) return true;
    }
    return this.match(parts.join("/"), isDir);
  }

  private rulesFor(dir: string): Ignore | null {
    const cached = this.dirs.get(dir);
    if (cached !== undefined) return cached;
    let rules: Ignore | null = null;
    try {
      const file = dir === "" ? join(this.root, ".gitignore") : join(this.root, ...dir.split("/"), ".gitignore");
      rules = ignore().add(readFileSync(file, "utf8"));
    } catch {
      // no .gitignore here (or it is unreadable): no rules at this level
    }
    this.dirs.set(dir, rules);
    return rules;
  }

  /** The deepest .gitignore whose rules match `rel`, if any, decides it. */
  private match(rel: string, isDir: boolean): boolean {
    const parts = rel.split("/");
    const candidate = (depth: number): string => parts.slice(depth).join("/") + (isDir ? "/" : "");
    for (let depth = parts.length - 1; depth >= 0; depth--) {
      const rules = this.rulesFor(parts.slice(0, depth).join("/"));
      if (rules === null) continue;
      const result = rules.test(candidate(depth));
      if (result.ignored) return true;
      if (result.unignored) return false;
    }
    return false;
  }
}
