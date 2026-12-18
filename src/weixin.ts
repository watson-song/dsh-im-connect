import { chmodSync, existsSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import QRCode from 'qrcode';
import type { BridgeConfig, DshConfig, WeixinConfig } from './config.js';
import { runDsh, DshError, classifySessionAdoptionFailure, type DshEvent } from './dsh-runner.js';
import { createLogger } from './logger.js';
import type { SessionStore } from './session-store.js';
import { ChatQueue, normalizeCommand, sessionResetNotice, shortSession } from './bridge-util.js';
import { chooseHostSession, type HostSessionRunner } from './host-session.js';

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

function encodeClientVersion(v: string): string {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(v);
  if (!m) return '0';
  const n = ((Number(m[1]) & 0xff) << 16) | ((Number(m[2]) & 0xff) << 8) | (Number(m[3]) & 0xff);
  return String(n >>> 0);
}

/** Persisted QR-login credentials (written by `weixin-login`). */
export interface WeixinAuth {
  botToken: string;
  ilinkBotId: string;
  ilinkUserId: string;
  baseUrl: string;
  savedAt: number;
}

export function saveWeixinAuth(file: string, auth: WeixinAuth): void {
  writeFileSync(file, JSON.stringify(auth, null, 2), { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(file, 0o600);
  } catch {
    /* best effort on platforms without POSIX modes */
  }
}

export function loadWeixinAuth(file: string): WeixinAuth {
  if (!existsSync(file)) {
    throw new Error(`weixin auth not found: ${file} — run "dsh-im-connect weixin-login" first`);
  }
  const raw = JSON.parse(readFileSync(file, 'utf8')) as Partial<WeixinAuth>;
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

interface ContextEntry {
  token: string;
  savedAt: number;
}

type ContextMap = Record<string, ContextEntry>;

function contextFileFor(authFile: string): string {
  return join(dirname(authFile), CONTEXT_FILE);
}

function loadContexts(file: string): ContextMap {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object') return {};
    const out: ContextMap = {};
    for (const [userId, entry] of Object.entries(raw as Record<string, unknown>)) {
      const e = entry as Partial<ContextEntry> | null;
      if (e && typeof e.token === 'string' && e.token.length > 0) {
        out[userId] = { token: e.token, savedAt: typeof e.savedAt === 'number' ? e.savedAt : 0 };
      }
    }
    return out;
  } catch {
    return {};
  }
}

function saveContexts(file: string, contexts: ContextMap): void {
  try {
    writeFileSync(file, JSON.stringify(contexts, null, 2), { encoding: 'utf8', mode: 0o600 });
    chmodSync(file, 0o600);
  } catch (err) {
    log.warn('failed to persist WeChat context tokens:', err instanceof Error ? err.message : err);
  }
}

/** A rejected `sendmessage`, carrying whether retrying after a new inbound message may help. */
export class WeixinSendError extends Error {
  constructor(
    message: string,
    readonly code: 'context-token' | 'send-failed',
    readonly ret?: number,
    /** Chunks delivered before the failure; > 0 means the recipient got a partial message. */
    readonly sentChunks = 0,
    /** Total chunks this text was split into. */
    readonly totalChunks = 0,
  ) {
    super(message);
    this.name = 'WeixinSendError';
  }
}

interface SendMessageResponse {
  ret?: number;
  errcode?: number;
  errmsg?: string;
  message_id?: number | string;
}

/** Normalize the iLink application-level result; HTTP 200 alone is not success. */
function sendFailure(res: SendMessageResponse | undefined): { ret: number; errmsg: string } | null {
  const ret = res?.ret ?? res?.errcode ?? 0;
  if (ret === 0) return null;
  return { ret, errmsg: typeof res?.errmsg === 'string' ? res.errmsg : '' };
}

// ── HTTP / protocol helpers ──────────────────────────────────────────────────

function baseInfo(botAgent: string): { base_info: { channel_version: string; bot_agent: string } } {
  return { base_info: { channel_version: CHANNEL_VERSION, bot_agent: botAgent } };
}

/** App-level headers present on every request (no auth). */
function appHeaders(): Record<string, string> {
  const uin = Math.floor(Math.random() * 0xffffffff) >>> 0;
  return {
    'iLink-App-Id': 'bot',
    'iLink-App-ClientVersion': CLIENT_VERSION,
    'X-WECHAT-UIN': Buffer.from(String(uin), 'utf8').toString('base64'),
  };
}

async function httpJson<T = unknown>(args: {
  method: 'GET' | 'POST';
  url: string;
  headers?: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<T> {
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort();
  if (args.signal) {
    if (args.signal.aborted) ctrl.abort();
    else args.signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => ctrl.abort(), args.timeoutMs ?? 30_000);
  try {
    const headers: Record<string, string> = { ...args.headers };
    let body: string | undefined;
    if (args.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(args.body);
    }
    const res = await fetch(args.url, { method: args.method, headers, body, signal: ctrl.signal });
    if (!res.ok) throw new Error(`HTTP ${res.status} ${res.statusText}`);
    const text = await res.text();
    return (text ? JSON.parse(text) : {}) as T;
  } finally {
    clearTimeout(timer);
    if (args.signal) args.signal.removeEventListener('abort', onAbort);
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((res, rej) => {
    const t = setTimeout(res, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); rej(new Error('aborted')); }, { once: true });
  });
}

async function ask(prompt: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(prompt)).trim();
  } finally {
    rl.close();
  }
}

// ── QR login ─────────────────────────────────────────────────────────────────

export interface WeixinLoginOptions {
  baseUrl?: string;
  botAgent?: string;
  /** Called with the QR content to render (usually `qrcode_img_content`). */
  onQr?: (content: string) => void;
  onStatus?: (status: string) => void;
  signal?: AbortSignal;
  maxQrRefreshes?: number;
}

interface QrStatus {
  status?: string;
  bot_token?: string;
  ilink_bot_id?: string;
  ilink_user_id?: string;
  baseurl?: string;
  redirect_host?: string;
}

/**
 * QR-scan login against the iLink bot backend. Polls `get_qrcode_status`
 * (35s long-poll) until `confirmed`, then returns the credentials to persist.
 */
export async function loginWeixin(opts: WeixinLoginOptions = {}): Promise<WeixinAuth> {
  let base = (opts.baseUrl || DEFAULT_WEIXIN_BASE_URL).replace(/\/+$/, '');
  const botAgent = opts.botAgent ?? 'dsh-im-connect';
  const maxRefresh = opts.maxQrRefreshes ?? 3;
  let refresh = 0;

  for (;;) {
    const qr = await httpJson<{ qrcode?: string; qrcode_img_content?: string }>({
      method: 'POST',
      url: `${base}/ilink/bot/get_bot_qrcode?bot_type=3`,
      headers: { ...appHeaders(), AuthorizationType: 'ilink_bot_token' },
      body: { ...baseInfo(botAgent), local_token_list: [] },
      timeoutMs: 20_000,
      signal: opts.signal,
    });
    const qrcodeVal = qr.qrcode;
    if (!qrcodeVal) throw new Error('get_bot_qrcode returned no qrcode');
    opts.onQr?.(qr.qrcode_img_content ?? qrcodeVal);

    let needRefresh = false;
    let verifyCode: string | undefined;
    for (;;) {
      const params = new URLSearchParams({ qrcode: qrcodeVal });
      if (verifyCode) params.set('verify_code', verifyCode);
      const st = await httpJson<QrStatus>({
        method: 'GET',
        url: `${base}/ilink/bot/get_qrcode_status?${params.toString()}`,
        headers: appHeaders(),
        timeoutMs: 40_000,
        signal: opts.signal,
      });
      const status = st.status ?? 'wait';
      opts.onStatus?.(status);

      if (status === 'confirmed') {
        if (!st.bot_token || !st.ilink_user_id) throw new Error('login confirmed but credentials missing');
        if (st.baseurl) base = st.baseurl.replace(/\/+$/, '');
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
      } else if (status === 'expired' || status === 'verify_code_blocked') {
        needRefresh = true;
        break;
      } else if (status.includes('need_verifycode')) {
        if (!process.stdin.isTTY) {
          throw new Error('绑定需要在手机端输入 PIN，请在交互式终端中重跑 weixin-login');
        }
        verifyCode = await ask('请输入手机微信显示的数字 PIN: ');
        continue; // retry same QR with the code
      }

      // Drop the PIN after it was accepted so later polls stop resending it.
      if (!status.includes('need_verifycode')) verifyCode = undefined;
    }

    if (needRefresh) {
      refresh += 1;
      if (refresh > maxRefresh) throw new Error('二维码多次过期/被锁，请重新开始登录');
      opts.onStatus?.('refreshing qr');
    }
  }
}

// ── UI-driven login ──────────────────────────────────────────────────────────

/** Login lifecycle surfaced to the management panel. */
export type WeixinLoginPhase = 'idle' | 'pending' | 'waiting' | 'scanning' | 'confirmed' | 'error';

export interface WeixinLoginSnapshot {
  phase: WeixinLoginPhase;
  /** PNG data URL of the current QR (present while pending/waiting/scanning). */
  qrDataUrl?: string;
  error?: string;
  linked: boolean;
}

/** Opaque iLink identifiers for the linked WeChat account (never the token). */
export interface WeixinIdentity {
  botId?: string;
  userId?: string;
  /** Epoch ms when the QR login was confirmed. */
  linkedAt?: number;
}

/** Live channel facts for the management panel. */
export interface WeixinChannelStatus extends WeixinLoginSnapshot {
  /** The long-poll bridge is running. */
  active: boolean;
  /** Present once an auth file exists; opaque ids, never the bot token. */
  identity?: WeixinIdentity;
}

export interface WeixinLoginManager {
  /** Begin (or return the in-flight) QR login. Non-blocking. */
  start(): Promise<WeixinLoginSnapshot>;
  snapshot(): WeixinLoginSnapshot;
  /** Abort any login, delete the auth file, and report unlinked. */
  disconnect(): Promise<void>;
  /** Abort a running login without touching the auth file (dispose path). */
  abort(): void;
}

/**
 * A single-flight, headless QR login that the browser drives by polling
 * {@link WeixinLoginManager.snapshot}. The terminal `weixin-login` path stays
 * as a fallback for the PIN-verification flow, which needs a real TTY.
 */
export function createWeixinLoginManager(opts: {
  authFile(): string;
  baseUrl(): string;
  botAgent(): string;
  /** Invoked after a successful login once the auth file is written. */
  onConfirmed(auth: WeixinAuth): Promise<void> | void;
}): WeixinLoginManager {
  let phase: WeixinLoginPhase = 'idle';
  let qrDataUrl: string | undefined;
  let error: string | undefined;
  let ac: AbortController | null = null;

  const linked = (): boolean => existsSync(opts.authFile());
  const inProgress = (): boolean => phase === 'pending' || phase === 'waiting' || phase === 'scanning';

  const snapshot = (): WeixinLoginSnapshot => ({ phase, qrDataUrl, error, linked: linked() });

  const start = async (): Promise<WeixinLoginSnapshot> => {
    if (inProgress()) return snapshot();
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
              .catch(() => { /* keep the QR content off the panel if rendering fails */ });
          },
          onStatus: (status) => {
            if (phase === 'confirmed' || phase === 'error') return;
            phase = status.includes('scan') ? 'scanning' : 'waiting';
          },
        });
        saveWeixinAuth(opts.authFile(), auth);
        await opts.onConfirmed(auth);
        phase = 'confirmed';
      } catch (err) {
        if (ctrl.signal.aborted) { phase = 'idle'; return; }
        phase = 'error';
        error = err instanceof Error ? err.message : String(err);
      }
    })();
    return snapshot();
  };

  const disconnect = async (): Promise<void> => {
    ac?.abort();
    ac = null;
    phase = 'idle';
    qrDataUrl = undefined;
    error = undefined;
    try {
      unlinkSync(opts.authFile());
    } catch {
      /* already gone */
    }
  };

  const abort = (): void => {
    ac?.abort();
    ac = null;
    phase = 'idle';
    qrDataUrl = undefined;
    error = undefined;
  };

  return { start, snapshot, disconnect, abort };
}

