import { chmodSync, existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import QRCode from 'qrcode';
import { runDsh, DshError } from './dsh-runner.js';
import { createLogger } from './logger.js';
import { ChatQueue, normalizeCommand, shortSession } from './bridge-util.js';
const log = createLogger('weixin');
export const DEFAULT_WEIXIN_BASE_URL = 'https://ilinkai.weixin.qq.com';
/**
 * `channel_version` reported in `base_info`. Per Tencent's protocol doc, the
 * first three segments must be the openclaw-weixin plugin generation (3.x) so
 * the bot backend recognizes the client; our own name goes in the suffix.
 */
const CHANNEL_VERSION = '3.0.1/dsh-im-connect';
/** `iLink-App-ClientVersion` = 0x00MMNNPP of the leading 3-segment version. */
const CLIENT_VERSION = encodeClientVersion(CHANNEL_VERSION);
function encodeClientVersion(v) {
    const m = /(\d+)\.(\d+)\.(\d+)/.exec(v);
    if (!m)
        return '0';
    const n = ((Number(m[1]) & 0xff) << 16) | ((Number(m[2]) & 0xff) << 8) | (Number(m[3]) & 0xff);
    return String(n >>> 0);
}
export function saveWeixinAuth(file, auth) {
    writeFileSync(file, JSON.stringify(auth, null, 2), { encoding: 'utf8', mode: 0o600 });
    try {
        chmodSync(file, 0o600);
    }
    catch {
        /* best effort on platforms without POSIX modes */
    }
}
export function loadWeixinAuth(file) {
    if (!existsSync(file)) {
        throw new Error(`weixin auth not found: ${file} — run "dsh-im-connect weixin-login" first`);
    }
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    if (!raw.botToken || !raw.ilinkUserId) {
        throw new Error(`weixin auth file is incomplete: ${file}`);
    }
    return {
        botToken: raw.botToken,
        ilinkBotId: raw.ilinkBotId ?? '',
        ilinkUserId: raw.ilinkUserId,
        baseUrl: raw.baseUrl ?? DEFAULT_WEIXIN_BASE_URL,
        savedAt: raw.savedAt ?? 0,
    };
}
// ── Conversation context tokens ──────────────────────────────────────────────
/**
 * iLink issues a `context_token` with every inbound message and requires it on
 * every outbound `sendmessage`; without one the server answers HTTP 200 with
 * `ret: -2, errmsg: "prepare failed"`. The token is a conversation capability,
 * not a user id, and expires after roughly a day without an inbound message.
 * Persisting the latest one lets the agent send after a bridge restart; the
 * server remains the authority on whether it is still valid.
 */
const CONTEXT_FILE = '.dsh-weixin-context.json';
function contextFileFor(authFile) {
    return join(dirname(authFile), CONTEXT_FILE);
}
function loadContexts(file) {
    try {
        const raw = JSON.parse(readFileSync(file, 'utf8'));
        if (!raw || typeof raw !== 'object')
            return {};
        const out = {};
        for (const [userId, entry] of Object.entries(raw)) {
            const e = entry;
            if (e && typeof e.token === 'string' && e.token.length > 0) {
                out[userId] = { token: e.token, savedAt: typeof e.savedAt === 'number' ? e.savedAt : 0 };
            }
        }
        return out;
    }
    catch {
        return {};
    }
}
function saveContexts(file, contexts) {
    try {
        writeFileSync(file, JSON.stringify(contexts, null, 2), { encoding: 'utf8', mode: 0o600 });
        chmodSync(file, 0o600);
    }
    catch (err) {
        log.warn('failed to persist WeChat context tokens:', err instanceof Error ? err.message : err);
    }
}
/** A rejected `sendmessage`, carrying whether retrying after a new inbound message may help. */
export class WeixinSendError extends Error {
    code;
    ret;
    constructor(message, code, ret) {
        super(message);
        this.code = code;
        this.ret = ret;
        this.name = 'WeixinSendError';
    }
}
/** Normalize the iLink application-level result; HTTP 200 alone is not success. */
function sendFailure(res) {
    const ret = res?.ret ?? res?.errcode ?? 0;
    if (ret === 0)
        return null;
    return { ret, errmsg: typeof res?.errmsg === 'string' ? res.errmsg : '' };
}
// ── HTTP / protocol helpers ──────────────────────────────────────────────────
function baseInfo(botAgent) {
    return { base_info: { channel_version: CHANNEL_VERSION, bot_agent: botAgent } };
}
/** App-level headers present on every request (no auth). */
function appHeaders() {
    const uin = Math.floor(Math.random() * 0xffffffff) >>> 0;
    return {
        'iLink-App-Id': 'bot',
        'iLink-App-ClientVersion': CLIENT_VERSION,
        'X-WECHAT-UIN': Buffer.from(String(uin), 'utf8').toString('base64'),
    };
}
async function httpJson(args) {
    const ctrl = new AbortController();
    const onAbort = () => ctrl.abort();
    if (args.signal) {
        if (args.signal.aborted)
            ctrl.abort();
        else
            args.signal.addEventListener('abort', onAbort, { once: true });
    }
    const timer = setTimeout(() => ctrl.abort(), args.timeoutMs ?? 30_000);
    try {
        const headers = { ...args.headers };
        let body;
        if (args.body !== undefined) {
            headers['Content-Type'] = 'application/json';
            body = JSON.stringify(args.body);
        }
        const res = await fetch(args.url, { method: args.method, headers, body, signal: ctrl.signal });
        if (!res.ok)
            throw new Error(`HTTP ${res.status} ${res.statusText}`);
        const text = await res.text();
        return (text ? JSON.parse(text) : {});
    }
    finally {
        clearTimeout(timer);
        if (args.signal)
            args.signal.removeEventListener('abort', onAbort);
    }
}
function sleep(ms, signal) {
    return new Promise((res, rej) => {
        const t = setTimeout(res, ms);
        signal?.addEventListener('abort', () => { clearTimeout(t); rej(new Error('aborted')); }, { once: true });
    });
}
async function ask(prompt) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
        return (await rl.question(prompt)).trim();
    }
    finally {
        rl.close();
    }
}
/**
 * QR-scan login against the iLink bot backend. Polls `get_qrcode_status`
 * (35s long-poll) until `confirmed`, then returns the credentials to persist.
 */
