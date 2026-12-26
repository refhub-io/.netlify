// Every test that goes through the API's handler also checks its success responses against the
// route's declared output schema (refhub-io/.netlify#101): a response that doesn't match fails the
// test that got it. Route tests that call handlers directly use expectRouteOutput instead.
import { vi } from "vitest";

vi.mock("../src/handler.js", async (importOriginal) => {
  const original = /** @type {typeof import('../src/handler.js')} */ (await importOriginal());
  const { API_KEY_ROUTES, SESSION_ROUTES, matchRoute } = await import("../src/router.js");
  const { outputProblems } = await import("./helpers/output.js");
  return {
    ...original,
    handler: async (/** @type {any} */ event, /** @type {any} */ context) => {
      const response = await original.handler(event, context);
      if (response?.statusCode >= 200 && response.statusCode < 300 && typeof event?.path === "string") {
        const segments = event.path.replace(/^\/api\/v1/, "").split("/").filter(Boolean);
        const match = matchRoute(API_KEY_ROUTES, event.httpMethod, segments) ?? matchRoute(SESSION_ROUTES, event.httpMethod, segments);
        if (match?.route.output) {
          const problems = outputProblems(match.route, response);
          if (problems.length) throw new Error(`${match.route.method} ${match.route.path} → ${response.statusCode} doesn't match its output schema: ${problems.join("; ")}`);
        }
      }
      return response;
    },
  };
});
