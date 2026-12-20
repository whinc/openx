// Locale setup shared by the daemon pages and the directory page's client
// bundle. i18next owns interpolation, plural selection and fallback; this module
// only binds the two supported catalogs and tracks the configured language.

import { createInstance } from "i18next";
import {
  DEFAULT_LANGUAGE,
  SUPPORTED_LANGUAGES,
  isLanguage,
  type Language,
} from "./language.ts";
import { en } from "./locales/en.ts";
import { zhCN } from "./locales/zh-CN.ts";

export { DEFAULT_LANGUAGE, SUPPORTED_LANGUAGES, isLanguage, type Language };

/** Base keys whose `_one` / `_other` variants i18next resolves from `count`. */
export const PLURAL_BASE_KEYS = [
  "pane.fileCount",
  "pane.folderCount",
  "pane.hiddenEntries",
  "tree.hiddenCount",
  "viewer.outputSummary",
] as const;

/** Every catalog key plus the plural base keys i18next resolves to _one/_other. */
export type MessageKey =
  | Exclude<keyof typeof en, `${string}_one` | `${string}_other`>
  | (typeof PLURAL_BASE_KEYS)[number];

const i18n = createInstance();
void i18n.init({
  resources: {
    en: { translation: en },
    "zh-CN": { translation: zhCN },
  },
  lng: DEFAULT_LANGUAGE,
  fallbackLng: DEFAULT_LANGUAGE,
  supportedLngs: [...SUPPORTED_LANGUAGES],
  initAsync: false,
  returnNull: false,
  interpolation: { escapeValue: false },
});

type Translator = (key: string, vars?: Record<string, unknown>) => string;

const translators = new Map<Language, Translator>();
let currentLanguage: Language = DEFAULT_LANGUAGE;

export function getLanguage(): Language {
  return currentLanguage;
}

export function setLanguage(language: Language): void {
  currentLanguage = language;
}

/** Translate one catalog key in the configured language; placeholders use {{name}}. */
export function t(key: MessageKey, vars?: Record<string, unknown>): string {
  let fixed = translators.get(currentLanguage);
  if (fixed === undefined) {
    fixed = i18n.getFixedT(currentLanguage) as unknown as Translator;
    translators.set(currentLanguage, fixed);
  }
  return fixed(key, vars);
}
