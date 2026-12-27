// Small helpers bibbi's and the agents' tools share (refhub-io/.netlify#102).

export const cut = (/** @type {unknown} */ text, /** @type {number} */ n) => {
  const s = typeof text === "string" ? text : "";
  return s.length > n ? `${s.slice(0, n)}…` : s;
};
export const firstAuthors = (/** @type {unknown} */ authors) => (Array.isArray(authors) ? authors : [])
  .map((a) => (typeof a === "string" ? a : a?.name))
  .filter(Boolean)
  .slice(0, 5);
export const vaultParam = { type: "string", description: "The vault's id, from list_vaults. Never guess it from a name." };
export const IN_VAULT = (/** @type {{ vaultName: string | null }} */ ctx) => (ctx.vaultName ? ` in ${ctx.vaultName}` : "");
