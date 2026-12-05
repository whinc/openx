import { describe, expect, test } from "bun:test";
import { baseHeaders, contentDisposition, fileCsp } from "../src/page.ts";

describe("contentDisposition", () => {
  test("an inline non-ASCII name survives as an RFC 5987 filename*", () => {
    expect(contentDisposition(true, "报告 1.pdf")).toBe(
      "inline; filename*=UTF-8''%E6%8A%A5%E5%91%8A%201.pdf",
    );
  });

  test("an attachment says so", () => {
    expect(contentDisposition(false, "a b.bin")).toBe("attachment; filename*=UTF-8''a%20b.bin");
  });
});

describe("baseHeaders", () => {
  test("every response is uncached, unsniffed and referrer-free", () => {
    const headers = baseHeaders();
    expect(headers.get("Cache-Control")).toBe("no-store");
    expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(headers.get("Referrer-Policy")).toBe("no-referrer");
  });
});

describe("fileCsp", () => {
  test("a served html file keeps its own inline and external scripts", () => {
    expect(fileCsp()).toBe(
      "script-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'self'; form-action 'self'",
    );
  });
});
