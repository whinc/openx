import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const workflowsDir = join(import.meta.dir, "..", ".github", "workflows");

function jobBlocks(source: string): Map<string, string[]> {
  const blocks = new Map<string, string[]>();
  let inJobs = false;
  let current: string | null = null;
  for (const line of source.split("\n")) {
    if (/^jobs:\s*$/.test(line)) {
      inJobs = true;
      continue;
    }
    if (!inJobs) continue;
    if (/^\S/.test(line)) {
      if (!line.startsWith("#")) {
        inJobs = false;
        current = null;
      }
      continue;
    }
    const job = /^  ([A-Za-z0-9_-]+):\s*$/.exec(line);
    if (job) {
      current = job[1]!;
      blocks.set(current, []);
      continue;
    }
    if (current) blocks.get(current)!.push(line);
  }
  return blocks;
}

function bunCommands(lines: string[]): string[] {
  return lines
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
    .filter((line) => /(?:^|\s)bun\s/.test(line))
    .map((line) => line.replace(/^(?:-\s+)?(?:run:\s*)?/, ""));
}

describe("GitHub workflows", () => {
  const files = readdirSync(workflowsDir).filter((name) => name.endsWith(".yml")).sort();

  test("there is at least one workflow to check", () => {
    expect(files.length).toBeGreaterThan(0);
  });

  for (const file of files) {
    test(`${file}: every job that runs bun installs dependencies first`, () => {
      const blocks = jobBlocks(readFileSync(join(workflowsDir, file), "utf8"));
      expect(blocks.size).toBeGreaterThan(0);
      for (const [job, lines] of blocks) {
        const commands = bunCommands(lines);
        if (commands.length === 0) continue;
        expect({ job, first: commands[0] }).toEqual({
          job,
          first: "bun install --frozen-lockfile",
        });
      }
    });
  }
});

const bunVersion = (source: string) => /BUN_VERSION:\s*"([^"]+)"/.exec(source)?.[1] ?? "";

describe("AOT packaging", () => {
  const release = () => readFileSync(join(workflowsDir, "release.yml"), "utf8");

  test("ci and release pin the same Bun, new enough for AOT and trim", () => {
    const ci = bunVersion(readFileSync(join(workflowsDir, "ci.yml"), "utf8"));
    expect(ci).not.toBe("");
    expect(bunVersion(release())).toBe(ci);
    const [major, minor] = ci.split(".").map(Number);
    expect(major! > 1 || (major === 1 && minor! >= 5)).toBe(true);
  });

  test("release compiles every target natively with AOT and trim", () => {
    const source = release();
    expect(source).toContain("bun build --compile --aot --trim");
    expect(source).not.toContain("--target=bun-");
    for (const [target, runner] of [
      ["darwin-arm64", "macos-15"],
      ["darwin-x64", "macos-15-intel"],
      ["linux-arm64", "ubuntu-24.04-arm"],
      ["linux-x64", "ubuntu-latest"],
    ] as const) {
      expect(source).toContain(`target: ${target}`);
      expect(source).toContain(`os: ${runner}`);
    }
    expect(source).toContain("pattern: openx-*");
    expect(source).toContain("merge-multiple: true");
    expect(source).toContain("sha256sum openx-* > SHA256SUMS");
  });

  test("ci is the only full verification and release trusts its result", () => {
    const ci = readFileSync(join(workflowsDir, "ci.yml"), "utf8");
    const source = release();
    for (const step of ["bun run typecheck", "bun test", "sh tests/e2e.sh", "sh tests/package.sh", "sh tests/channels.sh"]) {
      expect({ step, inCi: ci.includes(step) }).toEqual({ step, inCi: true });
      expect({ step, inRelease: source.includes(step) }).toEqual({ step, inRelease: false });
    }
    expect(source).toContain("merge-base --is-ancestor");
    expect(source).toContain("--workflow=ci.yml");
    expect(source).toContain("--commit");
    expect(source).toMatch(/actions: read/);
  });

  test("ci runs pull requests to main and cancels superseded PR runs", () => {
    const ci = readFileSync(join(workflowsDir, "ci.yml"), "utf8");
    expect(ci).toMatch(/pull_request:\s*\n\s*branches: \[main\]/);
    expect(ci).toContain("concurrency:");
    expect(ci).toContain("cancel-in-progress: ${{ github.event_name == 'pull_request' }}");
  });

  test("a weekly check opens one release issue while main has unreleased CLI changes", () => {
    const source = readFileSync(join(workflowsDir, "release-check.yml"), "utf8");
    expect(source).toContain("schedule:");
    expect(source).toContain("issues: write");
    expect(source).toContain("gh issue create");
    expect(source).toContain("--label release");
    expect(source).toContain("gh issue close");
  });

  test("a pull request template and contributing guide describe the flow", () => {
    const root = join(import.meta.dir, "..");
    expect(existsSync(join(root, ".github", "pull_request_template.md"))).toBe(true);
    expect(existsSync(join(root, "CONTRIBUTING.md"))).toBe(true);
  });

  test("package, channels and bench compile the binary with AOT and trim", () => {
    for (const script of ["package.sh", "channels.sh", "bench.sh"]) {
      const source = readFileSync(join(import.meta.dir, script), "utf8");
      expect({ script, flags: source.includes("--compile --aot --trim") }).toEqual({
        script,
        flags: true,
      });
    }
  });
});