export async function loginWeixin(opts = {}) {
    let base = (opts.baseUrl || DEFAULT_WEIXIN_BASE_URL).replace(/\/+$/, '');
    const botAgent = opts.botAgent ?? 'dsh-im-connect';
    const maxRefresh = opts.maxQrRefreshes ?? 3;
    let refresh = 0;
    for (;;) {
        const qr = await httpJson({
            method: 'POST',
            url: `${base}/ilink/bot/get_bot_qrcode?bot_type=3`,
            headers: { ...appHeaders(), AuthorizationType: 'ilink_bot_token' },
            body: { ...baseInfo(botAgent), local_token_list: [] },
            timeoutMs: 20_000,
            signal: opts.signal,
        });
        const qrcodeVal = qr.qrcode;
        if (!qrcodeVal)
            throw new Error('get_bot_qrcode returned no qrcode');
        opts.onQr?.(qr.qrcode_img_content ?? qrcodeVal);
        let needRefresh = false;
        let verifyCode;
        for (;;) {
            const params = new URLSearchParams({ qrcode: qrcodeVal });
            if (verifyCode)
                params.set('verify_code', verifyCode);
            const st = await httpJson({
                method: 'GET',
                url: `${base}/ilink/bot/get_qrcode_status?${params.toString()}`,
                headers: appHeaders(),
                timeoutMs: 40_000,
                signal: opts.signal,
            });
            const status = st.status ?? 'wait';
            opts.onStatus?.(status);
            if (status === 'confirmed') {
                if (!st.bot_token || !st.ilink_user_id)
                    throw new Error('login confirmed but credentials missing');
                if (st.baseurl)
                    base = st.baseurl.replace(/\/+$/, '');
                return {
                    botToken: st.bot_token,
                    ilinkBotId: st.ilink_bot_id ?? '',
                    ilinkUserId: st.ilink_user_id,
                    baseUrl: base,
                    savedAt: Date.now(),
                };
            }
            if (status === 'binded_redirect') {
                throw new Error('this bot is already bound to another client; unbind it there first');
            }
            if (status === 'scaned_but_redirect' && st.redirect_host) {
                base = `https://${st.redirect_host}`.replace(/\/+$/, '');
            }
            else if (status === 'expired' || status === 'verify_code_blocked') {
                needRefresh = true;
                break;
            }
            else if (status.includes('need_verifycode')) {
                if (!process.stdin.isTTY) {
                    throw new Error('绑定需要在手机端输入 PIN，请在交互式终端中重跑 weixin-login');
                }
                verifyCode = await ask('请输入手机微信显示的数字 PIN: ');
                continue; // retry same QR with the code
            }
            // Drop the PIN after it was accepted so later polls stop resending it.
            if (!status.includes('need_verifycode'))
                verifyCode = undefined;
        }
        if (needRefresh) {
            refresh += 1;
            if (refresh > maxRefresh)
                throw new Error('二维码多次过期/被锁，请重新开始登录');
            opts.onStatus?.('refreshing qr');
        }
    }
}
/**
 * A single-flight, headless QR login that the browser drives by polling
 * {@link WeixinLoginManager.snapshot}. The terminal `weixin-login` path stays
 * as a fallback for the PIN-verification flow, which needs a real TTY.
 */
