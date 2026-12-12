/**
 * Benchmarks for the two invocation shapes in the spec's goals. Reported, never
 * asserted: tests/bench.sh drives this file, CI does not run it, and the numbers
 * go into docs/performance.md, one row per release.
 *
 * Warm: one daemon, eleven registrations, each of a file it has not seen, timed
 *       from spawn to exit. The first run pays for the daemon's start-up and is
 *       discarded; the median of the other ten is the number.
 * Cold: eleven runs from no daemon at all, each with a fresh runtime directory
 *       and a fresh OS-assigned port, timed from spawn to the first 200 on the
 *       printed URL, probed every 25 ms with HEAD. Same discard, same median.
 *
 * Both series pass --no-open and drop OPENX_NO_OPEN from the environment, so no
 * opener can distort a measurement.
 */
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { arch, platform } from "node:process";

interface Channel {
  label: string;
  /** argv before the user's arguments */
  argv: string[];
}

interface Sample {
  ms: number;
}

const RUNS = 11;
const PROBE_MS = 25;

function freePort(): number {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("x") });
  const port = server.port ?? 0;
  server.stop(true);
  return port;
}

function cleanEnv(runtimeDir: string, extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    if (key === "OPENX_NO_OPEN") continue;
    env[key] = value;
  }
  env.OPENX_RUNTIME_DIR = runtimeDir;
  return { ...env, ...extra };
}

function runtimeDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), `openx-bench-${prefix}-`));
  chmodSync(dir, 0o700);
  return dir;
}

function markdown(path: string, index: number): void {
  writeFileSync(path, `# Bench ${index}\n\n- alpha\n- beta\n\n\`\`\`js\nlet x = ${index};\n\`\`\`\n`);
}

async function run(channel: Channel, args: string[], env: Record<string, string>) {
  const proc = Bun.spawn([...channel.argv, ...args], { env, stdout: "pipe", stderr: "pipe" });
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  const code = await proc.exited;
  return { code, out, err };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : sorted[mid]!;
}

async function stopDaemon(channel: Channel, dir: string): Promise<void> {
  await run(channel, ["stop"], cleanEnv(dir)).catch(() => undefined);
  rmSync(dir, { recursive: true, force: true });
}

async function warmSeries(channel: Channel): Promise<Sample[]> {
  const dir = runtimeDir("warm");
  const work = mkdtempSync(join(tmpdir(), "openx-bench-work-"));
  const port = freePort();
  // One daemon for the whole series: the first run starts it, so it is the one
  // that pays for start-up and is discarded.
  const samples: Sample[] = [];
  for (let i = 0; i < RUNS; i++) {
    const file = join(work, `warm-${i}.md`);
    markdown(file, i);
    const started = performance.now();
    const result = await run(channel, ["--no-open", "--port", String(port), file], cleanEnv(dir));
    const ms = performance.now() - started;
    if (result.code !== 0) throw new Error(`warm run ${i} exited ${result.code}: ${result.err}`);
    if (!result.out.startsWith("http://127.0.0.1:")) throw new Error(`warm run ${i} printed no URL: ${result.out}`);
    if (i > 0) samples.push({ ms });
  }
  await stopDaemon(channel, dir);
  rmSync(work, { recursive: true, force: true });
  return samples;
}

async function coldSeries(channel: Channel): Promise<Sample[]> {
  const work = mkdtempSync(join(tmpdir(), "openx-bench-work-"));
  const file = join(work, "cold.md");
  markdown(file, 0);
  const samples: Sample[] = [];
  for (let i = 0; i < RUNS; i++) {
    const dir = runtimeDir(`cold-${i}`);
    const port = freePort();
    const started = performance.now();
    const result = await run(channel, ["--no-open", "--port", String(port), file], cleanEnv(dir));
    if (result.code !== 0) throw new Error(`cold run ${i} exited ${result.code}: ${result.err}`);
    const url = result.out.split("\n")[0]!.trim();
    if (!url.startsWith("http://127.0.0.1:")) throw new Error(`cold run ${i} printed no URL: ${result.out}`);
    // HEAD answers the resource's headers and never redirects, so 200 is the
    // point the URL is usable for any client.
    let first = 0;
    for (;;) {
      try {
        const response = await fetch(url, { method: "HEAD" });
        if (response.status === 200) {
          first = performance.now() - started;
          await response.body?.cancel();
          break;
        }
      } catch {
        // the listener is not up yet
      }
      if (performance.now() - started > 15_000) throw new Error(`cold run ${i} never reached 200 on ${url}`);
      await Bun.sleep(PROBE_MS);
    }
    if (i > 0) samples.push({ ms: first });
    await stopDaemon(channel, dir);
  }
  rmSync(work, { recursive: true, force: true });
  return samples;
}

function fmt(ms: number): string {
  return `${ms.toFixed(1)} ms`;
}

function report(channel: string, series: string, samples: Sample[]): void {
  const values = samples.map((s) => s.ms);
  const table = { median: median(values), min: Math.min(...values), max: Math.max(...values) };
  console.log(
    `${channel.padEnd(14)} ${series.padEnd(5)} ${String(values.length).padStart(4)}  ` +
      `${fmt(table.median).padStart(9)}  ${fmt(table.min).padStart(9)}  ${fmt(table.max).padStart(9)}  ` +
      `${values.map((v) => v.toFixed(0)).join(" ")}`,
  );
}

function parseArgs(argv: string[]): { channels: Channel[]; series: string[] } {
  const channels: Channel[] = [];
  const series: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--cli") {
      const spec = argv[++i] ?? "";
      const eq = spec.indexOf("=");
      if (eq < 0) throw new Error("--cli wants label=path");
      channels.push({ label: spec.slice(0, eq), argv: [spec.slice(eq + 1)] });
    } else if (arg === "--series") {
      series.push(argv[++i] ?? "");
    } else if (arg === "--help" || arg === "-h") {
      console.log("usage: sh tests/bench.sh [--cli label=path]... [--series warm|cold]... [--all]");
      process.exit(0);
    } else if (arg === "--all") {
      // handled by bench.sh, which builds the artifacts first
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return { channels, series: series.length ? series : ["warm", "cold"] };
}

const { channels, series } = parseArgs(process.argv.slice(2));
if (channels.length === 0) throw new Error("no channel: pass --cli label=path (tests/bench.sh --all builds both)");

console.log(`# openx bench — ${platform} ${arch}, bun ${Bun.version}, ${new Date().toISOString().slice(0, 10)}`);
console.log(`# ${RUNS} runs per series, first discarded, median of ${RUNS - 1}; reported, not asserted`);
console.log("# channel        series runs     median        min        max   runs (ms)");
for (const channel of channels) {
  if (series.includes("warm")) report(channel.label, "warm", await warmSeries(channel));
  if (series.includes("cold")) report(channel.label, "cold", await coldSeries(channel));
}
