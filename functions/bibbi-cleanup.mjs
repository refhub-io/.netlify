// Deletes bibbi conversations 7 days after their last message (refhub-io/refhub.io#447), once a
// day. The API already hides them from that moment; this frees the rows. Logs the count only.
import { getSupabaseAdmin } from "../src/auth.js";
import { deleteExpiredConversations } from "../src/bibbi/conversations.js";

export default async function bibbiCleanup() {
  try {
    const deleted = await deleteExpiredConversations(getSupabaseAdmin());
    console.log("bibbi cleanup: expired conversations deleted", { deleted });
  } catch (caught) {
    const error = /** @type {import('../src/types.js').CodedError} */ (caught);
    console.error("bibbi cleanup failed", { code: error?.code, message: error?.message });
  }
  return new Response(null, { status: 204 });
}

export const config = { schedule: "@daily" };
