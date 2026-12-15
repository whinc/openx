// The one place text becomes HTML entities. The page shell and the highlighter
// both escape untrusted file content, so they share this rather than keeping two
// copies that could disagree about a character.

export function escapeHtml(value: string): string {
  return String(value).replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
}

/** Chinese has no word spaces; a page of it spoken as English is unreadable. */
export function hasCjk(text: string): boolean {
  return /[\u3400-\u9fff]/.test(text);
}