// ── Runtime bridge ───────────────────────────────────────────────────────────

export interface WeixinBridge {
  stop: () => Promise<void>;
  /** Send a plain-text message to the bound WeChat user. */
  send: (text: string) => Promise<void>;
}

interface ReplyTarget {
  to: string;
  contextToken?: string;
}

/**
 * iLink can hand the same update to more than one long-poll client, and a
 * plugin remount can briefly leave two clients alive. Keep the dedupe set at
 * module scope so every bridge instance in this process shares it.
 */
const seen = new Set<string>();

/** Split long answers on newline boundaries to stay under per-message limits. */
function splitText(text: string, max = 1800): string[] {
  if (text.length <= max) return [text];
  const out: string[] = [];
  let rest = text;
  while (rest.length > max) {
    let cut = rest.lastIndexOf('\n', max);
    if (cut <= 0) cut = max;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\n/, '');
  }
  if (rest) out.push(rest);
  return out;
}

function extractText(items: unknown): string {
  if (!Array.isArray(items)) return '';
  const parts: string[] = [];
  for (const it of items as Array<{ type?: number; text_item?: { text?: string } }>) {
    if (it?.type === 1 && typeof it.text_item?.text === 'string') parts.push(it.text_item.text);
  }
  return parts.join('').trim();
}

