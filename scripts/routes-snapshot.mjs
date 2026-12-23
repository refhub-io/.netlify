// Writes api-routes.json, the committed copy of the route list (src/routeList.js). Run it after
// adding, changing or removing a route: tests/route-list.test.js fails until the copy matches.
import { writeFileSync } from "node:fs";
import { routeSnapshot } from "../src/routeList.js";

const file = new URL("../api-routes.json", import.meta.url);
writeFileSync(file, `${JSON.stringify(routeSnapshot(), null, 2)}\n`);
console.log(`wrote ${routeSnapshot().routes.length} routes to api-routes.json`);
