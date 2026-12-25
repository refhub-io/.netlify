import { readFileSync } from "node:fs";
import { describe, it, expect } from "vitest";
import { parseBibtex } from "../src/bibtex.js";

// Shared with refhub.io (src/lib/bibtex-import-golden.json): both parsers must read these the same
// way (refhub-io/refhub.io#492).
const golden = JSON.parse(readFileSync(new URL("./fixtures/bibtex-import-golden.json", import.meta.url), "utf8"));

describe("BibTeX import golden file (shared with refhub.io)", () => {
  for (const testCase of golden.cases) {
    it(testCase.name, () => {
      const [entry] = parseBibtex(testCase.bibtex);
      expect(entry).toBeDefined();
      expect(entry.pages ?? null).toBe(testCase.expected.pages);
      expect(entry.keywords ?? null).toEqual(testCase.expected.keywords);
      expect(entry.type ?? null).toBe(testCase.expected.type);
      for (const name of testCase.expected.notSkipped ?? []) expect(entry.skipped_fields).not.toContain(name);
    });
  }
});
