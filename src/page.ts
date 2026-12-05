// Page-level concerns: the response headers every route shares, the policy of a
// served HTML file, and headers that carry a file name. The generated Markdown
// page and directory index will land here too.

export const FILE_CSP =
  "script-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'self'; form-action 'self'";

export function baseHeaders(): Headers {
  const headers = new Headers();
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  return headers;
}

export function fileCsp(): string {
  return FILE_CSP;
}

/** Percent-encode for RFC 5987 filename*, stricter than encodeURIComponent. */
export function percentEncodeFilename(name: string): string {
  return encodeURIComponent(name).replace(
    /['()*]/g,
    (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
  );
}

export function contentDisposition(inline: boolean, name: string): string {
  return `${inline ? "inline" : "attachment"}; filename*=UTF-8''${percentEncodeFilename(name)}`;
}
