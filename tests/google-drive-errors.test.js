import { describe, expect, it } from "vitest";

const { googleErrorCode } = await import("../src/google-drive.js");

describe("googleErrorCode", () => {
  it("keeps an OAuth endpoint's string error code", () => {
    expect(googleErrorCode({ error: "invalid_grant", error_description: "Token has been expired or revoked." }, "google_drive_token_refresh"))
      .toBe("invalid_grant");
  });

  it("gives a Drive API error object a code string, not the object", () => {
    const driveError = { error: { code: 404, message: "File not found: abc.", errors: [{ reason: "notFound" }] } };
    expect(googleErrorCode(driveError, "google_drive_request")).toBe("google_drive_request_failed");
    expect(googleErrorCode(driveError, "google_drive_upload")).toBe("google_drive_upload_failed");
  });

  it("falls back for an empty or unparseable body", () => {
    expect(googleErrorCode(null, "google_drive_request")).toBe("google_drive_request_failed");
    expect(googleErrorCode({}, "google_drive_request")).toBe("google_drive_request_failed");
    expect(googleErrorCode({ error: "" }, "google_drive_request")).toBe("google_drive_request_failed");
  });
});
