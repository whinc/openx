/**
 * TypeScript stand-in for the client bundle beside it. `with { type: "file" }`
 * imports the bytes, so the default export is a path, not the module the
 * bundle itself exports; the declaration is what lets `tsc` see that.
 */
declare const path: string;
export default path;
