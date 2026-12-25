// bibbi reads PDFs (refhub-io/refhub.io#447, slice 3): a paper's text per page, cleaned, split into
// sections by its headings, and read a section (or pages) at a time with page markers.
import { describe, expect, it } from "vitest";
import { cleanPages, findSections, hasTextLayer, readText, MAX_PART_CHARS } from "../src/bibbi/pdfText.js";

const paper = [
  "Timelighting: Guidance\nJane Doe\nAbstract\nWe present a tool for events.\n1 INTRODUCTION\nEvent data is everywhere.\n3 Visualization Cluster, Eindhoven University of Technology\nPreprint · page 1",
  "Preprint · page 2\n2 RELATED WORK\nMuch work on trans-\nformation of graphs.\n2.1 Temporal graphs\nSnapshots and timelines.",
  "Preprint · page 3\n3 EVALUATION\n3.1 Methodology\nTwelve participants.\n3.2 Results\nThey liked it.\n2. Participants tend to prefer colour\nlist item, not a heading.",
  "Preprint · page 4\n4 CONCLUSION AND FUTURE WORK\nWe will extend it to streams.\nREFERENCES\n[1] A. Author. A paper. 2020.",
];

describe("cleanPages", () => {
  it("drops NUL and other control characters, which Postgres can't store (22P05), keeping line breaks and tabs", () => {
    const [page] = cleanPages(["Fast\u0000Attention\u0007 tiles\tq, k, v\ninto SRAM"]);
    expect(page).toBe("FastAttention tiles\tq, k, v\ninto SRAM");
    expect(JSON.stringify(page)).not.toContain("\\u0000");
  });

  it("drops a header or footer repeated across pages, ignoring its page number", () => {
    const cleaned = cleanPages(paper);
    expect(cleaned.every((p) => !p.includes("Preprint · page"))).toBe(true);
    expect(cleaned[1]).toContain("2 RELATED WORK");
  });

  it("drops a running header that lands mid-page too (two-column text puts it anywhere)", () => {
    const header = "SACHA ET AL.: THE ROLE OF UNCERTAINTY IN VISUAL ANALYTICS";
    const pages = [
      `${header}\nIntro text here.\nMore intro.`,
      `${header}\nMethod text.\nMore method.`,
      `[1] A. B. First reference.\n[2] B. C. Second.\n[3] C. D. Third.\n${header}\n[4] D. E. Right column.\n[5] E. F. Fifth.\n[6] F. G. Sixth.`,
      `${header}\nConclusion.\nThe end.`,
    ];
    expect(cleanPages(pages).every((p) => !p.includes("SACHA ET AL."))).toBe(true);
    expect(cleanPages(pages)[2]).toContain("[4] D. E. Right column.");
  });

  it("joins a word hyphenated across a line break", () => {
    expect(cleanPages(paper)[1]).toContain("transformation of graphs");
  });
});

describe("hasTextLayer", () => {
  it("is false for pages with (almost) no text, as a scan gives", () => {
    expect(hasTextLayer(["", " ", "12"])).toBe(false);
    expect(hasTextLayer(paper)).toBe(true);
  });
});

