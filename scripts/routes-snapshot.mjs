// Writes api-routes.json and api-openapi.json, the committed copies of the route list (src/routeList.js)
// and the OpenAPI description (src/openapi.js). Run it after adding, changing or removing a route or its
// schemas: tests/route-list.test.js and tests/openapi.test.js fail until the copies match.
import { writeFileSync } from "node:fs";
import { routeSnapshot } from "../src/routeList.js";
import { openApiSnapshot } from "../src/openapi.js";

const file = new URL("../api-routes.json", import.meta.url);
writeFileSync(file, `${JSON.stringify(routeSnapshot(), null, 2)}\n`);
console.log(`wrote ${routeSnapshot().routes.length} routes to api-routes.json`);
writeFileSync(new URL("../api-openapi.json", import.meta.url), `${JSON.stringify(openApiSnapshot(), null, 2)}\n`);
console.log(`wrote ${Object.keys(openApiSnapshot().paths).length} paths to api-openapi.json`);
