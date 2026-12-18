import * as lark from '@larksuiteoapi/node-sdk';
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
export class FeishuSendError extends Error {
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message);
    this.name = 'FeishuSendError';
  }
}

export interface SentMessage {
  messageId: string;
  chatId: string;
}

/** Send one plain-text message to a chat. */
export async function sendFeishuText(
  cfg: FeishuConfig,
  chatId: string,
  text: string,
): Promise<SentMessage> {
  return sendFeishu(cfg, chatId, 'text', JSON.stringify({ text }));
}

/**
 * Send one interactive card. `card` is the schema-2.0 card object the reply
 * flow renders; it is stringified for the wire.
 */
export async function sendFeishuCard(
  cfg: FeishuConfig,
  chatId: string,
  card: Record<string, unknown>,
): Promise<SentMessage> {
  return sendFeishu(cfg, chatId, 'interactive', JSON.stringify(card));
}

async function sendFeishu(
  cfg: FeishuConfig,
  chatId: string,
  msgType: string,
  content: string,
): Promise<SentMessage> {
  if (!/^cli_[0-9a-f]{16}$/i.test(cfg.appId) || cfg.appSecret.length === 0) {
    throw new FeishuSendError('feishu appId/appSecret missing or invalid — configure them first');
  }
  const client = new lark.Client({
    appId: cfg.appId,
    appSecret: cfg.appSecret,
    loggerLevel: lark.LoggerLevel.warn,
  });
  const res = await client.im.message.create({
    params: { receive_id_type: 'chat_id' },
    data: { receive_id: chatId, msg_type: msgType, content },
  });
  const code = typeof res.code === 'number' ? res.code : undefined;
  if (code !== 0) {
    throw new FeishuSendError(`feishu api error ${code ?? 'unknown'}: ${res.msg ?? 'no message'}`, code);
  }
  return { messageId: res.data?.message_id ?? '', chatId };
}
