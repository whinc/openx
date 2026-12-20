import { describe, expect, test } from "bun:test";
import {
  addressWarning,
  bindWarning,
  chooseLanAddress,
  isLoopbackAddress,
  isPrivateOrLinkLocal,
  isWildcardAddress,
  lanDiscovery,
  parseDefaultRouteInterface,
  parseRouteSource,
  type ServerRecord,
} from "../src/shared.ts";
import { registrationNotes, shelllessUrl, startConflict } from "../src/cli.ts";

const record = (bind: string, port = 8087, origin = `http://${bind}:${port}`): ServerRecord => ({
  app: "openx",
  version: "0.1.0",
  protocol: 1,
  pid: 4242,
  startedAt: "",
  bind,
  origin,
  port,
  token: "t",
  nonce: "n",
});

describe("address classes", () => {
  test("127.0.0.0/8 is loopback and 128.0.0.1 is not", () => {
    expect(isLoopbackAddress("127.0.0.1")).toBe(true);
    expect(isLoopbackAddress("127.255.255.254")).toBe(true);
    expect(isLoopbackAddress("128.0.0.1")).toBe(false);
    expect(isLoopbackAddress("10.0.0.1")).toBe(false);
  });

  test("only 0.0.0.0 is wildcard", () => {
    expect(isWildcardAddress("0.0.0.0")).toBe(true);
    expect(isWildcardAddress("127.0.0.1")).toBe(false);
    expect(isWildcardAddress("10.0.0.1")).toBe(false);
  });

  test("RFC 1918 and link-local are private, their neighbours are not", () => {
    expect(isPrivateOrLinkLocal("10.1.2.3")).toBe(true);
    expect(isPrivateOrLinkLocal("172.16.0.1")).toBe(true);
    expect(isPrivateOrLinkLocal("172.31.255.255")).toBe(true);
    expect(isPrivateOrLinkLocal("192.168.1.1")).toBe(true);
    expect(isPrivateOrLinkLocal("169.254.3.4")).toBe(true);
    expect(isPrivateOrLinkLocal("172.32.0.1")).toBe(false);
    expect(isPrivateOrLinkLocal("192.169.1.1")).toBe(false);
  });
});

describe("addressWarning", () => {
  test("loopback, wildcard and private binds are silent", () => {
    for (const host of ["127.0.0.1", "0.0.0.0", "10.0.0.5", "192.168.1.5", "169.254.1.2"]) {
      expect(addressWarning(host)).toBeNull();
    }
  });

  test("a routable bind is named once", () => {
    const warning = addressWarning("203.0.113.9");
    expect(warning).not.toBeNull();
    expect(warning).toContain("203.0.113.9");
    expect(warning).toContain("cleartext");
  });
});

describe("bindWarning", () => {
  test("a wildcard bind is judged by the address it advertises", () => {
    expect(bindWarning("0.0.0.0", "10.0.0.5")).toBeNull();
    const warning = bindWarning("0.0.0.0", "203.0.113.9");
    expect(warning).not.toBeNull();
    expect(warning).toContain("203.0.113.9");
  });

  test("a specific bind is judged by itself", () => {
    expect(bindWarning("127.0.0.1", "127.0.0.1")).toBeNull();
    expect(bindWarning("203.0.113.9", "203.0.113.9")).not.toBeNull();
  });
});

describe("route parsing", () => {
  test("the default route names its interface", () => {
    const text = [
      "   route to: default",
      "destination: default",
      "    gateway: 192.168.1.1",
      "  interface: en0",
      "      flags: <UP,GATEWAY,DONE,STATIC,PRCLONING,GLOBAL>",
    ].join("\n");
    expect(parseDefaultRouteInterface(text)).toBe("en0");
    expect(parseDefaultRouteInterface("no route here")).toBeNull();
  });

  test("ip route get names its source address", () => {
    expect(parseRouteSource("1.1.1.1 via 192.168.1.1 dev eth0 src 192.168.1.20 uid 501")).toBe("192.168.1.20");
    expect(parseRouteSource("1.1.1.1 dev wlan0 src 10.0.0.7")).toBe("10.0.0.7");
    expect(parseRouteSource("RTNETLINK answers: Network is unreachable")).toBeNull();
  });

  test("the first usable candidate is the URL, the rest are extras", () => {
    expect(chooseLanAddress(["10.0.0.5", "192.168.1.5"])).toEqual({
      primary: "10.0.0.5",
      extras: ["192.168.1.5"],
    });
    expect(chooseLanAddress(["127.0.0.1"])).toEqual({ primary: null, extras: [] });
    expect(chooseLanAddress([])).toEqual({ primary: null, extras: [] });
  });
});

