import { describe, expect, it } from "vitest";
import { fitToolResult } from "../src/bibbi/fitToolResult.js";

const MAX = 12000;
const paper = (i, abstract = 400) => ({ id: `00000000-0000-0000-0000-${String(i).padStart(12, "0")}`, title: `Paper number ${i} about agentic visual analytics`, authors: ["Ada Lovelace", "Alan Turing"], year: 2024, venue: "IEEE VIS", doi: `10.1000/${i}`, abstract: "a".repeat(abstract) });

describe("fitToolResult", () => {
  it("leaves a result that fits as it is", () => {
    const text = JSON.stringify({ papers: [paper(1)], total: 1, page: 1 });
    expect(fitToolResult(text, MAX)).toBe(text);
  });

  it("shortens long text first, keeping every paper and staying valid JSON", () => {
    const text = JSON.stringify({ papers: Array.from({ length: 20 }, (_, i) => paper(i, 900)), total: 20, page: 1 });
    expect(text.length).toBeGreaterThan(MAX);
    const fitted = fitToolResult(text, MAX);
    expect(fitted.length).toBeLessThanOrEqual(MAX);
    const value = JSON.parse(fitted);
    expect(value.papers.map((p) => p.id)).toEqual(Array.from({ length: 20 }, (_, i) => paper(i).id));
    expect(value.papers[0].title).toBe(paper(0).title);
    expect(value.papers[0].abstract.length).toBeLessThan(900);
    expect(value.total).toBe(20);
  });

  it("then drops papers off the end and says so", () => {
    const text = JSON.stringify({ papers: Array.from({ length: 120 }, (_, i) => paper(i, 50)), total: 120, page: 1 });
    const fitted = fitToolResult(text, MAX);
    expect(fitted.length).toBeLessThanOrEqual(MAX);
    const value = JSON.parse(fitted);
    expect(value.papers.length).toBeLessThan(120);
    expect(value.papers[0].id).toBe(paper(0).id);
    expect(value.truncated).toBe(true);
    expect(value.note).toMatch(/only the first \d+ of 120 papers fit/);
  });

  it("drops references off the end of a reference list the same way, and says so", () => {
    const references = Array.from({ length: 100 }, (_, i) => ({ title: `Cited work number ${i} with a reasonably long title here`, authors: ["A. Author", "B. Author", "C. Author"], year: 2000 + (i % 20), doi: `10.1000/${i}`, in_vaults: [] }));
    const out = fitToolResult(JSON.stringify({ item_id: "i1", source: "semantic_scholar", total: 100, references }), 12000);
    expect(out.length).toBeLessThanOrEqual(12000);
    const parsed = JSON.parse(out);
    expect(parsed.references.length).toBeGreaterThan(20);
    expect(parsed.references.length).toBeLessThan(100);
    expect(parsed.references[0].title).toBe(references[0].title);
    expect(parsed).toMatchObject({ truncated: true, item_id: "i1" });
    expect(parsed.note).toMatch(new RegExp(`only the first ${parsed.references.length} of 100 references fit`));
  });

  it("shortens a long single paper (notes, abstract) without losing its id or title", () => {
    const text = JSON.stringify({ id: "p1", title: "One long paper", notes: "n".repeat(30000), abstract: "a".repeat(9000) });
    const value = JSON.parse(fitToolResult(text, MAX));
    expect(value.id).toBe("p1");
    expect(value.title).toBe("One long paper");
    expect(JSON.stringify(value).length).toBeLessThanOrEqual(MAX);
    expect(value.notes.endsWith("…")).toBe(true);
  });

  it("falls back to cutting text that isn't JSON", () => {
    const fitted = fitToolResult("x".repeat(20000), MAX);
    expect(fitted.endsWith("…[truncated]")).toBe(true);
    expect(fitted.length).toBeLessThanOrEqual(MAX + 20);
  });
});
