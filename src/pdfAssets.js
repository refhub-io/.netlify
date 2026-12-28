// The user's own stored Google Drive copy of a vault item's PDF: one lookup for bibbi's PDF reading
// (src/bibbi/pdfSource.js) and the download link (src/routes/pdf.js), so they can't drift apart.
//
// The vault item's own copy first, else the library paper's. A vault item's copy carries the paper's
// id as well as its own, so the library lookup must take only rows without a vault item: matching on
// the paper's id alone finds the copies in the user's other vaults too, and PostgREST refuses a
// single-row read that matches several (PGRST116, bibbi failing to open a paper).

/**
 * @param {import('./types.js').Supabase} supabase
 * @param {string} userId
 * @param {{ id: string; original_publication_id?: string | null }} item
 * @returns {Promise<{ stored_file_id: string | null; stored_pdf_url: string | null } | null>}
 */
export async function ownDriveAsset(supabase, userId, item) {
  const query = () => supabase
    .from("publication_pdf_assets")
    .select("stored_file_id, stored_pdf_url")
    .eq("user_id", userId)
    .eq("storage_provider", "google_drive")
    .eq("status", "stored");
  const { data: vaultAsset, error } = await query().eq("vault_publication_id", item.id).maybeSingle();
  if (error) throw error;
  if (vaultAsset) return vaultAsset;
  if (!item.original_publication_id) return null;
  const { data: paperAsset, error: paperError } = await query()
    .eq("publication_id", item.original_publication_id)
    .is("vault_publication_id", null)
    .maybeSingle();
  if (paperError) throw paperError;
  return paperAsset;
}
