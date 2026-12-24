// Install channels and release tags: the decisions behind `openx upgrade`,
// kept pure so they are testable without a network or a package manager.

import { dirname } from "node:path";

export type InstallChannel =
  | { kind: "bun-global" }
  | { kind: "binary"; dir: string }
  | { kind: "homebrew" }
  | { kind: "unsupported"; detail: string };

// bun puts a global git install under <BUN_INSTALL>/install/global; BUN_INSTALL
// can point somewhere other than ~/.bun, so the prefix is not part of the test.
const BUN_GLOBAL_SUFFIX = "/install/global/node_modules/@whinc/openx";

// Homebrew links <prefix>/bin/openx into its Cellar; the formula owns the
// upgrade, so openx must not overwrite the binary behind brew's back.
const HOMEBREW_CELLAR = /(?:^|\/)Cellar\/openx\/[^/]+\/bin\/openx$/;

/**
 * import.meta.dir is the real source tree for a shim install and /$bunfs inside
 * a compiled binary, which is the one difference that decides the channel.
 */
export function installChannel(sourceDir: string, execPath: string): InstallChannel {
  // A compiled binary runs from /$bunfs; releases ship darwin and linux only,
  // so there is no Windows installer to point at.
  if (sourceDir.startsWith("/$bunfs")) {
    const exe = execPath.replaceAll("\\", "/");
    if (HOMEBREW_CELLAR.test(exe)) return { kind: "homebrew" };
    return { kind: "binary", dir: dirname(execPath) };
  }
  const root = dirname(sourceDir).replaceAll("\\", "/");
  if (root.endsWith(BUN_GLOBAL_SUFFIX)) return { kind: "bun-global" };
  return {
    kind: "unsupported",
    detail:
      "this copy is neither a bun global install nor a release binary; upgrade it the way it was installed",
  };
}

/** The tag in a github.com/<repo>/releases/tag/<tag> location. */
export function tagFromLocation(location: string | null): string | null {
  if (!location) return null;
  const match = /\/releases\/tag\/(v\d+\.\d+\.\d+)$/.exec(location.replace(/\/+$/, ""));
  return match ? match[1]! : null;
}

function parts(version: string): number[] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version.trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/** True when the version read back from the installed package is the tag's release. */
export function installedMatchesTag(installed: unknown, tag: string): boolean {
  return typeof installed === "string" && installed === tag.replace(/^v/, "");
}

/** True only when both are plain x.y.z and the first is the greater one. */
export function isNewer(candidate: string, current: string): boolean {
  const a = parts(candidate);
  const b = parts(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a[i]! !== b[i]!) return a[i]! > b[i]!;
  }
  return false;
}
