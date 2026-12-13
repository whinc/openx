// The generated bundles, imported through Bun's file loader: a compiled binary
// embeds them and an npm install reads them from the package directory, through
// the same code path. A package that shipped without assets/ fails here at
// module load — every command, `--version` included — instead of serving a page
// whose scripts 404.

import { readFileSync } from "node:fs";
import directoryPath from "../assets/directory.js" with { type: "file" };
import pelePath from "../assets/pele.js" with { type: "file" };
import prismPath from "../assets/prism.js" with { type: "file" };
import { ASSET_BUILD, VENDORED_ASSETS, type VendoredAsset } from "./assets.generated.ts";

export { ASSET_BUILD };

const PATHS: Record<string, string> = {
  "directory.js": directoryPath,
  "pele.js": pelePath,
  "prism.js": prismPath,
};
const MEDIA_TYPE = "text/javascript; charset=utf-8";
const CACHE = new Map<string, Uint8Array>();

/**
 * The import above proves the file exists; this proves it is the file the
 * content hash names. A truncated or swapped bundle would otherwise serve a
 * page whose renderer silently does nothing under an immutable cache header.
 */
function guardVendored(): void {
  for (const asset of VENDORED_ASSETS) {
    const path = PATHS[asset.name];
    if (!path) {
      throw new Error(`openx: assets/${asset.name} is not imported; run bun scripts/vendor-assets.ts`);
    }
    const size = Bun.file(path).size;
    if (size !== asset.bytes) {
      throw new Error(
        `openx: assets/${asset.name} is ${size} bytes but the build record says ${asset.bytes}; run bun scripts/vendor-assets.ts`,
      );
    }
  }
}

guardVendored();

export interface Asset {
  name: string;
  body: Uint8Array;
  mediaType: string;
}

/** Every asset name the manifest knows, in the order it records them. */
export function assetNames(): string[] {
  return VENDORED_ASSETS.map((asset: VendoredAsset) => asset.name);
}

/** An asset's bytes, or null for a name the manifest does not know. */
export function loadAsset(name: string): Asset | null {
  const recorded = VENDORED_ASSETS.find((asset) => asset.name === name);
  const path = PATHS[name];
  if (!recorded || !path) return null;
  let body = CACHE.get(name);
  if (!body) {
    body = new Uint8Array(readFileSync(path));
    CACHE.set(name, body);
  }
  return { name, body, mediaType: MEDIA_TYPE };
}

/** The same-origin URL a generated page points its script tags at. */
export function assetUrl(name: string): string {
  return `/__assets/${ASSET_BUILD}/${name}`;
}
