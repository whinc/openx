// The Move to… dialog: the reader types a folder path relative to the served
// root and picks from folders that exist on disk. ui-sdk owns the modal, focus,
// Escape and returning focus; the client tree checks the server's answer.

import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  createDialogController,
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@ui-sdk/react/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@ui-sdk/react/field";
import { Input } from "@ui-sdk/react/input";

export interface MoveAsk {
  /** The directory entry the write route is addressed by. */
  entry: string;
  /** The item's path relative to the entry root. */
  source: string;
  /** The item's basename. */
  name: string;
  isFolder: boolean;
  /** The folder the item is in now, relative to the entry root. */
  currentParent: string;
}

const move = createDialogController<MoveAsk, string>();
let opener: HTMLElement | null = null;

/** Ask for a destination folder and resolve its entry-relative path, or null when cancelled. */
export async function askMove(ask: MoveAsk): Promise<string | null> {
  opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const result = await move.open({ payload: ask });
  const target = opener;
  opener = null;
  if (target !== null && target.isConnected) {
    setTimeout(() => {
      if (target.isConnected && target.offsetParent !== null) target.focus();
    }, 0);
  }
  return typeof result.returnValue === "string" ? result.returnValue : null;
}

interface DirAnswer {
  directories?: unknown;
  valid?: unknown;
}

function localProblem(raw: string, ask: MoveAsk): string {
  if (raw === "") return "";
  if (raw.startsWith("/") || raw.includes("\\") || raw.includes("\u0000")) {
    return "Paths must be relative to the root.";
  }
  const trimmed = raw.replace(/\/+$/, "");
  if (trimmed === "") return "Paths must be relative to the root.";
  const parts = trimmed.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) {
    return "Paths must not contain . or .. segments.";
  }
  if (ask.isFolder && (trimmed === ask.source || trimmed.startsWith(ask.source + "/"))) {
    return "A folder cannot be moved into itself.";
  }
  return "";
}

function MoveForm({ ask }: { ask: MoveAsk }) {
  const [value, setValue] = useState(ask.currentParent);
  const [directories, setDirectories] = useState<string[]>([]);
  const [valid, setValid] = useState(false);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(true);
  const sequence = useRef(0);

  useEffect(() => {
    const ticket = ++sequence.current;
    setChecked(false);
    setValid(false);
    setBusy(true);
    const timer = setTimeout(() => {
      void fetch(`/__dirs/${ask.entry}?q=${encodeURIComponent(value)}`, { credentials: "same-origin" })
        .then((response) => (response.ok ? (response.json() as Promise<DirAnswer>) : { directories: [], valid: false }))
        .then((payload) => {
          if (ticket !== sequence.current) return;
          setDirectories(
            Array.isArray(payload.directories)
              ? payload.directories.filter((item): item is string => typeof item === "string")
              : [],
          );
          setValid(payload.valid === true);
          setChecked(true);
          setBusy(false);
        })
        .catch(() => {
          if (ticket !== sequence.current) return;
          setDirectories([]);
          setValid(false);
          setChecked(true);
          setBusy(false);
        });
    }, 120);
    return () => clearTimeout(timer);
  }, [ask.entry, value]);

  const target = value.replace(/\/+$/, "");
  const problem = localProblem(value, ask);
  const sameFolder = problem === "" && target === ask.currentParent;
  const error = problem !== "" ? problem : checked && !valid ? "Choose an existing folder." : sameFolder ? "The item is already in that folder." : "";
  const canMove = checked && valid && problem === "" && !sameFolder && !busy;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!canMove) return;
    move.close({ returnValue: target });
  };

  return (
    <form className="move-form" onSubmit={submit} noValidate>
      <div data-slot="stack">
        <DialogTitle>Move “{ask.name}”</DialogTitle>
        <DialogDescription>
          Choose an existing folder. Paths are relative to the folder openx serves; leave empty for the top level.
        </DialogDescription>
      </div>
      <Field name="target" invalid={error !== "" ? true : undefined}>
        <FieldLabel>Destination folder</FieldLabel>
        <Input
          value={value}
          onValueChange={(next) => setValue(next)}
          placeholder="folder or folder/subfolder"
          autoComplete="off"
          spellCheck={false}
        />
        <FieldDescription>Only existing real folders can be chosen; symlinks are not followed.</FieldDescription>
        {error !== "" ? <FieldError match>{error}</FieldError> : null}
      </Field>
      {directories.length > 0 ? (
        <ul className="move-suggestions" aria-label="Matching folders">
          {directories.map((directory) => (
            <li key={directory}>
              <button type="button" onClick={() => setValue(directory)}>
                {directory}
              </button>
            </li>
          ))}
        </ul>
      ) : checked && !busy && problem === "" ? (
        <p className="move-empty">No matching folders.</p>
      ) : null}
      <div className="move-actions">
        <DialogClose>Cancel</DialogClose>
        <button type="submit" data-variant="solid" disabled={!canMove}>
          Move
        </button>
      </div>
    </form>
  );
}

export function MoveHost() {
  return (
    <Dialog controller={move}>
      <DialogBackdrop />
      <DialogContent<MoveAsk> className="move-dialog">
        {(state) => (state.payload ? <MoveForm key={state.payload.source + ":" + state.payload.currentParent} ask={state.payload} /> : null)}
      </DialogContent>
    </Dialog>
  );
}
