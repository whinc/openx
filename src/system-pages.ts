import type { Theme } from "./config.ts";
import { escapeHtml } from "./html.ts";
import { t } from "./i18n.ts";
import { generatedPage } from "./page-shell.ts";
// --- landing page ---------------------------------------------------------

export type LandingKind = "home" | "not-found" | "bad-token" | "revoked";

export interface LandingPageInput {
  kind: LandingKind;
  nonce?: string;
  /** The path that missed, shown back so a reader can see what was asked for. */
  path?: string;
  /** The configured page theme; auto follows the system. */
  theme?: Theme;
}

export const REPO_URL = "https://github.com/whinc/openx";

/**
 * What a browser sees when it lands on the daemon itself rather than on a
 * link: the port's root, an unknown path, a bad token, a closed entry. A local
 * tool has no crawler to answer, so this is always 200-shaped in content; the
 * status the caller pairs it with still tells the truth.
 */
export function landingPage({ kind, nonce, path, theme }: LandingPageInput): string {
  // The page answers a question first: a reason that fits the case, in a
  // banner, before anything about the tool. Only then does it introduce itself
  // and hand out the ways in.
  const alert: Record<Exclude<LandingKind, "home">, { title: string; detail: string }> = {
    "not-found": {
      title: t("landing.notFound.title"),
      detail: t("landing.notFound.detail"),
    },
    "bad-token": {
      title: t("landing.badToken.title"),
      detail: t("landing.badToken.detail"),
    },
    revoked: {
      title: t("landing.revoked.title"),
      detail: t("landing.revoked.detail"),
    },
  };
  const notice =
    kind === "home"
      ? ""
      : [
          '<section class="notice" role="status">',
          `<p class="notice-title">${escapeHtml(alert[kind].title)}</p>`,
          `<p class="notice-detail">${escapeHtml(alert[kind].detail)}</p>`,
          kind === "not-found" && path
            ? `<p class="notice-detail">${escapeHtml(t("landing.requested"))}<code>${escapeHtml(path)}</code></p>`
            : "",
          "</section>",
        ].join("");
  const body = [
    notice,
    "<h1>openx</h1>",
    `<p>${escapeHtml(t("landing.description"))}</p>`,
    kind === "home"
      ? `<p class="empty">${escapeHtml(t("landing.daemonRunning"))}</p>`
      : "",
    `<h2>${escapeHtml(t("landing.install"))}</h2>`,
    "<pre><code>bun install -g github:whinc/openx</code></pre>",
    `<h2>${escapeHtml(t("landing.use"))}</h2>`,
    "<pre><code>openx README.md\nopenx ./docs</code></pre>",
    `<p>${escapeHtml(t("landing.sourceLead"))}<a href="${REPO_URL}">${REPO_URL.replace("https://", "")}</a>${escapeHtml(t("landing.sourceTail"))}</p>`,
  ].join("");
  return generatedPage({ title: "openx", body, nonce, theme });
}

export interface ReleasedPageInput {
  id: string;
  name: string;
  /** The entry's registered path as shown to the reader. */
  path: string;
  nonce?: string;
  theme?: Theme;
  /** Server-rendered open-sessions menu. */
  sessions?: string;
  /** True when the automatic restore attempt failed. */
  failed?: boolean;
}

/** The page a released entry answers a failed navigation with: a notice and one retry button. */
export function releasedPage({ id, name, path, nonce, theme, sessions, failed }: ReleasedPageInput): string {
  const body = [
    '<section class="released-card">',
    '<p class="released-kicker">openx</p>',
    `<h1>${escapeHtml(t("released.title"))}</h1>`,
    `<p class="released-detail">${escapeHtml(t("released.detail"))}</p>`,
    `<p class="released-path"><code>${escapeHtml(path)}</code></p>`,
    '<div class="released-actions">',
    `<button type="button" class="released-restore" data-released-restore="${escapeHtml(id)}" data-restoring="${escapeHtml(t("released.restoring"))}" data-failed="${escapeHtml(t("released.failed"))}"><span data-restore-label>${escapeHtml(t("released.restore"))}</span></button>`,
    "</div>",
    `<p class="released-error" role="alert" data-released-error${failed ? "" : " hidden"}>${failed ? escapeHtml(t("released.missing")) : ""}</p>`,
    "</section>",
  ].join("");
  return generatedPage({
    title: name ? `${name} · ${t("released.title")}` : t("released.title"),
    body,
    nonce,
    script: RELEASED_RESTORE_SCRIPT,
    theme,
    sessions,
  });
}

const RELEASED_RESTORE_SCRIPT = `(function () {
  document.addEventListener("click", function (event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    var button = target.closest("[data-released-restore]");
    if (!button || button.disabled) return;
    event.preventDefault();
    var label = button.querySelector("[data-restore-label]") || button;
    var original = label.textContent;
    var id = button.getAttribute("data-released-restore");
    var error = document.querySelector("[data-released-error]");
    if (error) {
      error.hidden = true;
      error.textContent = "";
    }
    label.textContent = button.getAttribute("data-restoring") || original;
    button.disabled = true;
    fetch("/__sessions/" + encodeURIComponent(id || "") + "/restore", {
      method: "POST",
      credentials: "same-origin",
    })
      .then(function (response) {
        return response.json().catch(function () { return {}; }).then(function (data) {
          if (!response.ok || !data.ok) {
            throw new Error(data.message || button.getAttribute("data-failed") || "");
          }
          return data;
        });
      })
      .then(function () {
        location.reload();
      })
      .catch(function (failure) {
        button.disabled = false;
        label.textContent = original;
        if (error) {
          error.textContent = (failure && failure.message) || button.getAttribute("data-failed") || "";
          error.hidden = false;
        }
      });
  });
})();`;
