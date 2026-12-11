import * as lark from '@larksuiteoapi/node-sdk';
import { statSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';
import { runDsh, DshError } from './dsh-runner.js';
import { createLogger } from './logger.js';
import { ChatQueue, normalizeCommand, shortSession } from './bridge-util.js';
const log = createLogger('feishu');
// Reply rendering follows cc-connect: "working" is expressed with an OnIt
// emoji reaction on the user's own message (added on receipt, removed when the
// turn ends), and the answer is delivered as a single card reply. There is no
// separate progress card.
/** Light Feishu-card markdown cleanup: demote headings, collapse blank runs. */
function prepareMarkdown(text) {
    return text
        .replace(/\r\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .replace(/^(#{1,3})\s+/gm, '#### ');
}
function footerElement(text) {
    return { tag: 'markdown', content: text, text_size: 'notation' };
}
/** Final answer card: full-width markdown + optional notation footer. */
function renderAnswerCard(content, footer = '') {
    const elements = [
        { tag: 'markdown', content: prepareMarkdown(content || '（无输出）') },
    ];
    if (footer)
        elements.push({ tag: 'hr' }, footerElement(footer));
    return JSON.stringify({
        schema: '2.0',
        config: { width_mode: 'fill', update_multi: true },
        body: { elements },
    });
}
/** Strip Feishu @mention placeholders like `@_user_1` from group message text. */
function stripMentions(text) {
    return text.replace(/@_user_\d+\s*/g, '').trim();
}
function parseTextContent(content) {
    try {
        const obj = JSON.parse(content);
        return obj.text ?? '';
    }
    catch {
        return '';
    }
}
export async function startBridge(cfg, store) {
    // `cfg` may be a live view whose properties re-read on every access (the
    // plugin passes one over its volatile config subtrees), so spawn options and
    // bridge behavior follow configuration edits without a restart. Credentials
    // are read once here; the plugin restarts the bridge when they change.
    // WSClient silently no-ops on a malformed appId, so fail fast and clearly.
    if (!/^cli_[0-9a-f]{16}$/i.test(cfg.feishu.appId)) {
        throw new Error(`invalid feishu.appId "${cfg.feishu.appId}" (expected cli_ + 16 hex chars). ` +
            'Create a Feishu app and fill config.json, or set FEISHU_APP_ID.');
    }
    const client = new lark.Client({
        appId: cfg.feishu.appId,
        appSecret: cfg.feishu.appSecret,
        loggerLevel: lark.LoggerLevel.warn,
    });
    const seen = new Set();
    const queue = new ChatQueue();
    const replyCard = async (replyTo, cardJson) => {
        try {
            const res = await client.im.message.reply({
                path: { message_id: replyTo },
                data: { msg_type: 'interactive', content: cardJson },
            });
            return res?.data?.message_id;
        }
        catch (err) {
            log.error('reply card failed:', err);
            return undefined;
        }
    };
    // "On it" / done marks are emoji reactions on the user's own message — the
    // cc-connect way of showing the bot is working, without an extra card.
    const addReaction = async (messageId, emojiType) => {
        try {
            const res = await client.im.messageReaction.create({
                path: { message_id: messageId },
                data: { reaction_type: { emoji_type: emojiType } },
            });
            return res?.data?.reaction_id;
        }
        catch (err) {
            log.warn('add reaction failed:', err);
            return undefined;
        }
    };
    const removeReaction = async (messageId, reactionId) => {
        try {
            await client.im.messageReaction.delete({
                path: { message_id: messageId, reaction_id: reactionId },
            });
        }
        catch (err) {
            log.debug('remove reaction failed:', err);
        }
    };
    const replyText = async (replyTo, text) => {
        try {
            await client.im.message.reply({
                path: { message_id: replyTo },
                data: { msg_type: 'text', content: JSON.stringify({ text }) },
            });
        }
        catch (err) {
            log.error('reply text failed:', err);
        }
    };
    const handleTask = async (chatId, replyTo, task) => {
        // Spawn into the chat's current workspace; the sandbox writable root follows
        // this cwd, which is what makes `/cd` actually grant write access.
        const workspace = store.getWorkspace(chatId);
        const sessionId = store.get(chatId);
        log.info(`chat=${chatId} ws=${workspace} session=${sessionId ?? '<new>'} task="${task.slice(0, 60)}"`);
        // Mark the user's own message as "on it" while the turn runs, then clear it
        // when done — exactly like cc-connect's StartTyping reaction.
        const reactionId = await addReaction(replyTo, 'OnIt');
        let answer = '';
        const runOnce = (sid) => runDsh(cfg.dsh, {
            task,
            sessionId: sid,
            cwd: workspace,
            onEvent: (ev) => {
                if (ev.type === 'text') {
                    answer = ev.text ?? '';
                }
            },
        });
        try {
            let result;
            try {
                result = await runOnce(sessionId);
            }
            catch (err) {
                // A persisted session may have been pruned by dsh; retry fresh once.
                const m = err instanceof Error ? err.message : String(err);
                if (sessionId && /unknown|does not exist|not found|no such session/i.test(m)) {
                    log.warn(`session ${sessionId} no longer exists; starting a new one`);
                    store.resetSession(chatId);
                    answer = '';
                    result = await runOnce(undefined);
                }
                else {
                    throw err;
                }
            }
            // Persist the (possibly newly created) session id for follow-ups.
            store.set(chatId, result.sessionId);
            if (reactionId)
                await removeReaction(replyTo, reactionId);
            const text = result.finalText || answer || '（无输出）';
            const footer = result.sessionId ? `DSH · session-${shortSession(result.sessionId)}` : '';
            const answerId = await replyCard(replyTo, renderAnswerCard(text, footer));
            if (!answerId)
                await replyText(replyTo, text);
        }
        catch (err) {
            if (reactionId)
                await removeReaction(replyTo, reactionId);
            const msg = err instanceof Error ? err.message : String(err);
            // Surface the child's stderr (e.g. a session write-handle conflict) —
            // the bare "dsh exited with code 1" is undiagnosable from a chat card.
            const detail = err instanceof DshError && err.stderrTail.trim()
                ? err.stderrTail.trim().slice(-600)
                : '';
            log.error('task failed:', msg, detail);
            const body = `${cfg.bridge.errorText}${msg}${detail ? `\n\n\`\`\`\n${detail}\n\`\`\`` : ''}`;
            const errId = await replyCard(replyTo, renderAnswerCard(body));
            if (!errId)
                await replyText(replyTo, body);
        }
    };
    const dispatcher = new lark.EventDispatcher({
        encryptKey: cfg.feishu.encryptKey,
        verificationToken: cfg.feishu.verificationToken,
        loggerLevel: lark.LoggerLevel.warn,
    });
    dispatcher.register({
        'im.message.receive_v1': async (data) => {
            const msg = data?.message;
            const sender = data?.sender;
            if (!msg)
                return;
            // Ignore the bot's own messages and any non-text content.
            if (sender?.sender_type === 'app' || sender?.sender_type === 'bot')
                return;
            if (msg.message_id && seen.has(msg.message_id))
                return;
            if (msg.message_id) {
                seen.add(msg.message_id);
                if (seen.size > 2000) {
                    // Trim the oldest inserted id (Set preserves insertion order).
                    const first = seen.values().next().value;
                    if (first)
                        seen.delete(first);
                }
            }
            const chatId = msg.chat_id;
            const senderId = sender?.sender_id?.open_id;
            if (!chatId)
                return;
            if (cfg.bridge.allowChatIds?.length && !cfg.bridge.allowChatIds.includes(chatId)) {
                log.debug(`chat ${chatId} not allow-listed; ignoring`);
                return;
            }
            if (cfg.bridge.allowSenderIds?.length && (!senderId || !cfg.bridge.allowSenderIds.includes(senderId))) {
                log.debug(`sender ${senderId} not allow-listed; ignoring`);
                return;
            }
            if (msg.message_type !== 'text') {
                await replyText(msg.message_id, '目前只支持文本消息。');
                return;
            }
            const task = stripMentions(parseTextContent(msg.content ?? ''));
            if (!task)
                return;
            // Normalize a leading full-width slash/spaces so `/cd` is recognized even
            // when typed through a Chinese IME. `task` (original) still goes to dsh.
            const cmd = normalizeCommand(task);
            log.info(`chat=${chatId} recv text="${cmd.slice(0, 80)}"`);
            // Chat command: /new (alias /reset) drops the CURRENT workspace's session
            // so the next message starts a fresh dsh session (the `/cd` anchor stays).
            // Queued behind any running task of the same chat — resetting immediately
            // would race with the finishing task's store.set, re-persisting the old id.
            if (/^\/(?:new|reset)$/i.test(cmd)) {
                queue.run(chatId, () => {
                    const old = store.get(chatId);
                    const had = store.resetSession(chatId);
                    const ws = store.getWorkspace(chatId);
                    return replyText(msg.message_id, had
                        ? `🔄 已重置会话（原 session-${shortSession(old ?? '')}），下一条消息将在 ${ws} 开启全新会话。`
                        : `当前没有会话，下一条消息将在 ${ws} 开启全新会话。`);
                });
                return;
            }
            // Chat command: /cd <path> re-anchors the chat to another workspace. The
            // dsh sandbox writable root follows the spawned process's cwd, so this is
            // what actually lets the agent write under a different directory. Queued
            // so it lands between turns, never mid-turn.
            const cdMatch = /^\/cd(?:\s+([\s\S]*))?$/i.exec(cmd);
            if (cdMatch) {
                const arg = (cdMatch[1] ?? '').trim();
                queue.run(chatId, () => {
                    const curWs = store.getWorkspace(chatId);
                    if (!arg) {
                        return replyText(msg.message_id, `📁 当前工作目录：${curWs}\n用法：/cd <绝对或相对路径>`);
                    }
                    // Strip surrounding quotes so "/cd \"~/proj\"" works too.
                    const cleaned = arg.replace(/^["']|["']$/g, '');
                    const target = isAbsolute(cleaned) ? cleaned : resolve(curWs, cleaned);
                    let ok = false;
                    try {
                        ok = statSync(target).isDirectory();
                    }
                    catch {
                        ok = false;
                    }
                    if (!ok) {
                        return replyText(msg.message_id, `❌ 目录不存在或不是目录：${target}`);
                    }
                    store.setWorkspace(chatId, target);
                    const sid = store.get(chatId);
                    return replyText(msg.message_id, sid
                        ? `📁 已切换工作目录到：${target}\n继续使用该目录已有会话 session-${shortSession(sid)}。`
                        : `📁 已切换工作目录到：${target}\n下一条消息将在该目录开启新会话。`);
                });
                return;
            }
            // Chat command: /pwd shows the chat's current workspace.
            if (/^\/pwd$/i.test(cmd)) {
                queue.run(chatId, () => replyText(msg.message_id, `📁 当前工作目录：${store.getWorkspace(chatId)}`));
                return;
            }
            queue.run(chatId, () => handleTask(chatId, msg.message_id, task));
        },
    });
    const wsClient = new lark.WSClient({
        appId: cfg.feishu.appId,
        appSecret: cfg.feishu.appSecret,
        loggerLevel: lark.LoggerLevel.warn,
    });
    await wsClient.start({ eventDispatcher: dispatcher });
    log.info('feishu long-connection started; waiting for messages…');
    return {
        stop: async () => {
            try {
                // Force-terminate: a graceful close waits for the peer's close
                // handshake (up to 30s), during which the disposed instance still
                // consumes events. force uses terminate() — the socket dies now.
                wsClient.close({ force: true });
            }
            catch {
                /* ignore */
            }
            store.flush();
        },
    };
}
