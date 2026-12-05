import { describe, it, expect, vi } from "vitest";

vi.mock("../../src/google-drive.js", async (importOriginal) => ({
  ...(await importOriginal()),
  completeGoogleDriveLink: vi.fn().mockRejectedValue(new Error("Invalid or expired Google Drive link state.")),
}));

const { handleGoogleDriveCallback } = await import("../../src/routes/google-drive.js");

describe("handleGoogleDriveCallback", () => {
  it("sends a failed link back to the storage settings with the error, instead of a 500", async () => {
    const res = await handleGoogleDriveCallback({}, { queryStringParameters: { state: "stale", code: "x" } });

    expect(res.statusCode).toBe(302);
    const location = new URL(res.headers.location);
    expect(location.pathname).toBe("/profile-edit");
    expect(location.searchParams.get("tab")).toBe("storage");
    expect(location.searchParams.get("gdrive")).toBe("error");
    // A code the web app knows, never the error's text (#12).
    expect(location.searchParams.get("gdrive_message")).toBe("oauth_error");
    expect(res.headers.location).not.toContain("expired");
  });

  it("asks for the state and the code it needs", async () => {
    expect((await handleGoogleDriveCallback({}, { queryStringParameters: null })).statusCode).toBe(400);
    expect((await handleGoogleDriveCallback({}, { queryStringParameters: { state: "s" } })).statusCode).toBe(400);
  });
});
