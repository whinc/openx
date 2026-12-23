// Hydrates the tree drawer island: drawer state, pinning and the dialogs live in React.

import { createElement } from "react";
import { hydrateRoot } from "react-dom/client";
import { TreeAside } from "../ui/tree-aside.tsx";
import type { EntryKind } from "../shared.ts";
import { DEFAULT_TREE_FILTERS, type TreeViewState } from "../tree-prefs.ts";

export interface AsideData {
  empty: boolean;
  label: string;
  rootHref: string;
  paneName: string | null;
  writable?: boolean;
  entryKind?: EntryKind;
  gitignore?: boolean;
  hideHidden?: boolean;
  initialView?: TreeViewState;
  remembered?: boolean;
}

export function mountAside(data: AsideData, paths: string[]): void {
  const host = document.getElementById("tree-aside-root");
  if (host === null) return;
  // The tree markup came down from the server; handing it back keeps the
  // server and client render identical without shipping it twice.
  const treeHtml = host.querySelector(".tree-host")?.innerHTML ?? "";
  hydrateRoot(
    host,
    createElement(TreeAside, {
      treeHtml,
      empty: data.empty,
      label: data.label,
      rootHref: data.rootHref,
      paneName: data.paneName,
      paths,
      writable: data.writable === true,
      entryKind: data.entryKind ?? "file",
      gitignore: data.gitignore ?? DEFAULT_TREE_FILTERS.gitignore,
      hideHidden: data.hideHidden ?? DEFAULT_TREE_FILTERS.hideHidden,
      initialView: data.initialView,
      remembered: data.remembered === true,
    }),
  );
}
