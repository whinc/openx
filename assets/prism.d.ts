/**
 * TypeScript stand-in for the vendored bundle beside it. `with { type: "file" }`
 * imports the bytes, so the default export is a path, not a module with
 * exports of its own; the declaration is what lets `tsc` see that.
 */
declare const path: string;
export default path;
