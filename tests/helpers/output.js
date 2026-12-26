// Checks a route's real response against its declared output schema (refhub-io/.netlify#101).
// outputProblems(route, response) lists what's wrong; expectRouteOutput("handleCreateTag", res) finds
// the route that runs that handler and fails the test if a success response doesn't match.
import { expect } from "vitest";
import { bodyAjv } from "../../src/schemas/ajv.js";
import { API_KEY_ROUTES, SESSION_ROUTES } from "../../src/router.js";

/** @type {WeakMap<object, import('ajv').ValidateFunction>} */
const compiled = new WeakMap();

/**
 * @param {{ method: string; path: string; output?: Record<string, object> }} route
 * @param {{ statusCode: number; body?: string }} response
 * @returns {string[]}
 */
export function outputProblems(route, response) {
  const schema = route.output?.[String(response.statusCode)];
  if (!schema) return [`${route.method} ${route.path} declares no output for status ${response.statusCode}`];
  // A file (export, PDF): its media types are declared; the body isn't the JSON envelope.
  if (/** @type {any} */ (schema).content) return [];
  let validate = compiled.get(schema);
  if (!validate) { validate = bodyAjv.compile(schema); compiled.set(schema, validate); }
  const body = response.body ? JSON.parse(response.body) : null;
  return validate(body) ? [] : (validate.errors ?? []).map((e) => `${e.instancePath || "(body)"} ${e.message}`);
}

/** The first route whose run calls this handler. */
export function routeForHandler(/** @type {string} */ handlerName) {
  return [...API_KEY_ROUTES, ...SESSION_ROUTES].find((route) => new RegExp(`\\b${handlerName}\\b`).test(route.run.toString()));
}

/**
 * Fails when a success response from the route running `handlerName` doesn't match its output.
 * @param {string} handlerName
 * @param {{ statusCode: number; body?: string }} response
 */
export function expectRouteOutput(handlerName, response) {
  const route = routeForHandler(handlerName);
  expect(route, `no route runs ${handlerName}`).toBeDefined();
  if (!route || response.statusCode < 200 || response.statusCode > 299 || !route.output) return;
  expect(outputProblems(route, response), `${route.method} ${route.path} → ${response.statusCode}`).toEqual([]);
}
