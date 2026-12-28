// MCP prompts (refhub-io/.netlify#159): refhub tasks a person starts from their AI app (Claude shows
// them as slash commands). Each names the vault it works on, by name or id, attaches that vault
// (src/mcp/resources.js) and carries the guardrails. A prompt is listed only when the key has the
// tools its task needs, so a read-only key never gets one that would end in a refusal.
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";
import { GUARDRAILS } from "../bibbi/prompt/guardrails.js";
import { listVaults, readVault, vaultUri } from "./resources.js";

const VAULT_ARG = { name: "vault", description: "The vault's name (or id).", required: true };
const ASK_FIRST = "Ask the user before changing anything: list what you'd change and why, then make only the changes they accept.";

/**
 * @typedef {{ name: string; title: string; description: string; needs: string[];
 *   arguments: { name: string; description: string; required?: boolean }[];
 *   task: (vault: { id: string; name: string } | null, args: Record<string, string>) => string }} PromptDef
 */

/** @type {PromptDef[]} */
export const PROMPTS = [
  {
    name: "summarize_vault",
    title: "summarize a vault",
    description: "What a vault is about: its themes, how its papers group, the key papers and the open questions.",
    needs: ["get_vault", "search_papers"],
    arguments: [VAULT_ARG],
    task: (v) => `Summarize the refhub vault "${v?.name}" (attached). Give its main themes, how the papers group into them, the few papers that matter most and why, and the open questions or disagreements between papers. Cite papers by their bibkey. Read a paper with get_paper (or its PDF with read_pdf) only where the short listing isn't enough.`,
  },
  {
    name: "find_gaps",
    title: "find gaps in a vault",
    description: "Papers a vault is missing: well-cited work it doesn't have, found from its own papers' references and citations.",
    needs: ["get_vault", "search_papers", "find_papers"],
    arguments: [VAULT_ARG, { name: "focus", description: "A topic to look for gaps in (optional)." }],
    task: (v, a) => `Find the gaps in the refhub vault "${v?.name}" (attached)${a.focus ? `, around ${a.focus}` : ""}: important papers it doesn't have. Start from its own papers: their references and citations (paper_references, paper_graph) and a search (find_papers). For each paper you suggest, say why it belongs and which papers in the vault it connects to. Check with search_papers that it isn't already there. Suggest; don't add: adding happens only if the user asks.`,
  },
  {
    name: "related_work",
    title: "draft a related-work section",
    description: "A related-work section from a vault's papers, citing them by bibkey, inventing nothing.",
    needs: ["get_vault", "search_papers", "get_paper"],
    arguments: [VAULT_ARG, { name: "topic", description: "What the paper being written is about (optional)." }],
    task: (v, a) => `Draft a related-work section from the refhub vault "${v?.name}" (attached)${a.topic ? ` for a paper about ${a.topic}` : ""}. Group the work into a few themes, a paragraph each, and say how the papers relate and differ. Cite only papers in the vault, as \\cite{bibkey}; never invent a citation or a claim a paper doesn't make: read its abstract (get_paper) or text (read_pdf) when unsure. End with the bibkeys you used.`,
  },
  {
    name: "tidy_vault",
    title: "tidy a vault",
    description: "Duplicates, incomplete metadata, untagged papers and missing relations in a vault, with the fixes proposed.",
    needs: ["get_vault", "search_papers", "list_tags", "update_paper", "tag_papers", "enrich_papers", "suggest_relations"],
    arguments: [VAULT_ARG],
    task: (v) => `Tidy the refhub vault "${v?.name}" (attached). Look for likely duplicates (same DOI or title), papers missing a DOI, year or venue (enrich_papers can fill those from Semantic Scholar), papers without tags (list_tags for the ones that exist; never assume a tag exists), and relations worth adding (suggest_relations). ${ASK_FIRST}`,
  },
  {
    name: "triage_inbox",
    title: "triage the inbox",
    description: "Go through the inbox: a vault and tags suggested for each paper, then filed as the user decides.",
    needs: ["list_inbox", "triage_inbox", "list_vaults", "list_tags"],
    arguments: [],
    task: () => `Go through the user's refhub inbox (list_inbox). For each paper, suggest the vault it belongs in (list_vaults; never guess a vault id from a name) and tags (list_tags), or that it be dismissed, with a line on why. Triage can't be undone: ${ASK_FIRST}`,
  },
];

/** The prompts this key can use: those whose every tool it has. */
export const promptsFor = (/** @type {import("../tools/registry.js").Tool[]} */ tools) =>
  PROMPTS.filter((p) => p.needs.every((n) => tools.some((t) => t.name === n)));

/** prompts/list */
export const describePrompts = (/** @type {PromptDef[]} */ prompts) =>
  prompts.map(({ name, title, description, arguments: args }) => ({ name, title, description, arguments: args }));

/** The vault a person named: an id, or a name matched whole, case ignored. Otherwise an error naming the choices. */
async function resolveVault(/** @type {import("./resources.js").Reader} */ reader, /** @type {string} */ asked) {
  const vaults = await listVaults(reader);
  const wanted = asked.trim();
  const byId = vaults.find((v) => v.id === wanted);
  if (byId) return byId;
  const named = vaults.filter((v) => String(v.name).toLowerCase() === wanted.toLowerCase());
  if (named.length === 1) return named[0];
  const names = vaults.map((v) => v.name).join(", ");
  if (named.length > 1) throw new McpError(ErrorCode.InvalidParams, `several vaults are named "${wanted}": give its id instead (${named.map((v) => v.id).join(", ")})`);
  throw new McpError(ErrorCode.InvalidParams, `no vault named "${wanted}". Your vaults: ${names || "none"}`);
}

/** prompts/get: the task with the guardrails, then the vault attached. */
export async function getPrompt(/** @type {PromptDef[]} */ prompts, /** @type {import("./resources.js").Reader} */ reader, /** @type {string} */ name, /** @type {Record<string, string>} */ args = {}) {
  const prompt = prompts.find((p) => p.name === name);
  if (!prompt) throw new McpError(ErrorCode.InvalidParams, `no prompt named ${name}`);
  const missing = prompt.arguments.filter((a) => a.required && !String(args[a.name] ?? "").trim()).map((a) => a.name);
  if (missing.length) throw new McpError(ErrorCode.InvalidParams, `${name} needs: ${missing.join(", ")}`);
  const vault = prompt.arguments.some((a) => a.name === "vault") ? await resolveVault(reader, String(args.vault)) : null;
  const text = `${prompt.task(vault, args)}\n\nrefhub's rules for this work:\n${GUARDRAILS}`;
  /** @type {any[]} */
  const messages = [{ role: "user", content: { type: "text", text } }];
  if (vault) {
    const uri = vaultUri(vault.id);
    const doc = await readVault(reader, vault.id, uri);
    messages.push({ role: "user", content: { type: "resource", resource: { uri, mimeType: "application/json", text: JSON.stringify(doc) } } });
  }
  return { description: prompt.description, messages };
}

/** completion/complete for a prompt's vault: the names that start with what was typed, case ignored. */
export async function completeVault(/** @type {import("./resources.js").Reader} */ reader, /** @type {string} */ typed) {
  const start = typed.trim().toLowerCase();
  const names = (await listVaults(reader)).map((v) => String(v.name)).filter((n) => n.toLowerCase().startsWith(start));
  return { values: names.slice(0, 100), total: names.length, hasMore: names.length > 100 };
}
