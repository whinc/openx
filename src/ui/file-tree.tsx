// The single-file page's left tree drawer. Built the same way as the directory
// page's shelf (React server render + @pierre/trees SSR payload), but it starts
// collapsed and the client bundle loads on first open.

import { basename } from "node:path";
import { preloadFileTree, serializeFileTreeSsrPayload } from "@pierre/trees/ssr";
import { renderToString } from "react-dom/server";
import { assetUrl } from "../assets.ts";
import { getLanguage } from "../i18n.ts";
import { treeListing } from "../tree.ts";
import { treeOptions, treeSurface } from "../tree-options.ts";
import { TreeAside } from "./tree-aside.tsx";

export interface FileTreeShell {
  /** Drawer markup placed at the start of <main>; fixed-positioned by CSS. */
  markup: string;
  /** Inline script prefix: tree data plus the on-demand bundle loader. */
  script: string;
}

export interface FileTreeShellInput {
  entryId: string;
  entryKind: "file" | "dir";
  /** Served root: for a file entry this is the file's containing directory. */
  root: string;
  /** The open file relative to root, decoded. */
  selected: string;
  query: string | null;
}

function scriptSafe(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

function lazyLoaderScript(asset: string): string {
  return `(function () {
  var asset = ${JSON.stringify(asset)};
  var loaded = false;
  function load(focusFilter) {
    if (loaded) return;
    loaded = true;
    window.__openxTreeLoaded = true;
    window.__openxOpenTree = true;
    if (focusFilter) window.__openxFocusFilter = true;
    var script = document.createElement("script");
    script.src = asset;
    script.defer = true;
    document.head.appendChild(script);
  }
  document.addEventListener("click", function (event) {
    if (loaded) return;
    var target = event.target;
    if (!(target instanceof Element)) return;
    if (!target.closest("aside.tree[data-drawer] .tree-handle")) return;
    event.preventDefault();
    load(false);
  }, true);
  document.addEventListener("keydown", function (event) {
    if (loaded) return;
    if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
    var target = event.target;
    if (target instanceof HTMLElement && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
    event.preventDefault();
    load(true);
  }, true);
})();`;
}

export function fileTreeShell({ entryId, entryKind, root, selected, query }: FileTreeShellInput): FileTreeShell | null {
  let listing: ReturnType<typeof treeListing>;
  try {
    listing = treeListing(root, selected);
  } catch {
    return null;
  }
  const label = basename(root) || root;
  const paneName = basename(selected);
  const empty = listing.paths.length === 0;
  const options = treeOptions(listing.paths, listing.unloaded, listing.expanded, selected, query);
  const folderLinks = entryKind === "dir";
  const treeHtml = empty
    ? ""
    : serializeFileTreeSsrPayload(preloadFileTree({ ...options, ...treeSurface(folderLinks) }));
  const asideHtml = renderToString(
    <TreeAside
      treeHtml={treeHtml}
      empty={empty}
      crumbs={[]}
      label={label}
      paneName={paneName}
      paths={listing.paths}
      query={query}
      drawer
    />,
  );
  const data = {
    ...options,
    entry: entryId,
    entryKind,
    mode: "file",
    dir: "",
    rootPath: root,
    name: label,
    language: getLanguage(),
    selected,
    query,
    aside: {
      empty,
      crumbs: [],
      label,
      paneName,
      drawer: true,
    },
  };
  return {
    markup: `<div id="tree-aside-root">${asideHtml}</div>`,
    script: `window.__openxTree=${scriptSafe(data)};\n${lazyLoaderScript(assetUrl("directory.js"))}`,
  };
}
