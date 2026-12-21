// bibbi's system prompt (refhub-io/refhub.io#447): persona, responsibilities, the pinned
// refhub-skill guardrails, then the context of this chat. Tools come as definitions, not prose.
import { GUARDRAILS } from "./guardrails.js";
import { PERSONA } from "./persona.js";
import { RESPONSIBILITIES } from "./responsibilities.js";

/**
 * @param {{ vaults: { id: string; name: string }[]; scopeVault: { id: string; name: string } | null; now: Date }} context
 */
export function buildSystemPrompt({ vaults, scopeVault, now }) {
  const vaultLines = vaults.length
    ? vaults.map((v) => `- ${v.name} (id: ${v.id})`).join("\n")
    : "the user has no vaults yet — suggest creating one in refhub.";
  const scope = scopeVault
    ? `this chat is about the vault "${scopeVault.name}" (id: ${scopeVault.id}). stay in it unless the user asks about another vault or the question needs one, and say so when you look elsewhere.`
    : "no vault chosen for this chat: ask which vault, or use list_vaults, when it matters.";
  return [
    PERSONA,
    RESPONSIBILITIES,
    GUARDRAILS,
    `context:\n- today is ${now.toISOString().slice(0, 10)}.\n- ${scope}\n- the user's vaults:\n${vaultLines}`,
  ].join("\n\n");
}
