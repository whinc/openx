// The compact open-sessions entry every generated entry page carries: a fixed
// corner button that opens a right-hand sheet listing the daemon's entries.
// Server-rendered as native <details>; the small script only adds outside-click,
// Escape and close-button dismissal and keeps the tree drawer exclusive.

import { renderToStaticMarkup } from "react-dom/server";
import { t } from "../i18n.ts";

export interface SessionItem {
  id: string;
  kind: "file" | "dir";
  name: string;
  /** Display path; the caller abbreviates the home directory. */
  path: string;
  href: string;
  current: boolean;
  missing: boolean;
}

function FolderIcon() {
  return (
    <svg className="session-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" aria-hidden="true">
      <path d="M1.8 4.2h4l1.3 1.4h7.1v6.6c0 .5-.4.9-.9.9H2.7c-.5 0-.9-.4-.9-.9V4.2Z" />
    </svg>
  );
}

function FileIcon() {
  return (
    <svg className="session-ico" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" aria-hidden="true">
      <path d="M3.5 1.8h5.2l3.8 3.8v8.6H3.5z" />
      <path d="M8.7 1.8v3.8h3.8" />
    </svg>
  );
}

function LayersIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 2.2 13.6 5 8 7.8 2.4 5 8 2.2Z" />
      <path d="M2.4 8 8 10.8 13.6 8" />
      <path d="M2.4 10.9 8 13.7l5.6-2.8" />
    </svg>
  );
}

function CloseIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
      <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" />
    </svg>
  );
}

export function SessionMenu({ items }: { items: SessionItem[] }) {
  return (
    <details className="sessions-drawer">
      <summary
        className="sessions-trigger"
        aria-label={t("sessions.trigger", { count: items.length })}
        title={t("sessions.title")}
      >
        <LayersIcon />
      </summary>
      <div className="sessions-backdrop" data-sessions-close="" />
      <aside className="sessions-panel" aria-label={t("sessions.title")}>
        <header className="sessions-head">
          <div>
            <div className="sessions-kicker">openx</div>
            <div className="sessions-title">{t("sessions.title")}</div>
          </div>
          <button type="button" className="sessions-close" aria-label={t("sessions.close")} data-sessions-close="">
            <CloseIcon />
          </button>
        </header>
        <div className="sessions-body">
          <ul className="sessions-list">
            {items.map((item) => {
              const inner = (
                <>
                  {item.kind === "dir" ? <FolderIcon /> : <FileIcon />}
                  <span className="session-main">
                    <span className="session-name">{item.name}</span>
                    <span className="session-path">{item.path}</span>
                  </span>
                  {item.missing ? (
                    <span className="session-badge">{t("sessions.missing")}</span>
                  ) : item.current ? (
                    <span className="session-badge">{t("sessions.current")}</span>
                  ) : null}
                </>
              );
              return (
                <li key={item.id}>
                  {item.missing ? (
                    <span className="session-link missing" aria-disabled="true">
                      {inner}
                    </span>
                  ) : (
                    <a
                      className="session-link"
                      href={item.href}
                      aria-current={item.current ? "page" : undefined}
                    >
                      {inner}
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
          <p className="sessions-foot">{t("sessions.foot")}</p>
        </div>
      </aside>
    </details>
  );
}

export function sessionMenuHtml(items: SessionItem[]): string {
  return renderToStaticMarkup(<SessionMenu items={items} />);
}

export const SESSION_MENU_SCRIPT = `(function () {
  function close(details, restoreFocus) {
    if (!details) return;
    details.open = false;
    if (restoreFocus) {
      var summary = details.querySelector("summary");
      if (summary) summary.focus();
    }
  }
  document.addEventListener("click", function (event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    var details = target.closest("details.sessions-drawer");
    if (details) {
      if (target.closest("[data-sessions-close]")) close(details, false);
      return;
    }
    var open = document.querySelector("details.sessions-drawer[open]");
    if (open) close(open, false);
  }, true);
  document.addEventListener("keydown", function (event) {
    if (event.key !== "Escape" || event.isComposing || event.keyCode === 229) return;
    var open = document.querySelector("details.sessions-drawer[open]");
    if (!open) return;
    event.preventDefault();
    event.stopPropagation();
    close(open, true);
  }, true);
  function bind() {
    var drawers = document.querySelectorAll("details.sessions-drawer");
    for (var i = 0; i < drawers.length; i++) {
      var details = drawers[i];
      if (details.__openxSessionsBound) continue;
      details.__openxSessionsBound = true;
      details.addEventListener("toggle", function () {
        if (this.open) window.dispatchEvent(new Event("openx-session-open"));
      });
      if (details.open) window.dispatchEvent(new Event("openx-session-open"));
    }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bind);
  else bind();
})();`;
