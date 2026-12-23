import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const DRIVE_ENV = {
  GOOGLE_DRIVE_CLIENT_ID: "client",
  GOOGLE_DRIVE_CLIENT_SECRET: "secret",
  GOOGLE_DRIVE_REDIRECT_URI: "http://localhost/callback",
  GOOGLE_DRIVE_STATE_SECRET: "state-secret",
  GOOGLE_DRIVE_TOKEN_SECRET: "token-secret",
};

const drive = vi.hoisted(() => ({ metadata: vi.fn(), open: vi.fn() }));
vi.mock("../src/google-drive.js", async (importOriginal) => ({
  ...(await importOriginal()),
  getDriveFileMetadataForUser: drive.metadata,
  openDriveFileForUser: drive.open,
}));

const {
  MAX_STREAMED_PDF_BYTES,
  PDF_CONTENT_TICKET_TTL_MS,
  createPdfContentTicket,
  driveFileIdOf,
  verifyPdfContentTicket,
} = await import("../src/google-drive.js");
const { handleGetItemPdfContent } = await import("../src/routes/pdf.js");
const { default: pdfContent, downloadFilename } = await import("../functions/pdf-content.mjs");
const { makeApiKeyPrincipal, makeContext, makeMockSupabaseMulti, makeMockVault, parseBody } = await import("./helpers.js");

const FILE_ID = "1AbCdEfGhIjKlMnOpQrStUv";
const CTX = makeContext();
const saved = {};

beforeEach(() => {
  for (const [key, value] of Object.entries(DRIVE_ENV)) {
    saved[key] = process.env[key];
    process.env[key] = value;
  }
  drive.metadata.mockReset();
  drive.open.mockReset();
});
afterEach(() => {
  for (const key of Object.keys(DRIVE_ENV)) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
});

describe("PDF content tickets", () => {
  it("round-trips one file of one user", () => {
    const ticket = createPdfContentTicket({ userId: "u1", fileId: FILE_ID, filename: "a.pdf" });
    expect(verifyPdfContentTicket(ticket)).toEqual({ userId: "u1", fileId: FILE_ID, filename: "a.pdf" });
  });

  it("expires after a minute", () => {
    const now = Date.now();
    const ticket = createPdfContentTicket({ userId: "u1", fileId: FILE_ID }, now);
    expect(verifyPdfContentTicket(ticket, now + PDF_CONTENT_TICKET_TTL_MS - 1)).not.toBeNull();
    expect(verifyPdfContentTicket(ticket, now + PDF_CONTENT_TICKET_TTL_MS + 1)).toBeNull();
  });

  it("refuses a changed payload, a changed signature, another secret and garbage", () => {
    const ticket = createPdfContentTicket({ userId: "u1", fileId: FILE_ID });
    const [payload, signature] = ticket.split(".");
    const otherPayload = Buffer.from(JSON.stringify({ u: "u2", f: FILE_ID, n: null, e: Date.now() + 60000 })).toString("base64url");
    expect(verifyPdfContentTicket(`${otherPayload}.${signature}`)).toBeNull();
    expect(verifyPdfContentTicket(`${payload}.${signature.slice(0, -2)}AA`)).toBeNull();
    process.env.GOOGLE_DRIVE_STATE_SECRET = "another-secret";
    expect(verifyPdfContentTicket(ticket)).toBeNull();
    for (const bad of ["", "x", "a.b.c", null, "a".repeat(3000)]) expect(verifyPdfContentTicket(bad)).toBeNull();
  });
});

describe("driveFileIdOf", () => {
  it("takes the stored file id, or the id in the Drive URL", () => {
    expect(driveFileIdOf({ stored_file_id: FILE_ID })).toBe(FILE_ID);
    expect(driveFileIdOf({ stored_pdf_url: `https://drive.google.com/file/d/${FILE_ID}/view` })).toBe(FILE_ID);
    expect(driveFileIdOf({ stored_pdf_url: `https://drive.google.com/open?id=${FILE_ID}` })).toBe(FILE_ID);
    expect(driveFileIdOf({ stored_pdf_url: "https://example.org/paper.pdf" })).toBeNull();
    expect(driveFileIdOf(null)).toBeNull();
  });
});

