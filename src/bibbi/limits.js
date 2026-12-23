// bibbi's limits (refhub-io/refhub.io#447), in one place.

/**
 * Tool-calling rounds per user message; the next model call gets no tools, so it must answer. Ten
 * leave room for a drill-down (search, outlines, a few sections) by a model that calls one tool at a
 * time; the web's loop allows 12 model calls, so the answer still fits.
 */
export const MAX_TOOL_ROUNDS = 10;
/** A tool result is stored (and sent to the model) truncated to this many characters. */
export const MAX_TOOL_RESULT_CHARS = 12000;
/** How much history is sent to the model: the newest messages that fit, from a user message on. */
export const HISTORY_CHAR_BUDGET = 100000;
export const MAX_USER_MESSAGE_CHARS = 8000;
/** A conversation's title is its first user message, cut to this length. */
export const TITLE_CHARS = 60;
/** Conversations are kept this long after their last message. */
export const RETENTION_DAYS = 7;
