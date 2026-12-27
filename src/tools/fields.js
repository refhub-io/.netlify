// Tool inputs come from the route schemas (src/schemas/*), never retyped (refhub-io/.netlify#102), cleaned of
// what models and MCP clients can't use: the API's own error codes, read-only fields, nullable type
// arrays, and conditions at the top of an object (some clients refuse a top-level anyOf/oneOf/if).

/** Keys that describe a condition on the whole object, dropped at the top of an input. */
const TOP_LEVEL_CONDITIONS = ["anyOf", "oneOf", "allOf", "if", "then", "else", "not"];

/**
 * A copy of a schema a model can use.
 * @param {any} schema
 * @param {boolean} [top] whether this is the input object itself
 * @returns {any}
 */
export function sanitize(schema, top = true) {
  if (Array.isArray(schema)) return schema.map((s) => sanitize(s, false));
  if (!schema || typeof schema !== "object") return schema;
  // A nullable value, anyOf [x, { type: "null" }], is just x (with the outer description): not a condition.
  if (Array.isArray(schema.anyOf)) {
    const real = schema.anyOf.filter((/** @type {any} */ s) => s?.type !== "null");
    if (real.length === 1 && real.length < schema.anyOf.length) {
      const { anyOf: _drop, ...rest } = schema;
      return sanitize({ ...real[0], ...rest }, top);
    }
  }
  /** @type {Record<string, any>} */
  const out = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === "x-error-code" || key === "readOnly") continue;
    if (top && TOP_LEVEL_CONDITIONS.includes(key)) continue;
    out[key] = sanitize(value, false);
  }
  if (Array.isArray(out.type)) {
    const real = out.type.filter((/** @type {string} */ t) => t !== "null");
    out.type = real.length === 1 ? real[0] : real[0] ?? "string";
  }
  if (out.properties && typeof out.properties === "object") {
    const readOnlyNames = Object.entries(schema.properties ?? {}).filter(([, v]) => /** @type {any} */ (v)?.readOnly).map(([k]) => k);
    out.properties = Object.fromEntries(Object.entries(out.properties).filter(([k]) => !readOnlyNames.includes(k)));
    if (Array.isArray(out.required)) out.required = out.required.filter((/** @type {string} */ r) => !readOnlyNames.includes(r));
  }
  return out;
}

/**
 * Named fields from a schema's properties, as they are there.
 * @param {Record<string, object>} properties
 * @param {string[]} names
 */
export function pick(properties, names) {
  const missing = names.filter((n) => !(n in properties));
  if (missing.length) throw new Error(`no such field: ${missing.join(", ")}`);
  return Object.fromEntries(names.map((n) => [n, properties[n]]));
}
