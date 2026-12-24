import { describe, expect, test } from "bun:test";
import { setLanguage } from "../src/i18n.ts";
import { streamScript } from "../src/stream-script.ts";

type Listener = (event: any) => void;

class FakeClassList {
  private names = new Set<string>();
  add(...names: string[]) {
    for (const name of names) this.names.add(name);
  }
  remove(...names: string[]) {
    for (const name of names) this.names.delete(name);
  }
  contains(name: string) {
    return this.names.has(name);
  }
}

class FakeNode {
  id = "";
  className = "";
  textContent = "";
  type = "";
  style: Record<string, string> = {};
  classList = new FakeClassList();
  children: FakeNode[] = [];
  private attrs = new Map<string, string>();
  private listeners = new Map<string, Listener[]>();
  emit(type: string, event: any = {}) {
    for (const fn of this.listeners.get(type) ?? []) fn({ target: this, preventDefault() {}, ...event });
  }
  get firstChild() {
    return this.children[0] ?? null;
  }
  setAttribute(name: string, value: string) {
    this.attrs.set(name, value);
  }
  appendChild(child: FakeNode) {
    this.children.push(child);
    return child;
  }
  insertBefore(child: FakeNode, before: FakeNode | null) {
    const index = before === null ? -1 : this.children.indexOf(before);
    if (index >= 0) this.children.splice(index, 0, child);
    else this.children.unshift(child);
    return child;
  }
  addEventListener(type: string, fn: Listener) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
}

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  closed = false;
  private listeners = new Map<string, Listener[]>();
  constructor(public url: string) {
    FakeEventSource.instances.push(this);
  }
  addEventListener(type: string, fn: Listener) {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }
  emit(type: string, event: any = {}) {
    for (const fn of this.listeners.get(type) ?? []) fn(event);
  }
  close() {
    this.closed = true;
  }
}

interface BootOptions {
  tree?: Record<string, unknown> | null;
  stored?: Map<string, string>;
  path?: string;
  index?: boolean;
}

function bootPageScript(options: BootOptions = {}) {
  const body = new FakeNode();
  const documentStub = {
    readyState: "complete",
    visibilityState: "visible",
    body,
    createElement: (_tag: string) => new FakeNode(),
    createTextNode: (text: string) => {
      const node = new FakeNode();
      node.textContent = text;
      return node;
    },
    querySelector: (_selector: string) => null,
    addEventListener: (_type: string, _fn: Listener) => {},
  };
  const locationStub = {
    href: "http://127.0.0.1:8087/f/abc12345/a.md?token=t",
    pathname: "/f/abc12345/a.md",
    search: "",
    reload: () => {},
  };
  const storage = new Map<string, string>();
  const sessionStorageStub = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storage.set(key, value);
    },
    removeItem: (key: string) => {
      storage.delete(key);
    },
  };
  const stored = options.stored ?? new Map<string, string>();
  const localStorageStub = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => {
      stored.set(key, value);
    },
    removeItem: (key: string) => {
      stored.delete(key);
    },
  };
  const windowListeners = new Map<string, Listener[]>();
  const events: string[] = [];
  const windowStub: Record<string, any> = {
    scrollY: 0,
    scrollTo: (_x: number, _y: number) => {},
    addEventListener: (type: string, fn: Listener) => {
      const list = windowListeners.get(type) ?? [];
      list.push(fn);
      windowListeners.set(type, list);
    },
    dispatchEvent: (event: { type: string }) => {
      events.push(event.type);
      for (const fn of windowListeners.get(event.type) ?? []) fn(event);
      return true;
    },
    __openxTree: options.tree ?? null,
  };
  let now = 0;
  let nextTimer = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const setTimeoutStub = (fn: () => void, ms = 0) => {
    const id = nextTimer++;
    timers.set(id, { at: now + ms, fn });
    return id;
  };
  const clearTimeoutStub = (id: unknown) => {
    timers.delete(id as number);
  };
  const advance = (ms: number) => {
    now += ms;
    while (true) {
      const due = [...timers.entries()]
        .filter(([, timer]) => timer.at <= now)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) return;
      timers.delete(due[0]);
      due[1].fn();
    }
  };
  const fetchCalls: { url: string; options: unknown }[] = [];
  const fetchStub = (url: string, options: unknown) => {
    fetchCalls.push({ url, options });
    return new Promise<Response>(() => {});
  };

  FakeEventSource.instances = [];
  setLanguage("en");
  const script = streamScript({
    id: "abc12345",
    path: options.path ?? "a.md",
    index: options.index ?? false,
  });
  new Function(
    "window",
    "document",
    "location",
    "sessionStorage",
    "localStorage",
    "EventSource",
    "fetch",
    "setTimeout",
    "clearTimeout",
    script,
  )(
    windowStub,
    documentStub,
    locationStub,
    sessionStorageStub,
    localStorageStub,
    FakeEventSource,
    fetchStub,
    setTimeoutStub,
    clearTimeoutStub,
  );

  const bar = body.firstChild!;
  const message = bar.children[0]!;
  return { bar, message, fetchCalls, advance, FakeEventSource, window: windowStub, events, stored };
}

