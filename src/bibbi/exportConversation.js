// A bibbi conversation as Markdown (refhub-io/refhub.io#447): the turns, tool calls as comment
// lines, and citations as the cited paper's title when it's in one of the user's vaults.
// The model's reasoning stays out; the JSON export has everything.

/** Matches [[item:<id>]] and [[item:<id>|p.4]]. */
export const CITATION = /\[\[item:([0-9a-zA-Z-]+)(?:\|([^\]]{1,40}))?\]\]/g;

/** @param {string} text @returns {string[]} */
export const citedItemIds = (text) => [...String(text).matchAll(CITATION)].map((m) => m[1]);

/**
 * @param {{ title: string; created_at: string }} conversation
 * @param {import('./conversations.js').Message[]} messages
 * @param {Map<string, string>} titles item id → paper title, for items the user may see
 */
export function conversationToMarkdown(conversation, messages, titles) {
  const cite = (/** @type {string} */ text) => text.replace(CITATION, (whole, id, where) => {
    const title = titles.get(id);
    if (!title) return whole;
    return where ? `*${title}* (${where})` : `*${title}*`;
  });
  const lines = [`# ${conversation.title || "chat with bibbi"}`, "", `_exported from refhub • started ${conversation.created_at.slice(0, 10)}_`, ""];
  for (const message of messages) {
    if (message.role === "user") lines.push(`**you:** ${message.content}`, "");
    if (message.role === "assistant") {
      for (const call of message.tool_calls ?? []) lines.push(`> // ${call.name} ${call.arguments}`);
      if (message.tool_calls?.length) lines.push("");
      if (message.content) lines.push(`**bibbi:** ${cite(message.content)}`, "");
    }
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

/** @param {string} title */
export const exportFileStem = (title, now = new Date()) => {
  const slug = String(title).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "chat";
  return `bibbi-${slug}-${now.toISOString().slice(0, 10)}`;
};
