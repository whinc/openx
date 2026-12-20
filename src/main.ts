// One executable, two modes: the CLI and the daemon it spawns. The mode is
// decided here so the argument parser never sees the internal flag.

import { main } from "./cli.ts";
import { loadConfig } from "./config.ts";
import { runDaemon } from "./daemon.ts";
import { DEFAULT_PORT, runtimePaths } from "./shared.ts";

const argv = process.argv.slice(2);

if (process.env.OPENX_DAEMON === "1") {
  const env = process.env;
  const preferences = loadConfig(env);
  for (const warning of preferences.warnings) console.error(warning);
  await runDaemon({
    paths: runtimePaths(env),
    port: Number(env.OPENX_PORT ?? DEFAULT_PORT),
    host: env.OPENX_HOST ?? "127.0.0.1",
    idle: Number(env.OPENX_IDLE ?? preferences.config.idle),
    theme: preferences.config.theme,
    language: preferences.config.language,
    write: preferences.config.write,
    gitignore: preferences.config.gitignore,
    hideHidden: preferences.config.hideHidden,
  });
} else {
  process.exit(await main(argv));
}