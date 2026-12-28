// The README's route list (## // routes) is a copy of the router's tables, so it's pinned here: every
// route the API has is listed, and everything listed is a route (refhub-io/.netlify#101 doc drift).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { API_KEY_ROUTES, SESSION_ROUTES } from "../src/router.js";

/** Served outside the router's tables: the public route list and description, the bibbi relay, the MCP server and its OAuth server, Drive's OAuth callback. */
const OUTSIDE_THE_TABLES = ["GET /routes", "GET /openapi.json", "POST /bibbi/turn", "POST /mcp", "GET /google-drive/callback", "POST /semantic-scholar/*",
  "GET /.well-known/oauth-protected-resource", "GET /.well-known/oauth-authorization-server", "GET /.well-known/openai-apps-challenge", "POST /oauth/register", "GET /oauth/authorize", "POST /oauth/token"];

const norm = (/** @type {string} */ path) => path.replace(/^\/api\/v1(?=\/)/, "").split("?")[0].split("/").map((part) => (part.startsWith(":") ? ":" : part)).join("/");

/** @param {string} markdown */
export function listedRoutes(markdown) {
  const section = markdown.split("## // routes")[1]?.split("\n## ")[0] ?? "";
  return new Set([...section.matchAll(/^(GET|POST|PATCH|PUT|DELETE)\s+(\/\S+)/gm)].map((m) => `${m[1]} ${norm(m[2])}`));
}

describe("the README's route list", () => {
  const listed = listedRoutes(readFileSync(new URL("../README.md", import.meta.url), "utf8"));
  const routes = new Set([...API_KEY_ROUTES, ...SESSION_ROUTES].map((r) => `${r.method} ${norm(r.path)}`));

  it("lists every route the API has", () => {
    expect([...routes].filter((route) => !listed.has(route))).toEqual([]);
  });

  it("lists nothing the API doesn't have", () => {
    expect([...listed].filter((route) => !routes.has(route) && !OUTSIDE_THE_TABLES.includes(route))).toEqual([]);
  });
});