/** Collapse whitespace and clip a one-line summary for the chat progress feed. */
function clip(s: string, n = 120): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length > n ? `${one.slice(0, n)}…` : one;
}

/** Emoji for a tool name, for at-a-glance progress. */
function toolIcon(tool: string): string {
  const t = tool.toLowerCase();
  if (/bash|shell|exec|terminal|pwsh|powershell/.test(t)) return '🖥️';
  if (/read|cat/.test(t)) return '📖';
  if (/write|edit|create|patch/.test(t)) return '✏️';
  if (/grep|search|glob|find|list|\brg\b/.test(t)) return '🔎';
  if (/web|fetch|http|browser/.test(t)) return '🌐';
  if (/todo|plan/.test(t)) return '📝';
  return '🔧';
}

/** `{ tool, input }` tool_call event → a single short progress line for the chat. */
function formatToolCall(ev: { tool?: string; input?: unknown }): string {
  const tool = typeof ev.tool === 'string' && ev.tool ? ev.tool : 'tool';
  const input = (ev.input && typeof ev.input === 'object' ? ev.input : {}) as Record<string, unknown>;
  const str = (k: string): string | undefined =>
    typeof input[k] === 'string' && (input[k] as string).trim() ? (input[k] as string) : undefined;
  const pattern = str('pattern');
  const detail =
    str('command') ??
    str('description') ??
    str('path') ?? str('file_path') ?? str('filePath') ??
    (pattern ? `/${pattern}/` : undefined) ??
    (Object.keys(input).length ? JSON.stringify(input) : '');
  return detail ? `${toolIcon(tool)} ${tool}: ${clip(detail)}` : `${toolIcon(tool)} ${tool}`;
}

