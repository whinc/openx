// User preferences from ~/.openx/config.toml. Missing is normal: every key
// falls back to the built-in default, and a bad file never stops openx.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DEFAULT_LANGUAGE, isLanguage, type Language } from "./language.ts";
import { DEFAULT_HOOKS, parseHooks, type Hooks } from "./hooks.ts";
import { DEFAULT_IDLE } from "./shared.ts";
import { DEFAULT_TREE_FILTERS } from "./tree-prefs.ts";

export type Theme = "light" | "dark" | "auto";
export type { Language };

export interface Config {
  /** Seconds without activity before a session releases its watchers; 0 disables release. */
  idle: number;
  /** Page theme: an explicit light/dark, or auto to follow the system. */
  theme: Theme;
  /** Page language: English by default, or Simplified Chinese. */
  language: Language;
  /** Allow file-tree writes on directory entries; off unless opted into. */
  write: boolean;
  /** Hide files matched by .gitignore in the tree and folder listing; off unless opted into. */
  gitignore: boolean;
  /** Hide dotfiles and dotfolders in the tree and folder listing; off unless opted into. */
  hideHidden: boolean;
  /** Optional commands run by the CLI before and after opening a path. */
  hooks: Hooks;
}

export const DEFAULT_CONFIG: Config = {
  idle: DEFAULT_IDLE,
  theme: "auto",
  language: DEFAULT_LANGUAGE,
  write: false,
  ...DEFAULT_TREE_FILTERS,
  hooks: DEFAULT_HOOKS,
};

export function configFileFor(env: NodeJS.ProcessEnv = process.env): string {
  const home = env.HOME?.trim() || homedir();
  return join(home, ".openx", "config.toml");
}

export function asTheme(value: unknown): Theme | null {
  return value === "light" || value === "dark" || value === "auto" ? value : null;
}

export interface ConfigRead {
  config: Config;
  warnings: string[];
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ConfigRead {
  const file = configFileFor(env);
  const warnings: string[] = [];
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { config: { ...DEFAULT_CONFIG }, warnings };
    }
    const message = error instanceof Error ? error.message : String(error);
    warnings.push(`openx: ignoring ${file}: ${message}`);
    return { config: { ...DEFAULT_CONFIG }, warnings };
  }

  let parsed: unknown;
  try {
    parsed = Bun.TOML.parse(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    warnings.push(`openx: ignoring ${file}: ${message}`);
    return { config: { ...DEFAULT_CONFIG }, warnings };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    warnings.push(`openx: ignoring ${file}: expected a table`);
    return { config: { ...DEFAULT_CONFIG }, warnings };
  }

  const raw = parsed as Record<string, unknown>;
  let idle = DEFAULT_CONFIG.idle;
  if ("idle" in raw) {
    const value = raw.idle;
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
      idle = value;
    } else {
      warnings.push(`openx: ignoring idle in ${file}: expected a whole number of seconds`);
    }
  }

  let theme = DEFAULT_CONFIG.theme;
  if ("theme" in raw) {
    const value = asTheme(raw.theme);
    if (value !== null) {
      theme = value;
    } else {
      warnings.push(`openx: ignoring theme in ${file}: expected light, dark or auto`);
    }
  }

  let language = DEFAULT_CONFIG.language;
  if ("language" in raw) {
    const value = raw.language;
    if (isLanguage(value)) {
      language = value;
    } else {
      warnings.push(`openx: ignoring language in ${file}: expected en or zh-CN`);
    }
  }

  let write = DEFAULT_CONFIG.write;
  if ("write" in raw) {
    const value = raw.write;
    if (typeof value === "boolean") {
      write = value;
    } else {
      warnings.push(`openx: ignoring write in ${file}: expected true or false`);
    }
  }

  let gitignore = DEFAULT_CONFIG.gitignore;
  if ("gitignore" in raw) {
    const value = raw.gitignore;
    if (typeof value === "boolean") {
      gitignore = value;
    } else {
      warnings.push(`openx: ignoring gitignore in ${file}: expected true or false`);
    }
  }

  let hideHidden = DEFAULT_CONFIG.hideHidden;
  if ("hide_hidden" in raw) {
    const value = raw.hide_hidden;
    if (typeof value === "boolean") {
      hideHidden = value;
    } else {
      warnings.push(`openx: ignoring hide_hidden in ${file}: expected true or false`);
    }
  }

  const { hooks, warnings: hookWarnings } = parseHooks(raw.hooks, file);
  warnings.push(...hookWarnings);

  return { config: { idle, theme, language, write, gitignore, hideHidden, hooks }, warnings };
}
