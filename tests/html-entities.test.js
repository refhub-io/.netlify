import { afterEach, describe, expect, it, vi } from "vitest";
import { decodeHtmlEntities } from "../src/htmlEntities.js";
import { fetchSemanticScholarCitations, fetchSemanticScholarDoiMetadata } from "../src/semantic-scholar.js";
import { normalizePaperFromWork } from "../src/openalex.js";
import { cleanAbstract, fetchFromCrossRef } from "../src/routes/import.js";

// Providers send HTML entities in plain-text fields: Semantic Scholar's venue for
// 10.1016/j.ipm.2026.105297 is "Information Processing &amp; Management". They're decoded where
// outside data enters refhub (refhub-io/refhub.io#493).
const json = (body) => vi.fn(async () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } }));
afterEach(() => vi.unstubAllGlobals());

describe("decodeHtmlEntities", () => {
  it("decodes named and numeric entities", () => {
    expect(decodeHtmlEntities("Information Processing &amp; Management")).toBe("Information Processing & Management");
    expect(decodeHtmlEntities("&lt;x&gt; &quot;q&quot; &#39;s&#x27; &apos;a&apos;")).toBe("<x> \"q\" 's' 'a'");
    expect(decodeHtmlEntities("Jos&eacute; G&ouml;del &#233;&#xE9; a&nbsp;b &ndash; &mdash;")).toBe("José Gödel éé a\u00a0b – —");
  });

  it("decodes once, and leaves what isn't an entity", () => {
    expect(decodeHtmlEntities("&amp;amp;")).toBe("&amp;");
    expect(decodeHtmlEntities("AT&T & co; &notanentity; &#xZZ;")).toBe("AT&T & co; &notanentity; &#xZZ;");
    expect(decodeHtmlEntities(null)).toBeNull();
  });
});

describe("providers' text comes through decoded", () => {
  it("Semantic Scholar papers (citations, references, recommendations)", async () => {
    vi.stubGlobal("fetch", json({ data: [{ citingPaper: { paperId: "p", title: "Sarcasm &amp; reviews", venue: "Information Processing &amp; Management", abstract: "a &lt; b", authors: [{ authorId: "1", name: "Jos&eacute; P" }] } }] }));
    const [paper] = await fetchSemanticScholarCitations({ seedPaperId: "s", limit: 5 });
    expect(paper).toMatchObject({ title: "Sarcasm & reviews", venue: "Information Processing & Management", abstract: "a < b", authors: [{ name: "José P" }] });
  });

  it("Semantic Scholar DOI metadata", async () => {
    vi.stubGlobal("fetch", json({ title: "A &amp; B", venue: "Information Processing &amp; Management", abstract: "x &gt; y", authors: [{ name: "Jos&eacute; P" }], year: 2026 }));
    const meta = await fetchSemanticScholarDoiMetadata({ doi: "10.1016/j.ipm.2026.105297" });
    expect(meta).toMatchObject({ title: "A & B", journal: "Information Processing & Management", abstract: "x > y", authors: ["José P"] });
  });

  it("OpenAlex works", () => {
    const paper = normalizePaperFromWork({ id: "https://openalex.org/W1", title: "A &amp; B", primary_location: { source: { display_name: "Information Processing &amp; Management" } }, authorships: [] });
    expect(paper).toMatchObject({ title: "A & B", venue: "Information Processing & Management" });
  });

  it("CrossRef records", async () => {
    vi.stubGlobal("fetch", json({ message: { title: ["Text &amp; context"], "container-title": ["Information Processing &amp; Management"], author: [{ given: "Jos&eacute;", family: "P" }], abstract: "<jats:p>a &lt; b</jats:p>" } }));
    const meta = await fetchFromCrossRef("10.1/x");
    expect(meta).toMatchObject({ title: "Text & context", journal: "Information Processing & Management", authors: ["José P"], abstract: "a < b" });
  });

  it("abstracts: markup is dropped before entities are decoded", () => {
    expect(cleanAbstract("<jats:p>&lt;b&gt; stays text</jats:p>")).toBe("<b> stays text");
  });
});
