// One answer to "may this entry be written to", shared by the write gate, the
// page renderer, status and the persisted state. Pure and Node-free.

import type { EntryKind } from "./shared.ts";

/** Why a write was refused; the daemon maps it to the existing 403 messages. */
export type WriteDenial = "write-mode-off" | "file-entry" | "read-only-marker";

export type WriteAccess = { writable: true } | { writable: false; denial: WriteDenial };

type CapabilityEntry = { kind: EntryKind; readOnly: boolean };

/**
 * The daemon-wide write mode wins over everything, then the entry kind, then
 * the per-entry marker, so the order matches the 403 message priority.
 */
export function writeAccess(entry: CapabilityEntry, daemonWrite: boolean): WriteAccess {
  if (!daemonWrite) return { writable: false, denial: "write-mode-off" };
  if (entry.kind !== "dir") return { writable: false, denial: "file-entry" };
  if (entry.readOnly) return { writable: false, denial: "read-only-marker" };
  return { writable: true };
}

/** What status and ls print in the read-only column: file entries are always read-only. */
export function isReadOnlyEntry(entry: CapabilityEntry): boolean {
  return entry.kind === "file" || entry.readOnly;
}

/** The marker a state file keeps: only directory entries can carry one. */
export function persistedMarker(entry: CapabilityEntry): boolean {
  return entry.kind === "dir" && entry.readOnly === true;
}

/** A re-registration with --disable-write only tightens directory entries. */
export function markerAfterDisableWrite(entry: CapabilityEntry): boolean {
  return entry.kind === "dir";
}

/** The starting marker for a newly registered entry. */
export function markerForNewEntry(kind: EntryKind, disableWrite: boolean): boolean {
  return disableWrite && kind === "dir";
}
