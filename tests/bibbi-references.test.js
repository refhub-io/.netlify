// A paper's references for bibbi (refhub-io/refhub.io#447, slice 3): from Semantic Scholar, else parsed
// from the PDF's References section, each marked with the user's vaults it's already in.
import { describe, expect, it } from "vitest";
import { fakeDb } from "./bibbi-fake-db.js";
import { matchReferencesToVaults, parsePdfReferences } from "../src/bibbi/references.js";

describe("parsePdfReferences", () => {
  it("splits a numbered [n] list, pulling out the year and DOI", () => {
    const text = [
      "[p.12]",
      "REFERENCES",
      "[1] D. Archambault and H. C. Purchase. The mental map and memorability in dynamic graphs. In",
      "Proc. PacificVis, 2012. doi: 10.1109/PacificVis.2012.6183592",
      "[2] B. Bach, E. Pietriga, and J.-D. Fekete. GraphDiaries: Animated transitions. IEEE TVCG, 20(5),",
      "2014.",
    ].join("\n");
    expect(parsePdfReferences(text)).toEqual([
      { text: "D. Archambault and H. C. Purchase. The mental map and memorability in dynamic graphs. In Proc. PacificVis, 2012. doi: 10.1109/PacificVis.2012.6183592", year: 2012, doi: "10.1109/pacificvis.2012.6183592" },
      { text: "B. Bach, E. Pietriga, and J.-D. Fekete. GraphDiaries: Animated transitions. IEEE TVCG, 20(5), 2014.", year: 2014, doi: null },
    ]);
  });

  it("splits a '1.' numbered list too", () => {
    const text = "References\n1. Smith, J.: A study. Journal 3, 1–10 (2019)\n2. Doe, A.: Another study. In: Proc. X (2020)";
    expect(parsePdfReferences(text).map((r) => r.year)).toEqual([2019, 2020]);
  });

  it("splits an author-year list on lines that start a new entry", () => {
    const text = [
      "References",
      "Bertin, J. (1983). Semiology of graphics. University of",
      "Wisconsin Press.",
      "Cleveland, W. S., & McGill, R. (1984). Graphical perception. Journal of the",
      "American Statistical Association, 79, 531–554.",
    ].join("\n");
    expect(parsePdfReferences(text).map((r) => r.text)).toEqual([
      "Bertin, J. (1983). Semiology of graphics. University of Wisconsin Press.",
      "Cleveland, W. S., & McGill, R. (1984). Graphical perception. Journal of the American Statistical Association, 79, 531–554.",
    ]);
  });
});

describe("matchReferencesToVaults", () => {
  const db = () => fakeDb({
    vaults: [
      { id: "v1", user_id: "me", name: "graphs", bibbi_allowed: false, archived_at: null },
      { id: "v2", user_id: "other", name: "shared, allowed", bibbi_allowed: true, archived_at: null },
      { id: "v3", user_id: "other", name: "shared, not allowed", bibbi_allowed: false, archived_at: null },
    ],
    vault_shares: [
      { vault_id: "v2", shared_with_user_id: "me", role: "viewer" },
      { vault_id: "v3", shared_with_user_id: "me", role: "viewer" },
    ],
    vault_publications: [
      { id: "p1", vault_id: "v1", title: "The Mental Map and Memorability in Dynamic Graphs", doi: null },
      { id: "p2", vault_id: "v2", title: "Something else", doi: "10.1109/TVCG.2014.1" },
      { id: "p3", vault_id: "v3", title: "Graphical perception", doi: null },
    ],
  });

  it("marks references already in the vaults bibbi may read, by DOI or title", async () => {
    const refs = await matchReferencesToVaults(db(), "me", [
      { title: "The mental map and memorability in dynamic graphs", doi: null },
      { title: "GraphDiaries", doi: "10.1109/tvcg.2014.1" },
      { title: "Graphical perception", doi: null },
    ]);
    expect(refs.map((r) => r.in_vaults)).toEqual([
      [{ item_id: "p1", vault_id: "v1", vault: "graphs" }],
      [{ item_id: "p2", vault_id: "v2", vault: "shared, allowed" }],
      [],
    ]);
  });

  it("never matches a reference to the citing paper itself", async () => {
    const refs = await matchReferencesToVaults(db(), "me", [{ text: "D. Kahneman. Subjective probability. THE MENTAL MAP AND MEMORABILITY IN DYNAMIC GRAPHS 1974.", doi: null }], null, "p1");
    expect(refs[0].in_vaults).toEqual([]);
  });

  it("only matches in the vaults an API key is limited to", async () => {
    const refs = await matchReferencesToVaults(db(), "me", [{ title: "The mental map and memorability in dynamic graphs", doi: "10.1109/tvcg.2014.1" }], new Set(["v2"]));
    expect(refs[0].in_vaults).toEqual([{ item_id: "p2", vault_id: "v2", vault: "shared, allowed" }]);
  });

  it("matches a parsed PDF reference by the paper's title inside its text", async () => {
    const refs = await matchReferencesToVaults(db(), "me", [{ text: "D. Archambault. The mental map and memorability in dynamic graphs. In Proc. PacificVis, 2012.", doi: null }]);
    expect(refs[0].in_vaults).toEqual([{ item_id: "p1", vault_id: "v1", vault: "graphs" }]);
  });
});
