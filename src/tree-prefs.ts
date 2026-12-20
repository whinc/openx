// The directory tree's .gitignore preference. The config value seeds it, and a
// choice made in the Settings dialog lives in localStorage from then on.

export const TREE_GITIGNORE_KEY = "openx-tree-gitignore";
export const TREE_GITIGNORE_EVENT = "openx-gitignore-change";
export const TREE_SETTINGS_EVENT = "openx-open-settings";

export function storedGitignore(): boolean | null {
  try {
    const raw = localStorage.getItem(TREE_GITIGNORE_KEY);
    if (raw === "true") return true;
    if (raw === "false") return false;
  } catch {
    // storage may be full or disabled; the initial value stands
  }
  return null;
}

export function readGitignore(initial: boolean): boolean {
  return storedGitignore() ?? initial;
}

export function writeGitignore(value: boolean): void {
  try {
    localStorage.setItem(TREE_GITIGNORE_KEY, String(value));
  } catch {
    // storage may be full or disabled; the choice still applies to this page
  }
}
