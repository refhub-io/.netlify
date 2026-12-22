// bibbi's research notes on a paper (refhub-io/refhub.io#447): bibbi only ever adds to a paper's
// notes, under its own heading, and never changes what the user wrote. If the section is there, the
// new entry goes at its end (before the next `#` or `##` heading); if not, the heading and entry go at
// the end of the note. Each entry is its own paragraph, starting with the date.

export const RESEARCH_NOTES_HEADING = "## bibbi's research notes";

const SECTION_END = /^#{1,2}\s/;
const FENCE = /^\s*(```|~~~)/;

/**
 * @param {string | null | undefined} notes the paper's notes (Markdown) as they stand
 * @param {string} text what bibbi adds
 * @param {string} date YYYY-MM-DD
 * @returns {string}
 */
export function appendResearchNote(notes, text, date) {
  const entry = `*${date}* — ${text.trim()}`;
  const current = notes ?? "";
  if (!current.trim()) return `${RESEARCH_NOTES_HEADING}\n\n${entry}\n`;

  const lines = current.split("\n");
  let heading = -1;
  let end = lines.length;
  let inFence = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (FENCE.test(line)) { inFence = !inFence; continue; }
    if (inFence) continue;
    if (heading === -1) {
      if (line.trim() === RESEARCH_NOTES_HEADING) heading = i;
    } else if (SECTION_END.test(line)) {
      end = i;
      break;
    }
  }

  if (heading === -1) {
    const trailing = current.length - current.replace(/\n+$/, "").length;
    return `${current}${"\n".repeat(Math.max(0, 2 - trailing))}${RESEARCH_NOTES_HEADING}\n\n${entry}\n`;
  }

  const before = heading > 0 ? `${lines.slice(0, heading).join("\n")}\n` : "";
  const section = lines.slice(heading, end);
  while (section.length > 1 && !section[section.length - 1].trim()) section.pop();
  const rest = lines.slice(end).join("\n");
  return `${before}${section.join("\n")}\n\n${entry}\n${end < lines.length ? `\n${rest}` : ""}`;
}