describe("the change-stream probe", () => {
  test("a hung probe shows the unreachable state after 3 s and does not retry", () => {
    const page = bootPageScript();
    expect(page.FakeEventSource.instances).toHaveLength(1);
    expect(page.FakeEventSource.instances[0]!.url).toBe("/__events/abc12345?watch=a.md&scope=file");

    page.FakeEventSource.instances[0]!.emit("error");
    expect(page.fetchCalls).toEqual([
      {
        url: "http://127.0.0.1:8087/f/abc12345/a.md?token=t",
        options: { cache: "no-store", credentials: "same-origin", redirect: "follow" },
      },
    ]);
    expect(page.message.textContent).toBe("");
    expect(page.bar.classList.contains("show")).toBe(false);

    page.advance(2999);
    expect(page.message.textContent).toBe("");
    expect(page.bar.classList.contains("show")).toBe(false);

    page.advance(1);
    expect(page.message.textContent).toBe("server stopped · re-run the openx command");
    expect(page.bar.classList.contains("show")).toBe(true);
    expect(page.bar.children[1]!.style.display).toBe("none");
    expect(page.FakeEventSource.instances).toHaveLength(1);
    expect(page.fetchCalls).toHaveLength(1);
  });

  test("a file page raises the banner only for its own document, not siblings or ancestors", () => {
    const page = bootPageScript({ path: "docs/a.md", index: false });
    const change = (path: string) =>
      page.FakeEventSource.instances[0]!.emit("change", {
        data: JSON.stringify({ path }),
        lastEventId: "1",
      });
    change("docs/b.md");
    expect(page.bar.classList.contains("show")).toBe(false);
    change("docs");
    expect(page.bar.classList.contains("show")).toBe(false);
    change("docs/a.md/child.md");
    expect(page.bar.classList.contains("show")).toBe(false);
    change("docs/a.md");
    expect(page.bar.classList.contains("show")).toBe(true);
    expect(page.message.textContent).toContain("a.md");
  });

  test("a directory index raises the banner only for its direct children", () => {
    const page = bootPageScript({ path: "docs", index: true });
    expect(page.FakeEventSource.instances[0]!.url).toBe(
      "/__events/abc12345?watch=docs&scope=index",
    );
    const change = (path: string) =>
      page.FakeEventSource.instances[0]!.emit("change", {
        data: JSON.stringify({ path }),
        lastEventId: "1",
      });
    change("docs/deep/nested.md");
    expect(page.bar.classList.contains("show")).toBe(false);
    change("other.md");
    expect(page.bar.classList.contains("show")).toBe(false);
    change("docs/child.md");
    expect(page.bar.classList.contains("show")).toBe(true);
  });

  test("an ignored target raises the notice, its Settings link opens the dialog, and Dismiss hides it", () => {
    const page = bootPageScript({
      tree: { ignoredTarget: true, ignoredIsDir: false, gitignore: true },
    });
    expect(page.bar.classList.contains("show")).toBe(true);
    const link = page.message.children.find((child) => child.className === "banner-link")!;
    expect(link.textContent).toBe("Settings");
    link.emit("click");
    expect(page.events).toContain("openx-open-settings");
    const dismiss = page.bar.children[2]!;
    dismiss.emit("click");
    expect(page.bar.classList.contains("show")).toBe(false);
    page.window.dispatchEvent(new Event("openx-gitignore-change"));
    expect(page.bar.classList.contains("show")).toBe(false);
  });

  test("the stored gitignore choice hides the notice when off, and directory targets use folder copy", () => {
    const off = bootPageScript({
      tree: { ignoredTarget: true, ignoredIsDir: false, gitignore: true },
      stored: new Map([["openx-tree-gitignore", "false"]]),
    });
    expect(off.bar.classList.contains("show")).toBe(false);
    const dir = bootPageScript({
      tree: { ignoredTarget: true, ignoredIsDir: true, gitignore: true },
    });
    expect(dir.bar.classList.contains("show")).toBe(true);
    const text = dir.message.children.map((child) => child.textContent).join("");
    expect(text).toContain("folder");
  });
});
