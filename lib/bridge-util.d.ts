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
