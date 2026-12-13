// The directory page: a React tree on the left, the selected file on the right.
// Rendered to HTML on the server; the client bundle only hydrates the tree.

import { readdirSync } from "node:fs";
import { preloadFileTree, serializeFileTreeSsrPayload } from "@pierre/trees/ssr";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { generatedPage, streamScript } from "../page.ts";
import type { PaneView } from "../pane.ts";
import { treeListing } from "../tree.ts";

export interface Crumb {
  name: string;
  href: string;
}

export interface DirectoryPageInput {
  /** The entry id the tree and the stream are addressed by. */
  id: string;
  /** The absolute directory the page shows. */
  dir: string;
  /** The page's directory relative to the entry root, percent-encoded, no leading slash. */
  rel: string;
  /** The chosen file, relative to `dir`, or null for the first paint. */
  selected?: string | null;
  pane?: PaneView | null;
  crumbs?: Crumb[];
  nonce?: string;
}

/** The options both the server preload and the client hydration must share. */
export function treeOptions(paths: string[], unloaded: string[], expanded: string[], selected: string | null) {
  return {
    id: "openx-tree",
    paths,
    unloadedDirectories: unloaded,
    initialExpandedPaths: expanded,
    initialSelectedPaths: selected === null ? [] : [selected],
  };
}

function Pane({ pane, empty }: { pane: PaneView | null; empty: boolean }): ReactElement {
  if (pane === null) {
    return (
      <p className="empty">{empty ? "This directory is empty." : "Select a file in the tree to open it here."}</p>
    );
  }
  const body =
    pane.kind === "html" ? (
      <div dangerouslySetInnerHTML={{ __html: pane.content }} />
    ) : pane.kind === "image" ? (
      <figure className="pane-image">
        <img src={pane.content} alt={pane.name} />
      </figure>
    ) : pane.kind === "video" ? (
      <video controls src={pane.content} />
    ) : pane.kind === "audio" ? (
      <audio controls src={pane.content} />
    ) : pane.kind === "frame" ? (
      <iframe className="pane-frame" src={pane.content} title={pane.name} />
    ) : (
      <p className="note">{pane.content}</p>
    );
  return (
    <>
      <header className="pane-head">
        <span>{pane.name}</span>
        <a href={pane.url}>Open on its own</a>
      </header>
      {body}
    </>
  );
}

interface PageProps {
  treeHtml: string;
  empty: boolean;
  crumbs: Crumb[];
  pane: PaneView | null;
}

function Page({ treeHtml, empty, crumbs, pane }: PageProps): ReactElement {
  return (
    <div className="split">
      <aside className="tree">
        <nav className="crumbs">
          {crumbs.map((crumb, index) => (
            <span key={crumb.href}>
              {index === crumbs.length - 1 ? (
                <span className="here">{crumb.name}</span>
              ) : (
                <a href={crumb.href}>{crumb.name}</a>
              )}
              {index === crumbs.length - 1 ? "" : " / "}
            </span>
          ))}
        </nav>
        {empty ? null : <div className="tree-host" dangerouslySetInnerHTML={{ __html: treeHtml }} />}
      </aside>
      <section className={`pane${pane?.kind === "frame" ? " frame" : ""}`}>
        <Pane pane={pane} empty={empty} />
      </section>
    </div>
  );
}

/** A JSON blob inside the page's script slot: `<` never closes the tag early. */
function scriptSafe(value: unknown): string {
  return JSON.stringify(value).replace(/</g, "\\u003c");
}

/**
 * The page, or null when the directory cannot be read — the caller answers that
 * as a 404, the way an unreadable index always has.
 */
export function directoryPage({
  id,
  dir,
  rel,
  selected = null,
  pane = null,
  crumbs = [],
  nonce,
}: DirectoryPageInput): string | null {
  try {
    readdirSync(dir);
  } catch {
    return null;
  }
  const listing = treeListing(dir, selected);
  const options = treeOptions(listing.paths, listing.unloaded, listing.expanded, selected);
  const treeHtml =
    listing.paths.length === 0
      ? ""
      : serializeFileTreeSsrPayload(preloadFileTree({ ...options, initialVisibleRowCount: 12 }));
  const data = { ...options, entry: id, dir: rel, selected };
  const script =
    `window.__openxTree=${scriptSafe(data)};\n` +
    (pane?.script ?? "") +
    "\n" +
    streamScript({ id, path: rel, index: true });
  const body = renderToStaticMarkup(
    <Page treeHtml={treeHtml} empty={listing.paths.length === 0} crumbs={crumbs} pane={pane} />,
  );
  return generatedPage({
    // The tab names the file too: two open pages of one directory are common.
    title: pane === null ? dir : `${pane.name} · ${dir}`,
    body,
    nonce,
    script,
    assets: ["directory.js", ...(pane?.assets ?? [])],
    bodyClass: "split",
  });
}
