import { t } from "./i18n.ts";
import { TREE_GITIGNORE_EVENT, TREE_GITIGNORE_KEY, TREE_SETTINGS_EVENT } from "./tree-prefs.ts";
export interface StreamScriptInput {
  /** The entry the page belongs to. */
  id: string;
  /** The page's own path relative to the served root, percent-encoded. */
  path: string;
  /** A directory index hears everything under `path`; a document only its subtree and ancestors. */
  index: boolean;
  /** Writable pages may suppress the watcher echo of their own mutations. */
  writable?: boolean;
}

/**
 * The change-stream client both generated pages share: a fixed banner, no
 * automatic reload, a visibility gate that releases the stream while the tab is
 * hidden, a probe that separates expired / gone / unreachable, and a 5 s poll
 * fallback when the daemon already holds its four streams.
 */
const OWN_CHANGE_CHECK = `    var own = window.__openxOwnChanges;
    var ownDeadline = null;
    if (own && Object.prototype.hasOwnProperty.call(own, payload.path)) {
      ownDeadline = own[payload.path];
      delete own[payload.path];
    }
    try {
      var ownRaw = sessionStorage.getItem("openx-own-changes");
      if (ownRaw) {
        var ownStored = JSON.parse(ownRaw);
        if (ownStored && Object.prototype.hasOwnProperty.call(ownStored, payload.path)) {
          if (ownDeadline === null) ownDeadline = ownStored[payload.path];
          delete ownStored[payload.path];
          sessionStorage.setItem("openx-own-changes", JSON.stringify(ownStored));
        }
      }
    } catch (error) {}
    var suppressed = typeof ownDeadline === "number" && ownDeadline > Date.now();
    if (!suppressed && own) {
      var cut = payload.path.lastIndexOf("/");
      while (cut > 0) {
        var until = own[payload.path.slice(0, cut + 1)];
        if (typeof until === "number" && until > Date.now()) {
          suppressed = true;
          break;
        }
        cut = payload.path.lastIndexOf("/", cut - 1);
      }
    }
    if (suppressed) return;
    var editor = window.__openxEditor;
    if (editor && editor.path === payload.path) {
      if (typeof editor.onExternalChange === "function") editor.onExternalChange(payload.path);
      return;
    }`;

function fillScript(source: string, values: Record<string, string>): string {
  let out = source;
  for (const [marker, value] of Object.entries(values)) out = out.replaceAll(marker, () => value);
  return out;
}

export function streamScript({ id, path, index, writable = false }: StreamScriptInput): string {
  return fillScript(CLIENT_CODE, {
    __ID__: JSON.stringify(id),
    __DOC__: JSON.stringify(path),
    __INDEX__: index ? "true" : "false",
    __OWN_CHECK__: writable ? OWN_CHANGE_CHECK : "",
    __T_RELOAD__: JSON.stringify(t("stream.reload")),
    __T_DISMISS__: JSON.stringify(t("stream.dismiss")),
    __T_CHANGED_FILE__: JSON.stringify(t("stream.changedFile")),
    __T_FILE_CHANGED__: JSON.stringify(t("stream.fileChanged")),
    __T_FILE_CHANGED_SHORT__: JSON.stringify(t("stream.fileChangedShort")),
    __T_ENTRY_CLOSED__: JSON.stringify(t("stream.entryClosed")),
    __T_URL_EXPIRED__: JSON.stringify(t("stream.urlExpired")),
    __T_NO_LONGER_SERVED__: JSON.stringify(t("stream.noLongerServed")),
    __T_SERVER_STOPPED__: JSON.stringify(t("stream.serverStopped")),
    __T_IGNORED_FILE__: JSON.stringify(t("tree.ignoredNoticeFile")),
    __T_IGNORED_DIR__: JSON.stringify(t("tree.ignoredNoticeDir")),
    __T_SETTINGS__: JSON.stringify(t("settings.entry")),
    __PREF_KEY__: JSON.stringify(TREE_GITIGNORE_KEY),
    __PREF_EVENT__: JSON.stringify(TREE_GITIGNORE_EVENT),
    __SETTINGS_EVENT__: JSON.stringify(TREE_SETTINGS_EVENT),
  });
}

