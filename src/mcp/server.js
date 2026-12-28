// The MCP server (refhub-io/.netlify#102): refhub's agent tools for AI apps (Claude, Cursor, ChatGPT and
// others), over the official SDK. One server per request (stateless): it lists the tools the key's
// scopes allow and runs a call through the API's own handler as the key (src/tools/execute.js).
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {
  CallToolRequestSchema, CompleteRequestSchema, GetPromptRequestSchema, ListPromptsRequestSchema, ListResourcesRequestSchema,
  ListResourceTemplatesRequestSchema, ListToolsRequestSchema, ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { completeVault, describePrompts, getPrompt, promptsFor } from "./prompts.js";
import { listResources, readResource, RESOURCE_TEMPLATES } from "./resources.js";
import { GUARDRAILS } from "../bibbi/prompt/guardrails.js";
import { executeTool, makeCall, toolsForPrincipal } from "../tools/execute.js";
import { REGISTRY } from "../tools/registry.js";
import { handler } from "../handler.js";

const VERSION = "1.0.0";

/** What the model is told when it connects: the refhub-skill guardrails, as bibbi follows them, and
 * what's different here (no proposals: a write tool changes things when it's called). */
export const INSTRUCTIONS = `refhub: the user's research library (vaults of papers, tags, sections, relations, inbox, PDFs).
Here a write tool changes things when you call it; there are no proposals to approve. So:
- ask the user before anything permanent or that shows their work to others: those tools refuse until you call again with confirm: true.
- the bibbi wording below ("propose", "proposal") means: ask the user, then call the tool.
- search_papers without vault_id searches every paper the key can read; if its scope says the key is limited, tell the user.

${GUARDRAILS}`;

// Routes that reach outside refhub: Semantic Scholar, DOI lookups (Crossref / OpenAlex), web pages and
// PDFs, Google Drive. A tool using any of them is open world (tests/mcp-annotations.test.js).
const OUTSIDE_ROUTES = [
  /^\/semantic-scholar\//,
  /\/import\/(doi|url)$/,
  /^\/inbox$/, // POST: a DOI is looked up
  /\/items\/:itemId\/references$/,
  /\/items\/:itemId\/pdf(\/(outline|text|content))?$/,
];
// Writes other people see are open world too (OpenAI's tool audit, 2026-12-28): publishing a vault,
// sharing it, the public page's sections, and removing or rewriting papers collaborators read.
const SEEN_BY_OTHERS = new Set(["update_vault", "manage_sharing", "arrange_sections", "remove_papers", "update_paper"]);
// Writes that overwrite or remove, not only add, are destructive: OpenAI's guidelines keep false "only
// for additive writes" (6.3). Replacing a paper's fields or notes, removing tags, overwriting a
// reading state.
const ALSO_DESTRUCTIVE = new Set(["update_paper", "tag_papers", "set_paper_state"]);
const OPEN_WORLD = (/** @type {import("../tools/registry.js").Tool} */ t) =>
  SEEN_BY_OTHERS.has(t.name) ||
  t.routes.some((r) => OUTSIDE_ROUTES.some((re) => re.test(r.path)) && !(r.path === "/inbox" && r.method === "GET"));

/** @param {import("../tools/registry.js").Tool} t */
export const describeTool = (t) => ({
  name: t.name,
  description: t.description,
  inputSchema: t.input,
  annotations: {
    title: t.name.replace(/_/g, " "),
    readOnlyHint: t.kind === "read",
    destructiveHint: t.kind === "destructive" || Boolean(t.input.properties?.confirm) || ALSO_DESTRUCTIVE.has(t.name),
    idempotentHint: t.kind === "read",
    openWorldHint: OPEN_WORLD(t),
  },
});

/**
 * @param {{ principal: import("../types.js").Principal; readOnly: boolean; authorization: string; client: string; ip?: string | null }} options
 */
export function createMcpServer({ principal, readOnly, authorization, client, ip = null }) {
  const server = new Server(
    { name: "refhub", version: VERSION },
    { capabilities: { tools: {}, resources: {}, prompts: {}, completions: {} }, instructions: INSTRUCTIONS },
  );
  const tools = toolsForPrincipal(principal, { readOnly });

  // Resources and prompts read through the key's own tools (#159), the audit naming what was read.
  /** @type {import("./resources.js").Reader} */
  const reader = {
    tools,
    call: (resource) => makeCall({ handler, authorization, auditMetadata: { via: "mcp", client, resource }, ip, userAgent: client }),
  };
  const prompts = promptsFor(tools);
  server.setRequestHandler(ListResourcesRequestSchema, async () => ({ resources: await listResources(reader) }));
  server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => ({ resourceTemplates: RESOURCE_TEMPLATES }));
  server.setRequestHandler(ReadResourceRequestSchema, async (request) => readResource(reader, request.params.uri));
  server.setRequestHandler(ListPromptsRequestSchema, async () => ({ prompts: describePrompts(prompts) }));
  server.setRequestHandler(GetPromptRequestSchema, async (request) => getPrompt(prompts, reader, request.params.name, request.params.arguments ?? {}));
  server.setRequestHandler(CompleteRequestSchema, async (request) => {
    const { ref, argument } = request.params;
    const vaultArg = ref.type === "ref/prompt" && argument.name === "vault" && prompts.some((p) => p.name === ref.name);
    return { completion: vaultArg ? await completeVault(reader, argument.value) : { values: [], total: 0, hasMore: false } };
  });

  server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: tools.map(describeTool) }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name;
    const args = request.params.arguments ?? {};
    /** @type {{ ok: boolean; result: any }} */
    let outcome;
    if (!tools.some((t) => t.name === name)) {
      const known = REGISTRY.some((t) => t.name === name);
      outcome = { ok: false, result: known
        ? { error: readOnly ? "read_only" : "missing_scope", message: readOnly ? "this connection serves read tools only" : "this API key's scopes don't allow this tool" }
        : { error: "unknown_tool", message: `no tool named ${name}` } };
    } else {
      const call = makeCall({ handler, authorization, auditMetadata: { via: "mcp", client, tool: name }, ip, userAgent: client });
      outcome = await executeTool({ name, args, call, tools });
    }
    const structured = outcome.result && typeof outcome.result === "object" && !Array.isArray(outcome.result) ? outcome.result : { result: outcome.result };
    return { content: [{ type: "text", text: JSON.stringify(structured) }], structuredContent: structured, ...(outcome.ok ? {} : { isError: true }) };
  });

  return server;
}
