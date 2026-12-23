// Deletes bibbi conversations 7 days after their last message, and saved PDF text 7 days after it
// was extracted (refhub-io/refhub.io#447), once a day. The API already hides expired conversations
// and re-reads expired PDF text; this frees the rows. Logs the counts only.
import { getSupabaseAdmin } from "../src/auth.js";
import { deleteExpiredConversations } from "../src/bibbi/conversations.js";
import { deleteExpiredPdfTexts } from "../src/bibbi/pdfSource.js";

export default async function bibbiCleanup() {
  try {
    const admin = getSupabaseAdmin();
    const deleted = await deleteExpiredConversations(admin);
    const pdfTexts = await deleteExpiredPdfTexts(admin);
    console.log("bibbi cleanup: expired rows deleted", { conversations: deleted, pdf_texts: pdfTexts });
  } catch (caught) {
    const error = /** @type {import('../src/types.js').CodedError} */ (caught);
    console.error("bibbi cleanup failed", { code: error?.code, message: error?.message });
  }
  return new Response(null, { status: 204 });
}

export const config = { schedule: "@daily" };