describe("lanDiscovery", () => {
  test("darwin follows the default route interface", () => {
    const run = (argv: string[]): string | null => {
      if (argv[0] === "route") return "  interface: en0\n";
      if (argv[0] === "ipconfig") return "192.168.1.20\n";
      return null;
    };
    expect(lanDiscovery(run, "darwin", () => ["10.0.0.9"])).toEqual({
      primary: "192.168.1.20",
      extras: [],
    });
  });

  test("darwin without a default route falls back to the interface list", () => {
    const run = (): string | null => null;
    expect(lanDiscovery(run, "darwin", () => ["10.0.0.9", "10.0.0.10", "127.0.0.1"])).toEqual({
      primary: "10.0.0.9",
      extras: ["10.0.0.10"],
    });
  });

  test("linux reads the source address of a probe route", () => {
    const run = (argv: string[]): string | null =>
      argv[0] === "ip" ? "1.1.1.1 via 10.0.0.1 dev eth0 src 10.0.0.7 uid 0\n" : null;
    expect(lanDiscovery(run, "linux", () => ["192.168.1.5"])).toEqual({
      primary: "10.0.0.7",
      extras: [],
    });
  });

  test("no discovery at all leaves the caller to fall back", () => {
    const run = (): string | null => null;
    expect(lanDiscovery(run, "linux", () => [])).toEqual({ primary: null, extras: [] });
  });
});

describe("startConflict", () => {
  test("no explicit flag never conflicts", () => {
    expect(startConflict(record("127.0.0.1"), {})).toBeNull();
  });

  test("the same port and bind are accepted", () => {
    expect(startConflict(record("127.0.0.1"), { port: 8087, host: "127.0.0.1" })).toBeNull();
  });

  test("a different port names the daemon's bind and port and points at stop", () => {
    const message = startConflict(record("127.0.0.1"), { port: 9000 });
    expect(message).toContain("127.0.0.1:8087");
    expect(message).toContain("openx stop");
  });

  test("a different bind is refused the same way", () => {
    const message = startConflict(record("127.0.0.1"), { host: "0.0.0.0" });
    expect(message).toContain("127.0.0.1:8087");
    expect(message).toContain("openx stop");
  });

  test("a wildcard daemon still refuses a loopback-only request", () => {
    const message = startConflict(record("0.0.0.0", 8087, "http://10.0.0.5:8087"), { host: "127.0.0.1" });
    expect(message).toContain("0.0.0.0:8087");
  });
});

describe("shelllessUrl", () => {
  test("a URL on our own daemon asks for the shell-less page", () => {
    expect(shelllessUrl("http://127.0.0.1:8087/abc/page.html?token=t", record("127.0.0.1"))).toBe(
      "http://127.0.0.1:8087/abc/page.html?token=t&shell=0",
    );
  });

  test("an explicit shell choice and other origins are left alone", () => {
    expect(shelllessUrl("http://127.0.0.1:8087/abc/?shell=1", record("127.0.0.1"))).toBe(
      "http://127.0.0.1:8087/abc/?shell=1",
    );
    expect(shelllessUrl("https://example.com/a?b=1", record("127.0.0.1"))).toBe("https://example.com/a?b=1");
    expect(shelllessUrl("http://127.0.0.1:8087/abc/", null)).toBe("http://127.0.0.1:8087/abc/");
  });
});

describe("registrationNotes", () => {
  test("a loopback listener says nothing", () => {
    expect(registrationNotes(record("127.0.0.1"), { primary: null, extras: [] })).toEqual([]);
  });

  test("a wildcard listener with no reachable address stays quiet", () => {
    expect(registrationNotes(record("0.0.0.0", 8087, "http://127.0.0.1:8087"), { primary: null, extras: [] })).toEqual([]);
  });

  test("a LAN listener is announced with its origin", () => {
    expect(
      registrationNotes(record("0.0.0.0", 8087, "http://10.0.0.5:8087"), { primary: "10.0.0.5", extras: [] }),
    ).toEqual(["openx: serving over LAN at http://10.0.0.5:8087"]);
  });

  test("remaining candidates go to stderr as their own lines", () => {
    expect(
      registrationNotes(record("0.0.0.0", 8087, "http://10.0.0.5:8087"), {
        primary: "10.0.0.5",
        extras: ["192.168.1.5", "169.254.1.9"],
      }),
    ).toEqual([
      "openx: serving over LAN at http://10.0.0.5:8087",
      "openx: also reachable at http://192.168.1.5:8087",
      "openx: also reachable at http://169.254.1.9:8087",
    ]);
  });
});
