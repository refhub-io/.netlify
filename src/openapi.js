// The API's OpenAPI 3.1 description (refhub-io/.netlify#101), served at GET /api/v1/openapi.json.
// Built from the router's tables, with each route's `input` and `output` schemas, so it can't drift
// from what the API serves. api-openapi.json is the committed copy (npm run routes:snapshot).
import { readFileSync } from "node:fs";
import { API_KEY_ROUTES, SESSION_ROUTES } from "./router.js";
import { agentTools, NOT_TOOLS } from "./tools/registry.js";

const { version } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

/** Routes answered before any auth (src/handler.js), outside the router's tables. */
const PUBLIC_OPERATIONS = [
  { method: "GET", path: "/routes", summary: "Every route the API serves, its scope and how it's signed in" },
  { method: "GET", path: "/openapi.json", summary: "This description" },
  { method: "GET", path: "/google-drive/callback", summary: "Google's redirect back after linking Google Drive" },
];

const errorSchema = {
  type: "object",
  properties: {
    error: {
      type: "object",
      properties: {
        code: { type: "string", description: "a stable, machine-readable code, such as unknown_field or vault_not_found" },
        message: { type: "string" },
        details: { type: "object", description: "more about the error; for a request that doesn't match its schema, fields: [{ field, problem }]" },
      },
      required: ["code", "message"],
    },
    meta: { type: "object", properties: { request_id: { type: "string" } } },
  },
  required: ["error"],
};

const toOpenApiPath = (/** @type {string} */ path) => path.replace(/:([A-Za-z]+)/g, "{$1}");
const pathParamNames = (/** @type {string} */ path) => [...path.matchAll(/:([A-Za-z]+)/g)].map((m) => m[1]);
const operationId = (/** @type {string} */ method, /** @type {string} */ path) =>
  `${method.toLowerCase()}_${path.replace(/[:{}]/g, "").split("/").filter(Boolean).join("_").replace(/[^A-Za-z0-9_]/g, "_")}`;

/** For each API-key route, the MCP tools that call it (refhub-io/.netlify#102). */
const toolsByRoute = (() => {
  /** @type {Map<string, string[]>} */
  const map = new Map();
  for (const tool of agentTools()) for (const r of tool.routes) map.set(`${r.method} ${r.path}`, [...(map.get(`${r.method} ${r.path}`) ?? []), tool.name]);
  return map;
})();

/**
 * One route's operation object.
 * @param {import('./router.js').Route} route
 * @param {string[]} auths "apiKey" and/or "session"
 */
function operation(route, auths) {
  const input = route.input ?? {};
  /** @type {Record<string, any>} */
  const params = /** @type {any} */ (input.params)?.properties ?? {};
  /** @type {Record<string, any>} */
  const query = /** @type {any} */ (input.query)?.properties ?? {};
  const requiredQuery = new Set(/** @type {any} */ (input.query)?.required ?? []);
  const parameters = [
    ...pathParamNames(route.path).map((name) => ({ name, in: "path", required: true, schema: params[name] ?? { type: "string" } })),
    ...Object.entries(query).map(([name, schema]) => ({ name, in: "query", required: requiredQuery.has(name), schema })),
  ];
  /** @type {Record<string, any>} */
  const responses = {};
  for (const [status, schema] of Object.entries(route.output ?? {})) {
    // An entry with `content` names its media types itself (a file, not the JSON envelope).
    const content = /** @type {any} */ (schema).content ?? { "application/json": { schema } };
    responses[status] = { description: `${status} response`, content };
  }
  if (!Object.keys(responses).length) responses.default = { description: "not described yet" };
  responses["4XX"] = { description: "an error", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } };

  /** @type {Record<string, any>} */
  const op = {
    operationId: operationId(route.method, route.path),
    ...(route.summary ? { summary: route.summary } : {}),
    "x-refhub-scope": route.scope,
    security: auths.map((auth) => ({ [auth]: [] })),
    parameters,
    responses,
  };
  if (input.body) op.requestBody = { required: true, content: { "application/json": { schema: input.body } } };
  if (route.deprecated) {
    op.deprecated = true;
    op["x-refhub-deprecation"] = route.deprecated;
  }
  if (route.enforce) op["x-refhub-enforced"] = true;
  if (auths.includes("apiKey")) {
    const key = `${route.method} ${route.path}`;
    const tools = toolsByRoute.get(key);
    if (tools) op["x-refhub-tools"] = tools;
    else if (key in NOT_TOOLS) op["x-refhub-not-a-tool"] = NOT_TOOLS[/** @type {keyof typeof NOT_TOOLS} */ (key)];
  }
  return op;
}

/** The paths object: each route once per method and path; one in both tables takes either sign-in. */
function buildPaths() {
  /** @type {Map<string, { route: import('./router.js').Route; auths: Set<string> }>} */
  const byKey = new Map();
  for (const [routes, auth] of /** @type {const} */ ([[API_KEY_ROUTES, "apiKey"], [SESSION_ROUTES, "session"]])) {
    for (const route of routes) {
      const key = `${route.method} ${route.path}`;
      const seen = byKey.get(key);
      if (seen) seen.auths.add(auth);
      else byKey.set(key, { route, auths: new Set([auth]) });
    }
  }
  /** @type {Record<string, Record<string, any>>} */
  const paths = {};
  const add = (/** @type {string} */ path, /** @type {string} */ method, /** @type {object} */ op) => {
    (paths[toOpenApiPath(path)] ??= {})[method.toLowerCase()] = op;
  };
  for (const { route, auths } of byKey.values()) add(route.path, route.method, operation(route, [...auths].sort()));
  for (const pub of PUBLIC_OPERATIONS) {
    add(pub.path, pub.method, { operationId: operationId(pub.method, pub.path), summary: pub.summary, "x-refhub-scope": null, security: [], parameters: [], responses: { 200: { description: "ok" }, "4XX": { description: "an error", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } } } });
  }
  return Object.fromEntries(Object.entries(paths).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

function document() {
  return {
    openapi: "3.1.0",
    info: {
      title: "refhub API",
      description: "refhub's API: vaults, papers, tags, relations, the inbox, exports and discovery. Sign in with a refhub API key (scoped, optionally limited to some vaults) or, for account routes, a signed-in session.",
    },
    servers: [{ url: "https://refhub-api.netlify.app/api/v1" }],
    components: {
      securitySchemes: {
        apiKey: { type: "http", scheme: "bearer", description: "a refhub API key (rhk_…), made in refhub's settings" },
        session: { type: "http", scheme: "bearer", bearerFormat: "JWT", description: "a signed-in refhub session" },
      },
      schemas: { Error: errorSchema },
    },
    paths: buildPaths(),
  };
}

/** The description, for this API version. */
export function buildOpenApi() {
  const doc = document();
  return { ...doc, info: { ...doc.info, version } };
}

/** The committed copy: without the version, which changes every release. */
export function openApiSnapshot() {
  return document();
}
