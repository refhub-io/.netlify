import { describe, expect, it } from "vitest";

const { toSafeErrorResponse } = await import("../functions/api-v1.js");

const body = (res) => JSON.parse(res.body);

describe("toSafeErrorResponse", () => {
  it("answers 409 for a Google Drive action on an account without Drive linked, not 500", () => {
    const error = Object.assign(new Error("Google Drive is not linked for this account."), { code: "google_drive_not_linked" });
    const res = toSafeErrorResponse(error, "req-1");
    expect(res.statusCode).toBe(409);
    expect(body(res).error).toMatchObject({ code: "google_drive_not_linked", message: "Google Drive is not linked for this account." });
  });

  it("still answers 400 for invalid tag ids and 500 for anything unknown", () => {
    expect(toSafeErrorResponse(Object.assign(new Error("bad"), { code: "invalid_tag_ids" }), "r").statusCode).toBe(400);
    const unknown = toSafeErrorResponse(new Error("boom: secret detail"), "r");
    expect(unknown.statusCode).toBe(500);
    expect(unknown.body).not.toContain("secret detail");
  });
});
