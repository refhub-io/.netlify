// Where bibbi gets a paper's text (refhub-io/refhub.io#447, slice 3): the user's own Drive copy, else
// the paper's PDF link; saved per user, paper and source for 7 days, extracted again when the Drive
// file changed.
import { describe, expect, it, vi } from "vitest";
import { fakeDb } from "./bibbi-fake-db.js";
import { loadPaperText, PdfReadError } from "../src/bibbi/pdfSource.js";

const USER = "user-1";
const ITEM = { id: "item-1", vault_id: "vault-1", original_publication_id: "pub-1", pdf_url: null };
const PAGES = ["1 INTRODUCTION\nWe study timelines in depth here, with plenty of words on the page.", "2 METHOD\nWe built a tool and tested it with people, again with plenty of words."];
const NOW = new Date("2026-12-23T12:00:00Z");

function deps(overrides = {}) {
  return {
    getDriveFileMetadataForUser: vi.fn(async () => ({ id: "file-1", size: "1000", trashed: false, modifiedTime: "2026-12-01T00:00:00Z" })),
    openDriveFileForUser: vi.fn(async () => new Response(new Uint8Array([37, 80, 68, 70]))),
    fetchPdfSourceBuffer: vi.fn(async () => Buffer.from([37, 80, 68, 70])),
    extractPages: vi.fn(async () => PAGES),
    now: () => NOW,
    ...overrides,
  };
}
const asset = (overrides = {}) => ({ user_id: USER, vault_publication_id: ITEM.id, publication_id: null, storage_provider: "google_drive", status: "stored", stored_file_id: "file-1", stored_pdf_url: "https://drive.google.com/file/d/file-1/view", ...overrides });