export function createWeixinLoginManager(opts) {
    let phase = 'idle';
    let qrDataUrl;
    let error;
    let ac = null;
    const linked = () => existsSync(opts.authFile());
    const inProgress = () => phase === 'pending' || phase === 'waiting' || phase === 'scanning';
    const snapshot = () => ({ phase, qrDataUrl, error, linked: linked() });
    const start = async () => {
        if (inProgress())
            return snapshot();
        phase = 'pending';
        qrDataUrl = undefined;
        error = undefined;
        const ctrl = new AbortController();
        ac = ctrl;
        void (async () => {
            try {
                const auth = await loginWeixin({
                    baseUrl: opts.baseUrl(),
                    botAgent: opts.botAgent(),
                    signal: ctrl.signal,
                    onQr: (content) => {
                        void QRCode.toDataURL(content, { margin: 1, width: 280, errorCorrectionLevel: 'M' })
                            .then((url) => { qrDataUrl = url; })
                            .catch(() => { });
                    },
                    onStatus: (status) => {
                        if (phase === 'confirmed' || phase === 'error')
                            return;
                        phase = status.includes('scan') ? 'scanning' : 'waiting';
                    },
                });
                saveWeixinAuth(opts.authFile(), auth);
                await opts.onConfirmed(auth);
                phase = 'confirmed';
            }
            catch (err) {
                if (ctrl.signal.aborted) {
                    phase = 'idle';
                    return;
                }
                phase = 'error';
                error = err instanceof Error ? err.message : String(err);
            }
        })();
        return snapshot();
    };
    const disconnect = async () => {
        ac?.abort();
        ac = null;
        phase = 'idle';
        qrDataUrl = undefined;
        error = undefined;
        try {
            unlinkSync(opts.authFile());
        }
        catch {
            /* already gone */
        }
    };
    const abort = () => {
        ac?.abort();
        ac = null;
        phase = 'idle';
        qrDataUrl = undefined;
        error = undefined;
    };
    return { start, snapshot, disconnect, abort };
}
/**
 * iLink can hand the same update to more than one long-poll client, and a
 * plugin remount can briefly leave two clients alive. Keep the dedupe set at
 * module scope so every bridge instance in this process shares it.
 */
