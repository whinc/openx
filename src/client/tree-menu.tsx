import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Menu, MenuContent, MenuItem, MenuSeparator } from "@ui-sdk/react/menu";

export interface TreeMenuAction {
  id: string;
  label: string;
  destructive?: boolean;
  restoreFocus?: boolean;
  run: () => void;
}

export interface TreeMenuSection {
  actions: TreeMenuAction[];
}

export interface OpenTreeMenuOptions {
  sections: TreeMenuSection[];
  anchor: { x: number; y: number };
  label: string;
  onClose?: (action?: TreeMenuAction) => void;
}

export interface OpenTreeMenuHandle {
  close(): void;
}

function TreeMenuOverlay({
  sections,
  anchor,
  label,
  onClosed,
}: {
  sections: TreeMenuSection[];
  anchor: { x: number; y: number };
  label: string;
  onClosed: (action?: TreeMenuAction) => void;
}) {
  const [open, setOpen] = useState(true);
  const chosen = useRef<TreeMenuAction | null>(null);
  const actions = new Map<string, TreeMenuAction>();
  for (const section of sections) for (const action of section.actions) actions.set(action.id, action);
  return (
    <Menu
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) onClosed(chosen.current ?? undefined);
      }}
      onAction={(value) => {
        const action = actions.get(value);
        chosen.current = action ?? null;
        action?.run();
      }}
    >
      <MenuContent
        className="tree-menu-content"
        anchor={anchor}
        collisionPadding={8}
        finalFocus="none"
        aria-label={label}
      >
        {sections.map((section, index) => (
          <TreeMenuSectionItems key={index} first={index === 0} section={section} />
        ))}
      </MenuContent>
    </Menu>
  );
}

function TreeMenuSectionItems({ first, section }: { first: boolean; section: TreeMenuSection }) {
  return (
    <>
      {first ? null : <MenuSeparator />}
      {section.actions.map((action) => (
        <MenuItem key={action.id} value={action.id} destructive={action.destructive}>
          {action.label}
        </MenuItem>
      ))}
    </>
  );
}

export function openTreeMenu(options: OpenTreeMenuOptions): OpenTreeMenuHandle {
  let closed = false;
  const container = document.createElement("div");
  container.className = "tree-menu-layer";
  container.dataset.fileTreeContextMenuRoot = "true";
  document.body.appendChild(container);
  const root = createRoot(container);
  const cleanup = (action?: TreeMenuAction): void => {
    if (closed) return;
    closed = true;
    options.onClose?.(action);
    root.unmount();
    container.remove();
  };
  root.render(
    <TreeMenuOverlay
      sections={options.sections}
      anchor={options.anchor}
      label={options.label}
      onClosed={cleanup}
    />,
  );
  return { close: () => cleanup() };
}
