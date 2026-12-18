import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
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
