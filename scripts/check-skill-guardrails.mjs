#!/usr/bin/env node
// Are bibbi's guardrails (src/bibbi/prompt/guardrails.js) still in step with the refhub-skill
// sections they were adapted from ("Guardrails" and "Not yet implemented" in
// skills/refhub-skill/SKILL.md)? src/bibbi/prompt/skill-guardrails.json pins the skill version and a
// fingerprint of those sections; this compares it with the skill as it is now.
//
// usage: node scripts/check-skill-guardrails.mjs              compare with the live skill (GitHub)
//        node scripts/check-skill-guardrails.mjs --file PATH  compare with a local SKILL.md
//        add --pin VERSION to write the new fingerprint, after updating guardrails.js to match
// exit:  0 in step · 1 the skill's sections changed · 2 couldn't read the skill
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SKILL_URL = "https://raw.githubusercontent.com/refhub-io/refhub-skill/main/skills/refhub-skill/SKILL.md";
const PIN = new URL("../src/bibbi/prompt/skill-guardrails.json", import.meta.url);

/** The skill's "## Guardrails" section through the end of "## Not yet implemented". */
export function guardrailSections(markdown) {
  const start = markdown.indexOf("\n## Guardrails");
  const notYet = markdown.indexOf("\n## Not yet implemented", start);
  if (start < 0 || notYet < 0) throw new Error("the skill has no Guardrails / Not yet implemented sections");
  const next = markdown.slice(notYet + 1).search(/\n## /);
  return markdown.slice(start + 1, next < 0 ? undefined : notYet + 1 + next).replace(/\n-{3,}\s*$/, "").trim();
}

/** sha256 of the sections with blank lines and trailing spaces ignored. */
export function fingerprint(sections) {
  const text = sections.split("\n").map((line) => line.trimEnd()).filter((line) => line.trim() !== "" && !/^-{3,}$/.test(line.trim())).join("\n");
  return createHash("sha256").update(text).digest("hex");
}

async function main(argv) {
  const arg = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  let markdown;
  try {
    markdown = arg("--file") ? readFileSync(arg("--file"), "utf8") : await (await fetch(SKILL_URL)).text();
  } catch (error) {
    console.error(`couldn't read the skill: ${error.message}`);
    return 2;
  }
  let now;
  try { now = fingerprint(guardrailSections(markdown)); } catch (error) { console.error(error.message); return 2; }
  const pin = JSON.parse(readFileSync(PIN, "utf8"));
  if (arg("--pin")) {
    writeFileSync(PIN, `${JSON.stringify({ version: arg("--pin"), sha256: now }, null, 2)}\n`);
    console.log(`pinned refhub-skill ${arg("--pin")} (${now.slice(0, 12)}); set GUARDRAILS_SKILL_VERSION to match`);
    return 0;
  }
  if (now === pin.sha256) {
    console.log(`bibbi's guardrails are in step with refhub-skill (pinned ${pin.version})`);
    return 0;
  }
  console.log([
    `refhub-skill's Guardrails / Not yet implemented sections changed since ${pin.version} (pinned ${pin.sha256.slice(0, 12)}, now ${now.slice(0, 12)}).`,
    "Adapt src/bibbi/prompt/guardrails.js to the new sections, then re-pin:",
    "  node scripts/check-skill-guardrails.mjs --pin <skill version>",
  ].join("\n"));
  return 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
