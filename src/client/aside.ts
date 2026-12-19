// Hydrates the shelf island: the fold state and the help dialog live in React.

import { createElement } from "react";
import { hydrateRoot } from "react-dom/client";
import { TreeAside, type Crumb } from "../ui/tree-aside.tsx";

export interface AsideData {
  empty: boolean;
  crumbs: Crumb[];
  label: string;
  paneName: string | null;
  writable?: boolean;
  drawer?: boolean;
}

export function mountAside(data: AsideData, paths: string[], query: string | null): void {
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
      crumbs: data.crumbs,
      label: data.label,
      paneName: data.paneName,
      paths,
      query,
      writable: data.writable === true,
      drawer: data.drawer === true,
    }),
  );
}