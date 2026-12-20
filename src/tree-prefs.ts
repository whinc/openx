// The directory tree's .gitignore preference. The config value seeds it, and a
// choice made in the Settings dialog lives in localStorage from then on.

export const TREE_GITIGNORE_KEY = "openx-tree-gitignore";
export const TREE_GITIGNORE_EVENT = "openx-gitignore-change";
export const TREE_SETTINGS_EVENT = "openx-open-settings";

export function readGitignore(initial: boolean): boolean {
  try {
    const raw = localStorage.getItem(TREE_GITIGNORE_KEY);
    if (raw === "true") return true;
    if (raw === "false") return false;
  } catch {
    // storage may be full or disabled; the initial value stands
  }
  return initial;
}

export function writeGitignore(value: boolean): void {
  try {
    localStorage.setItem(TREE_GITIGNORE_KEY, String(value));
  } catch {
    // storage may be full or disabled; the choice still applies to this page
  }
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
  if (header === null || header === undefined) return null;
  for (const part of header.split(";")) {
    const equals = part.indexOf("=");
    if (equals === -1) continue;
    if (part.slice(0, equals).trim() !== TREE_VIEW_COOKIE) continue;
    return parseTreeView(part.slice(equals + 1));
  }
  return null;
}

export function writeTreeViewCookie(state: TreeViewState): void {
  try {
    document.cookie = `${TREE_VIEW_COOKIE}=${serializeTreeView(state)}; Path=/; SameSite=Lax`;
  } catch {
    // storage may be disabled; the state still applies to this page
  }
}
