import type { FeishuConfig } from './config.js';
/**
 * Outbound Feishu messaging for callers other than the reply flow — the
 * `feishu_send` agent tool and the panel's test-send action. Unlike the long
 * connection, sending rides the plain REST API (`im.v1.message.create`), so it
 * works whenever the credentials are valid, even while the bridge is inactive.
 *
 * Credentials are read live by the caller and handed in per call, so a form
 * edit applies to the next send immediately; a client is built per call (the
 * SDK fetches a tenant token itself and construction is cheap).
 */
export declare class FeishuSendError extends Error {
    readonly code?: number | undefined;
    constructor(message: string, code?: number | undefined);
}
export interface SentMessage {
    messageId: string;
    chatId: string;
}
/** Send one plain-text message to a chat. */
export declare function sendFeishuText(cfg: FeishuConfig, chatId: string, text: string): Promise<SentMessage>;
/**
 * Send one interactive card. `card` is the schema-2.0 card object the reply
 * flow renders; it is stringified for the wire.
 */
export declare function sendFeishuCard(cfg: FeishuConfig, chatId: string, card: Record<string, unknown>): Promise<SentMessage>;
