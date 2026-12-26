// The JSON Schema validators for route schemas (refhub-io/.netlify#101). Two instances: bodies are
// checked as sent; path and query parameters arrive as strings, so theirs read them as the declared
// types ("20" → 20). Both know refhub's annotation `x-error-code`, the error code a field fails with,
// and take union types (`["string", "number", "null"]`) and `anyOf: [{ required: [...] }]` (one of
// several fields), both standard JSON Schema that strict mode refuses by default.
import { Ajv2020 } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";

// ajv-formats is CommonJS with only a default export; under Node's interop that is the module itself.
const addFormats = /** @type {typeof import("ajv-formats").default} */ (/** @type {any} */ (addFormatsModule).default ?? addFormatsModule);

/** @param {boolean} coerceTypes */
function makeAjv(coerceTypes) {
  const ajv = new Ajv2020({ allErrors: true, strict: true, allowUnionTypes: true, strictRequired: false, verbose: true, coerceTypes });
  addFormats(ajv);
  ajv.addKeyword({ keyword: "x-error-code", schemaType: "string" });
  return ajv;
}

export const bodyAjv = makeAjv(false);
export const paramAjv = makeAjv(true);
