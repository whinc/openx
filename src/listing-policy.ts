// The visibility policy shared by the tree listing, the search sweep, the page
// banner and the watcher: which entries are shown, muted, hidden or counted.
// Traversal stays in tree.ts; this module owns the rules and the ignore base.

import { realpathSync } from "node:fs";
import { relative, sep } from "node:path";
import { GitIgnore } from "./gitignore.ts";
import type { TreeFilterPrefs } from "./tree-prefs.ts";

/** Version-control and OS metadata hidden like a file browser's built-in excludes. */
export const ALWAYS_HIDDEN = new Set([".git", ".svn", ".hg", ".DS_Store", "Thumbs.db"]);

export interface ListingPolicyOptions {
  /** The root a .gitignore rule set belongs to. */
  root: string;
  filters?: TreeFilterPrefs;
  /** Collect ignored visible paths; defaults to true when hideIgnored is on. */
  trackIgnored?: boolean;
  /** Rows that stay visible even when a filter would hide them. */
  keep?: (path: string) => boolean;
}

export interface EntryVerdict {
  visible: boolean;
  hidden: boolean;
  ignored: boolean;
  /** Whether this hidden row contributes to the "N items are hidden" count. */
  countable: boolean;
}

/** The selected path plus every directory above it. */
export function keepSetFor(selected: string | null): Set<string> {
  const keep = new Set<string>();
  if (selected === null) return keep;
  keep.add(selected);
  const parts = selected.replace(/\/+$/, "").split("/").filter(Boolean);
  for (let index = 1; index < parts.length; index++) keep.add(parts.slice(0, index).join("/") + "/");
  return keep;
}

/** The directory's path relative to the ignore root, with trailing slash ("" at root). */
export function ignoreBase(root: string, dir: string): string {
  let rel = relative(root, dir);
  if (rel === ".." || rel.startsWith(".." + sep)) {
    try {
      rel = relative(realpathSync(root), realpathSync(dir));
    } catch {
      rel = "";
    }
  }
  rel = rel.split(sep).join("/");
  return rel === "" || rel === "." ? "" : rel + "/";
}

export class ListingPolicy {
  private readonly root: string;
  private readonly rules: GitIgnore | null;
  private readonly hideHidden: boolean;
  private readonly hideIgnored: boolean;
  private readonly keep: ((path: string) => boolean) | undefined;

  constructor(options: ListingPolicyOptions) {
    this.root = options.root;
    this.hideHidden = options.filters?.hideHidden === true;
    this.hideIgnored = options.filters?.gitignore === true;
    this.keep = options.keep;
    // A caller that turns tracking off only skips the rule set when it also
    // does not hide ignored entries; findListing keeps rules to mark ignored.
    this.rules =
      this.hideIgnored || options.trackIgnored !== false ? new GitIgnore(options.root) : null;
  }

  baseFor(dir: string): string {
    return ignoreBase(this.root, dir);
  }

  ignores(rel: string, isDir: boolean): boolean {
    return this.rules?.ignores(rel, isDir) ?? false;
  }

  invalidate(): void {
    this.rules?.invalidate();
  }

  /** The full visibility decision for one direct child of a directory. */
  verdict(input: { name: string; rel: string; base: string; isDir: boolean }): EntryVerdict {
    const ignored = this.rules !== null && this.rules.ignores(input.base + input.name, input.isDir);
    if (this.keep?.(input.rel) === true) {
      return { visible: true, hidden: false, ignored, countable: false };
    }
    if (ALWAYS_HIDDEN.has(input.name)) return { visible: false, hidden: true, ignored, countable: false };
    if (this.hideHidden && input.name.startsWith(".")) {
      return { visible: false, hidden: true, ignored, countable: true };
    }
    if (this.hideIgnored && ignored) return { visible: false, hidden: true, ignored, countable: true };
    return { visible: true, hidden: false, ignored, countable: false };
  }
}
