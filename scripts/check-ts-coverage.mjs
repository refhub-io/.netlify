// Every JavaScript file under src/ and functions/ is type-checked: it starts with `// @ts-check`
// (refhub-io/refhub.io#267). PENDING lists the files not yet converted; the list only shrinks, so a
// new file can't be added unchecked, and a converted file must be taken off it. When PENDING is
// empty, tsconfig.json can set "checkJs": true and this script can go.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const PENDING = new Set([
  "functions/pdf-content.mjs",
  "src/bibtex.js",
  "src/export.js",
  "src/google-drive.js",
  "src/openalex.js",
  "src/router.js",
  "src/routes/pdf.js",
  "src/routes/semantic-scholar.js",
  "src/semantic-scholar.js",
]);

function listFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : listFiles(path);
    return /\.(c|m)?js$/.test(entry.name) ? [path] : [];
  });
}

const files = ["src", "functions"].flatMap(listFiles).sort();
const checked = (file) => readFileSync(file, "utf8").startsWith("// @ts-check");
const unchecked = files.filter((file) => !checked(file) && !PENDING.has(file));
const done = [...PENDING].filter((file) => files.includes(file) && checked(file));
const gone = [...PENDING].filter((file) => !files.includes(file));

if (unchecked.length) console.error(`Not type-checked (start the file with \`// @ts-check\`): ${unchecked.join(", ")}`);
if (done.length) console.error(`Type-checked now, so take them off PENDING in scripts/check-ts-coverage.mjs: ${done.join(", ")}`);
if (gone.length) console.error(`No longer exist, so take them off PENDING: ${gone.join(", ")}`);
if (unchecked.length || done.length || gone.length) process.exit(1);
console.log(`Type-checked: ${files.length - PENDING.size} of ${files.length} files (${PENDING.size} pending)`);
