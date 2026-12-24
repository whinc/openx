// The vendored bundles and the generator that produced them: the page must be
// able to name a build hash, the daemon must be able to serve the exact bytes
// that hash was computed from, and CI must be able to prove both still match
// the pinned upstream releases.

import { describe, expect, test } from "bun:test";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ASSET_BUILD, ASSET_VERSIONS, VENDORED_ASSETS } from "../src/assets.generated.ts";
import { assetNames, assetUrl, loadAsset } from "../src/assets.ts";
import { sha256, verifyAssets } from "../scripts/vendor-assets.ts";

const repo = resolve(import.meta.dir, "..");

describe("the generated asset manifest", () => {
  test("names a 16-hex build segment for the URL", () => {
    expect(ASSET_BUILD).toMatch(/^[0-9a-f]{16}$/);
  });

  test("pins both upstream versions", () => {
    expect(ASSET_VERSIONS.prismjs).toBe("1.30.0");
    expect(ASSET_VERSIONS.pele).toBe("1.13.0");
  });

  test("lists the client bundle, Prism and the mermaid renderer with their real sizes", () => {
    expect(VENDORED_ASSETS.map((a) => a.name)).toEqual(["directory.js", "pele.js", "prism.js"]);
    for (const asset of VENDORED_ASSETS) {
      expect(asset.bytes).toBeGreaterThan(100_000);
      expect(asset.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(readFileSync(join(repo, "assets", asset.name)).byteLength).toBe(asset.bytes);
    }
  });
});

describe("loadAsset", () => {
  test("returns the committed bytes and their hash", () => {
    for (const name of assetNames()) {
      const asset = loadAsset(name);
      expect(asset).not.toBeNull();
      expect(asset!.mediaType).toBe("text/javascript; charset=utf-8");
      const meta = VENDORED_ASSETS.find((a) => a.name === name)!;
      expect(asset!.body.byteLength).toBe(meta.bytes);
      expect(sha256(asset!.body)).toBe(meta.sha256);
    }
  });

  test("an unknown name is not an asset", () => {
    expect(loadAsset("nope.js")).toBeNull();
    expect(loadAsset("../prism.js")).toBeNull();
  });

  test("every asset URL is same-origin, build-addressed and typed as a script", () => {
    for (const name of assetNames()) {
      expect(assetUrl(name)).toBe(`/__assets/${ASSET_BUILD}/${name}`);
    }
  });
});

describe("the vendored Prism bundle", () => {
  test("is a classic script that registers the full language set", () => {
    const source = new TextDecoder().decode(loadAsset("prism.js")!.body);
    // A browser gets a global from a classic script; give the evaluator one.
    const evaluate = new Function("window", source + ";return window.Prism;");
    const prism = evaluate(globalThis) as {
      languages: Record<string, unknown>;
      highlight: (code: string, grammar: unknown, language: string) => string;
    };
    // Default Prism ships markup, css, clike and javascript only; these four are
    // the ones that prove the bundle carries the components directory.
    for (const language of ["typescript", "tsx", "cpp", "rust"]) {
      expect(prism.languages[language]).toBeDefined();
    }
    expect(Object.keys(prism.languages).length).toBeGreaterThan(200);
    expect(prism.highlight("const x: number = 1", prism.languages.typescript, "typescript")).toContain(
      'class="token',
    );
  });
});

describe("the vendored mermaid renderer", () => {
  test("is a classic script that exposes pele and its renderer", () => {
    const source = new TextDecoder().decode(loadAsset("pele.js")!.body);
    expect(source).toMatch(/\bpele\s*=/);
    expect(source).toContain("render");
  });

  test("carries an MIT licence beside it", () => {
    for (const licence of ["LICENSE.prismjs", "LICENSE.pele"]) {
      expect(readFileSync(join(repo, "assets", licence), "utf8")).toMatch(/MIT License/i);
    }
  });

  test("the client bundle carries the tree's Apache licence and preact's MIT one", () => {
    const licence = readFileSync(join(repo, "assets", "LICENSE.trees"), "utf8");
    expect(licence).toMatch(/Apache License/i);
    expect(licence).toMatch(/MIT License/i);
  });
});

describe("vendor-assets --check", () => {
  test("the committed tree is clean", async () => {
    expect(await verifyAssets(repo)).toEqual([]);
  });

  test("drift in a bundle is reported by name", async () => {
    // Inside the repo, so rebuilding the client bundle still resolves its
    // dependencies from node_modules above it.
    const dir = mkdtempSync(join(repo, ".openx-assets-"));
    try {
      cpSync(join(repo, "assets"), join(dir, "assets"), { recursive: true });
      mkdirSync(join(dir, "src"), { recursive: true });
      cpSync(join(repo, "src", "assets.generated.ts"), join(dir, "src", "assets.generated.ts"));
      // The client bundle is rebuilt from src/client, so the check needs it and
      // the tree options it shares with the server.
      cpSync(join(repo, "src", "client"), join(dir, "src", "client"), { recursive: true });
      cpSync(join(repo, "src", "browser-contract.ts"), join(dir, "src", "browser-contract.ts"));
      cpSync(join(repo, "src", "tree-options.ts"), join(dir, "src", "tree-options.ts"));
      cpSync(join(repo, "src", "tree-prefs.ts"), join(dir, "src", "tree-prefs.ts"));
      cpSync(join(repo, "src", "i18n.ts"), join(dir, "src", "i18n.ts"));
      cpSync(join(repo, "src", "language.ts"), join(dir, "src", "language.ts"));
      cpSync(join(repo, "src", "locales"), join(dir, "src", "locales"), { recursive: true });
      cpSync(join(repo, "src", "ui"), join(dir, "src", "ui"), { recursive: true });
      expect(await verifyAssets(dir)).toEqual([]);
      appendFileSync(join(dir, "assets", "pele.js"), "\n");
      const problems = await verifyAssets(dir);
      expect(problems.join("\n")).toContain("pele.js");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
