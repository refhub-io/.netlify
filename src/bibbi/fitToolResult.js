// Tool results are stored and sent back to the model at most MAX_TOOL_RESULT_CHARS long. Cutting the
// JSON text mid-way left it unreadable, to the model and to the chat's citations (refhub-io/refhub.io#447).
// This keeps it valid JSON: long text is shortened first, then papers (or references) are dropped off
// the end of a list.

/** Steps for the longest a string may stay, longest first. */
const STRING_CAPS = [4000, 2000, 1000, 400, 200, 100];
/** Short strings (ids, titles, dates) are never shortened. */
const KEEP_UNDER = 100;

/** @param {unknown} value @param {number} cap @returns {unknown} */
function capStrings(value, cap) {
  if (typeof value === "string") return value.length > cap && value.length > KEEP_UNDER ? `${value.slice(0, cap)}…` : value;
  if (Array.isArray(value)) return value.map((v) => capStrings(v, cap));
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, capStrings(v, cap)]));
  return value;
}

/**
 * The tool result's JSON text, fitted under max characters and still valid JSON. Text that isn't
 * JSON is cut as before, marked "…[truncated]".
 * @param {string} text @param {number} max @returns {string}
 */
export function fitToolResult(text, max) {
  if (text.length <= max) return text;
  let value;
  try { value = JSON.parse(text); } catch { return `${text.slice(0, max)}…[truncated]`; }

  for (const cap of STRING_CAPS) {
    value = capStrings(value, cap);
    const out = JSON.stringify(value);
    if (out.length <= max) return out;
  }

  // A list of papers (search results) or references (paper_references): drop items off the end.
  const listKey = value && typeof value === "object" && !Array.isArray(value)
    ? ["papers", "references"].find((key) => Array.isArray(/** @type {Record<string, unknown>} */ (value)[key]))
    : undefined;
  if (listKey) {
    const record = /** @type {Record<string, unknown>} */ (value);
    const all = /** @type {unknown[]} */ (record[listKey]);
    const total = typeof record.total === "number" ? record.total : all.length;
    const advice = listKey === "papers" ? "ask for a narrower search or the next page for the rest" : "ask about the ones you need";
    // Fewest dropped that fits: find the largest prefix by halving.
    let lo = 0, hi = all.length;
    const withFirst = (/** @type {number} */ n) => JSON.stringify({ ...record, [listKey]: all.slice(0, n), truncated: true, note: `only the first ${n} of ${total} ${listKey} fit; ${advice}` });
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (withFirst(mid).length <= max) lo = mid; else hi = mid - 1;
    }
    const out = withFirst(lo);
    if (out.length <= max) return out;
  }

  return JSON.stringify({ truncated: true, note: "this result was too long to keep; ask for less at a time" });
}
