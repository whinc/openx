import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  DEFAULT_LANGUAGE,
  SUPPORTED_LANGUAGES,
  getLanguage,
  isLanguage,
  setLanguage,
  t,
} from "../src/i18n.ts";
import { en } from "../src/locales/en.ts";
import { zhCN } from "../src/locales/zh-CN.ts";

const ROOT = join(import.meta.dir, "..");
const PLACEHOLDER = /\{\{\s*([^}]+?)\s*\}\}/g;
const PLURAL_BASES = ["pane.fileCount", "pane.folderCount", "viewer.outputSummary"] as const;

function placeholders(value: string): string[] {
  return [...value.matchAll(PLACEHOLDER)].map((match) => match[1]!.trim()).sort();
}

function sourceFiles(dir: string, found: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sourceFiles(path, found);
    else if (/\.(ts|tsx)$/.test(name)) found.push(path);
  }
  return found;
}

afterEach(() => setLanguage(DEFAULT_LANGUAGE));

describe("i18n", () => {
  test("only English and Simplified Chinese are supported, with English as the default", () => {
    expect([...SUPPORTED_LANGUAGES]).toEqual(["en", "zh-CN"]);
    expect(DEFAULT_LANGUAGE).toBe("en");
    expect(getLanguage()).toBe("en");
    expect(isLanguage("en")).toBe(true);
    expect(isLanguage("zh-CN")).toBe(true);
    expect(isLanguage("zh")).toBe(false);
    expect(isLanguage("fr")).toBe(false);
  });

  test("every catalog covers the same keys with non-empty values and matching placeholders", () => {
    const enKeys = Object.keys(en).sort();
    const zhKeys = Object.keys(zhCN).sort();
    expect(zhKeys).toEqual(enKeys);
    for (const key of enKeys) {
      const english = en[key as keyof typeof en];
      const chinese = zhCN[key as keyof typeof en];
      expect(english.trim().length, `empty English value for ${key}`).toBeGreaterThan(0);
      expect(chinese.trim().length, `empty Chinese value for ${key}`).toBeGreaterThan(0);
      expect(placeholders(chinese), `placeholders differ for ${key}`).toEqual(placeholders(english));
    }
  });

  test("i18next resolves every key in both languages, including plural forms", () => {
    for (const language of SUPPORTED_LANGUAGES) {
      setLanguage(language);
      for (const key of Object.keys(en)) {
        if (key.endsWith("_one")) {
          const base = key.slice(0, -4);
          expect(t(base as never, { count: 1 }), `${language}:${key}`).not.toBe(base);
        } else if (key.endsWith("_other")) {
          const base = key.slice(0, -6);
          expect(t(base as never, { count: 3 }), `${language}:${key}`).not.toBe(base);
        } else {
          expect(t(key as never), `${language}:${key}`).not.toBe(key);
        }
      }
    }
  });

  test("interpolation and plurals follow the configured language", () => {
    expect(t("tree.filesIn", { name: "docs" })).toBe("Files in docs");
    expect(t("pane.fileCount", { count: 1 })).toBe("1 file");
    expect(t("pane.fileCount", { count: 3 })).toBe("3 files");
    setLanguage("zh-CN");
    expect(t("tree.filesIn", { name: "docs" })).toBe("docs 中的文件");
    expect(t("pane.fileCount", { count: 1 })).toBe("1 个文件");
    expect(t("pane.fileCount", { count: 3 })).toBe("3 个文件");
  });

  test("every catalog key is referenced by source and every literal t() key exists", () => {
    const keys = new Set(Object.keys(en));
    const allowed = new Set([...keys, ...PLURAL_BASES]);
    const files = sourceFiles(join(ROOT, "src")).filter(
      (path) => !path.includes(`${join("src", "locales")}`) && !path.endsWith(join("src", "i18n.ts")),
    );
    const source = files.map((path) => readFileSync(path, "utf8")).join("\n");
    for (const key of keys) {
      // Plural forms are resolved by i18next from the base key passed to t().
      const used = key.endsWith("_one") || key.endsWith("_other") ? key.replace(/_(one|other)$/, "") : key;
      expect(source.includes(JSON.stringify(used)), `unused catalog key: ${key}`).toBe(true);
    }
    for (const match of source.matchAll(/\bt\(\s*"([^"]+)"/g)) {
      expect(allowed.has(match[1]!), `unknown translation key: ${match[1]}`).toBe(true);
    }
  });
});
