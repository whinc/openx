// The packaging seams: the npm bin shim as a process, and the package manifest
// that decides what a published tarball contains.

import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const repo = resolve(import.meta.dir, "..");
const shim = join(repo, "bin", "openx");
const manifest = JSON.parse(readFileSync(join(repo, "package.json"), "utf8")) as {
  name: string;
  version: string;
  bin: Record<string, string>;
  engines: Record<string, string>;
  files: string[];
};

function workspace(): string {
  return mkdtempSync(join(tmpdir(), "openx-packaging-"));
}

function stubBun(dir: string, version: string): void {
  const path = join(dir, "bun");
  writeFileSync(
    path,
    `#!/bin/sh
if [ "\$1" = "--version" ]; then printf '%s\\n' '${version}'; exit 0; fi
printf '%s\\n' "\$@" >"\$STUB_ARGS"
exit 0
`,
  );
  chmodSync(path, 0o755);
}

/** Runs the shim with a PATH that cannot see the developer's real Bun. */
function runShim(args: string[], path: string, env: Record<string, string> = {}) {
  return Bun.spawnSync([shim, ...args], {
    env: { ...process.env, PATH: path, ...env } as Record<string, string>,
  });
}

describe("bin/openx as npm installs it", () => {
  test("refuses to run when Bun is missing, with an install hint", () => {
    const dir = workspace();
    try {
      const result = runShim(["--version"], "/usr/bin:/bin");
      const stderr = result.stderr.toString();
      expect(result.exitCode).toBe(1);
      expect(stderr).toContain("Bun 1.4 or newer is required");
      expect(stderr).toMatch(/bun\.sh\/install|brew install/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("refuses a Bun older than 1.4, naming the found version and the upgrade", () => {
    const old = workspace();
    try {
      stubBun(old, "1.3.9");
      const result = runShim(["--version"], `${old}:/usr/bin:/bin`, { STUB_ARGS: join(old, "args") });
      const stderr = result.stderr.toString();
      expect(result.exitCode).toBe(1);
      expect(stderr).toContain("1.3.9");
      expect(stderr).toContain("bun upgrade");
    } finally {
      rmSync(old, { recursive: true, force: true });
    }
  });

  test("execs the entry point with the caller's arguments", () => {
    const dir = workspace();
    try {
      stubBun(dir, "1.4.5");
      const argsFile = join(dir, "args");
      const result = runShim(["--version", "notes.md"], `${dir}:/usr/bin:/bin`, { STUB_ARGS: argsFile });
      expect(result.exitCode).toBe(0);
      const recorded = readFileSync(argsFile, "utf8").trimEnd().split("\n");
      expect(recorded).toEqual([join(repo, "src", "main.ts"), "--version", "notes.md"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("resolves its own symlink, as npm's global bin does", () => {
    const dir = workspace();
    try {
      stubBun(dir, "1.4.5");
      const linkDir = join(dir, "bin");
      mkdirSync(linkDir);
      const link = join(linkDir, "openx");
      symlinkSync(shim, link);
      const argsFile = join(dir, "args");
      const result = Bun.spawnSync([link, "--version"], {
        env: { ...process.env, PATH: `${dir}:/usr/bin:/bin`, STUB_ARGS: argsFile } as Record<string, string>,
      });
      expect(result.exitCode).toBe(0);
      expect(readFileSync(argsFile, "utf8").trimEnd().split("\n")[0]).toBe(join(repo, "src", "main.ts"));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("--version through the real Bun prints the manifest version first", () => {
    const result = Bun.spawnSync([shim, "--version"], { env: { ...process.env } as Record<string, string> });
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString().trim().split("\n")[0]).toBe(manifest.version);
  });
});

describe("the published manifest", () => {
  test("is the scoped package the spec names, at 0.15.0", () => {
    expect(manifest.name).toBe("@whinc/openx");
    expect(manifest.version).toBe("0.15.0");
    expect(manifest.bin).toEqual({ openx: "bin/openx" });
    expect(manifest.engines.bun).toBe(">=1.4");
  });

  test("ships the sources, the shim and the vendored assets", () => {
    expect(manifest.files).toEqual(expect.arrayContaining(["src", "bin", "assets"]));
  });
});

describe("tests/package.sh tarball list", () => {
  test("every expected package path exists in the repository", () => {
    const script = readFileSync(join(repo, "tests/package.sh"), "utf8");
    const listed = /for want_file in ([^;]+); do/.exec(script)?.[1]?.trim().split(/\s+/);
    expect(listed).toBeDefined();
    expect(listed!.length).toBeGreaterThan(10);
    const missing = listed!
      .map((path) => {
        expect(path.startsWith("package/")).toBe(true);
        return path.slice("package/".length);
      })
      .filter((path) => !existsSync(join(repo, path)));
    expect(missing).toEqual([]);
  });
});
