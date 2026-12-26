# Performance

Two numbers decide whether openx feels right, and both come from scheduling
processes and a socket rather than from rendering:

- **warm** — the daemon is already running, so an invocation only registers a
  file, prints the URL and exits. Goal: **under 100 ms** on the compiled binary,
  median of ten runs.
- **cold** — nothing is running, so an invocation has to start a daemon, wait for
  a usable listener and then print. Hard budget: **15 s**; target: **under 1 s**,
  measured from spawn to the first `200` on the printed URL.

The npm channel is not gated on a number: its start-up cost is dominated by the
Bun interpreter, which this project does not control. It is measured and
reported anyway, because that is the channel most installs use.

## Method

`tests/bench.sh` drives `tests/bench.ts`, which measures inside one process
with `performance.now()` so no shell wrapper is inside the interval.

- **11 runs per series, the first discarded, median of the remaining ten.** The
  warm series' first run is the one that starts the daemon; leaving it in would
  measure a cold start and call it warm.
- **Fresh port per daemon, asked of the OS.** A benchmark that contends with the
  developer's own daemon measures a failure path.
- **Throwaway runtime directory per cold run**, `stop`ped and removed after it.
- **Warm registers a file the daemon has not seen** — an already-registered path
  returns the existing entry and skips the work under measurement.
- **Both series pass `--no-open` and drop `OPENX_NO_OPEN`**, so no opener can
  appear in a sample.