const seen = new Set();
/** Split long answers on newline boundaries to stay under per-message limits. */
function splitText(text, max = 1800) {
    if (text.length <= max)
        return [text];
    const out = [];
    let rest = text;
    while (rest.length > max) {
        let cut = rest.lastIndexOf('\n', max);
        if (cut <= 0)
            cut = max;
        out.push(rest.slice(0, cut));
        rest = rest.slice(cut).replace(/^\n/, '');
    }
    if (rest)
        out.push(rest);
    return out;
}
function extractText(items) {
    if (!Array.isArray(items))
        return '';
    const parts = [];
    for (const it of items) {
        if (it?.type === 1 && typeof it.text_item?.text === 'string')
            parts.push(it.text_item.text);
    }
    return parts.join('').trim();
}
export async function startWeixinBridge(cfg, store) {
    const auth = loadWeixinAuth(cfg.weixin.authFile);
    const base = (auth.baseUrl || cfg.weixin.baseUrl || DEFAULT_WEIXIN_BASE_URL).replace(/\/+$/, '');
    const botAgent = cfg.weixin.botAgent;
    const authHeaders = () => ({
        ...appHeaders(),
        AuthorizationType: 'ilink_bot_token',
        Authorization: `Bearer ${auth.botToken}`,
    });
    const api = (path, body, timeoutMs = 30_000, signal) => httpJson({
        method: 'POST',
        url: `${base}${path}`,
        headers: authHeaders(),
        body: { ...body, ...baseInfo(botAgent) },
        timeoutMs,
        signal,
    });
    const sendText = async (target, text, strict = false) => {
        for (const chunk of splitText(text)) {
            try {
                const res = await api('/ilink/bot/sendmessage', {
                    msg: {
                        from_user_id: '',
                        to_user_id: target.to,
                        client_id: randomUUID(),
                        message_type: 2,
                        message_state: 2,
                        context_token: target.contextToken ?? '',
                        item_list: [{ type: 1, text_item: { text: chunk } }],
                    },
                });
                const failure = sendFailure(res);
                if (failure) {
                    const detail = `sendmessage ret=${failure.ret}${failure.errmsg ? ` (${failure.errmsg})` : ''}`;
                    log.error(detail);
                    if (failure.ret === -2 && /prepare failed/i.test(failure.errmsg)) {
                        if (strict) {
                            throw new WeixinSendError('微信拒绝了这条消息：会话令牌缺失或已过期（ret=-2, prepare failed）。' +
                                '请先在微信里给 bot 发一条消息激活会话，再重试。', 'context-token', failure.ret);
                        }
                        break; // reply path: the chat is simply not reachable right now
                    }
                    if (strict) {
                        throw new WeixinSendError(`微信发送失败：${detail}`, 'send-failed', failure.ret);
                    }
                    break; // don't hammer the backend across chunks
                }
            }
            catch (err) {
                if (err instanceof WeixinSendError)
                    throw err;
                log.error('sendmessage failed:', err instanceof Error ? err.message : err);
                if (strict)
                    throw err;
                break; // don't hammer the backend across chunks
            }
        }
    };
    // "Working" indicator: WeChat has no reactions/cards — use the typing state.
    const typingTickets = new Map();
    const setTyping = async (target, on) => {
        try {
            let ticket = typingTickets.get(target.to);
            if (!ticket) {
                const cfgRes = await api('/ilink/bot/getconfig', {
                    ilink_user_id: target.to,
                    context_token: target.contextToken ?? '',
                }, 10_000);
                if (cfgRes?.typing_ticket) {
                    ticket = cfgRes.typing_ticket;
                    typingTickets.set(target.to, ticket);
                }
            }
            if (!ticket)
                return;
            await api('/ilink/bot/sendtyping', {
                ilink_user_id: target.to,
                typing_ticket: ticket,
                status: on ? 1 : 2,
            }, 10_000);
        }
        catch (err) {
            log.debug('typing failed:', err instanceof Error ? err.message : err);
        }
    };
    const queue = new ChatQueue();
    /** Latest inbound context token for the bound user, used by the send tool. */
    const contextFile = contextFileFor(cfg.weixin.authFile);
    const contexts = loadContexts(contextFile);
    let boundFrom = auth.ilinkUserId;
    let boundContextToken = auth.ilinkUserId
        ? contexts[auth.ilinkUserId]?.token
        : undefined;
    const handleTask = async (chatId, target, task) => {
        const workspace = store.getWorkspace(chatId);
        const sessionId = store.get(chatId);
        log.info(`chat=${chatId} ws=${workspace} session=${sessionId ?? '<new>'} task="${task.slice(0, 60)}"`);
        await setTyping(target, true);
        let answer = '';
        const runOnce = (sid) => runDsh(cfg.dsh, {
            task,
            sessionId: sid,
            cwd: workspace,
            onEvent: (ev) => {
                if (ev.type === 'text')
                    answer = ev.text ?? '';
            },
        });
        try {
            let result;
            try {
                result = await runOnce(sessionId);
            }
            catch (err) {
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
            store.set(chatId, result.sessionId);
            await setTyping(target, false);
            const text = result.finalText || answer || '（无输出）';
            const footer = result.sessionId ? `\n\n— DSH · session-${shortSession(result.sessionId)}` : '';
            await sendText(target, text + footer);
        }
        catch (err) {
            await setTyping(target, false);
            const msg = err instanceof Error ? err.message : String(err);
            const detail = err instanceof DshError && err.stderrTail.trim() ? err.stderrTail.trim().slice(-600) : '';
            log.error('task failed:', msg, detail);
            await sendText(target, `${cfg.bridge.errorText}${msg}${detail ? `\n\n${detail}` : ''}`);
        }
    };
    const dispatch = (chatId, target, text, cmd) => {
        if (/^\/(?:new|reset)$/i.test(cmd)) {
            const old = store.get(chatId);
            const had = store.resetSession(chatId);
            const ws = store.getWorkspace(chatId);
            return sendText(target, had
                ? `🔄 已重置会话（原 session-${shortSession(old ?? '')}），下一条消息将在 ${ws} 开启全新会话。`
                : `当前没有会话，下一条消息将在 ${ws} 开启全新会话。`);
        }
        const cd = /^\/cd(?:\s+([\s\S]*))?$/i.exec(cmd);
        if (cd) {
            const arg = (cd[1] ?? '').trim();
            const curWs = store.getWorkspace(chatId);
            if (!arg)
                return sendText(target, `📁 当前工作目录：${curWs}\n用法：/cd <绝对或相对路径>`);
            const cleaned = arg.replace(/^["']|["']$/g, '');
            const dest = isAbsolute(cleaned) ? cleaned : resolve(curWs, cleaned);
            let ok = false;
            try {
                ok = statSync(dest).isDirectory();
            }
            catch {
                ok = false;
            }
            if (!ok)
                return sendText(target, `❌ 目录不存在或不是目录：${dest}`);
            store.setWorkspace(chatId, dest);
            const sid = store.get(chatId);
            return sendText(target, sid
                ? `📁 已切换工作目录到：${dest}\n继续使用该目录已有会话 session-${shortSession(sid)}。`
                : `📁 已切换工作目录到：${dest}\n下一条消息将在该目录开启新会话。`);
        }
        if (/^\/pwd$/i.test(cmd)) {
            return sendText(target, `📁 当前工作目录：${store.getWorkspace(chatId)}`);
        }
        return handleTask(chatId, target, text);
    };
    const handleInbound = (m) => {
        if (!m || m.message_type === 2)
            return; // skip the bot's own messages
        log.debug(`inbound message_type=${m.message_type} id=${m.message_id ?? '-'} seq=${m.seq ?? '-'}`);
        const id = String(m.message_id ?? m.seq ?? '');
        if (id) {
            if (seen.has(id))
                return;
            seen.add(id);
            if (seen.size > 2000) {
                const first = seen.values().next().value;
                if (first)
                    seen.delete(first);
            }
        }
        const from = m.from_user_id;
        if (!from)
            return;
        // Remember the bound user's latest conversation token so the agent tool can
        // send an out-of-band notification without waiting for a reply.
        if (!auth.ilinkUserId || from === auth.ilinkUserId) {
            boundFrom = from;
            boundContextToken = m.context_token;
            if (m.context_token) {
                contexts[from] = { token: m.context_token, savedAt: Date.now() };
                saveContexts(contextFile, contexts);
            }
        }
        const text = extractText(m.item_list);
        if (!text)
            return; // text-only channel for now
        const target = { to: from, contextToken: m.context_token };
        const cmd = normalizeCommand(text);
        log.info(`chat=${from} recv text="${cmd.slice(0, 80)}"`);
        queue.run(from, () => dispatch(from, target, text, cmd));
    };
    let stopped = false;
    const ac = new AbortController();
    let buf = '';
    void api('/ilink/bot/msg/notifystart', {}, 10_000).catch(() => { });
    const loop = async () => {
        let backoff = 2000;
        while (!stopped) {
            try {
                const res = await api('/ilink/bot/getupdates', { get_updates_buf: buf }, 45_000, ac.signal);
                backoff = 2000;
                if (res?.get_updates_buf)
                    buf = res.get_updates_buf;
                if (res && (res.ret === -14 || res.errcode === -14)) {
                    log.warn('weixin: account paused by backend (-14); waiting 1h');
                    await sleep(3_600_000, ac.signal).catch(() => { });
                    continue;
                }
                const msgs = Array.isArray(res?.msgs) ? res.msgs : [];
                for (const m of msgs)
                    handleInbound(m);
            }
            catch (err) {
                if (stopped)
                    break;
                const msg = err instanceof Error ? err.message : String(err);
                // A per-request timeout aborts fetch — that is a normal empty long-poll.
                if (msg.includes('aborted') || msg.includes('AbortError'))
                    continue;
                log.warn('getupdates failed:', msg);
                await sleep(backoff, ac.signal).catch(() => { });
                backoff = Math.min(backoff * 2, 30_000);
            }
        }
    };
    void loop();
    log.info(`weixin bridge started (base=${base}, bot=${auth.ilinkBotId || auth.ilinkUserId})`);
    const send = async (text) => {
        const to = auth.ilinkUserId ?? boundFrom;
        if (!to)
            throw new Error('No bound WeChat user; scan the QR login first.');
        const token = boundContextToken ?? contexts[to]?.token;
        if (!token) {
            throw new WeixinSendError('微信会话未激活：还没有收到过对方的消息，拿不到 context_token。' +
                '请先在微信里给 bot 发一条消息，再重试。', 'context-token');
        }
        try {
            await sendText({ to, contextToken: token }, text, true);
        }
        catch (err) {
            if (err instanceof WeixinSendError && err.code === 'context-token') {
                // The token is single-conversation and expires: drop it so the next
                // attempt reports the accurate "waiting for an inbound message" state
                // instead of replaying a dead token.
                delete contexts[to];
                saveContexts(contextFile, contexts);
                boundContextToken = undefined;
            }
            throw err;
        }
    };
    return {
        stop: async () => {
            stopped = true;
            ac.abort();
            try {
                await api('/ilink/bot/msg/notifystop', {}, 5_000);
            }
            catch {
                /* ignore */
            }
            store.flush();
        },
        send,
    };
}