describe("findSections", () => {
  const sections = findSections(cleanPages(paper));
  const titles = sections.map((s) => s.title);

  it("finds numbered headings in order, and known unnumbered ones", () => {
    expect(titles).toEqual([
      "Front matter",
      "Abstract",
      "1 INTRODUCTION",
      "2 RELATED WORK",
      "2.1 Temporal graphs",
      "3 EVALUATION",
      "3.1 Methodology",
      "3.2 Results",
      "4 CONCLUSION AND FUTURE WORK",
      "REFERENCES",
    ]);
  });

  it("ignores numbered lines out of sequence (an affiliation, a list item)", () => {
    expect(titles.some((t) => t.startsWith("3 Visualization"))).toBe(false);
    expect(titles.some((t) => t.startsWith("2. Participants"))).toBe(false);
  });

  it("gives each section an id, a level, its pages and its length", () => {
    const evaluation = sections.find((s) => s.title === "3 EVALUATION");
    expect(evaluation).toMatchObject({ level: 1, pages: [3, 3] });
    expect(sections.find((s) => s.title === "3.1 Methodology")?.level).toBe(2);
    expect(new Set(sections.map((s) => s.id)).size).toBe(sections.length);
    expect(sections.every((s) => s.chars > 0)).toBe(true);
  });

  it("falls back to groups of pages when a paper has no headings it can read", () => {
    const plain = Array.from({ length: 7 }, (_, i) => `Plain text on page ${i + 1}, with no headings at all.`);
    expect(findSections(plain).map((s) => [s.title, s.pages])).toEqual([
      ["pages 1–3", [1, 3]],
      ["pages 4–6", [4, 6]],
      ["pages 7–7", [7, 7]],
    ]);
  });

  it("starts a new top-level section at its first subsection when the top heading wasn't read", () => {
    const missing = findSections(cleanPages(["1 INTRODUCTION\nText.", "2 METHOD\nText.\n3.2 Application two\nText.", "3.3 Application three\nText.\n4 CONCLUSION\nText."]));
    expect(missing.map((s) => s.title)).toEqual(["1 INTRODUCTION", "2 METHOD", "3.2 Application two", "3.3 Application three", "4 CONCLUSION"]);
  });

  it("spaces out a letter-spaced heading", () => {
    const spaced = findSections(cleanPages(["1 INTRODUCTION\nText.", "2 TI M ELI G H T I N G\nMore text."]));
    expect(spaced.map((s) => s.title)).toContain("2 TIMELIGHTING");
  });
});

describe("readText", () => {
  const pages = cleanPages(paper);
  const sections = findSections(pages);

  it("reads a section with page markers", () => {
    const evaluation = sections.find((s) => s.title === "3 EVALUATION");
    const read = readText(pages, sections, { section: evaluation?.id });
    expect(read.text.startsWith("[p.3]\n3 EVALUATION")).toBe(true);
    expect(read.text).toContain("Twelve participants.");
    expect(read.text).toContain("3.2 Results");
    expect(read.text).not.toContain("4 CONCLUSION");
    expect(read).toMatchObject({ part: 1, parts: 1, next_part: null });
  });

  it("reads a section that spans pages, marking each page", () => {
    const related = sections.find((s) => s.title === "2 RELATED WORK");
    const intro = sections.find((s) => s.title === "1 INTRODUCTION");
    expect(readText(pages, sections, { section: intro?.id }).text).toContain("Event data is everywhere.");
    expect(readText(pages, sections, { section: related?.id }).text).toContain("2.1 Temporal graphs");
  });

  it("reads a range of pages", () => {
    const read = readText(pages, sections, { pages: [2, 3] });
    expect(read.text).toMatch(/^\[p\.2\][\s\S]*\[p\.3\]/);
  });

  it(`splits a long section into parts of at most ${MAX_PART_CHARS} characters, at paragraph breaks`, () => {
    const long = ["1 INTRODUCTION\n" + Array.from({ length: 400 }, (_, i) => `Sentence number ${i} of a long introduction.`).join("\n")];
    const secs = findSections(long);
    const first = readText(long, secs, { section: secs[0].id });
    expect(first.parts).toBeGreaterThan(1);
    expect(first.text.length).toBeLessThanOrEqual(MAX_PART_CHARS);
    expect(first.next_part).toBe(2);
    const last = readText(long, secs, { section: secs[0].id, part: first.parts });
    expect(last.next_part).toBeNull();
    expect(last.text).toContain("Sentence number 399");
    expect(first.text.endsWith("introduction.")).toBe(true);
  });

  it("refuses an unknown section or part", () => {
    expect(() => readText(pages, sections, { section: "nope" })).toThrow(/section_not_found/);
    expect(() => readText(pages, sections, { section: sections[1].id, part: 9 })).toThrow(/part_not_found/);
  });
});
