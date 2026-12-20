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

  test("idle, theme, language and write are read from the TOML file", () => {
    writeConfig('idle = 120\ntheme = "dark"\nlanguage = "zh-CN"\nwrite = true\n');
    const { config, warnings } = loadConfig({ HOME: home } as NodeJS.ProcessEnv);
    expect(config).toEqual({ idle: 120, theme: "dark", language: "zh-CN", write: true, gitignore: true });
    expect(warnings).toEqual([]);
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

  test("gitignore is on by default and reads true or false", () => {
    expect(loadConfig({ HOME: home } as NodeJS.ProcessEnv).config.gitignore).toBe(true);
    writeConfig("gitignore = false\n");
    expect(loadConfig({ HOME: home } as NodeJS.ProcessEnv).config.gitignore).toBe(false);
    writeConfig("gitignore = true\n");
    expect(loadConfig({ HOME: home } as NodeJS.ProcessEnv).config.gitignore).toBe(true);
  });

  test("a non-boolean gitignore value is ignored with a warning and stays on", () => {
    for (const raw of ['gitignore = "false"', "gitignore = 0", "gitignore = [true]"]) {
      writeConfig(raw + "\n");
      const { config, warnings } = loadConfig({ HOME: home } as NodeJS.ProcessEnv);
      expect(config.gitignore).toBe(true);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain("gitignore");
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
