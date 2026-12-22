import { describe, expect, it } from "vitest";
import { appendResearchNote, RESEARCH_NOTES_HEADING } from "../src/bibbi/researchNotes.js";

const D = "2026-12-22";

describe("appendResearchNote", () => {
  it("starts the section in an empty note", () => {
    expect(RESEARCH_NOTES_HEADING).toBe("## bibbi's research notes");
    expect(appendResearchNote(null, "uses a within-subjects design.", D)).toBe("## bibbi's research notes\n\n*2026-12-22* — uses a within-subjects design.\n");
    expect(appendResearchNote("", "x", D)).toBe("## bibbi's research notes\n\n*2026-12-22* — x\n");
    expect(appendResearchNote("  \n", "x", D)).toBe("## bibbi's research notes\n\n*2026-12-22* — x\n");
  });

  it("adds the section after the user's own text, with a blank line between", () => {
    expect(appendResearchNote("my notes\n- point one", "x", D)).toBe("my notes\n- point one\n\n## bibbi's research notes\n\n*2026-12-22* — x\n");
  });

  it("appends at the end when bibbi's section is last", () => {
    const notes = "mine\n\n## bibbi's research notes\n\n*2026-12-20* — first\n";
    expect(appendResearchNote(notes, "second", D)).toBe("mine\n\n## bibbi's research notes\n\n*2026-12-20* — first\n\n*2026-12-22* — second\n");
  });

  it("appends inside an existing section, before the next heading", () => {
    const notes = "# my summary\n\n## bibbi's research notes\n\n*2026-12-20* — first\n\n## my questions\n- why?\n";
    expect(appendResearchNote(notes, "second", D)).toBe(
      "# my summary\n\n## bibbi's research notes\n\n*2026-12-20* — first\n\n*2026-12-22* — second\n\n## my questions\n- why?\n",
    );
  });

  it("keeps a deeper heading inside the section, and ends the section at a top-level one", () => {
    const notes = "## bibbi's research notes\n\n### methods\nstuff\n# appendix\nmore";
    expect(appendResearchNote(notes, "new", D)).toBe("## bibbi's research notes\n\n### methods\nstuff\n\n*2026-12-22* — new\n\n# appendix\nmore");
  });

  it("leaves every line of the user's text unchanged", () => {
    const mine = "line  with  spaces\n\n\n```\ncode ## not a heading\n```\n\ttabbed";
    const out = appendResearchNote(mine, "x", D);
    expect(out.startsWith(mine)).toBe(true);
  });
});
