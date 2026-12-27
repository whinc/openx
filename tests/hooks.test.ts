import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_HOOK_TIMEOUT,
  hookMatches,
  parseHooks,
  runPreOpenHooks,
  startPostOpenHooks,
  type Hook,
  type Hooks,
} from "../src/hooks.ts";

const repo = join(import.meta.dir, "..");

let root = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "openx-hooks-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function hook(command: string, extra: Partial<Hook> = {}): Hook {
  return { command, timeout: extra.timeout ?? DEFAULT_HOOK_TIMEOUT, ...extra };
}

async function waitForFile(path: string, timeoutMs = 3_000): Promise<boolean> {
  const until = Date.now() + timeoutMs;
  while (!existsSync(path) && Date.now() < until) await Bun.sleep(25);
  return existsSync(path);
}

describe("hook matching", () => {
  test("a pattern without a slash matches the file name", () => {
    const html = hook("true", { match: "*.html" });
    expect(hookMatches(html, "/work/page.html")).toBe(true);
    expect(hookMatches(html, "/work/page.md")).toBe(false);
    expect(hookMatches(html, "/work/nested/page.html")).toBe(true);
  });

  test("a pattern with a slash matches the whole path", () => {
    const docs = hook("true", { match: "**/docs/*.md" });
    expect(hookMatches(docs, "/work/docs/a.md")).toBe(true);
    expect(hookMatches(docs, "/work/notes/a.md")).toBe(false);
  });

  test("no match runs for every path", () => {
    expect(hookMatches(hook("true"), "/work/anything.bin")).toBe(true);
  });
});

describe("parseHooks", () => {
  test("keeps the declaration order, defaults and per-hook match and timeout", () => {
    const { hooks, warnings } = parseHooks(
      {
        pre_open: ["echo one", { command: "echo two", match: "*.md", timeout: 3 }],
        post_open: ["echo three"],
      },
      "config.toml",
    );
    expect(warnings).toEqual([]);
    expect(hooks).toEqual({
      preOpen: [
        { command: "echo one", timeout: 10 },
        { command: "echo two", match: "*.md", timeout: 3 },
      ],
      postOpen: [{ command: "echo three", timeout: 10 }],
    });
  });
});

describe("pre_open hooks", () => {
  test("run in order with OPENX_PATH set and skip non-matching paths", async () => {
    const log = join(root, "log.txt");
    const md = join(root, "a.md");
    const png = join(root, "b.png");
    const hooks: Hooks = {
      preOpen: [
        hook(`printf 'first:%s\\n' "$OPENX_PATH" >> '${log}'`),
        hook(`printf 'html-only:%s\\n' "$OPENX_PATH" >> '${log}'`, { match: "*.html" }),
        hook(`printf 'md-only:%s\\n' "$OPENX_PATH" >> '${log}'`, { match: "*.md" }),
      ],
      postOpen: [],
    };

    const reports: string[] = [];
    await runPreOpenHooks(hooks, md, (line) => reports.push(line));
    await runPreOpenHooks(hooks, png, (line) => reports.push(line));

    expect(reports).toEqual([]);
    expect(readFileSync(log, "utf8").split("\n").filter(Boolean)).toEqual([
      `first:${md}`,
      `md-only:${md}`,
      `first:${png}`,
    ]);
  });

  test("a failing hook is reported and the next hook still runs", async () => {
    const log = join(root, "log.txt");
    const path = join(root, "a.txt");
    const hooks: Hooks = {
      preOpen: [
        hook("exit 3"),
        hook("/nonexistent-openx-hook-command 2>/dev/null"),
        hook(`printf 'after\\n' >> '${log}'`),
      ],
      postOpen: [],
    };

    const reports: string[] = [];
    await runPreOpenHooks(hooks, path, (line) => reports.push(line));

    expect(reports).toHaveLength(2);
    expect(reports[0]).toContain("exited with code 3");
    expect(reports[0]).toContain(path);
    expect(reports[1]).toContain("exited with code 127");
    expect(readFileSync(log, "utf8")).toBe("after\n");
  });

  test("a slow hook is killed at its timeout and reported", async () => {
    const path = join(root, "slow.txt");
    const hooks: Hooks = { preOpen: [hook("sleep 5", { timeout: 0.2 })], postOpen: [] };
    const reports: string[] = [];

    const started = performance.now();
    await runPreOpenHooks(hooks, path, (line) => reports.push(line));
    const elapsed = performance.now() - started;

    expect(reports).toHaveLength(1);
    expect(reports[0]).toContain("timed out after 0.2s");
    expect(elapsed).toBeLessThan(2_000);
  });
});

