// The directory tree's .gitignore preference. The config value seeds it, and a
// choice made in the Settings dialog lives in localStorage from then on.

export const TREE_GITIGNORE_KEY = "openx-tree-gitignore";
export const TREE_HIDDEN_KEY = "openx-tree-hide-hidden";
export const TREE_GITIGNORE_EVENT = "openx-gitignore-change";
export const TREE_HIDDEN_EVENT = "openx-hidden-change";
export const TREE_SETTINGS_EVENT = "openx-open-settings";

export interface TreeFilterPrefs {
  gitignore: boolean;
  hideHidden: boolean;
}

/** Built-in filter defaults; config.toml and server/client markup all seed from these. */
export const DEFAULT_TREE_FILTERS: TreeFilterPrefs = { gitignore: false, hideHidden: false };

function readBool(key: string, initial: boolean): boolean {
  try {
    const raw = localStorage.getItem(key);
    if (raw === "true") return true;
    if (raw === "false") return false;
  } catch {
    // storage may be full or disabled; the initial value stands
  }
  return initial;
}

function writeBool(key: string, value: boolean): void {
  try {
    localStorage.setItem(key, String(value));
  } catch {
    // storage may be full or disabled; the choice still applies to this page
  }
  // The server paints the tree and folder listing on refresh, so mirror the
  // browser choice in a cookie instead of making the first paint guess.
  try {
    document.cookie = `${key}=${value ? "1" : "0"}; Path=/; SameSite=Lax`;
  } catch {
    // no document (tests/server) or cookies disabled; localStorage still holds it
  }
}

/** Both filter choices read once from localStorage, each falling back on its own. */
export function readFilters(fallback: TreeFilterPrefs): TreeFilterPrefs {
  return {
    gitignore: readBool(TREE_GITIGNORE_KEY, fallback.gitignore),
    hideHidden: readBool(TREE_HIDDEN_KEY, fallback.hideHidden),
  };
}

/** Writes one filter choice to localStorage/cookie and notifies listeners. */
export function setFilter(key: keyof TreeFilterPrefs, value: boolean): void {
  writeBool(key === "gitignore" ? TREE_GITIGNORE_KEY : TREE_HIDDEN_KEY, value);
  try {
    const name = key === "gitignore" ? TREE_GITIGNORE_EVENT : TREE_HIDDEN_EVENT;
    window.dispatchEvent(new CustomEvent(name, { detail: value }));
  } catch {
    // no window in tests/server; the stored value still stands
  }
}

/** Subscribes to filter changes; an event without a boolean detail re-reads storage. */
export function onFiltersChange(
  fallback: TreeFilterPrefs,
  handler: (key: keyof TreeFilterPrefs, value: boolean) => void,
): () => void {
  const bindings: [string, keyof TreeFilterPrefs][] = [
    [TREE_GITIGNORE_EVENT, "gitignore"],
    [TREE_HIDDEN_EVENT, "hideHidden"],
  ];
  const offs = bindings.map(([event, key]) => {
    const listener = (raw: Event): void => {
      const detail = (raw as CustomEvent<unknown>).detail;
      const value = typeof detail === "boolean" ? detail : readFilters(fallback)[key];
      handler(key, value);
    };
    window.addEventListener(event, listener);
    return () => window.removeEventListener(event, listener);
  });
  return () => {
    for (const off of offs) off();
  };
}

export function readGitignore(initial: boolean): boolean {
  return readBool(TREE_GITIGNORE_KEY, initial);
}

export function writeGitignore(value: boolean): void {
  writeBool(TREE_GITIGNORE_KEY, value);
}

export function readHidden(initial: boolean): boolean {
  return readBool(TREE_HIDDEN_KEY, initial);
}

export function writeHidden(value: boolean): void {
  writeBool(TREE_HIDDEN_KEY, value);
}

function cookieValue(header: string | null | undefined, name: string): string | null {
  if (header === null || header === undefined) return null;
  for (const part of header.split(";")) {
    const equals = part.indexOf("=");
    if (equals === -1) continue;
    if (part.slice(0, equals).trim() === name) return part.slice(equals + 1).trim();
  }
  return null;
}

/** The filter choices the browser mirrored into cookies, else the config defaults. */
export function filtersFromCookie(
  header: string | null | undefined,
  fallback: TreeFilterPrefs,
): TreeFilterPrefs {
  const parse = (name: string, value: boolean): boolean => {
    const raw = cookieValue(header, name);
    return raw === "1" ? true : raw === "0" ? false : value;
  };
  return {
    gitignore: parse(TREE_GITIGNORE_KEY, fallback.gitignore),
    hideHidden: parse(TREE_HIDDEN_KEY, fallback.hideHidden),
  };
}

export const treeFiltersFromCookie = filtersFromCookie;

/** The filter choices the /__tree query carried, else the daemon's config defaults. */
export function filtersFromQuery(params: URLSearchParams, fallback: TreeFilterPrefs): TreeFilterPrefs {
  const parse = (name: string, value: boolean): boolean => {
    const raw = params.get(name);
    return raw === "1" ? true : raw === "0" ? false : value;
  };
  return {
    gitignore: parse("gitignore", fallback.gitignore),
    hideHidden: parse("hidden", fallback.hideHidden),
  };
}

/** The /__tree query encoding of both filters, without the leading "?". */
export function filterQuery(filters: TreeFilterPrefs): string {
  return `gitignore=${filters.gitignore ? "1" : "0"}&hidden=${filters.hideHidden ? "1" : "0"}`;
}

/** The es5 reader the inline page script uses, generated from the same key/encoding. */
export function filterReadScript(): string {
  return `function readPref() {
    try {
      var raw = localStorage.getItem(${JSON.stringify(TREE_GITIGNORE_KEY)});
      if (raw === "true") return true;
      if (raw === "false") return false;
    } catch (error) {}
    return !!(treeData && treeData.gitignore);
  }`;
}

// The tree drawer's open/pinned choice lives in a cookie, not sessionStorage:
// the server renders the drawer's first paint and has to know which state it
// is painting, or a remembered choice flips it and moves the pane after load.

export interface TreeViewState {
  open: boolean;
  pinned: boolean;
}

export const TREE_VIEW_COOKIE = "openx-tree-view";

/** Directory entries open the drawer pinned; file entries start folded. */
export function defaultTreeView(entryKind: "file" | "dir"): TreeViewState {
  const pinned = entryKind === "dir";
  return { open: pinned, pinned };
}

export function serializeTreeView(state: TreeViewState): string {
  return `${state.open ? "1" : "0"}${state.pinned ? "1" : "0"}`;
}

export function parseTreeView(raw: string | null | undefined): TreeViewState | null {
  if (raw === null || raw === undefined) return null;
  const match = /^([01])([01])$/.exec(raw.trim());
  if (match === null) return null;
  return { open: match[1] === "1", pinned: match[2] === "1" };
}

/** Read the drawer preference from a request's Cookie header. */
export function treeViewFromCookie(header: string | null | undefined): TreeViewState | null {
  return parseTreeView(cookieValue(header, TREE_VIEW_COOKIE));
}

export function writeTreeViewCookie(state: TreeViewState): void {
  try {
    document.cookie = `${TREE_VIEW_COOKIE}=${serializeTreeView(state)}; Path=/; SameSite=Lax`;
  } catch {
    // storage may be disabled; the state still applies to this page
  }
}
