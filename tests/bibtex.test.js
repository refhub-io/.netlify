import { describe, it, expect } from "vitest";
import { parseBibtex } from "../src/bibtex.js";

const SAMPLE_BIBTEX = `
@article{smith2023ml,
  title = {Deep Learning in Practice},
  author = {Alice Smith and Bob Jones},
  year = {2023},
  journal = {Nature},
  volume = {12},
  number = {3},
  pages = {100--120},
  doi = {10.1/example},
  keywords = {machine learning, deep learning}
}

@inproceedings{doe2022conf,
  title = {Conference Proceedings},
  author = {Jane Doe},
  year = {2022},
  booktitle = {ICML 2022}
}
`;

describe("parseBibtex", () => {
  it("returns empty array for empty string", () => {
    expect(parseBibtex("")).toEqual([]);
  });

  it("returns empty array for string with no entries", () => {
    expect(parseBibtex("% just a comment\n")).toEqual([]);
  });

  it("parses the number of entries correctly", () => {
    const result = parseBibtex(SAMPLE_BIBTEX);
    expect(result).toHaveLength(2);
  });

  it("parses title", () => {
    const [first] = parseBibtex(SAMPLE_BIBTEX);
    expect(first.title).toBe("Deep Learning in Practice");
  });

  it("splits authors by ' and '", () => {
    const [first] = parseBibtex(SAMPLE_BIBTEX);
    expect(first.authors).toEqual(["Alice Smith", "Bob Jones"]);
  });

  it("parses year as integer", () => {
    const [first] = parseBibtex(SAMPLE_BIBTEX);
    expect(first.year).toBe(2023);
  });

  it("preserves bibtex key", () => {
    const [first] = parseBibtex(SAMPLE_BIBTEX);
    expect(first.bibtex_key).toBe("smith2023ml");
  });

  it("preserves publication_type", () => {
    const [first, second] = parseBibtex(SAMPLE_BIBTEX);
    expect(first.publication_type).toBe("article");
    expect(second.publication_type).toBe("inproceedings");
  });

  it("maps number field to issue", () => {
    const [first] = parseBibtex(SAMPLE_BIBTEX);
    expect(first.issue).toBe("3");
  });

  it("splits keywords by comma", () => {
    const [first] = parseBibtex(SAMPLE_BIBTEX);
    expect(first.keywords).toEqual(["machine learning", "deep learning"]);
  });

  it("maps booktitle for inproceedings", () => {
    const [, second] = parseBibtex(SAMPLE_BIBTEX);
    expect(second.booktitle).toBe("ICML 2022");
  });

  it("handles single-author entry", () => {
    const bib = `@article{solo2020,
      title = {Solo Work},
      author = {Single Author},
      year = {2020}
    }`;
    const [pub] = parseBibtex(bib);
    expect(pub.authors).toEqual(["Single Author"]);
  });

  it("handles missing year gracefully", () => {
    const bib = `@misc{noyear, title = {No Year Paper}}`;
    const [pub] = parseBibtex(bib);
    expect(pub.year).toBeUndefined();
  });

  it("uses 'Untitled' when title is absent", () => {
    const bib = `@misc{notitle, author = {Someone}}`;
    const [pub] = parseBibtex(bib);
    expect(pub.title).toBe("Untitled");
  });

  it("parses multiple entries in sequence", () => {
    const bib = `
      @article{a1, title = {A}}
      @article{a2, title = {B}}
      @article{a3, title = {C}}
    `;
    const result = parseBibtex(bib);
    expect(result).toHaveLength(3);
    expect(result.map((p) => p.title)).toEqual(["A", "B", "C"]);
  });
});

describe("parseBibtex: value forms and BibLaTeX names", () => {
  it("reads year = 2026, {2026} and \"2026\" alike, with or without spaces", () => {
    const entries = parseBibtex('@misc{a, title={A}, year = 2026}\n@misc{b, title={B}, year={2026}}\n@misc{c, title={C}, year="2026"}\n@misc{d,title={D},year=2026}');
    expect(entries.map((e) => e.year)).toEqual([2026, 2026, 2026, 2026]);
  });

  it("keeps bare numbers in other fields too", () => {
    const [e] = parseBibtex("@article{k, title = {T}, volume = 12, number = 3, pages = {1--10}}");
    expect(e).toMatchObject({ volume: "12", issue: "3", number: "3", pages: "1--10" });
  });

  it("reads quoted values with braces inside, nested braces, and # concatenation", () => {
    const [e] = parseBibtex('@article{k, title = "The {LaTeX} {C}ompanion", abstract = {We {study {nested}} things, here.}, note = "2nd " # "ed.", year = "2004"}');
    expect(e.title).toBe("The LaTeX Companion");
    expect(e.abstract).toBe("We study nested things, here.");
    expect(e.year).toBe(2004);
  });

  it("takes the year from BibLaTeX's date and the journal from journaltitle", () => {
    const [e] = parseBibtex("@article{k, title = {T}, date = {2022-05-01}, journaltitle = {Nature}}");
    expect(e).toMatchObject({ year: 2022, journal: "Nature" });
  });

  it("links an arXiv eprint when there's no url, and never overrides one", () => {
    const [a, b] = parseBibtex("@article{a, title={A}, eprint={2201.00001}, eprinttype={arxiv}}\n@article{b, title={B}, eprint={2201.00002}, archivePrefix={arXiv}, url={https://x.example}}");
    expect(a.url).toBe("https://arxiv.org/abs/2201.00001");
    expect(b.url).toBe("https://x.example");
  });

  it("lists the fields it has no place for, month macros included", () => {
    const [e] = parseBibtex("@inproceedings{k, title = {T}, year = {2020}, address = {New York}, numpages = {12}, month = apr, note = {x}}");
    expect(e.skipped_fields.sort()).toEqual(["address", "month", "note", "numpages"]);
    expect(e.year).toBe(2020);
  });

  it("doesn't mistake an '=' inside a value for a new field", () => {
    const [e] = parseBibtex("@article{k, title = {a = b, c = {d}}, year = 1999}");
    expect(e).toMatchObject({ title: "a = b, c = d", year: 1999 });
  });
});