describe("post_open hooks", () => {
  test("start in the background without blocking the caller", async () => {
    const marker = join(root, "marker.txt");
    const path = join(root, "a.md");
    const hooks: Hooks = {
      preOpen: [],
      postOpen: [hook(`sleep 0.4; printf '%s' "$OPENX_PATH" > '${marker}'`)],
    };

    const started = performance.now();
    startPostOpenHooks(hooks, path);
    const elapsed = performance.now() - started;

    expect(elapsed).toBeLessThan(200);
    expect(existsSync(marker)).toBe(false);
    expect(await waitForFile(marker, 3_000)).toBe(true);
    expect(readFileSync(marker, "utf8")).toBe(path);
  });

  test("only matching hooks start", async () => {
    const log = join(root, "log.txt");
    const hooks: Hooks = {
      preOpen: [],
      postOpen: [
        hook(`printf 'all\\n' >> '${log}'`),
        hook(`printf 'png\\n' >> '${log}'`, { match: "*.png" }),
      ],
    };

    startPostOpenHooks(hooks, join(root, "a.md"));
    expect(await waitForFile(log, 3_000)).toBe(true);
    await Bun.sleep(100);
    expect(readFileSync(log, "utf8")).toBe("all\n");
  });
});

describe("CLI hooks", () => {
  let cliRoot = "";
  let home = "";
  let runtime = "";

  function freePort(): number {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("x") });
    const port = server.port!;
    server.stop(true);
    return port;
  }

  let port = 0;

  function writeConfig(body: string): void {
    mkdirSync(join(home, ".openx"), { recursive: true });
    writeFileSync(join(home, ".openx", "config.toml"), body);
  }

  function spawnCli(
    args: string[],
    overrides: Record<string, string | undefined> = {},
  ): Bun.Subprocess<"ignore", "pipe", "pipe"> {
    const env: Record<string, string> = {
      HOME: home,
      OPENX_RUNTIME_DIR: runtime,
      OPENX_PORT: String(port),
      OPENX_HOST: "127.0.0.1",
      OPENX_IDLE: "600",
      OPENX_NO_OPEN: "1",
      NO_COLOR: "1",
    };
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined && !(key in env)) env[key] = value;
    }
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined) delete env[key];
      else env[key] = value;
    }
    return Bun.spawn([process.execPath, join(repo, "src", "main.ts"), ...args], {
      cwd: repo,
      env,
      stdout: "pipe",
      stderr: "pipe",
    });
  }

  async function runCli(
    args: string[],
    overrides: Record<string, string | undefined> = {},
  ): Promise<{ code: number; stdout: string; stderr: string; elapsed: number }> {
    const started = performance.now();
    const child = spawnCli(args, overrides);
    const [stdout, stderr, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { code, stdout, stderr, elapsed: performance.now() - started };
  }

  function urls(stdout: string): string[] {
    return stdout.trim().split("\n");
  }

  beforeAll(() => {
    cliRoot = realpathSync(mkdtempSync(join(tmpdir(), "openx-cli-hooks-")));
    home = join(cliRoot, "home");
    runtime = join(cliRoot, "rt");
    mkdirSync(home);
    mkdirSync(runtime, { mode: 0o700 });
    chmodSync(runtime, 0o700);
    port = freePort();
  });

  afterAll(() => {
    try {
      const record = JSON.parse(readFileSync(join(runtime, "server.json"), "utf8")) as { pid?: number };
      if (record.pid) process.kill(record.pid, "SIGKILL");
    } catch {}
    rmSync(cliRoot, { recursive: true, force: true });
  });

  test("without a config file the CLI opens as before and prints only the URL", async () => {
    const file = join(cliRoot, "plain.txt");
    writeFileSync(file, "plain\n");
    const result = await runCli(["--no-open", file]);
    expect(result.code).toBe(0);
    expect(urls(result.stdout)).toHaveLength(1);
    expect(urls(result.stdout)[0]).toStartWith("http://127.0.0.1:");
    expect(result.stderr).toBe("");
  });

  test("pre_open rewrites the file before it is served and post_open runs detached without touching stdout", async () => {
    const file = join(cliRoot, "page.html");
    writeFileSync(file, "<h1>old</h1>\n");
    const postMarker = join(cliRoot, "post-marker.txt");
    writeConfig(
      [
        "[hooks]",
        "[[hooks.pre_open]]",
        `command = "printf '<h1>updated</h1>' > \\"$OPENX_PATH\\""`,
        'match = "*.html"',
        "[[hooks.post_open]]",
        `command = "sleep 1.2; printf '%s' \\"$OPENX_PATH\\" > '${postMarker}'; echo noisy-to-stdout; echo noisy-to-stderr >&2"`,
        'match = "*.html"',
      ].join("\n"),
    );

    const started = performance.now();
    const result = await runCli(["--no-open", file]);
    const elapsed = performance.now() - started;

    expect(result.code).toBe(0);
    expect(urls(result.stdout)).toHaveLength(1);
    expect(result.stdout).not.toContain("noisy-to-stdout");
    expect(result.stderr).not.toContain("noisy-to-stderr");
    expect(readFileSync(file, "utf8")).toBe("<h1>updated</h1>");

    const url = urls(result.stdout)[0]!;
    const first = await fetch(url, {
      headers: { "Sec-Fetch-Dest": "document" },
      redirect: "manual",
    });
    const cookie = first.headers.get("set-cookie")?.split(";")[0];
    if (!cookie) throw new Error("expected the token URL to set a session cookie");
    const page = await fetch(first.headers.get("location") ?? url, {
      headers: { cookie },
      redirect: "follow",
    });
    expect(await page.text()).toContain("<h1>updated</h1>");

    expect(elapsed).toBeLessThan(1_000);
    expect(existsSync(postMarker)).toBe(false);
    expect(await waitForFile(postMarker, 4_000)).toBe(true);
    expect(readFileSync(postMarker, "utf8")).toBe(file);
  });

  test("multiple paths each trigger their own matching hooks in argument order", async () => {
    const log = join(cliRoot, "multi-log.txt");
    const md = join(cliRoot, "multi.md");
    const png = join(cliRoot, "multi.png");
    const txt = join(cliRoot, "multi.txt");
    writeFileSync(md, "# md\n");
    writeFileSync(png, "png\n");
    writeFileSync(txt, "txt\n");
    writeConfig(
      [
        "[hooks]",
        "[[hooks.pre_open]]",
        `command = "printf 'pre-any:%s\\n' \\"$OPENX_PATH\\" >> '${log}'"`,
        "[[hooks.pre_open]]",
        `command = "printf 'pre-md:%s\\n' \\"$OPENX_PATH\\" >> '${log}'"`,
        'match = "*.md"',
        "[[hooks.pre_open]]",
        `command = "printf 'pre-png:%s\\n' \\"$OPENX_PATH\\" >> '${log}'"`,
        'match = "*.png"',
        "[[hooks.post_open]]",
        `command = "printf 'post-txt:%s\\n' \\"$OPENX_PATH\\" >> '${log}'"`,
        'match = "*.txt"',
      ].join("\n"),
    );

    const result = await runCli(["--no-open", md, png, txt]);
    expect(result.code).toBe(0);
    expect(urls(result.stdout)).toHaveLength(3);

    const expected = [
      `pre-any:${md}`,
      `pre-md:${md}`,
      `pre-any:${png}`,
      `pre-png:${png}`,
      `pre-any:${txt}`,
    ];
    const until = Date.now() + 3_000;
    while (Date.now() < until) {
      const lines = readFileSync(log, "utf8").split("\n").filter(Boolean);
      if (lines.includes(`post-txt:${txt}`)) break;
      await Bun.sleep(25);
    }
    const lines = readFileSync(log, "utf8").split("\n").filter(Boolean);
    expect(lines.slice(0, expected.length)).toEqual(expected);
    expect(lines).toContain(`post-txt:${txt}`);
    expect(lines).not.toContain(`post-txt:${md}`);
  });

  test("failing and timed-out pre_open hooks never stop the open or dirty stdout", async () => {
    const file = join(cliRoot, "fail.txt");
    writeFileSync(file, "ok\n");
    writeConfig(
      [
        "[hooks]",
        "[[hooks.pre_open]]",
        'command = "echo noisy-out; echo noisy-err >&2; exit 7"',
        "[[hooks.pre_open]]",
        'command = "/nonexistent-openx-hook-command"',
        "[[hooks.pre_open]]",
        `command = "sleep 5"`,
        "timeout = 0.2",
      ].join("\n"),
    );

    const result = await runCli(["--no-open", file]);

    expect(result.code).toBe(0);
    expect(urls(result.stdout)).toHaveLength(1);
    expect(result.stdout).not.toContain("noisy-out");
    expect(result.stdout).not.toContain("noisy-err");
    expect(urls(result.stdout)[0]).toStartWith("http://127.0.0.1:");
    const stderrLines = result.stderr.split("\n");
    expect(stderrLines).toContain("noisy-out");
    expect(stderrLines).toContain("noisy-err");
    expect(result.stderr).toContain("exited with code 7");
    expect(result.stderr).toContain("exited with code 127");
    expect(result.stderr).toContain("timed out after 0.2s");
    expect(result.elapsed).toBeLessThan(3_000);
  });

  test("SIGINT and SIGTERM stop a running pre_open hook group with the CLI", async () => {
    for (const [signal, code] of [
      ["SIGINT", 130],
      ["SIGTERM", 143],
    ] as const) {
      const file = join(cliRoot, `signal-${signal}.txt`);
      const pidFile = join(cliRoot, `signal-${signal}.pid`);
      writeFileSync(file, "ok\n");
      writeConfig(
        [
          "[hooks]",
          "[[hooks.pre_open]]",
          `command = "echo $$ > '${pidFile}'; sleep 30"`,
          "timeout = 30",
        ].join("\n"),
      );

      const child = spawnCli(["--no-open", file]);
      expect(await waitForFile(pidFile, 3_000)).toBe(true);
      const hookPid = Number(readFileSync(pidFile, "utf8").trim());
      expect(hookPid).toBeGreaterThan(0);

      const started = performance.now();
      child.kill(signal);
      expect(await child.exited).toBe(code);
      expect(performance.now() - started).toBeLessThan(2_000);

      const until = Date.now() + 2_000;
      let alive = true;
      while (Date.now() < until) {
        try {
          process.kill(hookPid, 0);
          await Bun.sleep(25);
        } catch {
          alive = false;
          break;
        }
      }
      expect(alive).toBe(false);
      await new Response(child.stdout).text();
      await new Response(child.stderr).text();
    }
  }, 20_000);

  test("--attach with a path still runs pre_open and starts post_open", async () => {
    const file = join(cliRoot, "attach.txt");
    const marker = join(cliRoot, "attach-post.txt");
    const preLog = join(cliRoot, "attach-pre.txt");
    writeFileSync(file, "attach\n");
    writeConfig(
      [
        "[hooks]",
        "[[hooks.pre_open]]",
        `command = "printf 'pre\\n' >> '${preLog}'"`,
        "[[hooks.post_open]]",
        `command = "printf '%s\\n' \\"$OPENX_PATH\\" >> '${marker}'"`,
      ].join("\n"),
    );

    const child = spawnCli(["--attach", file]);
    expect(await waitForFile(marker, 4_000)).toBe(true);
    expect(readFileSync(marker, "utf8")).toBe(`${file}\n`);
    expect(readFileSync(preLog, "utf8")).toBe("pre\n");
    child.kill();
    await child.exited;
    await new Response(child.stdout).text();
    await new Response(child.stderr).text();
  }, 15_000);

  test("--attach with a URL or mixed targets never launches the browser", async () => {
    const bin = join(cliRoot, "open-bin");
    const opened = join(cliRoot, "attach-opened.txt");
    mkdirSync(bin, { recursive: true });
    const opener = `#!/bin/sh\nprintf '%s\\n' "$1" >> '${opened}'\n`;
    for (const name of ["open", "xdg-open"]) {
      const path = join(bin, name);
      writeFileSync(path, opener);
      chmodSync(path, 0o755);
    }
    const env = {
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      OPENX_NO_OPEN: undefined,
    };

    const urlOnly = await runCli(["--attach", "https://example.com/attach"], env);
    await Bun.sleep(400);
    expect(urlOnly.code).toBe(0);
    expect(urls(urlOnly.stdout)).toEqual(["https://example.com/attach"]);
    expect(existsSync(opened)).toBe(false);

    const file = join(cliRoot, "attach-mixed.txt");
    const marker = join(cliRoot, "attach-mixed-post.txt");
    writeFileSync(file, "mixed\n");
    writeConfig(
      [
        "[hooks]",
        "[[hooks.post_open]]",
        `command = "printf '%s\\n' \\"$OPENX_PATH\\" >> '${marker}'"`,
      ].join("\n"),
    );
    const child = spawnCli(["--attach", "https://example.com/mixed", file], env);
    expect(await waitForFile(marker, 6_000)).toBe(true);
    await Bun.sleep(400);
    expect(existsSync(opened)).toBe(false);
    child.kill();
    await child.exited;
    await new Response(child.stdout).text();
    await new Response(child.stderr).text();
  }, 20_000);

  test("a plain URL still launches the browser", async () => {
    const bin = join(cliRoot, "url-open-bin");
    const opened = join(cliRoot, "url-opened.txt");
    mkdirSync(bin, { recursive: true });
    const opener = `#!/bin/sh\nprintf '%s\\n' "$1" >> '${opened}'\n`;
    for (const name of ["open", "xdg-open"]) {
      const path = join(bin, name);
      writeFileSync(path, opener);
      chmodSync(path, 0o755);
    }

    const target = "https://example.com/plain";
    const result = await runCli([target], {
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      OPENX_NO_OPEN: undefined,
    });

    expect(result.code).toBe(0);
    expect(urls(result.stdout)).toEqual([target]);
    expect(await waitForFile(opened, 2_000)).toBe(true);
    expect(readFileSync(opened, "utf8")).toBe(`${target}\n`);
  });

  test("subcommands do not trigger hooks", async () => {
    const log = join(cliRoot, "subcommand-log.txt");
    writeConfig(
      [
        "[hooks]",
        "[[hooks.pre_open]]",
        `command = "printf 'pre\\n' >> '${log}'"`,
        "[[hooks.post_open]]",
        `command = "printf 'post\\n' >> '${log}'"`,
      ].join("\n"),
    );

    for (const command of ["status", "ls"]) {
      const result = await runCli([command]);
      expect(result.code).toBe(0);
    }
    await Bun.sleep(100);
    expect(existsSync(log)).toBe(false);
  });

  test("URL arguments do not trigger hooks", async () => {
    const log = join(cliRoot, "url-log.txt");
    writeConfig(
      [
        "[hooks]",
        "[[hooks.pre_open]]",
        `command = "printf 'ran\\n' >> '${log}'"`,
        "[[hooks.post_open]]",
        `command = "printf 'ran\\n' >> '${log}'"`,
      ].join("\n"),
    );

    const result = await runCli(["--no-open", "https://example.com/"]);
    expect(result.code).toBe(0);
    await Bun.sleep(100);
    expect(existsSync(log)).toBe(false);
  });
});
