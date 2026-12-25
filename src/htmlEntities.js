// HTML entities in plain text from outside providers: Semantic Scholar, OpenAlex, CrossRef and
// DataCite sometimes send "Information Processing &amp; Management". Decoded once, where their
// data enters refhub (refhub-io/refhub.io#493); the app displays text as text, so nothing here
// becomes markup.

/** @type {Record<string, string>} */
const NAMED = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0",
  ndash: "–", mdash: "—", hellip: "…", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”",
  laquo: "«", raquo: "»", middot: "·", bull: "•", deg: "°", plusmn: "±", times: "×", divide: "÷",
  copy: "©", reg: "®", trade: "™", micro: "µ", para: "¶", sect: "§", shy: "\u00ad",
  alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε", lambda: "λ", mu: "μ", pi: "π", sigma: "σ", omega: "ω",
  szlig: "ß", aelig: "æ", AElig: "Æ", oslash: "ø", Oslash: "Ø", aring: "å", Aring: "Å", ccedil: "ç", Ccedil: "Ç",
  ntilde: "ñ", Ntilde: "Ñ", eth: "ð", thorn: "þ",
};
// Accented vowels: &eacute; &Ouml; &agrave; &icirc; &atilde; …
const ACCENTS = { acute: "\u0301", grave: "\u0300", circ: "\u0302", uml: "\u0308", tilde: "\u0303" };
for (const letter of "aeiouyAEIOUY") {
  for (const [name, mark] of Object.entries(ACCENTS)) {
    const composed = (letter + mark).normalize("NFC");
    if (composed.length === 1) NAMED[`${letter}${name}`] = composed;
  }
}

/**
 * The text with HTML entities decoded once ("&amp;amp;" gives "&amp;"); anything that isn't a
 * known entity is left as written. Null and undefined pass through.
 * @template {string | null | undefined} T
 * @param {T} text
 * @returns {T}
 */
export function decodeHtmlEntities(text) {
  if (typeof text !== "string" || !text.includes("&")) return text;
  return /** @type {T} */ (text.replace(/&(#x[0-9a-fA-F]+|#\d+|[A-Za-z][A-Za-z0-9]*);/g, (whole, body) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED[body] ?? whole;
  }));
}
