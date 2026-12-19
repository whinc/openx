// The compact open-sessions entry every generated entry page carries: a fixed
// corner button that opens a right-hand sheet listing the daemon's entries.
// Server-rendered as native <details>; the small script adds outside-click,
// Escape and close-button dismissal, keeps the tree drawer exclusive, and
// drives the release / restore / close-released session actions.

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
  /** True after the idle window released the session; it can still be restored. */
  released: boolean;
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
  const releasedCount = items.filter((item) => item.released).length;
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
      <aside
        className="sessions-panel"
        aria-label={t("sessions.title")}
        data-label-released={t("sessions.released")}
        data-label-release={t("sessions.release")}
        data-label-restore={t("sessions.restore")}
        data-label-close-released={t("sessions.closeReleased", { count: "{{count}}" })}
        data-confirm-close-released={t("sessions.closeReleasedConfirm")}
        data-action-failed={t("sessions.actionFailed")}
      >
        <header className="sessions-head">
          <div>
            <div className="sessions-kicker">openx</div>
            <div className="sessions-title">{t("sessions.title")}</div>
          </div>
          <button type="button" className="sessions-close" aria-label={t("sessions.close")} data-sessions-close="">
            <CloseIcon />
          </button>
        </header>
        <div className="sessions-toolbar">
          <button
            type="button"
            className="sessions-close-released"
            data-session-close-released=""
            disabled={releasedCount === 0}
          >
            {t("sessions.closeReleased", { count: releasedCount })}
          </button>
        </div>
        <p className="sessions-error" role="status" aria-live="polite" data-sessions-error="" hidden />
        <div className="sessions-body">
          <ul className="sessions-list">
            {items.map((item) => {
              const badge = item.released
                ? t("sessions.released")
                : item.missing
                  ? t("sessions.missing")
                  : item.current
                    ? t("sessions.current")
                    : "";
              const inner = (
                <>
                  {item.kind === "dir" ? <FolderIcon /> : <FileIcon />}
                  <span className="session-main">
                    <span className="session-name">{item.name}</span>
                    <span className="session-path">{item.path}</span>
                  </span>
                  <span className="session-badge" data-session-badge="" hidden={badge === ""}>
                    {badge}
                  </span>
                </>
              );
              return (
                <li
                  key={item.id}
                  className={item.released ? "session-row released" : "session-row"}
                  data-session-row={item.id}
                  data-session-href={item.href}
                >
                  {item.missing && !item.released ? (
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
                  {item.released ? (
                    <button
                      type="button"
                      className="session-action"
                      data-session-restore={item.id}
                      data-session-href={item.href}
                    >
                      {t("sessions.restore")}
                    </button>
                  ) : (
                    <button type="button" className="session-action" data-session-release={item.id}>
                      {t("sessions.release")}
                    </button>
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
  function panelOf(details) {
    return details.querySelector(".sessions-panel");
  }
  function showError(panel, message) {
    var node = panel && panel.querySelector("[data-sessions-error]");
    if (!node) return;
    node.textContent = message || "";
    node.hidden = !message;
  }
  function post(panel, url) {
    return fetch(url, { method: "POST", credentials: "same-origin" })
      .then(function (response) {
        return response.json().catch(function () { return {}; }).then(function (data) {
          if (!response.ok || !data.ok) {
            throw new Error(data.message || data.error || (panel && panel.getAttribute("data-action-failed")) || "");
          }
          return data;
        });
      });
  }
  function releasedRows(details) {
    return details.querySelectorAll("li.session-row.released");
  }
  function updateCloseAll(details) {
    var button = details.querySelector("[data-session-close-released]");
    var panel = panelOf(details);
    if (!button || !panel) return;
    var count = releasedRows(details).length;
    var template = panel.getAttribute("data-label-close-released") || "";
    button.textContent = template.replace("{{count}}", String(count));
    button.disabled = count === 0;
  }
  function markReleased(row, details) {
    var panel = panelOf(details);
    row.classList.add("released");
    var badge = row.querySelector("[data-session-badge]");
    if (!badge) {
      var link = row.querySelector(".session-link");
      if (link) {
        badge = document.createElement("span");
        badge.className = "session-badge";
        badge.setAttribute("data-session-badge", "");
        link.appendChild(badge);
      }
    }
    if (badge) {
      badge.textContent = panel.getAttribute("data-label-released") || "";
      badge.hidden = false;
    }
    var link = row.querySelector(".session-link");
    if (link && link.tagName !== "A") {
      var anchor = document.createElement("a");
      anchor.className = "session-link";
      anchor.href = row.getAttribute("data-session-href") || "";
      anchor.innerHTML = link.innerHTML;
      link.replaceWith(anchor);
    }
    var button = row.querySelector(".session-action");
    if (button) {
      button.removeAttribute("data-session-release");
      button.setAttribute("data-session-restore", row.getAttribute("data-session-row") || "");
      button.setAttribute("data-session-href", row.getAttribute("data-session-href") || "");
      button.textContent = panel.getAttribute("data-label-restore") || "";
      button.disabled = false;
    }
    updateCloseAll(details);
  }
  function release(button, details) {
    var panel = panelOf(details);
    var id = button.getAttribute("data-session-release");
    if (!id) return;
    button.disabled = true;
    showError(panel, "");
    post(panel, "/__sessions/" + encodeURIComponent(id) + "/release")
      .then(function () {
        var row = button.closest("li.session-row");
        if (row) markReleased(row, details);
      })
      .catch(function (error) {
        button.disabled = false;
        showError(panel, (error && error.message) || "");
      });
  }
  function restore(button, details) {
    var panel = panelOf(details);
    var id = button.getAttribute("data-session-restore");
    if (!id) return;
    button.disabled = true;
    showError(panel, "");
    post(panel, "/__sessions/" + encodeURIComponent(id) + "/restore")
      .then(function () {
        var href = button.getAttribute("data-session-href") || "/" + id + "/";
        location.href = href;
      })
      .catch(function (error) {
        button.disabled = false;
        showError(panel, (error && error.message) || "");
      });
  }
  function closeReleased(button, details) {
    var panel = panelOf(details);
    var count = releasedRows(details).length;
    if (count === 0) return;
    var template = (panel && panel.getAttribute("data-confirm-close-released")) || "";
    var message = template.replace("{{count}}", String(count));
    if (message && !window.confirm(message)) return;
    button.disabled = true;
    showError(panel, "");
    post(panel, "/__sessions/close-released")
      .then(function () {
        var rows = releasedRows(details);
        for (var i = 0; i < rows.length; i++) rows[i].remove();
        updateCloseAll(details);
      })
      .catch(function (error) {
        updateCloseAll(details);
        showError(panel, (error && error.message) || "");
      });
  }
  document.addEventListener("click", function (event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    var details = target.closest("details.sessions-drawer");
    if (details) {
      if (target.closest("[data-sessions-close]")) {
        close(details, false);
        return;
      }
      var releaseButton = target.closest("[data-session-release]");
      if (releaseButton) {
        event.preventDefault();
        release(releaseButton, details);
        return;
      }
      var restoreButton = target.closest("[data-session-restore]");
      if (restoreButton) {
        event.preventDefault();
        restore(restoreButton, details);
        return;
      }
      var closeAll = target.closest("[data-session-close-released]");
      if (closeAll) {
        event.preventDefault();
        closeReleased(closeAll, details);
        return;
      }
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