export async function startWeixinBridge(
  cfg: { dsh: DshConfig; bridge: BridgeConfig; weixin: WeixinConfig },
  store: SessionStore,
  hostSessions?: HostSessionRunner,
): Promise<WeixinBridge> {
  const auth = loadWeixinAuth(cfg.weixin.authFile);
  const base = (auth.baseUrl || cfg.weixin.baseUrl || DEFAULT_WEIXIN_BASE_URL).replace(/\/+$/, '');
  const botAgent = cfg.weixin.botAgent;

  const authHeaders = (): Record<string, string> => ({
    ...appHeaders(),
    AuthorizationType: 'ilink_bot_token',
    Authorization: `Bearer ${auth.botToken}`,
  });

  const api = <T = unknown>(path: string, body: Record<string, unknown>, timeoutMs = 30_000, signal?: AbortSignal): Promise<T> =>
    httpJson<T>({
      method: 'POST',
      url: `${base}${path}`,
      headers: authHeaders(),
      body: { ...body, ...baseInfo(botAgent) },
      timeoutMs,
      signal,
    });

  /**
   * iLink answers `ret=-2, prepare failed` both for a stale `context_token`
   * and for rapid consecutive sends (a chunked answer used to fire all chunks
   * back-to-back). A short pause plus one retry separates a burst throttle
   * from a genuinely dead token. Earlier chunks may already be visible to the
   * recipient, so errors carry `sentChunks`/`totalChunks` instead of claiming
   * that the whole message failed.
   */
  const CHUNK_GAP_MS = 600;
  const sendText = async (target: ReplyTarget, text: string, strict = false): Promise<void> => {
    const chunks = splitText(text);
    let sent = 0;
    for (let index = 0; index < chunks.length; index++) {
      const chunk = chunks[index];
      if (index > 0) await sleep(CHUNK_GAP_MS);
      try {
        let res: SendMessageResponse | undefined;
        let failure: { ret: number; errmsg: string } | null = null;
        for (let attempt = 0; attempt < 2; attempt++) {
          if (attempt > 0) await sleep(1200);
          res = await api<SendMessageResponse>('/ilink/bot/sendmessage', {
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
          failure = sendFailure(res);
          if (!failure) break;
          if (attempt === 0 && failure.ret === -2 && /prepare failed/i.test(failure.errmsg)) {
            log.warn(`sendmessage chunk ${index + 1}/${chunks.length} ret=-2 (prepare failed); retrying once after a pause`);
            continue;
          }
          break;
        }
        if (failure) {
          const detail = `sendmessage chunk ${index + 1}/${chunks.length} ret=${failure.ret}${failure.errmsg ? ` (${failure.errmsg})` : ''}`;
          log.error(`${detail} (sent ${sent}/${chunks.length})`);
          if (failure.ret === -2 && /prepare failed/i.test(failure.errmsg)) {
            if (strict) {
              throw new WeixinSendError(
                sent > 0
                  ? `已发出前 ${sent}/${chunks.length} 段，第 ${index + 1} 段被微信拒绝（ret=-2, prepare failed）。` +
                    '这可能是连续发送触发了限流，也可能会话令牌已过期；请先核对微信里已收到的内容，' +
                    '不要整条重发。稍后再试剩余部分；如仍失败，请先在微信里给 bot 发一条消息激活会话。'
                  : '微信拒绝了这条消息：会话令牌缺失或已过期（ret=-2, prepare failed）。' +
                    '请先在微信里给 bot 发一条消息激活会话，再重试。',
                'context-token',
                failure.ret,
                sent,
                chunks.length,
              );
            }
            break; // reply path: the chat is simply not reachable right now
          }
          if (strict) {
            throw new WeixinSendError(
              `微信发送失败${sent > 0 ? `（前 ${sent}/${chunks.length} 段已发出）` : ''}：${detail}`,
              'send-failed',
              failure.ret,
              sent,
              chunks.length,
            );
          }
          break; // don't hammer the backend across chunks
        }
        sent++;
      } catch (err) {
        if (err instanceof WeixinSendError) throw err;
        log.error('sendmessage failed:', err instanceof Error ? err.message : err);
        if (strict) throw err;
        break; // don't hammer the backend across chunks
      }
    }
  };

  // "Working" indicator: WeChat has no reactions/cards — use the typing state.
  const typingTickets = new Map<string, string>();
  const setTyping = async (target: ReplyTarget, on: boolean): Promise<void> => {
    try {
      let ticket = typingTickets.get(target.to);
      if (!ticket) {
        const cfgRes = await api<{ typing_ticket?: string }>('/ilink/bot/getconfig', {
          ilink_user_id: target.to,
          context_token: target.contextToken ?? '',
        }, 10_000);
        if (cfgRes?.typing_ticket) {
          ticket = cfgRes.typing_ticket;
          typingTickets.set(target.to, ticket);
        }
      }
      if (!ticket) return;
      await api('/ilink/bot/sendtyping', {
        ilink_user_id: target.to,
        typing_ticket: ticket,
        status: on ? 1 : 2,
      }, 10_000);
    } catch (err) {
      log.debug('typing failed:', err instanceof Error ? err.message : err);
    }
  };

  const queue = new ChatQueue();
  /** Latest inbound context token for the bound user, used by the send tool. */
  const contextFile = contextFileFor(cfg.weixin.authFile);
  const contexts = loadContexts(contextFile);
  let boundFrom: string | undefined = auth.ilinkUserId;
  let boundContextToken: string | undefined = auth.ilinkUserId
    ? contexts[auth.ilinkUserId]?.token
    : undefined;

  const handleTask = async (chatId: string, target: ReplyTarget, task: string): Promise<void> => {
    const workspace = store.getWorkspace(chatId);
    const sessionId = store.get(chatId);
    const model = store.getModel(chatId) ?? cfg.dsh.model;
    log.info(`chat=${chatId} ws=${workspace} session=${sessionId ?? '<new>'} model=${model ?? '<default>'} task="${task.slice(0, 60)}"`);

    await setTyping(target, true);

    // WeChat cannot edit messages, so token-level streaming would just flood the
    // chat — exactly why cc-connect's stream_preview excludes WeChat. Instead we
    // surface discrete one-shot events (chiefly tool calls) as short messages, so
    // a long turn visibly keeps working instead of looking hung. Bursts coalesce
    // into at most ~one message per throttle window. The authoritative answer
    // still arrives once, at the end.
    let answer = '';
    const throttleMs = Math.max(cfg.bridge.streamThrottleMs, 800);

    let pending = '';
    let lastSent = 0;
    let flushing = false;
    let progressOn = true;
    let flushTimer: NodeJS.Timeout | undefined;
    let inflight: Promise<void> = Promise.resolve();

    const scheduleFlush = (): void => {
      if (flushTimer || !progressOn) return;
      const wait = Math.max(0, throttleMs - (Date.now() - lastSent));
      flushTimer = setTimeout(flush, wait);
    };
    function flush(): void {
      flushTimer = undefined;
      if (!progressOn || flushing || !pending) return;
      const chunk = pending;
      pending = '';
      flushing = true;
      inflight = sendText(target, chunk, true)
        .then(() => { lastSent = Date.now(); })
        .catch((err: unknown) => {
          // Progress is best-effort; a rejected send (e.g. an expired context
          // token) disables live output for the rest of the turn instead of
          // hammering the backend on every throttle tick.
          progressOn = false;
          log.debug('live progress send failed; disabling:', err instanceof Error ? err.message : err);
        })
        .finally(() => {
          flushing = false;
          if (pending && progressOn) scheduleFlush();
        });
    }
    const stopProgress = async (): Promise<void> => {
      progressOn = false;
      if (flushTimer) {
        clearTimeout(flushTimer);
        flushTimer = undefined;
      }
      await inflight.catch(() => {});
    };

    const runOnce = (sid: string | undefined) =>
      runDsh(cfg.dsh, {
        task,
        sessionId: sid,
        cwd: workspace,
        model,
        onEvent: (ev: DshEvent) => {
          // `text` is a cumulative full-answer snapshot; keep the latest as a
          // fallback for the final message. Nothing is streamed from it.
          if (ev.type === 'text') {
            answer = (ev as { text?: string }).text ?? '';
          } else if (ev.type === 'tool_call') {
            const line = formatToolCall(ev as { tool?: string; input?: unknown });
            if (line) {
              pending += (pending ? '\n' : '') + line;
              scheduleFlush();
            }
          } else if (ev.type === 'tool_result') {
            const e = ev as { status?: string };
            if (typeof e.status === 'string' && /error|fail|denied|abort|timeout/i.test(e.status)) {
              pending += (pending ? '\n' : '') + `❌ 工具失败（${e.status}）`;
              scheduleFlush();
            }
          }
        },
      });

    try {
      let result: { sessionId: string; finalText: string };
      let notice = '';
      try {
        result = await runOnce(sessionId);
      } catch (err) {
        const failure = classifySessionAdoptionFailure(err);
        if (sessionId && failure === 'preset' && hostSessions?.available()) {
          // The saved Session runs under a desktop agent preset the headless
          // one-shot runner cannot compose. Prompt the same Session through
          // the desktop Host's in-process session controller instead.
          const why = err instanceof Error ? err.message : String(err);
          log.info(`session ${sessionId} runs under a desktop preset; continuing via the Host session controller (${why})`);
          const host = await hostSessions.runTurn(sessionId, task, cfg.dsh.timeoutMinutes * 60_000);
          if (host.stop === 'timeout') throw new Error('等待桌面会话结束超时，请检查桌面端是否卡住。');
          result = { sessionId, finalText: host.text };
          if (host.stop === 'input-required') {
            notice = '⏸ 该会话正在等待桌面端的确认（审批 / 提问），请到桌面端处理后再继续。\n\n';
          }
        } else if (sessionId && failure) {
          // A missing session or one the Host cannot adopt either: reset the
          // chat's id and retry this message once in a fresh session.
          const why = err instanceof Error ? err.message : String(err);
          log.warn(`session ${sessionId} cannot be resumed (${failure}): ${why}; starting a new one`);
          store.resetSession(chatId);
          answer = '';
          pending = '';
          result = await runOnce(undefined);
          notice = sessionResetNotice(sessionId, why, failure);
        } else {
          throw err;
        }
      }

      await stopProgress();
      store.set(chatId, result.sessionId);
      await setTyping(target, false);
      const text = notice + (result.finalText || answer || '（无输出）');
      const footer = result.sessionId ? `\n\n— DSH · session-${shortSession(result.sessionId)}` : '';
      await sendText(target, text + footer);
    } catch (err) {
      await stopProgress();
      await setTyping(target, false);
      const msg = err instanceof Error ? err.message : String(err);
      const tail = err instanceof DshError ? err.stderrTail.trim() : '';
      const detail = tail && !tail.includes(msg) ? tail.slice(-600) : '';
      log.error('task failed:', msg, detail);
      await sendText(target, `${cfg.bridge.errorText}${msg}${detail ? `\n\n${detail}` : ''}`);
    }
  };

  const dispatch = (chatId: string, target: ReplyTarget, text: string, cmd: string): Promise<void> => {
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
      if (!arg) return sendText(target, `📁 当前工作目录：${curWs}\n用法：/cd <绝对或相对路径>`);
      const cleaned = arg.replace(/^["']|["']$/g, '');
      const dest = isAbsolute(cleaned) ? cleaned : resolve(curWs, cleaned);
      let ok = false;
      try {
        ok = statSync(dest).isDirectory();
      } catch {
        ok = false;
      }
      if (!ok) return sendText(target, `❌ 目录不存在或不是目录：${dest}`);
      store.setWorkspace(chatId, dest);
      const sid = store.get(chatId);
      return sendText(target, sid
        ? `📁 已切换工作目录到：${dest}\n继续使用该目录已有会话 session-${shortSession(sid)}。`
        : `📁 已切换工作目录到：${dest}\n下一条消息将在该目录开启新会话。`);
    }

    const modelMatch = /^\/model(?:\s+([\s\S]*))?$/i.exec(cmd);
    if (modelMatch) {
      const arg = (modelMatch[1] ?? '').trim();
      const available = cfg.dsh.models ?? [];
      if (!arg) {
        const current = store.getModel(chatId) ?? cfg.dsh.model ?? '默认（profile）';
        return sendText(target, `🤖 当前模型：${current}${available.length ? `\n可选：${available.join(', ')}` : ''}\n用法：/model <model-id>；/model reset 恢复默认`);
      }
      if (/^reset$/i.test(arg)) {
        const had = store.clearModel(chatId);
        return sendText(target, `🤖 已恢复默认模型：${cfg.dsh.model ?? 'profile 默认'}${had ? '' : '（原本没有覆盖）'}`);
      }
      if (available.length > 0 && !available.includes(arg)) {
        return sendText(target, `❌ 未知模型：${arg}\n可选：${available.join(', ')}`);
      }
      store.setModel(chatId, arg);
      return sendText(target, `🤖 已切换模型：${arg}\n下一条消息生效。`);
    }

    if (/^\/pwd$/i.test(cmd)) {
      return sendText(target, `📁 当前工作目录：${store.getWorkspace(chatId)}`);
    }

    const useMatch = /^\/use(?:\s+([\s\S]+))?$/i.exec(cmd);
    if (useMatch) {
      const ref = (useMatch[1] ?? '').trim();
      return (async () => {
        const choice = await chooseHostSession(hostSessions, ref);
        if (!choice.ok || !choice.session?.cwd) return sendText(target, choice.message);
        store.setWorkspace(chatId, choice.session.cwd);
        store.set(chatId, choice.session.sessionId);
        await sendText(target, choice.message);
      })();
    }

    return handleTask(chatId, target, text);
  };

  const handleInbound = (m: { message_type?: number; message_id?: number; seq?: number; from_user_id?: string; context_token?: string; item_list?: unknown }): void => {
    if (!m || m.message_type === 2) return; // skip the bot's own messages
    log.debug(`inbound message_type=${m.message_type} id=${m.message_id ?? '-'} seq=${m.seq ?? '-'}`);
    const id = String(m.message_id ?? m.seq ?? '');
    if (id) {
      if (seen.has(id)) return;
      seen.add(id);
      if (seen.size > 2000) {
        const first = seen.values().next().value;
        if (first) seen.delete(first);
      }
    }
    const from = m.from_user_id;
    if (!from) return;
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
    if (!text) return; // text-only channel for now
    const target: ReplyTarget = { to: from, contextToken: m.context_token };
    const cmd = normalizeCommand(text);
    log.info(`chat=${from} recv text="${cmd.slice(0, 80)}"`);
    queue.run(from, () => dispatch(from, target, text, cmd));
  };

  let stopped = false;
  const ac = new AbortController();
  let buf = '';

  void api('/ilink/bot/msg/notifystart', {}, 10_000).catch(() => {});

  const loop = async (): Promise<void> => {
    let backoff = 2000;
    while (!stopped) {
      try {
        const res = await api<{ ret?: number; errcode?: number; msgs?: unknown[]; get_updates_buf?: string }>(
          '/ilink/bot/getupdates',
          { get_updates_buf: buf },
          45_000,
          ac.signal,
        );
        backoff = 2000;
        if (res?.get_updates_buf) buf = res.get_updates_buf;
        if (res && (res.ret === -14 || res.errcode === -14)) {
          log.warn('weixin: account paused by backend (-14); waiting 1h');
          await sleep(3_600_000, ac.signal).catch(() => {});
          continue;
        }
        const msgs = Array.isArray(res?.msgs) ? res.msgs : [];
        for (const m of msgs) handleInbound(m as Parameters<typeof handleInbound>[0]);
      } catch (err) {
        if (stopped) break;
        const msg = err instanceof Error ? err.message : String(err);
        // A per-request timeout aborts fetch — that is a normal empty long-poll.
        if (msg.includes('aborted') || msg.includes('AbortError')) continue;
        log.warn('getupdates failed:', msg);
        await sleep(backoff, ac.signal).catch(() => {});
        backoff = Math.min(backoff * 2, 30_000);
      }
    }
  };
  void loop();

  log.info(`weixin bridge started (base=${base}, bot=${auth.ilinkBotId || auth.ilinkUserId})`);

  const send = async (text: string): Promise<void> => {
    const to = auth.ilinkUserId ?? boundFrom;
    if (!to) throw new Error('No bound WeChat user; scan the QR login first.');
    const token = boundContextToken ?? contexts[to]?.token;
    if (!token) {
      throw new WeixinSendError(
        '微信会话未激活：还没有收到过对方的消息，拿不到 context_token。' +
          '请先在微信里给 bot 发一条消息，再重试。',
        'context-token',
      );
    }
    try {
      await sendText({ to, contextToken: token }, text, true);
    } catch (err) {
      if (err instanceof WeixinSendError && err.code === 'context-token' && err.sentChunks === 0) {
        // The token is single-conversation and expires: drop it so the next
        // attempt reports the accurate "waiting for an inbound message" state
        // instead of replaying a dead token. A partial delivery is excluded:
        // chunks already accepted prove the token worked, so a later -2 is
        // more likely a burst throttle and must not discard a usable token.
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
      } catch {
        /* ignore */
      }
      store.flush();
    },
    send,
  };
}