describe("loadPaperText", () => {
  it("reads the user's own Drive copy, splits it into sections and saves it", async () => {
    const db = fakeDb({ publication_pdf_assets: [asset()] });
    const d = deps();
    const text = await loadPaperText({ admin: db, userId: USER, item: ITEM, deps: d });
    expect(text).toMatchObject({ source: "drive", page_count: 2, text_layer: true });
    expect(text.sections.map((s) => s.title)).toEqual(["1 INTRODUCTION", "2 METHOD"]);
    expect(d.openDriveFileForUser).toHaveBeenCalledWith(db, USER, "file-1");
    expect(db.tables.bibbi_pdf_texts).toHaveLength(1);
    expect(db.tables.bibbi_pdf_texts[0]).toMatchObject({ user_id: USER, vault_publication_id: ITEM.id, source: "drive:file-1", source_version: "2026-12-01T00:00:00Z" });
  });

  it("uses the library paper's Drive copy when the vault copy has none", async () => {
    const db = fakeDb({ publication_pdf_assets: [asset({ vault_publication_id: null, publication_id: "pub-1", stored_file_id: "file-lib" })] });
    const d = deps();
    await loadPaperText({ admin: db, userId: USER, item: ITEM, deps: d });
    expect(d.openDriveFileForUser).toHaveBeenCalledWith(db, USER, "file-lib");
  });

  it("with copies of the paper in other vaults too, still uses the library copy (refhub's PGRST116 on 'Bayes Factors')", async () => {
    // Vault copies carry the paper's id as well as their own vault item's: the fallback by paper must
    // not pick them up, or it finds several rows and PostgREST refuses.
    const db = fakeDb({ publication_pdf_assets: [
      asset({ vault_publication_id: null, publication_id: "pub-1", stored_file_id: "file-lib" }),
      asset({ vault_publication_id: "item-in-another-vault", publication_id: "pub-1", stored_file_id: "file-other" }),
    ] });
    const d = deps();
    await loadPaperText({ admin: db, userId: USER, item: ITEM, deps: d });
    expect(d.openDriveFileForUser).toHaveBeenCalledWith(db, USER, "file-lib");
  });

  it("answers from the saved text without downloading again, while the Drive file is unchanged and the text is under 7 days old", async () => {
    const db = fakeDb({ publication_pdf_assets: [asset()] });
    await loadPaperText({ admin: db, userId: USER, item: ITEM, deps: deps() });
    const again = deps();
    const text = await loadPaperText({ admin: db, userId: USER, item: ITEM, deps: again });
    expect(again.openDriveFileForUser).not.toHaveBeenCalled();
    expect(again.extractPages).not.toHaveBeenCalled();
    expect(text.sections).toHaveLength(2);
  });

  it("extracts again when the Drive file changed, replacing the saved row", async () => {
    const db = fakeDb({ publication_pdf_assets: [asset()] });
    await loadPaperText({ admin: db, userId: USER, item: ITEM, deps: deps() });
    const changed = deps({ getDriveFileMetadataForUser: vi.fn(async () => ({ id: "file-1", size: "1000", trashed: false, modifiedTime: "2026-12-20T00:00:00Z" })) });
    await loadPaperText({ admin: db, userId: USER, item: ITEM, deps: changed });
    expect(changed.extractPages).toHaveBeenCalled();
    expect(db.tables.bibbi_pdf_texts).toHaveLength(1);
    expect(db.tables.bibbi_pdf_texts[0].source_version).toBe("2026-12-20T00:00:00Z");
  });

  it("extracts again when the saved text is older than 7 days", async () => {
    const db = fakeDb({ publication_pdf_assets: [asset()] });
    await loadPaperText({ admin: db, userId: USER, item: ITEM, deps: deps({ now: () => new Date("2026-12-10T00:00:00Z") }) });
    const later = deps();
    await loadPaperText({ admin: db, userId: USER, item: ITEM, deps: later });
    expect(later.extractPages).toHaveBeenCalled();
  });

  it("falls back to the paper's PDF link when there's no Drive copy", async () => {
    const db = fakeDb();
    const d = deps();
    const text = await loadPaperText({ admin: db, userId: USER, item: { ...ITEM, pdf_url: "https://arxiv.org/pdf/2101.00001" }, deps: d });
    expect(text.source).toBe("link");
    expect(d.fetchPdfSourceBuffer).toHaveBeenCalledWith(expect.objectContaining({ sourceUrl: "https://arxiv.org/pdf/2101.00001" }));
    expect(String(db.tables.bibbi_pdf_texts[0].source)).toMatch(/^url:[0-9a-f]{16}$/);
  });

  it("falls back to the link when Drive isn't linked", async () => {
    const db = fakeDb({ publication_pdf_assets: [asset()] });
    const notLinked = Object.assign(new Error("not linked"), { code: "google_drive_not_linked" });
    const d = deps({ getDriveFileMetadataForUser: vi.fn(async () => { throw notLinked; }) });
    const text = await loadPaperText({ admin: db, userId: USER, item: { ...ITEM, pdf_url: "https://example.org/p.pdf" }, deps: d });
    expect(text.source).toBe("link");
  });

  it("says Drive isn't linked when that's the only copy", async () => {
    const db = fakeDb({ publication_pdf_assets: [asset()] });
    const d = deps({ getDriveFileMetadataForUser: vi.fn(async () => { throw Object.assign(new Error("x"), { code: "google_drive_not_linked" }); }) });
    await expect(loadPaperText({ admin: db, userId: USER, item: ITEM, deps: d })).rejects.toMatchObject({ code: "google_drive_not_linked" });
  });

  it("refuses a Drive file over 20 MB without downloading it", async () => {
    const db = fakeDb({ publication_pdf_assets: [asset()] });
    const d = deps({ getDriveFileMetadataForUser: vi.fn(async () => ({ id: "file-1", size: String(25 * 1024 * 1024), trashed: false, modifiedTime: "x" })) });
    await expect(loadPaperText({ admin: db, userId: USER, item: ITEM, deps: d })).rejects.toMatchObject({ code: "pdf_too_large" });
    expect(d.openDriveFileForUser).not.toHaveBeenCalled();
  });

  it("says the PDF isn't reachable when only another member has a copy", async () => {
    const db = fakeDb({ publication_pdf_assets: [asset({ user_id: "someone-else" })] });
    const error = await loadPaperText({ admin: db, userId: USER, item: ITEM, deps: deps() }).catch((e) => e);
    expect(error).toBeInstanceOf(PdfReadError);
    expect(error.code).toBe("pdf_not_reachable");
  });

  it("says there's no PDF when there's none at all", async () => {
    await expect(loadPaperText({ admin: fakeDb(), userId: USER, item: ITEM, deps: deps() })).rejects.toMatchObject({ code: "no_pdf" });
  });

  it("saves a scan as having no text layer", async () => {
    const db = fakeDb({ publication_pdf_assets: [asset()] });
    const text = await loadPaperText({ admin: db, userId: USER, item: ITEM, deps: deps({ extractPages: vi.fn(async () => ["", " "]) }) });
    expect(text.text_layer).toBe(false);
  });
});

describe("deleteExpiredPdfTexts", () => {
  it("deletes saved text older than 7 days, and keeps the rest", async () => {
    const { deleteExpiredPdfTexts } = await import("../src/bibbi/pdfSource.js");
    const db = fakeDb({ bibbi_pdf_texts: [
      { id: "old", created_at: "2026-12-15T11:59:00.000Z" },
      { id: "new", created_at: "2026-12-20T00:00:00.000Z" },
    ] });
    expect(await deleteExpiredPdfTexts(db, NOW)).toBe(1);
    expect(db.tables.bibbi_pdf_texts.map((r) => r.id)).toEqual(["new"]);
  });
});
