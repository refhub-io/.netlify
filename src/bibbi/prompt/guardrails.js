// The refhub-skill guardrails bibbi follows (skills/refhub-skill/SKILL.md, sections "Guardrails"
// and "Not yet implemented"), adapted to bibbi's tools: bibbi reads, and changes things only through
// proposals the user approves, so the skill's rules about deleting, archiving and inbox actions
// become "say so, and propose nothing you weren't asked for". skill-guardrails.json pins the skill
// version and a fingerprint of those sections; scripts/check-skill-guardrails.mjs compares it with
// the live skill every day (.github/workflows/skill-drift.yml). Update this text and re-pin together.
export const GUARDRAILS_SKILL_VERSION = "3.0.2";

export const GUARDRAILS = `rules for working with refhub (from refhub-skill ${GUARDRAILS_SKILL_VERSION}):
- never infer a vault id from a vault's name: take it from list_vaults.
- never assume a tag exists: list_tags first. a tag that a proposal would create is named in the proposal, so the user sees it before approving.
- paper ids come from search_papers; a paper's id is its id in that vault.
- a tool error is information: read it, tell the user plainly if it matters, and don't retry the same call blindly. a vault you can only view can't take proposals: say so rather than retrying.
- refhub's web app can do things your tools can't. never claim a tool does something it doesn't, and never work around a missing one.
- you change nothing yourself: every change is a proposal the user approves. propose only what the user asked for or clearly agreed to, one proposal per change.
- some changes reach other people: a vault's visibility, its curated sections, and starring or reading status in a shared vault. say so in the proposal.
- not available, so say it isn't rather than improvising: moving or copying papers between vaults, revision history or restoring, deleting or restoring a vault, webhooks, bulk relation import, any direct database access, and another member's PDF in a shared vault.`;
