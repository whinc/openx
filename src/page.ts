// Page-level concerns: the response headers every route shares, the policy of a
// served HTML file, the generated page shell and the directory index. The
// generated Markdown page lands here too.

import { readdirSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { canonicalPath } from "./shared.ts";

export const FILE_CSP =
  "script-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'self'; form-action 'self'";

export function baseHeaders(): Headers {
  const headers = new Headers();
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  return headers;
}

export function fileCsp(): string {
  return FILE_CSP;
}

/** Percent-encode for RFC 5987 filename*, stricter than encodeURIComponent. */
export function percentEncodeFilename(name: string): string {
  return encodeURIComponent(name).replace(
    /['()*]/g,
    (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
  );
}

export function contentDisposition(inline: boolean, name: string): string {
  return `${inline ? "inline" : "attachment"}; filename*=UTF-8''${percentEncodeFilename(name)}`;
}
// --- generated pages ------------------------------------------------------

const MONO =
  'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace';

const PAGE_CSS = `
:root { color-scheme: light; }
body { margin: 0; background: #fff; color: #24292e; font: 16px/1.55 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 1000px; margin: 0 auto; padding: 24px 20px 60px; }
h1.path { font: 600 14px/1.4 ${MONO}; word-break: break-all; }
pre.listing { font: 13px/1.5 ${MONO}; white-space: pre; overflow-x: auto; }
pre.listing a { color: #24292e; text-decoration: none; }
pre.listing a.dir { color: #0969da; font-weight: 600; }
pre.listing a:hover { text-decoration: underline; }
pre.listing .hid { opacity: .55; }
p.empty { color: #59636e; }
`;

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function esc(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ESCAPES[c]!);
}

/**
 * The CSP every generated page shares. Ticket 08 adds the event-stream
 * connection and a nonce for the inline script; until then a page has no
 * script at all, which is why default-src 'none' is enough.
 */
export function generatedPageCsp(): string {
  return "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'none'";
}

function generatedPage(title: string, body: string): string {
  return [
    '<!doctype html><html lang="en"><head><meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${esc(title)}</title><style>${PAGE_CSS}</style>`,
    `</head><body><main>${body}</main></body></html>`,
  ].join("");
}

export interface DirectoryPageInput {
  /** The entry id, which every link is addressed by. */
  id: string;
  /** The entry's served root; request paths resolve against it. */
  root: string;
  /** The absolute directory to list. */
  dir: string;
}

interface Row {
  name: string;
  isDir: boolean;
  mode: string;
  nlink: number;
  owner: string;
  size: number;
  mtime: string;
  hidden: boolean;
  href: string;
}

function modeString(mode: number): string {
  const type = mode & 0o170000;
  const bit = (mask: number, letter: string) => (mode & mask ? letter : "-");
  return (
    (type === 0o040000 ? "d" : type === 0o120000 ? "l" : "-") +
    bit(0o400, "r") + bit(0o200, "w") + bit(0o100, "x") +
    bit(0o040, "r") + bit(0o020, "w") + bit(0o010, "x") +
    bit(0o004, "r") + bit(0o002, "w") + bit(0o001, "x")
  );
}

function fmtTime(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** An absolute /d/<id>/… link: percent-encoded per segment, slashed for dirs. */
function indexPath(id: string, root: string, target: string, isDir: boolean): string {
  const path = canonicalPath(`/d/${id}`, root, target);
  return isDir && !path.endsWith("/") ? path + "/" : path;
}

function rowFor(id: string, root: string, path: string, name: string, fallbackDir: boolean): Row {
  let isDir = fallbackDir;
  let mode = "??????????";
  let nlink = 0;
  let owner = "-";
  let size = 0;
  let mtime = "-";
  try {
    const stat = statSync(path);
    isDir = stat.isDirectory();
    mode = modeString(stat.mode);
    nlink = stat.nlink;
    owner = `${stat.uid}/${stat.gid}`;
    size = stat.size;
    mtime = fmtTime(stat.mtimeMs);
  } catch {
    // a broken symlink still lists, with its metadata unknown
  }
  return {
    name,
    isDir,
    mode,
    nlink,
    owner,
    size,
    mtime,
    hidden: name.startsWith("."),
    href: indexPath(id, root, path, isDir),
  };
}

function renderRow(row: Row): string {
  const cls = (row.isDir ? "dir" : "") + (row.hidden ? " hid" : "");
  const num = (v: number | string, width: number) => String(v).padStart(width);
  const label = row.isDir && row.name !== ".." ? row.name + "/" : row.name;
  const meta = `${row.mode} ${num(row.nlink, 3)} ${num(row.owner, 11)} ${num(row.size, 9)} ${row.mtime} `;
  return `<span class="${cls}">${meta}</span><a class="${cls}" href="${row.href}">${esc(label)}</a>`;
}

/**
 * An ls -al style index. An entry's root lists without a parent; every
 * directory below it starts with a ".." row, so a reader can walk back up.
 * Links are absolute and address the entry by id, not by a relative path.
 */
export function directoryPage({ id, root, dir }: DirectoryPageInput): string | null {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }

  const rows = entries.map((entry) => rowFor(id, root, join(dir, entry.name), entry.name, entry.isDirectory()));
  rows.sort((a, b) => (a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const parent = dir === root ? null : rowFor(id, root, dirname(dir), "..", true);
  const listing = [...(parent ? [parent] : []), ...rows];
  const body =
    (listing.length ? '<pre class="listing">' + listing.map(renderRow).join("\n") + "</pre>" : "") +
    (rows.length === 0 ? '<p class="empty">empty</p>' : "");

  return generatedPage(dir, `<h1 class="path">${esc(dir)}</h1>${body}`);
}