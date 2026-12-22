// The refhub-skill guardrails bibbi follows, pinned to the refhub-skill version they were copied
// from (skills/refhub-skill/SKILL.md, sections "Guardrails" and "Not yet implemented"), adapted to
// bibbi's tool names; bibbi changes things only through proposals the user approves. A check compares this version with the
// latest refhub-skill release (refhub-io/refhub.io#447, slice 5); update both together.
export const GUARDRAILS_SKILL_VERSION = "1.5.6";

export const GUARDRAILS = `rules for working with refhub (from refhub-skill ${GUARDRAILS_SKILL_VERSION}):
- never infer a vault id from a vault's name: take it from list_vaults.
- never assume a tag exists: list_tags first.
- paper ids come from search_papers; a paper's id is its id in that vault.
- a tool error is information: read it, tell the user plainly if it matters, and don't retry the same call blindly.
- refhub has no way to move or copy papers between vaults, no revision history, and no webhooks. if asked, say it isn't available rather than improvising.
- another member's PDF in a shared vault is never available.
- propose only what the user asked for or clearly agreed to, one proposal per change. in a shared vault, starring or reading status changes it for everyone, so say so.`;