describe("GET /vaults/:vaultId/items/:itemId/pdf/content", () => {
  const supabaseWith = ({ item = { id: "i1", original_publication_id: "p1" }, vaultAsset = null, paperAsset = null } = {}) =>
    makeMockSupabaseMulti({
      vaults: [{ data: makeMockVault({ id: "v1" }), error: null }],
      readable_vault_publications: [{ data: item, error: null }],
      publication_pdf_assets: [{ data: vaultAsset, error: null }, { data: paperAsset, error: null }],
    });
  const get = (supabase) => handleGetItemPdfContent(supabase, makeApiKeyPrincipal(), CTX, "v1", "i1");

  it("redirects to a one-minute link for the caller's own Drive PDF", async () => {
    drive.metadata.mockResolvedValue({ id: FILE_ID, name: "Attention.pdf", size: "123456", trashed: false });
    const res = await get(supabaseWith({ vaultAsset: { stored_file_id: FILE_ID, stored_pdf_url: null } }));

    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toMatch(/^\/pdf-content\/[\w-]+\.[\w-]+$/);
    const body = parseBody(res).data;
    expect(body).toMatchObject({ url: res.headers.location, expires_in: 60, filename: "Attention.pdf", size_bytes: 123456 });
    expect(verifyPdfContentTicket(res.headers.location.split("/").pop())).toMatchObject({ fileId: FILE_ID, userId: makeApiKeyPrincipal().userId });
    // The Drive token stays on the server.
    expect(res.body).not.toMatch(/access_token|ya29/);
  });

  it("falls back to the paper's own PDF", async () => {
    drive.metadata.mockResolvedValue({ size: "10" });
    const res = await get(supabaseWith({ paperAsset: { stored_file_id: null, stored_pdf_url: `https://drive.google.com/file/d/${FILE_ID}/view` } }));
    expect(res.statusCode).toBe(302);
  });

  it("404s an item without a PDF of the caller's, a missing item, and a trashed or deleted file", async () => {
    expect((await get(supabaseWith())).statusCode).toBe(404);
    expect(parseBody(await get(supabaseWith({ item: null }))).error.code).toBe("item_not_found");
    drive.metadata.mockResolvedValueOnce({ trashed: true, size: "10" });
    expect(parseBody(await get(supabaseWith({ vaultAsset: { stored_file_id: FILE_ID } }))).error.code).toBe("pdf_not_found");
    drive.metadata.mockRejectedValueOnce(Object.assign(new Error("File not found"), { status: 404 }));
    expect(parseBody(await get(supabaseWith({ vaultAsset: { stored_file_id: FILE_ID } }))).error.code).toBe("pdf_not_found");
  });

  it("413s a PDF over the streaming limit, with its Drive link", async () => {
    drive.metadata.mockResolvedValue({ size: String(MAX_STREAMED_PDF_BYTES + 1) });
    const res = await get(supabaseWith({ vaultAsset: { stored_file_id: FILE_ID, stored_pdf_url: "https://drive.google.com/file/d/x/view" } }));
    expect(res.statusCode).toBe(413);
    expect(parseBody(res).error).toMatchObject({ code: "pdf_too_large", details: { drive_pdf_url: "https://drive.google.com/file/d/x/view" } });
  });

  it("409s when the caller's Drive isn't linked", async () => {
    drive.metadata.mockRejectedValue(Object.assign(new Error("not linked"), { code: "google_drive_not_linked" }));
    expect((await get(supabaseWith({ vaultAsset: { stored_file_id: FILE_ID } }))).statusCode).toBe(409);
  });

  it("respects vault access", async () => {
    const principal = makeApiKeyPrincipal({ restrictedVaultIds: new Set(["other"]) });
    const res = await handleGetItemPdfContent(supabaseWith(), principal, CTX, "v1", "i1");
    expect(res.statusCode).toBe(403);
    expect(drive.metadata).not.toHaveBeenCalled();
  });
});

describe("the streaming function", () => {
  const request = (ticket, method = "GET") => new Request(`https://api.example/pdf-content/${ticket}`, { method });
  const pdf = () => new Response(new Blob(["%PDF-1.7 test"]).stream(), { status: 200, headers: { "content-type": "application/pdf", "content-length": "13" } });

  it("streams the file with the user's token, as an attachment", async () => {
    drive.open.mockResolvedValue(pdf());
    const ticket = createPdfContentTicket({ userId: "u1", fileId: FILE_ID, filename: 'Attention "is" all/you need' });
    const res = await pdfContent(request(ticket));

    expect(res.status).toBe(200);
    expect(drive.open).toHaveBeenCalledWith(expect.anything(), "u1", FILE_ID);
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="Attention is allyou need.pdf"');
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.text()).toBe("%PDF-1.7 test");
  });

  it("410s an expired or forged link without touching Drive", async () => {
    const expired = createPdfContentTicket({ userId: "u1", fileId: FILE_ID }, Date.now() - 2 * PDF_CONTENT_TICKET_TTL_MS);
    expect((await pdfContent(request(expired))).status).toBe(410);
    expect((await pdfContent(request("forged.link"))).status).toBe(410);
    expect(drive.open).not.toHaveBeenCalled();
  });

  it("maps Drive's answers", async () => {
    const ticket = createPdfContentTicket({ userId: "u1", fileId: FILE_ID });
    drive.open.mockResolvedValueOnce(new Response("nope", { status: 404 }));
    expect((await pdfContent(request(ticket))).status).toBe(404);
    drive.open.mockResolvedValueOnce(new Response("nope", { status: 500 }));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await pdfContent(request(ticket))).status).toBe(502);
    drive.open.mockRejectedValueOnce(Object.assign(new Error("x"), { code: "google_drive_not_linked" }));
    expect((await pdfContent(request(ticket))).status).toBe(409);
  });

  it("answers HEAD without a body, and refuses other methods", async () => {
    drive.open.mockResolvedValue(pdf());
    const ticket = createPdfContentTicket({ userId: "u1", fileId: FILE_ID });
    const head = await pdfContent(request(ticket, "HEAD"));
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe("13");
    expect((await pdfContent(request(ticket, "POST"))).status).toBe(405);
  });
});

describe("downloadFilename", () => {
  it("keeps it to a safe ASCII .pdf name", () => {
    expect(downloadFilename("Ünïcode name")).toBe("ncode name.pdf");
    expect(downloadFilename("../../etc/passwd")).toBe("....etcpasswd.pdf");
    expect(downloadFilename(null)).toBe("paper.pdf");
    expect(downloadFilename("a.PDF")).toBe("a.PDF");
  });
});
