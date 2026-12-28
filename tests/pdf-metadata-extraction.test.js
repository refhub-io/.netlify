import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { extractPdfMetadataFromBuffer } from "../src/google-drive.js";

// Runs the real pdf-parse on a real one-page PDF (printed by Chromium from three lines of text).
// A pdf-parse whose API the code doesn't match reads no text, and extraction silently returns
// nothing, because the call's errors are caught: pdf-parse 2 did exactly that (#154).
const pdf = readFileSync(new URL("./fixtures/sample-paper.pdf", import.meta.url));

describe("extractPdfMetadataFromBuffer (real pdf-parse)", () => {
  it("reads a PDF's first page: its text, DOI and year", async () => {
    const meta = await extractPdfMetadataFromBuffer(pdf);
    expect(meta.firstPageText).toContain("Visual Analytics of Sense Making");
    expect(meta.doi.toLowerCase()).toBe("10.1109/tvcg.2015.2467591");
    expect(meta.year).toBe(2015);
  });
});
