import { afterAll, describe, expect, test } from "bun:test";
import { renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LogTail } from "../src/cli.ts";

// One scratch file per case, beside this test: no temporary directory, so the
// suite also runs where creating one is refused.
const scratch: string[] = [];
function fresh(name: string): string {
  const path = join(import.meta.dir, `.tmp-tail-${name}-${crypto.randomUUID()}`);
  scratch.push(path, path + ".1");
  return path;
}
afterAll(() => {
  for (const path of scratch) rmSync(path, { force: true });
});

describe("LogTail", () => {
  test("a follower that starts at the end sees only what is appended", () => {
    const path = fresh("end");
    writeFileSync(path, "first\n");
    const tail = new LogTail(path, false);
    expect(tail.poll()).toEqual([]);
    writeFileSync(path, "first\nsecond\n");
    expect(tail.poll()).toEqual(["second\n"]);
    expect(tail.poll()).toEqual([]);
    tail.close();
  });

  test("a follower that started the daemon replays the file from the beginning", () => {
    const path = fresh("start");
    writeFileSync(path, "booting\n");
    const tail = new LogTail(path, true);
    expect(tail.poll()).toEqual(["booting\n"]);
    expect(tail.poll()).toEqual([]);
    tail.close();
  });

  test("a rotation renames the file: the old bytes are drained, the new file is followed", () => {
    const path = fresh("rotate");
    writeFileSync(path, "before\n");
    const tail = new LogTail(path, false);
    writeFileSync(path, "before\nafter\n");
    renameSync(path, path + ".1");
    writeFileSync(path, "fresh\n");
    // The drained descriptor and the new file are two chunks, in that order.
    expect(tail.poll().join("")).toBe("after\nfresh\n");
    writeFileSync(path, "fresh\nmore\n");
    expect(tail.poll()).toEqual(["more\n"]);
    tail.close();
  });

  test("a truncation is followed from the top rather than skipped", () => {
    const path = fresh("truncate");
    writeFileSync(path, "long line one\nlong line two\n");
    const tail = new LogTail(path, true);
    expect(tail.poll().join("")).toContain("long line two");
    writeFileSync(path, "short\n");
    expect(tail.poll()).toEqual(["short\n"]);
    tail.close();
  });
});