- **Warm** is timed from spawn to exit. **Cold** is timed from spawn to the first
  `200` on the printed URL, probed every 25 ms with `HEAD` (which answers the
  resource's headers and never redirects).
- 11 samples are printed beside the median so a noisy run is visible.

Reported, never asserted: CI does not run timings. Every release adds one row
here, measured on the machine it was cut from, so a regression is visible against
the previous release even though no test fails.

## This machine (2026-12-06, openx 0.1.0)

macOS 27.0.1, Apple M4 Pro (arm64), Bun 1.4.5.

| Channel | Series | Runs | Median | Min | Max |
| --- | --- | --- | --- | --- | --- |
| compiled binary | warm | 10 | **8.4 ms** | 7.8 ms | 12.0 ms |
| compiled binary | cold | 10 | **68.8 ms** | 67.6 ms | 69.3 ms |
| npm tarball | warm | 10 | 80.8 ms | 78.4 ms | 83.2 ms |
| npm tarball | cold | 10 | 196.5 ms | 190.2 ms | 209.7 ms |
| working tree (`bun src/main.ts`) | warm | 10 | 13.9 ms | 12.8 ms | 16.8 ms |
| working tree (`bun src/main.ts`) | cold | 10 | 72.7 ms | 71.1 ms | 73.9 ms |

Both goals hold on the compiled channel: warm is an order of magnitude under its
100 ms goal, and cold is well inside the 1 s target and about 200× inside the
15 s budget. The npm channel's warm number is Bun's own start-up (roughly 80 ms
here) plus one registration, which is why it is reported rather than gated.

## AOT and trim (2026-12-19)

Bun 1.5.0 can compile the executable ahead of time (`--aot`) and remove the Bun
and Node.js APIs the program never calls (`--trim`). Measured on the same
machine as above with Bun 1.5.0, comparing `bun build --compile` with
`bun build --compile --aot --trim`:

| Build | Raw size | `gzip -9` | CLI peak RSS | daemon idle peak RSS | daemon busy peak RSS | warm | cold |
| --- | --- | --- | --- | --- | --- | --- | --- |
| plain JIT | 137.0 MiB | 66.6 MiB | 25.7 MiB | 36.8 MiB | 59.1 MiB | 28.2 ms | 100.0 ms |
| AOT + trim | 61.7 MiB | 27.6 MiB | 21.8 MiB | 33.0 MiB | 43.1 MiB | 11.1 ms | 72.3 ms |

CLI peak RSS is `/usr/bin/time -l` over `openx --version`; daemon idle is the
peak after registering a Markdown file, and daemon busy is the peak after also
serving a page with a highlighted code block and Mermaid five times (medians of
ten CLI runs and five daemon runs). Warm and cold are the same series as above.

## Reproducing

```sh
sh tests/bench.sh                 # the working tree, warm and cold
sh tests/bench.sh --series warm   # one series
sh tests/bench.sh --all           # build both artifacts and benchmark them
```

`--all` runs `bun build --compile --aot --trim` and `npm pack` + `npm install --prefix` into a
temporary directory, so it measures exactly the bytes a release ships.

## Release log

Append one row per release, cut on the same class of machine as the row above
it; comparing across machines is not meaningful.

| Version | Date | Machine | Binary warm | Binary cold | npm warm | npm cold |
| --- | --- | --- | --- | --- | --- | --- |
| 0.1.0 | 2026-12-06 | M4 Pro / macOS 27 / Bun 1.4.5 | 8.4 ms | 68.8 ms | 80.8 ms | 196.5 ms |
| 0.3.0 | 2026-12-12 | M4 Pro / macOS 27 / Bun 1.4.5 | 10.2 ms | 69.3 ms | 103.6 ms | 213.7 ms |
| 0.4.0 | 2026-12-12 | M4 Pro / macOS 27 / Bun 1.4.5 | 13.3 ms | 75.8 ms | 125.0 ms | 235.3 ms |
| 0.5.0 | 2026-12-12 | M4 Pro / macOS 27 / Bun 1.4.5 | 9.3 ms | 68.3 ms | 90.8 ms | 201.8 ms |
| 0.6.0 | 2026-12-13 | M4 Pro / macOS 27 / Bun 1.4.5 | 10.2 ms | 68.3 ms | 97.3 ms | 208.7 ms |
| 0.7.0 | 2026-12-18 | M4 Pro / macOS 27 / Bun 1.4.5 | 33.1 ms | 93.7 ms | 133.1 ms | 292.0 ms |
| 0.8.0 | 2026-12-19 | M4 Pro / macOS 27 / Bun 1.4.5 | 35.3 ms | 106.1 ms | 147.1 ms | 318.8 ms |
| 0.9.0 | 2026-12-19 | M4 Pro / macOS 27 / Bun 1.5.0 | 10.7 ms | 71.0 ms | 138.4 ms | 313.4 ms |
| 0.10.0 | 2026-12-20 | M4 Pro / macOS 27 / Bun 1.5.0 | 11.1 ms | 70.9 ms | 148.8 ms | 343.6 ms |
| 0.11.0 | 2026-12-20 | M4 Pro / macOS 27 / Bun 1.5.0 | 11.5 ms | 72.0 ms | 147.9 ms | 322.0 ms |
| 0.12.0 | 2026-12-20 | M4 Pro / macOS 27 / Bun 1.5.0 | 11.3 ms | 70.7 ms | 137.3 ms | 313.1 ms |
| 0.12.1 | 2026-12-20 | M4 Pro / macOS 27 / Bun 1.5.0 | 12.5 ms | 74.2 ms | 167.9 ms | 346.4 ms |
| 0.13.0 | 2026-12-21 | M4 Pro / macOS 27 / Bun 1.5.0 | 10.8 ms | 70.0 ms | 134.8 ms | 325.0 ms |
| 0.14.0 | 2026-12-23 | M4 Pro / macOS 27 / Bun 1.5.0 | 12.1 ms | 71.9 ms | 159.1 ms | 334.5 ms |
| 0.15.0 | 2026-12-25 | M4 Pro / macOS 27 / Bun 1.5.0 | 11.1 ms | 71.7 ms | 147.0 ms | 327.0 ms |
| 0.15.1 | 2026-12-26 | M4 Pro / macOS 27 / Bun 1.5.0 | 10.6 ms | 71.0 ms | 143.0 ms | 312.3 ms |
| 0.16.0 | 2026-12-26 | M4 Pro / macOS 27 / Bun 1.5.0 | 8.8 ms | 73.7 ms | 126.0 ms | 306.9 ms |
