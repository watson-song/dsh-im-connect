import { createLogger } from './logger.js';
import type { SessionAdoptionFailure } from './dsh-runner.js';

/**
 * Platform-agnostic helpers shared by the Feishu and Weixin transports.
 * Keep these free of any SDK types so both channels can import them.
 */

const log = createLogger('bridge');

/** Short display form of a session id, e.g. `session-ab12cd34-…` → `ab12cd34…`. */
export function shortSession(sessionId: string): string {
  if (!sessionId) return '';
  const tail = sessionId.startsWith('session-') ? sessionId.slice(8) : sessionId;
  return tail.length > 8 ? `${tail.slice(0, 8)}…` : tail;
}

/**
 * Normalize a would-be bridge command: Chinese IMEs frequently emit a full-width
 * solidus `／` (U+FF0F) and full-width spaces (U+3000) instead of ASCII, which
 * would otherwise make `/cd` miss and fall through to the agent as plain text.
 */
export function normalizeCommand(text: string): string {
  const trimmed = text.replace(/^[\s\u3000]+/, '').replace(/[\s\u3000]+$/, '');
  if (!/^[／/]/.test(trimmed)) return trimmed;
  return trimmed.replace(/／/g, '/').replace(/\u3000/g, ' ');
}

/**
 * A per-chat FIFO queue so that two messages in the same chat never run dsh
 * against the same session concurrently.
 */
export class ChatQueue {
  private tails = new Map<string, Promise<void>>();

  run(chatId: string, task: () => Promise<void>): void {
    const prev = this.tails.get(chatId) ?? Promise.resolve();
    const next = prev.then(task, task).catch((err) => {
      log.error('queued task failed:', err);
    });
    this.tails.set(chatId, next);
    void next.finally(() => {
      if (this.tails.get(chatId) === next) this.tails.delete(chatId);
    });
  }
}

/**
 * A short user-facing note to prepend to the answer when a saved session id
 * had to be abandoned for a fresh session. A missing session stays silent (the
 * old id was simply pruned); a rejected preset session explains why its
 * history is not continued.
 */
export function sessionResetNotice(
  sessionId: string,
  errorMessage: string,
  failure: SessionAdoptionFailure,
): string {
  if (failure === 'missing') return '';
  const preset = /agent preset "([^"]+)"/.exec(errorMessage)?.[1];
  return preset
    ? `⚠️ 原会话 session-${shortSession(sessionId)} 运行在 agent 预设「${preset}」下，headless 桥接无法续接，已在本工作区新开会话继续。\n\n`
    : `⚠️ 原会话 session-${shortSession(sessionId)} 无法被 headless 桥接续接，已在本工作区新开会话继续。\n\n`;
}
