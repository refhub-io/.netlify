import { describe, expect, it } from "vitest";

const { buildSystemPrompt } = await import("../src/bibbi/prompt/index.js");
const { GUARDRAILS_SKILL_VERSION } = await import("../src/bibbi/prompt/guardrails.js");

const vaults = [{ id: "v-1", name: "maps vs charts" }, { id: "v-2", name: "reading group" }];
const now = new Date("2026-12-21T12:00:00Z");

describe("bibbi's system prompt", () => {
  it("names the refhub-skill version its guardrails were copied from", () => {
    expect(GUARDRAILS_SKILL_VERSION).toBe("1.5.6");
    expect(buildSystemPrompt({ vaults, scopeVault: null, now })).toContain("refhub-skill 1.5.6");
  });

  it("lists the user's own vaults with their ids, and no others", () => {
    const prompt = buildSystemPrompt({ vaults, scopeVault: null, now });
    expect(prompt).toContain("- maps vs charts (id: v-1)");
    expect(prompt).toContain("- reading group (id: v-2)");
    expect(prompt).not.toContain("v-3");
    expect(prompt).toContain("2026-12-21");
  });

  it("keeps a vault chat about its vault, and says when there's none", () => {
    const scoped = buildSystemPrompt({ vaults, scopeVault: vaults[0], now });
    expect(scoped).toContain("this chat is about the vault \"maps vs charts\" (id: v-1)");
    expect(scoped).toMatch(/say so when you look elsewhere/);
    expect(buildSystemPrompt({ vaults, scopeVault: null, now })).toContain("no vault chosen");
  });

  it("explains the citation marker, that outside papers are never cited as items, that changes wait for approval, and what bibbi can't do yet", () => {
    const prompt = buildSystemPrompt({ vaults: [], scopeVault: null, now });
    expect(prompt).toContain("[[item:<paper id>]]");
    expect(prompt).toMatch(/find_papers.*never.*\[\[item:/s);
    expect(prompt).toMatch(/a proposal is not a change/);
    expect(prompt).toMatch(/never say something is done until a tool result says it was approved/);
    expect(prompt).toMatch(/you never edit or remove what the user wrote/);
    expect(prompt).toMatch(/propose_sections/);
    expect(prompt).toMatch(/several papers the same way[^\n]*one propose_tags with item_ids/);
    expect(prompt).toMatch(/visibility only when the user asks/);
    expect(prompt).not.toMatch(/change vault settings/);
    expect(prompt).not.toMatch(/can't read pdf/i);
    expect(prompt).toContain("the user has no vaults yet");
  });

  it("explains reading PDFs as a drill-down: mentions, metadata first, outline, sections, a cap, page citations, references", () => {
    const prompt = buildSystemPrompt({ vaults: [], scopeVault: null, now });
    expect(prompt).toMatch(/\[\[item:<id>\]\] in the user's message/);
    expect(prompt).toMatch(/narrow down first/);
    expect(prompt).not.toMatch(/one phrase/);
    expect(prompt).toMatch(/search_papers finds papers with all your words[^\n]*best first/);
    expect(prompt).toMatch(/pdf_outline[\s\S]*read_pdf/);
    expect(prompt).toMatch(/future work[^\n]*discussion/i);
    expect(prompt).toMatch(/at most 8 pdfs/i);
    expect(prompt).toMatch(/10 tool steps[^\n]*several tools at once/);
    expect(prompt).toContain("[[item:<id>|p.6]]");
    expect(prompt).toMatch(/paper_references[\s\S]*propose_inbox_capture/);
    expect(prompt).toMatch(/a cited paper that isn't in the user's vaults[^\n]*never with \[\[item:/);
  });
  it("tells bibbi to cite in LaTeX with the bibkey, never the id", () => {
    const prompt = buildSystemPrompt({ vaults, scopeVault: null, now });
    expect(prompt).toContain("\\cite{<bibkey>}");
    expect(prompt).toMatch(/never the paper id/);
  });
  it("asks for LaTeX in a latex code block, so it can be copied", () => {
    expect(buildSystemPrompt({ vaults, scopeVault: null, now })).toMatch(/```latex/);
  });
});
