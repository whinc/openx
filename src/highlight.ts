// Server-side syntax highlighting. The vendored Prism bundle is the same bytes
// the browser used to load; loading it once inside the daemon is what lets a
// generated page ship no highlighter of its own. Every generated page that shows
// code reads this module, so the language set and the bundle cannot drift.

import { loadAsset } from "./assets.ts";
import { escapeHtml } from "./html.ts";

interface PrismLike {
  languages: Record<string, unknown>;
  highlight(code: string, grammar: unknown, language: string): string;
}

/** undefined until the first attempt, so a failed load is not retried per block. */
let prism: PrismLike | null | undefined;

/**
 * The bundle is a browser script that ends by assigning `Prism`; a Function body
 * keeps its variables out of this module's scope and hands the object back once.
 */
function loadPrism(): PrismLike | null {
  if (prism !== undefined) return prism;
  const asset = loadAsset("prism.js");
  if (!asset) {
    prism = null;
    return prism;
  }
  try {
    const bundle = new TextDecoder().decode(asset.body);
    const factory = new Function(`${bundle}\nreturn typeof Prism === "undefined" ? null : Prism;`);
    prism = (factory() as PrismLike | null) ?? null;
  } catch {
    // A bundle that will not evaluate leaves every page on escaped text rather
    // than failing the request.
    prism = null;
  }
  return prism;
}

/**
 * The highlighted HTML for a whole file: token spans when the grammar is known,
 * the escaped source otherwise. Prism escapes its own input, so a known grammar
 * is still safe; the fallback escapes here.
 */
export function highlight(code: string, language: string | null): string {
  if (code === "") return "";
  if (language === null) return escapeHtml(code);
  const loaded = loadPrism();
  const grammar = loaded ? loaded.languages[language] : undefined;
  if (!loaded || !grammar) return escapeHtml(code);
  try {
    return loaded.highlight(code, grammar, language);
  } catch {
    return escapeHtml(code);
  }
}
