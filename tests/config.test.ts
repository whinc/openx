import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CONFIG, configFileFor, loadConfig } from "../src/config.ts";

let home = "";

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "openx-config-"));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

function writeConfig(body: string): void {
  const dir = join(home, ".openx");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "config.toml"), body);
}

describe("config", () => {
  test("the config path is ~/.openx/config.toml", () => {
    expect(configFileFor({ HOME: home } as NodeJS.ProcessEnv)).toBe(join(home, ".openx", "config.toml"));
  });

  test("a missing file leaves every default in place without a warning", () => {
    const { config, warnings } = loadConfig({ HOME: home } as NodeJS.ProcessEnv);
    expect(config).toEqual(DEFAULT_CONFIG);
    expect(warnings).toEqual([]);
  });

  test("write mode is off by default", () => {
    const { config, warnings } = loadConfig({ HOME: home } as NodeJS.ProcessEnv);
    expect(config.write).toBe(false);
    expect(warnings).toEqual([]);
  });

  test("idle, theme, language, write, gitignore and hide_hidden are read from the TOML file", () => {
    writeConfig(
      'idle = 120\ntheme = "dark"\nlanguage = "zh-CN"\nwrite = true\ngitignore = true\nhide_hidden = true\n',
    );
    const { config, warnings } = loadConfig({ HOME: home } as NodeJS.ProcessEnv);
    expect(config).toEqual({
      idle: 120,
      theme: "dark",
      language: "zh-CN",
      write: true,
      gitignore: true,
      hideHidden: true,
      hooks: { preOpen: [], postOpen: [] },
    });
    expect(warnings).toEqual([]);
  });

  test("hooks default to empty lists without a warning", () => {
    const { config, warnings } = loadConfig({ HOME: home } as NodeJS.ProcessEnv);
    expect(config.hooks).toEqual({ preOpen: [], postOpen: [] });
    expect(warnings).toEqual([]);
  });

  test("hooks read string commands and tables with match and timeout", () => {
    writeConfig(
      [
        "[hooks]",
        'pre_open = ["first $OPENX_PATH", { command = "second", match = "*.html", timeout = 2.5 }]',
        "",
        "[[hooks.post_open]]",
        'command = "after"',
        "",
      ].join("\n"),
    );
    const { config, warnings } = loadConfig({ HOME: home } as NodeJS.ProcessEnv);
    expect(config.hooks).toEqual({
      preOpen: [
        { command: "first $OPENX_PATH", timeout: 10 },
        { command: "second", match: "*.html", timeout: 2.5 },
      ],
      postOpen: [{ command: "after", timeout: 10 }],
    });
    expect(warnings).toEqual([]);
  });

  test("the array-of-tables form reads several hooks in order", () => {
    writeConfig(
      [
        "[[hooks.pre_open]]",
        'command = "one"',
        'match = "*.md"',
        "[[hooks.pre_open]]",
        'command = "two"',
        "",
      ].join("\n"),
    );
    const { config, warnings } = loadConfig({ HOME: home } as NodeJS.ProcessEnv);
    expect(config.hooks.preOpen).toEqual([
      { command: "one", match: "*.md", timeout: 10 },
      { command: "two", timeout: 10 },
    ]);
    expect(warnings).toEqual([]);
  });

  test("a bad hooks entry is skipped with a warning and the rest stay in force", () => {
    writeConfig(
      [
        "[hooks]",
        'pre_open = ["good", 42, "", { command = "no match", match = 7 }, { command = "" }, { command = "bad timeout", timeout = -1 }]',
        "post_open = true",
      ].join("\n"),
    );
    const { config, warnings } = loadConfig({ HOME: home } as NodeJS.ProcessEnv);
    expect(config.hooks).toEqual({
      preOpen: [
        { command: "good", timeout: 10 },
        { command: "bad timeout", timeout: 10 },
      ],
      postOpen: [],
    });
    expect(warnings.length).toBe(6);
    expect(warnings.every((line) => line.includes("hooks") || line.includes("timeout"))).toBe(true);
    expect(warnings.some((line) => line.includes("post_open"))).toBe(true);
  });

  test("a non-table hooks value is ignored with a warning", () => {
    writeConfig('hooks = ["pre_open"]\n');
    const { config, warnings } = loadConfig({ HOME: home } as NodeJS.ProcessEnv);
    expect(config).toEqual(DEFAULT_CONFIG);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("hooks");
  });

  test("timeout is only read on pre_open; a post_open timeout is ignored with a warning", () => {
    writeConfig(
      [
        "[hooks]",
        "[[hooks.post_open]]",
        'command = "echo after"',
        "timeout = 5",
      ].join("\n"),
    );
    const { config, warnings } = loadConfig({ HOME: home } as NodeJS.ProcessEnv);
    expect(config.hooks.postOpen).toEqual([{ command: "echo after", timeout: 10 }]);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("post_open");
    expect(warnings[0]).toContain("timeout");
  });

  test("English is the default language and only en and zh-CN are accepted", () => {
    expect(loadConfig({ HOME: home } as NodeJS.ProcessEnv).config.language).toBe("en");
    for (const language of ["en", "zh-CN"] as const) {
      writeConfig(`language = "${language}"\n`);
      expect(loadConfig({ HOME: home } as NodeJS.ProcessEnv).config.language).toBe(language);
    }
    writeConfig('language = "fr"\n');
    const { config, warnings } = loadConfig({ HOME: home } as NodeJS.ProcessEnv);
    expect(config.language).toBe("en");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("language");
  });

  test("a non-boolean write value is ignored with a warning and stays read-only", () => {
    for (const raw of ['write = "true"', "write = 1", "write = [true]"]) {
      writeConfig(raw + "\n");
      const { config, warnings } = loadConfig({ HOME: home } as NodeJS.ProcessEnv);
      expect(config.write).toBe(false);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("write");
    }
  });

  test("gitignore and hide_hidden are off by default and read true or false", () => {
    const defaults = loadConfig({ HOME: home } as NodeJS.ProcessEnv).config;
    expect(defaults.gitignore).toBe(false);
    expect(defaults.hideHidden).toBe(false);
    writeConfig("gitignore = true\nhide_hidden = true\n");
    const on = loadConfig({ HOME: home } as NodeJS.ProcessEnv).config;
    expect(on.gitignore).toBe(true);
    expect(on.hideHidden).toBe(true);
    writeConfig("gitignore = false\nhide_hidden = false\n");
    const off = loadConfig({ HOME: home } as NodeJS.ProcessEnv).config;
    expect(off.gitignore).toBe(false);
    expect(off.hideHidden).toBe(false);
  });

  test("a non-boolean gitignore or hide_hidden value is ignored with a warning and stays off", () => {
    for (const raw of ['gitignore = "false"', "gitignore = 0", "gitignore = [true]"]) {
      writeConfig(raw + "\n");
      const { config, warnings } = loadConfig({ HOME: home } as NodeJS.ProcessEnv);
      expect(config.gitignore).toBe(false);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("gitignore");
    }
    for (const raw of ['hide_hidden = "true"', "hide_hidden = 1", "hide_hidden = [true]"]) {
      writeConfig(raw + "\n");
      const { config, warnings } = loadConfig({ HOME: home } as NodeJS.ProcessEnv);
      expect(config.hideHidden).toBe(false);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("hide_hidden");
    }
  });

  test("write = false is accepted explicitly", () => {
    writeConfig("write = false\n");
    const { config, warnings } = loadConfig({ HOME: home } as NodeJS.ProcessEnv);
    expect(config.write).toBe(false);
    expect(warnings).toEqual([]);
  });

  test("light, dark and auto are the only themes", () => {
    for (const theme of ["light", "dark", "auto"] as const) {
      writeConfig(`theme = "${theme}"\n`);
      expect(loadConfig({ HOME: home } as NodeJS.ProcessEnv).config.theme).toBe(theme);
    }
  });

  test("a bad value is ignored with a warning and keeps its default", () => {
    writeConfig('idle = -1\ntheme = "blue"\n');
    const { config, warnings } = loadConfig({ HOME: home } as NodeJS.ProcessEnv);
    expect(config).toEqual(DEFAULT_CONFIG);
    expect(warnings).toHaveLength(2);
    expect(warnings.join(" ")).toContain("idle");
    expect(warnings.join(" ")).toContain("theme");
  });

  test("idle must be a non-negative whole number", () => {
    for (const raw of ['idle = "600"', "idle = 1.5", "idle = true"]) {
      writeConfig(raw + "\n");
      const { config, warnings } = loadConfig({ HOME: home } as NodeJS.ProcessEnv);
      expect(config.idle).toBe(DEFAULT_CONFIG.idle);
      expect(warnings).toHaveLength(1);
    }
  });

  test("malformed TOML falls back to defaults with a warning", () => {
    writeConfig("idle = [\n");
    const { config, warnings } = loadConfig({ HOME: home } as NodeJS.ProcessEnv);
    expect(config).toEqual(DEFAULT_CONFIG);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("config.toml");
  });

  test("idle 0 disables session release and is accepted", () => {
    writeConfig("idle = 0\n");
    expect(loadConfig({ HOME: home } as NodeJS.ProcessEnv).config.idle).toBe(0);
  });
});
