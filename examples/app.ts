import { readFile } from "node:fs/promises";

interface Entry {
  id: string;
  missing?: boolean;
}

/** Counts what is still served. */
export async function count(entries: Entry[]): Promise<number> {
  let live = 0;
  for (const entry of entries) if (!entry.missing) live++;
  return live;
}

export async function firstLine(path: string): Promise<string> {
  const text = await readFile(path, "utf8");
  return text.split("\n")[0] ?? "";
}
