// bibbi reads PDFs (refhub-io/refhub.io#447, slice 3): the outline, text and references routes.
import { describe, expect, it, vi } from "vitest";
import { fakeDb } from "../bibbi-fake-db.js";
import { handlePaperReferences, handlePdfOutline, handlePdfText } from "../../src/routes/pdf-reading.js";
import { PdfReadError } from "../../src/bibbi/pdfSource.js";
import { cleanPages, findSections } from "../../src/bibbi/pdfText.js";
import { makeApiKeyPrincipal, makeContext, makeEvent, parseBody } from "../helpers.js";
import { expectRouteOutput } from "../helpers/output.js";

const CTX = makeContext();
const principal = makeApiKeyPrincipal({ userId: "me" });
const pages = cleanPages([
  "Front\n1 INTRODUCTION\nWhy timelines matter, said at enough length to count as a page of text.",
  "2 EVALUATION\nTwelve people used it, said at enough length to count as a page of text.\nREFERENCES\n[1] A. Author. A cited paper title. 2020.\n[2] B. Author. Another cited work. 2021.",
]);
const TEXT = { source: "drive", page_count: 2, text_layer: true, pages, sections: findSections(pages) };
const db = (item = {}) => fakeDb({
  vaults: [{ id: "v1", user_id: "me", name: "graphs", visibility: "private", archived_at: null, bibbi_allowed: false }],
  vault_shares: [],
  vault_publications: [{ id: "i1", vault_id: "v1", original_publication_id: null, pdf_url: null, doi: null, title: "A paper", ...item }, { id: "i2", vault_id: "v1", title: "A cited paper title", doi: null }],
});

describe("GET …/pdf/outline", () => {
  it("lists the paper's sections, without their internal positions", async () => {
    const res = await handlePdfOutline(db(), principal, CTX, "v1", "i1", { loadPaperText: vi.fn(async () => TEXT) });
    expect(res.statusCode).toBe(200);
    expectRouteOutput("handlePdfOutline", res);
    expectRouteOutput("handlePdfOutline", res);
    const { data } = parseBody(res);
    expect(data).toMatchObject({ item_id: "i1", source: "drive", pages: 2, text_layer: true });
    expect(data.sections.map((s) => s.title)).toEqual(["Front matter", "1 INTRODUCTION", "2 EVALUATION", "REFERENCES"]);
    expect(Object.keys(data.sections[0]).sort()).toEqual(["chars", "id", "level", "pages", "title"]);
  });

  it("explains why a PDF can't be read", async () => {
    const res = await handlePdfOutline(db(), principal, CTX, "v1", "i1", { loadPaperText: vi.fn(async () => { throw new PdfReadError("pdf_not_reachable", "in another member's Drive"); }) });
    expect(res.statusCode).toBe(409);
    expect(parseBody(res).error.code).toBe("pdf_not_reachable");
  });

  it("refuses a paper outside the vault, and a vault the caller can't read", async () => {
    expect((await handlePdfOutline(db(), principal, CTX, "v1", "nope", { loadPaperText: vi.fn() })).statusCode).toBe(404);
    expect((await handlePdfOutline(db(), makeApiKeyPrincipal({ userId: "stranger" }), CTX, "v1", "i1", { loadPaperText: vi.fn() })).statusCode).toBe(403);
  });
});

describe("GET …/pdf/text", () => {
  const evaluation = TEXT.sections.find((s) => s.title === "2 EVALUATION");

  it("reads a section with page markers", async () => {
    const res = await handlePdfText(db(), principal, CTX, "v1", "i1", makeEvent({ query: { section: evaluation.id } }), { loadPaperText: vi.fn(async () => TEXT) });
    expect(res.statusCode).toBe(200);
    expectRouteOutput("handlePdfText", res);
    expectRouteOutput("handlePdfText", res);
    expect(parseBody(res).data).toMatchObject({ title: "2 EVALUATION", part: 1, next_part: null });
    expect(parseBody(res).data.text).toContain("[p.2]\n2 EVALUATION");
  });

  it("reads a range of pages", async () => {
    const res = await handlePdfText(db(), principal, CTX, "v1", "i1", makeEvent({ query: { pages: "1-2" } }), { loadPaperText: vi.fn(async () => TEXT) });
    expect(parseBody(res).data.text).toMatch(/\[p\.1\][\s\S]*\[p\.2\]/);
  });

  it("asks for a section or pages, and explains an unknown section or a scan", async () => {
    expect((await handlePdfText(db(), principal, CTX, "v1", "i1", makeEvent(), { loadPaperText: vi.fn() })).statusCode).toBe(400);
    const unknown = await handlePdfText(db(), principal, CTX, "v1", "i1", makeEvent({ query: { section: "s99" } }), { loadPaperText: vi.fn(async () => TEXT) });
    expect([unknown.statusCode, parseBody(unknown).error.code]).toEqual([404, "section_not_found"]);
    const scan = await handlePdfText(db(), principal, CTX, "v1", "i1", makeEvent({ query: { pages: "1" } }), { loadPaperText: vi.fn(async () => ({ ...TEXT, text_layer: false })) });
    expect([scan.statusCode, parseBody(scan).error.code]).toEqual([422, "no_text_layer"]);
  });
});