const CLIENT_CODE = String.raw`(function () {
  var ID = __ID__, DOC = __DOC__, INDEX = __INDEX__;
  var counter = 0, seen = false, stream = null, pollTimer = null;
  var finished = false, declined = false;
  var bar = null, message = null, reload = null;
  var changeShown = false, changeText = "", changeReload = false, ignoredDismissed = false;
  var treeData = window.__openxTree || null;
  var ignoredTarget = !!(treeData && treeData.ignoredTarget);
  var ignoredIsDir = !!(treeData && treeData.ignoredIsDir);

  function make(tag, text) {
    var node = document.createElement(tag);
    if (text) node.textContent = text;
    return node;
  }

  function readPref() {
    try {
      var raw = localStorage.getItem(__PREF_KEY__);
      if (raw === "true") return true;
      if (raw === "false") return false;
    } catch (error) {}
    return !!(treeData && treeData.gitignore);
  }

  function render() {
    if (changeShown) {
      message.textContent = changeText;
      reload.style.display = changeReload ? "" : "none";
      bar.classList.add("show");
      return;
    }
    if (ignoredTarget && !ignoredDismissed && readPref()) {
      var template = ignoredIsDir ? __T_IGNORED_DIR__ : __T_IGNORED_FILE__;
      var parts = template.split("{{settings}}");
      message.textContent = "";
      if (parts[0]) message.appendChild(document.createTextNode(parts[0]));
      var link = make("button", __T_SETTINGS__);
      link.type = "button";
      link.className = "banner-link";
      link.addEventListener("click", function () {
        window.dispatchEvent(new Event(__SETTINGS_EVENT__));
      });
      message.appendChild(link);
      if (parts[1]) message.appendChild(document.createTextNode(parts[1]));
      reload.style.display = "none";
      bar.classList.add("show");
      return;
    }
    bar.classList.remove("show");
  }

  // A dismissed banner stays down until the next event; a change never reloads
  // the page by itself, and it wins the top slot while it is up.
  function show(text, canReload) {
    changeText = text;
    changeReload = canReload;
    changeShown = true;
    render();
  }

  function build() {
    bar = make("div", "");
    bar.id = "openx-banner";
    bar.setAttribute("role", "status");
    bar.setAttribute("aria-live", "polite");
    message = make("span", "");
    reload = make("button", __T_RELOAD__);
    reload.type = "button";
    reload.addEventListener("click", function () {
      try {
        sessionStorage.setItem("openx-scroll:" + location.pathname, String(window.scrollY));
        // A directory page scrolls its pane, not the document.
        var pane = document.querySelector("section.pane");
        if (pane) sessionStorage.setItem("openx-pane:" + location.pathname + location.search, String(pane.scrollTop));
      } catch (error) {}
      location.reload();
    });
    var dismiss = make("button", __T_DISMISS__);
    dismiss.type = "button";
    dismiss.setAttribute("aria-label", __T_DISMISS__);
    dismiss.addEventListener("click", function () {
      if (changeShown) {
        changeShown = false;
      } else {
        ignoredDismissed = true;
      }
      render();
    });
    bar.appendChild(message);
    bar.appendChild(reload);
    bar.appendChild(dismiss);
    document.body.insertBefore(bar, document.body.firstChild);
    window.addEventListener(__PREF_EVENT__, function () {
      render();
    });
    render();
    // A reload keeps the reader where they were: the position was saved on the
    // way into the reload, and is restored here on the way out.
    try {
      var saved = sessionStorage.getItem("openx-scroll:" + location.pathname);
      if (saved !== null) window.scrollTo(0, Number(saved));
      sessionStorage.removeItem("openx-scroll:" + location.pathname);
      var paneKey = "openx-pane:" + location.pathname + location.search;
      var paneSaved = sessionStorage.getItem(paneKey);
      if (paneSaved !== null) {
        var pane = document.querySelector("section.pane");
        if (pane) pane.scrollTop = Number(paneSaved);
        sessionStorage.removeItem(paneKey);
        // Diagrams and images arrive after this point and make the pane
        // taller, so the position is applied once more when loading is done.
        var wanted = Number(paneSaved);
        window.addEventListener("load", function () {
          var late = document.querySelector("section.pane");
          if (late) late.scrollTop = wanted;
        });
      }
    } catch (error) {}
  }

  // A document hears about its own path; a directory index hears about the
  // entries it lists (its direct children). Anything else is not this page.
  function concerns(path) {
    if (path === DOC) return true;
    if (!INDEX) return false;
    if (DOC === "") return path !== "" && path.indexOf("/") === -1;
    return path.indexOf(DOC + "/") === 0 && path.slice(DOC.length + 1).indexOf("/") === -1;
  }

  // Tells the daemon which paths this page shows, so a reconnect only replays
  // when one of the changes it missed was among them.
  function scopeQuery() {
    return "watch=" + encodeURIComponent(DOC) + "&scope=" + (INDEX ? "index" : "file");
  }

  function counted(event) {
    seen = true;
    var id = Number(event.lastEventId);
    if (!isNaN(id) && id > counter) counter = id;
  }

  function closeStream() {
    if (stream === null) return;
    var closing = stream;
    stream = null;
    try {
      closing.close();
    } catch (error) {}
  }

  function change(event) {
    counted(event);
    var payload = {};
    try {
      payload = JSON.parse(event.data || "{}");
    } catch (error) {}
    if (typeof payload.path !== "string") return;
    var base = payload.path.slice(payload.path.lastIndexOf("/") + 1);
    if (/^\.openx-(?:tmp|move)-[0-9a-f]{12}$/.test(base)) return;
    // This tab's own mutations suppress their watcher echo: the change was
    // already applied locally, so no reload banner is needed.
__OWN_CHECK__
    // The event carries the path: naming it tells the reader whether the file
    // they are reading is the one that moved.
    if (concerns(payload.path)) show(__T_CHANGED_FILE__.replace("{{name}}", function () { return payload.path.split("/").pop(); }), true);
  }

  function replay(event) {
    counted(event);
    show(__T_FILE_CHANGED__, true);
  }

  function closed(event) {
    counted(event);
    finished = true;
    closeStream();
    if (pollTimer !== null) clearTimeout(pollTimer);
    pollTimer = null;
    show(__T_ENTRY_CLOSED__, false);
  }

  // The daemon declined a fifth stream: stop holding one, ignore the error the
  // close would otherwise look like, and fall back to a short request.
  function poll(event) {
    counted(event);
    // Closing an EventSource raises no error, but if one arrives it belongs to
    // a stream the daemon declined, not to a stream that failed.
    declined = true;
    closeStream();
    schedule(0);
  }

  function failed() {
    if (declined) {
      declined = false;
      return;
    }
    closeStream();
    if (finished) return;
    probe();
  }

  // One reading of an answer, shared by the probe and the poll: an expired
  // token is 403, a dropped entry 404, a redirect still means a live daemon,
  // and anything else that is not ok means it stopped. An empty string means
  // the page may carry on.
  function verdict(response) {
    if (response.status === 403) {
      finished = true;
      return __T_URL_EXPIRED__;
    }
    if (response.status === 404) {
      finished = true;
      return __T_NO_LONGER_SERVED__;
    }
    if (response.ok || (response.status >= 300 && response.status < 400)) return "";
    return __T_SERVER_STOPPED__;
  }

  // A dropped stream is ambiguous: the daemon may be gone, the tab may have
  // been asleep, or the token may be stale. One probe with a 3 s timeout tells
  // the three apart, and the answer decides the state the reader sees.
  function probe() {
    var done = false;
    var timer = setTimeout(function () {
      if (done) return;
      done = true;
      show(__T_SERVER_STOPPED__, false);
    }, 3000);
    fetch(location.href, { cache: "no-store", credentials: "same-origin", redirect: "follow" })
      .then(function (response) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        // A released session stops quietly: the page keeps its old content
        // until the reader refreshes or navigates.
        if (response.status === 410) {
          finished = true;
          closeStream();
          return;
        }
        var text = verdict(response);
        if (text === "") connect();
        else show(text, false);
      })
      .catch(function () {
        if (done) return;
        done = true;
        clearTimeout(timer);
        show(__T_SERVER_STOPPED__, false);
      });
  }

  function schedule(delay) {
    if (pollTimer !== null) clearTimeout(pollTimer);
    pollTimer = setTimeout(pollOnce, delay === undefined ? 5000 : delay);
  }

  function pollOnce() {
    pollTimer = null;
    if (finished || document.visibilityState !== "visible") return;
    fetch("/__events/" + ID + "?last=" + counter + "&" + scopeQuery(), {
      cache: "no-store",
      credentials: "same-origin",
    })
      .then(function (response) {
        if (response.status === 410) {
          finished = true;
          closeStream();
          return null;
        }
        var text = verdict(response);
        if (text !== "") {
          show(text, false);
          return null;
        }
        return response.text();
      })
      .then(function (body) {
        if (body === null || body === undefined) return;
        // Not seen: that name is the outer "has this page ever received an
        // event" flag, which the reconnect query depends on.
        var latest = -1;
        var idPattern = /(?:^|\n)id: (\d+)/g;
        var hit;
        while ((hit = idPattern.exec(body)) !== null) latest = Number(hit[1]);
        if (latest > counter) {
          counter = latest;
          seen = true;
        }
        if (/(?:^|\n)event: replay/.test(body)) show(__T_FILE_CHANGED_SHORT__, true);
        if (/(?:^|\n)event: closed/.test(body)) {
          finished = true;
          closeStream();
          show(__T_ENTRY_CLOSED__, false);
          return;
        }
        schedule(5000);
      })
      .catch(function () {
        if (!finished) show(__T_SERVER_STOPPED__, false);
      });
  }

  // A freshly constructed EventSource cannot send Last-Event-ID, so the counter
  // it had seen travels in the query string.
  function connect() {
    if (finished || document.visibilityState !== "visible") return;
    if (pollTimer !== null) clearTimeout(pollTimer);
    pollTimer = null;
    closeStream();
    // The first connection has seen nothing, so it sends no counter: a replay
    // would raise a banner over content that was just rendered. Every later
    // connection carries the last id it saw, because a fresh EventSource
    // cannot send Last-Event-ID.
    var query = (seen ? "?last=" + counter + "&" : "?") + scopeQuery();
    stream = new EventSource("/__events/" + ID + query);
    stream.addEventListener("sync", counted);
    stream.addEventListener("change", change);
    stream.addEventListener("replay", replay);
    stream.addEventListener("closed", closed);
    stream.addEventListener("poll", poll);
    stream.addEventListener("error", failed);
  }

  // Hiding the tab releases the stream, which is what lets an idle daemon exit;
  // showing it again reconnects carrying the last counter it saw.
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "visible") {
      if (!finished) connect();
      return;
    }
    closeStream();
    if (pollTimer !== null) clearTimeout(pollTimer);
    pollTimer = null;
  });

  function boot() {
    build();
    connect();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})();`;
