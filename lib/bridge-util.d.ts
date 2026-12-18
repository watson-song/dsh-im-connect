import type { SessionAdoptionFailure } from './dsh-runner.js';
/** Short display form of a session id, e.g. `session-ab12cd34-…` → `ab12cd34…`. */
export declare function shortSession(sessionId: string): string;
/**
 * Normalize a would-be bridge command: Chinese IMEs frequently emit a full-width
 * solidus `／` (U+FF0F) and full-width spaces (U+3000) instead of ASCII, which
 * would otherwise make `/cd` miss and fall through to the agent as plain text.
 */
export declare function normalizeCommand(text: string): string;
/**
 * A per-chat FIFO queue so that two messages in the same chat never run dsh
 * against the same session concurrently.
 */
export declare class ChatQueue {
    private tails;
    run(chatId: string, task: () => Promise<void>): void;
}
/**
 * A short user-facing note to prepend to the answer when a saved session id
 * had to be abandoned for a fresh session. A missing session stays silent (the
 * old id was simply pruned); a rejected preset session explains why its
 * history is not continued.
 */
export declare function sessionResetNotice(sessionId: string, errorMessage: string, failure: SessionAdoptionFailure): string;