describe("GET …/references", () => {
  const s2 = (papers) => vi.fn(async () => ({ statusCode: 200, headers: {}, body: JSON.stringify({ data: papers }) }));

  it("asks Semantic Scholar by DOI, and marks references already in the vaults", async () => {
    const fetchReferences = s2([{ title: "A cited paper title", year: 2020, authors: [{ name: "A. Author" }], external_ids: { DOI: "10.1/x" } }, { title: "Unknown work", year: 2019, authors: [], external_ids: {} }]);
    const res = await handlePaperReferences(db({ doi: "https://doi.org/10.9/abc" }), principal, CTX, "v1", "i1", { fetchReferences, loadPaperText: vi.fn() });
    expect(fetchReferences).toHaveBeenCalledWith(CTX, principal, expect.anything(), "DOI:10.9/abc");
    const { data } = parseBody(res);
    expect(data).toMatchObject({ source: "semantic_scholar", total: 2, truncated: false });
    expect(data.references[0]).toMatchObject({ title: "A cited paper title", authors: ["A. Author"], doi: "10.1/x", in_vaults: [{ item_id: "i2", vault_id: "v1", vault: "graphs" }] });
    expect(data.references[1].in_vaults).toEqual([]);
  });

  it("doesn't reveal papers in vaults outside an API key's limits", async () => {
    const fetchReferences = s2([{ title: "A cited paper title", external_ids: {} }]);
    const twoVaults = db({ doi: "10.9/abc" });
    twoVaults.tables.vaults.push({ id: "v9", user_id: "me", name: "secret", visibility: "private", archived_at: null, bibbi_allowed: false });
    twoVaults.tables.vault_publications.push({ id: "i9", vault_id: "v9", title: "A cited paper title", doi: null });
    const limited = makeApiKeyPrincipal({ userId: "me", restrictedVaultIds: new Set(["v1"]) });
    const res = await handlePaperReferences(twoVaults, limited, CTX, "v1", "i1", { fetchReferences, loadPaperText: vi.fn() });
    expect(parseBody(res).data.references[0].in_vaults.map((v) => v.vault_id)).toEqual(["v1"]);
  });

  it("asks for an arXiv DOI by its arXiv id, which Semantic Scholar knows", async () => {
    const fetchReferences = s2([{ title: "Some work", external_ids: {} }]);
    await handlePaperReferences(db({ doi: "10.48550/arXiv.2205.14135" }), principal, CTX, "v1", "i1", { fetchReferences, loadPaperText: vi.fn() });
    expect(fetchReferences).toHaveBeenCalledWith(CTX, principal, expect.anything(), "ARXIV:2205.14135");
  });

  it("tries the title when Semantic Scholar doesn't know the DOI", async () => {
    const fetchReferences = vi.fn(async (_c, _p, _s, id) => (id.startsWith("DOI:")
      ? { statusCode: 404, headers: {}, body: JSON.stringify({ error: { code: "paper_not_found" } }) }
      : { statusCode: 200, headers: {}, body: JSON.stringify({ data: [{ title: "Found by title", external_ids: {} }] }) }));
    const lookupPaper = vi.fn(async () => "S2-9");
    const res = await handlePaperReferences(db({ doi: "10.9/unknown" }), principal, CTX, "v1", "i1", { fetchReferences, lookupPaper, loadPaperText: vi.fn() });
    expect(lookupPaper).toHaveBeenCalledWith("A paper");
    expect(parseBody(res).data).toMatchObject({ source: "semantic_scholar", references: [{ title: "Found by title" }] });
  });

  it("looks the paper up by title when it has no DOI", async () => {
    const lookupPaper = vi.fn(async () => "S2-123");
    const fetchReferences = s2([{ title: "Some work", external_ids: {} }]);
    await handlePaperReferences(db(), principal, CTX, "v1", "i1", { lookupPaper, fetchReferences, loadPaperText: vi.fn() });
    expect(lookupPaper).toHaveBeenCalledWith("A paper");
    expect(fetchReferences).toHaveBeenCalledWith(CTX, principal, expect.anything(), "S2-123");
  });

  it("falls back to the PDF's References section when Semantic Scholar has nothing", async () => {
    const res = await handlePaperReferences(db({ doi: "10.9/abc" }), principal, CTX, "v1", "i1", { fetchReferences: s2([]), lookupPaper: vi.fn(async () => null), loadPaperText: vi.fn(async () => TEXT) });
    const { data } = parseBody(res);
    expect(data.source).toBe("pdf");
    expect(data.references.map((r) => r.year)).toEqual([2020, 2021]);
    expect(data.references[0].in_vaults).toEqual([{ item_id: "i2", vault_id: "v1", vault: "graphs" }]);
  });

  it("says there are no references when neither source has any", async () => {
    const res = await handlePaperReferences(db(), principal, CTX, "v1", "i1", { lookupPaper: vi.fn(async () => null), loadPaperText: vi.fn(async () => { throw new PdfReadError("no_pdf", "no PDF"); }) });
    expect([res.statusCode, parseBody(res).error.code]).toEqual([404, "no_references"]);
  });
});
