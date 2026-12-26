// Checks a route's real response against its declared output schema (refhub-io/.netlify#101). Route
// tests call it on the responses they already get: outputProblems(route, response) should be [].
import { bodyAjv } from "../../src/schemas/ajv.js";

/**
 * @param {{ method: string; path: string; output?: Record<string, object> }} route
 * @param {{ statusCode: number; body?: string }} response
 * @returns {string[]}
 */
export function outputProblems(route, response) {
  const schema = route.output?.[String(response.statusCode)];
  if (!schema) return [`${route.method} ${route.path} declares no output for status ${response.statusCode}`];
  const validate = bodyAjv.compile(schema);
  const body = response.body ? JSON.parse(response.body) : null;
  return validate(body) ? [] : (validate.errors ?? []).map((e) => `${e.instancePath || "(body)"} ${e.message}`);
}
