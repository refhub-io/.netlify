import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const { guardrailSections, fingerprint } = await import("../scripts/check-skill-guardrails.mjs");
const { GUARDRAILS, GUARDRAILS_SKILL_VERSION } = await import("../src/bibbi/prompt/guardrails.js");
const pin = JSON.parse(readFileSync(new URL("../src/bibbi/prompt/skill-guardrails.json", import.meta.url), "utf8"));
const skill = readFileSync(new URL("./fixtures/refhub-skill-SKILL.md", import.meta.url), "utf8");

describe("bibbi's guardrails stay in step with refhub-skill", () => {
  it("reads the skill's Guardrails and Not yet implemented sections, and nothing past them", () => {
    const sections = guardrailSections(skill);
    expect(sections).toMatch(/^## Guardrails/);
    expect(sections).toContain("## Not yet implemented");
    expect(sections).toContain("Never infer `vault_id` from a vault name.");
    expect(sections).not.toContain("## References");
  });

  it("the pinned fingerprint is the skill's sections at the pinned version (fixture: refhub-skill 3.3.0; the sections are unchanged since 3.2.3)", () => {
    expect(pin.version).toBe("3.2.3");
    expect(pin.sha256).toBe(fingerprint(guardrailSections(skill)));
  });

  it("the prompt names the pinned version", () => {
    expect(GUARDRAILS_SKILL_VERSION).toBe(pin.version);
    expect(GUARDRAILS).toContain(`refhub-skill ${pin.version}`);
  });

  it("a change to the sections changes the fingerprint; whitespace alone doesn't", () => {
    const sections = guardrailSections(skill);
    expect(fingerprint(sections.replace("Never infer", "Do not infer"))).not.toBe(fingerprint(sections));
    expect(fingerprint(sections.replace(/\n/g, "\n\n"))).toBe(fingerprint(sections));
  });
});
