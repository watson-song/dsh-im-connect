import Schema from '@deepseek-ai/schemastery';
import { existsSync } from 'node:fs';
import {
  normalizeBridge,
  normalizeDsh,
  normalizeFeishu,
  normalizeSessionStore,
  normalizeWeixin,
  type BridgeConfig,
  type DshConfig,
  type FeishuConfig,
  type WeixinConfig,
} from './config.js';
import { startBridge, type Bridge } from './feishu.js';
import { sendFeishuText } from './feishu-send.js';
import { createLogger, setLogLevel, type LogLevel } from './logger.js';
import { SessionStore } from './session-store.js';
import { startWeixinBridge, createWeixinLoginManager, loadWeixinAuth, type WeixinBridge, type WeixinChannelStatus } from './weixin.js';
import { registerFeishuWebApi, type FeishuBridgeStatus, type FeishuWebApi } from './web-api.js';
import { createHostSessionRunner } from './host-session.js';

/**
 * `dsh-im-connect` — a cordis plugin that bridges Feishu (Lark) and WeChat
 * chats to DeepSeek Harness. Loaded as a profile bundle, it starts a Feishu
 * long-connection and, for every chat message, runs one `dsh headless` turn
 * pinned to that chat's persisted session. An optional WeChat (iLink) bot
 * channel runs alongside it.
 *
 * The module shape (`name`, `inject`, `Config`, `apply`) follows the cordis
 * plugin convention used by the harness's own packages.
 *
 * The `feishu`, `dsh`, and `bridge` config subtrees are declared
 * `.volatile()`: the Plugins page's configuration form edits them in place
 * (only volatile fields are form-editable), and this module reads them live —
 * spawn options per message, bridge behavior per event, and Feishu
 * credentials through a watcher that restarts the long-connection when they
 * change. `logLevel` and `sessionStore` are ordinary configuration: editing
 * them remounts the plugin through the config editor.
 */
export const name = 'im-connect';

/** This plugin talks to the outside world and needs no harness service. The
 *  optional web management API joins `webServer`/`connection` through a
 *  `ctx.inject` child when the profile serves browsers; the optional `tools`
 *  child registers `weixin_send` for agent sessions. */
export const inject: string[] = [];

/** Schemastery schema for the `config:` block in `cordis.patch.yml`. */
export const Config = Schema.object({
  logLevel: Schema.string().default('info'),
  feishu: Schema.object({
    appId: Schema.string().role('secret'),
    appSecret: Schema.string().role('secret'),
    encryptKey: Schema.string().role('secret'),
    verificationToken: Schema.string().role('secret'),
  })
    .default({})
    .volatile(),
  dsh: Schema.object({
    binPath: Schema.string().default('dsh'),
    profile: Schema.string().default('headless'),
    patchFile: Schema.string(),
    workspace: Schema.string(),
    permissionMode: Schema.string(),
    approvalPolicy: Schema.string(),
    addDirs: Schema.array(Schema.string()).default([]),
    model: Schema.string(),
    modelProvider: Schema.string().default('sf-llm'),
    models: Schema.array(Schema.string()).default([]),
    timeoutMinutes: Schema.number().default(30),
  })
    .default({})
    .volatile(),
  bridge: Schema.object({
    allowChatIds: Schema.array(Schema.string()),
    allowSenderIds: Schema.array(Schema.string()),
    showThinking: Schema.boolean().default(true),
    streamThrottleMs: Schema.number().default(1200),
    ackText: Schema.string().default('收到，正在执行…'),
    errorText: Schema.string().default('⚠️ 执行失败：'),
  })
    .default({})
    .volatile(),
  weixin: Schema.object({
    enabled: Schema.boolean().default(false),
    authFile: Schema.string(),
    baseUrl: Schema.string(),
    botAgent: Schema.string(),
  }).default({}),
  sessionStore: Schema.string(),
});

/** The subset of the cordis Context this plugin relies on. */
interface PluginContext {
  on(event: string, listener: (...args: any[]) => unknown): unknown;
  /** Optional-service child context (cordis `ctx.inject`). */
  inject(
    services: string[],
    callback: (services: Record<string, any>) => void | (() => void),
  ): unknown;
  /** Cordis lifecycle effect: its returned disposer runs when the plugin unloads. */
  effect(callback: () => unknown): unknown;
  /** Cordis's service lookup (optional here: older hosts may not expose it). */
  get?(name: string): unknown;
}

/**
 * The resolved plugin config: volatile subtrees arrive wrapped as live
 * `{ get() }` nodes once a form edit updates them in place.
 */
interface LiveSection<T> {
  get(): T;
}

interface ResolvedConfig {
  logLevel?: string;
  feishu?: Partial<FeishuConfig> | LiveSection<Partial<FeishuConfig>>;
  dsh?: Partial<DshConfig> | LiveSection<Partial<DshConfig>>;
  bridge?: Partial<BridgeConfig> | LiveSection<Partial<BridgeConfig>>;
  weixin?: Partial<WeixinConfig>;
  sessionStore?: string;
}

const log = createLogger('plugin');

/** Canonical result of the `weixin_send` tool. */
interface WeixinSendResult {
  sent: boolean;
  text: string;
}

/** Canonical result of the `feishu_send` tool. */
interface FeishuSendResult {
  sent: boolean;
  text: string;
  chatId: string;
  messageId: string;
}

/**
 * Structural subset of DSH's `ToolDefinition`. The definitions are plain
 * objects so the plugin does not need a build/runtime dependency on
 * `@deepseek-ai/dsh-tools` (it is shipped with the host, not published at the
 * host's version).
 */
interface SimpleToolDefinition<T> {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  output: {
    schema: Record<string, unknown>;
    render: (args: unknown, value: T) => Array<{ type: 'text'; text: string }>;
  };
  execute: (args: unknown, exec: unknown) => Promise<T>;
}

/** Register the tool through an optional child context; profiles without the
 *  `tools` service keep the bridge running but expose no agent tool. */
function registerSimpleTool<T>(ctx: PluginContext, tool: SimpleToolDefinition<T>): () => void {
  const child = ctx.inject(['tools'], (services) => {
    const dispose = services.tools?.register?.(tool);
    return () => {
      if (typeof dispose === 'function') dispose();
    };
  });
  return () => {
    if (typeof child === 'function') child();
  };
}

/** Read the current value of a possibly-volatile config node. */
function live<T>(section: T | LiveSection<T> | undefined): Partial<T> | undefined {
  if (section !== null && typeof section === 'object' && typeof (section as LiveSection<T>).get === 'function') {
    return (section as LiveSection<T>).get();
  }
  return section as Partial<T> | undefined;
}

/** How long between credential-change checks (the host updates volatiles silently). */
const RECONNECT_POLL_MS = 5_000;

/**
 * Plugin entry. Starts the Feishu bridge as soon as valid credentials are
 * visible (initially or after an in-place form edit), restarts it when the
 * credentials change, and keeps running until the host disposes the plugin.
 *
 * A misconfigured or unreachable Feishu app is logged and leaves the bridge
 * inactive instead of failing the whole host profile; the watcher retries
 * whenever the configuration changes.
 */
export async function apply(ctx: PluginContext, config: ResolvedConfig): Promise<void> {
  const baseDir = process.env.DSH_HOME ?? process.cwd();
  const configuredLevel = typeof config?.logLevel === 'string' ? config.logLevel : 'info';
  setLogLevel((['debug', 'info', 'warn', 'error'] as const).includes(configuredLevel as LogLevel)
    ? (configuredLevel as LogLevel)
    : 'info');

  const store = new SessionStore(
    normalizeSessionStore(config?.sessionStore, baseDir),
    normalizeDsh(live(config?.dsh), baseDir).workspace,
  );

  // In-process resources of the desktop Host. Present only when the profile
  // mounts the API session controller; the headless profile has none. Lets a
  // chat continue a Session that runs under a desktop agent preset, which the
  // preset-less one-shot runner cannot adopt.
  const hostSessions = createHostSessionRunner((name) => ctx.get?.(name));


  // Live view over the volatile subtrees; every property access re-reads.
  const view = {
    get feishu(): FeishuConfig {
      return normalizeFeishu(live(config?.feishu));
    },
    get dsh(): DshConfig {
      return normalizeDsh(live(config?.dsh), baseDir);
    },
    get bridge(): BridgeConfig {
      return normalizeBridge(live(config?.bridge));
    },
  };

  const weixinCfg = normalizeWeixin(config?.weixin, baseDir);

  let bridge: Bridge | null = null;
  let weixinBridge: WeixinBridge | null = null;
  /** In-flight `startWeixinBridge`; keeps remounts from starting two pollers. */
  let weixinStarting: Promise<void> | null = null;
  let weixinError: string | null = null;
  let lastCreds = '';
  let lastError: string | null = null;
  let chain: Promise<void> = Promise.resolve();

  // Weixin channel run-time control: the management panel connects/disconnects
  // it live (QR login → start bridge); credentials persist in `authFile`, so a
  // restart reconnects automatically.
  const weixinView = {
    get dsh(): DshConfig {
      return view.dsh;
    },
    get bridge(): BridgeConfig {
      return view.bridge;
    },
    weixin: weixinCfg,
  };

  /**
   * Start the WeChat bridge at most once per apply. `startWeixinBridge` is
   * async: without the in-flight promise, two callers (apply + a QR-login
   * confirmation, or a remount racing the previous apply) both pass the
   * `weixinBridge` null check. The loser then overwrites the field and its
   * long-poll loop is orphaned — every inbound message is processed twice.
   */
  const startWeixin = (): Promise<void> => {
    if (disposed || weixinBridge) return Promise.resolve();
    if (weixinStarting) return weixinStarting;
    weixinStarting = (async () => {
      try {
        const started = await startWeixinBridge(weixinView, store, hostSessions);
        // A remount may dispose this apply while the bridge was starting:
        // tear the fresh poller down instead of leaking it.
        if (disposed) {
          await started.stop().catch(() => {});
          return;
        }
        weixinBridge = started;
        weixinError = null;
        log.info('weixin bridge active');
      } catch (err) {
        weixinError = err instanceof Error ? err.message : String(err);
        log.error(`failed to start Weixin bridge: ${weixinError}`);
      } finally {
        weixinStarting = null;
      }
    })();
    return weixinStarting;
  };

  const stopWeixin = async (): Promise<void> => {
    // A stop can race an in-flight start (remount / disconnect): wait for the
    // start to settle so the fresh bridge is the one that gets stopped.
    if (weixinStarting) await weixinStarting.catch(() => {});
    if (!weixinBridge) return;
    const current = weixinBridge;
    weixinBridge = null;
    await current.stop().catch(() => {});
  };

  const sendWeixin = async (text: string): Promise<void> => {
    if (!weixinBridge) await startWeixin();
    if (!weixinBridge) {
      throw new Error(weixinError ?? 'WeChat is not connected; bind WeChat in the plugin panel first.');
    }
    try {
      await weixinBridge.send(text);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`weixin_send failed: ${msg}`);
    }
  };

  const weixinTool: SimpleToolDefinition<WeixinSendResult> = {
    name: 'weixin_send',
    description:
      'Send a text message to the bound WeChat user. Call this whenever the user asks you to notify, remind, or message them on WeChat (发微信、微信通知、微信提醒、通知我微信). There is exactly one bound recipient; do not ask for a recipient id.',
    parameters: {
      type: 'object',
      properties: {
        text: {
          type: 'string',
          description: 'Message text to send to the bound WeChat user.',
        },
      },
      required: ['text'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          sent: { type: 'boolean' },
          text: { type: 'string' },
        },
        required: ['sent', 'text'],
      },
      render: (_args, value) => [{ type: 'text', text: `已发送到微信：${value.text}` }],
    },
    async execute(args) {
      const text = typeof (args as { text?: unknown } | null)?.text === 'string'
        ? (args as { text: string }).text
        : '';
      if (!text.trim()) throw new Error('weixin_send: text is required');
      await sendWeixin(text);
      return { sent: true, text };
    },
  };
  const disposeWeixinTool = registerSimpleTool(ctx, weixinTool);

  /**
   * Send one Feishu message through the bot's REST API — independent of the
   * long connection, so it works whenever the credentials are valid. A
   * missing chatId targets the most recently active chat (the last chat that
   * messaged the bot), which makes "notify me on Feishu" one call.
   */
  const sendFeishu = async (text: string, chatId?: string): Promise<FeishuSendResult> => {
    let target = chatId;
    if (!target) {
      const rows = store.list();
      const latest = rows.length > 0 ? rows[rows.length - 1] : undefined;
      if (!latest) {
        throw new Error('feishu_send: no chatId given and no chat has messaged the bot yet — pass the chat\'s oc_… id');
      }
      target = latest.chatId;
    }
    const result = await sendFeishuText(view.feishu, target, text);
    return { sent: true, text, chatId: target, messageId: result.messageId };
  };

  const feishuTool: SimpleToolDefinition<FeishuSendResult> = {
    name: 'feishu_send',
    description:
      'Send a text message to a Feishu (Lark) chat through the bot. Call this whenever the user asks you to notify, remind, or message them on Feishu (发飞书、飞书通知、飞书提醒、通知我飞书). Omit chatId to send to the most recently active Feishu chat.',
    parameters: {
      type: 'object',
      properties: {
        text: {
          type: 'string',
          description: 'Message text to send to the chat.',
        },
        chatId: {
          type: 'string',
          description: 'Target Feishu chat id (oc_…). Omit it to send to the most recently active chat — the last chat that messaged the bot.',
        },
      },
      required: ['text'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          sent: { type: 'boolean', required: true },
          text: { type: 'string', required: true },
          chatId: { type: 'string', required: true },
          messageId: { type: 'string', required: true },
        },
      },
      render: (_args, value) => [{ type: 'text', text: `已发送到飞书 ${value.chatId}（message ${value.messageId || 'n/a'}）：${value.text}` }],
    },
    async execute(args) {
      const a = (args ?? {}) as { text?: unknown; chatId?: unknown };
      const text = typeof a.text === 'string' ? a.text : '';
      if (!text.trim()) throw new Error('feishu_send: text is required');
      const chatId = typeof a.chatId === 'string' && a.chatId.trim() ? a.chatId.trim() : undefined;
      return sendFeishu(text, chatId);
    },
  };
  const disposeFeishuTool = registerSimpleTool(ctx, feishuTool);

  const weixinLogin = createWeixinLoginManager({
    authFile: () => weixinCfg.authFile,
    baseUrl: () => weixinCfg.baseUrl,
    botAgent: () => weixinCfg.botAgent,
    onConfirmed: async () => {
      await startWeixin();
    },
  });

  const weixinStatus = (): WeixinChannelStatus => {
    const snap = weixinLogin.snapshot();
    let identity: WeixinChannelStatus['identity'];
    if (snap.linked) {
      try {
        const a = loadWeixinAuth(weixinCfg.authFile);
        identity = {
          botId: a.ilinkBotId || undefined,
          userId: a.ilinkUserId || undefined,
          linkedAt: a.savedAt || undefined,
        };
      } catch {
        /* file vanished between the exists check and the read */
      }
    }
    return { ...snap, active: weixinBridge !== null, error: weixinError ?? snap.error, identity };
  };

  const credsSignature = (f: FeishuConfig): string =>
    JSON.stringify([f.appId, f.appSecret, f.encryptKey ?? '', f.verificationToken ?? '']);

  const validCreds = (f: FeishuConfig): boolean =>
    /^cli_[0-9a-f]{16}$/i.test(f.appId) && f.appSecret.length > 0;

  const reconcile = async (): Promise<void> => {
    const f = view.feishu;
    const signature = credsSignature(f);
    if (signature === lastCreds) return;
    lastCreds = signature;

    if (!validCreds(f)) {
      if (bridge) {
        const previous = bridge;
        bridge = null;
        await previous.stop().catch(() => {});
      }
      lastError = 'feishu.appId/appSecret missing or invalid (expected cli_ + 16 hex chars)';
      log.error(
        `${lastError}; bridge inactive. ` +
          'Set them on the plugin configuration page (Plugins → IM 连接) or via FEISHU_APP_ID / FEISHU_APP_SECRET.',
      );
      return;
    }

    const previous = bridge;
    bridge = null;
    try {
      bridge = await startBridge(view, store, hostSessions);
      lastError = null;
      const d = view.dsh;
      log.info(`im-connect active (workspace: ${d.workspace}, profile: ${d.profile})`);
      // The plugin may have been disposed while the long-connection was still
      // starting: tear the fresh bridge down instead of leaking it.
      if (disposed) {
        const orphan = bridge;
        bridge = null;
        await orphan.stop().catch(() => {});
        return;
      }
    } catch (err) {
      bridge = null;
      const msg = err instanceof Error ? err.message : String(err);
      lastError = `failed to start Feishu bridge: ${msg}`;
      log.error(`${lastError}; retrying when the configuration changes.`);
    } finally {
      if (previous) await previous.stop().catch(() => {});
    }
  };

  /**
   * Stop every outbound channel and let the next reconcile start from scratch
   * if the profile declares us again. Resetting `lastCreds` matters: otherwise
   * `reconcile` would short-circuit on the unchanged credential signature.
   */
  const scheduleReconcile = (): void => {
    chain = chain
      .then(() => reconcile())
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        log.error('credential reconcile failed:', msg);
      });
  };

  // Live bridge facts for the web management panel; never includes secrets.
  const status = (): FeishuBridgeStatus => {
    const f = view.feishu;
    return {
      active: bridge !== null,
      error: lastError,
      credentials: {
        appId: f.appId,
        appIdSet: f.appId.length > 0,
        appIdValid: validCreds(f),
        appSecretSet: f.appSecret.length > 0,
      },
    };
  };

  const webApi: FeishuWebApi = {
    status,
    listSessions: () => store.list(),
    clearSession: (chatId) => store.clear(chatId),
    clearAllSessions: () => store.clearAll(),
    storePath: () => store.path(),
    weixinStatus,
    weixinLoginStart: () => weixinLogin.start(),
    weixinDisconnect: async () => {
      await weixinLogin.disconnect();
      await stopWeixin();
    },
    armNotify,
    notifyState,
  };

  // ── Turn-completion notification ("bell" on a user message) ──────────────
  // The chat bubble's bell arms one session; when that session's turn ends,
  // the last assistant answer is pushed to the most recently active Feishu
  // chat through the same REST path as `feishu_send`. The bell's outcome is
  // recorded per messageId so the page can color it green (sent) or red
  // (failed). State is in-memory: a plugin reload clears pending bells.

  /** Session id → the armed bell's message id. */
  const armedBells = new Map<string, string>();
  /** messageId → latest bell outcome, newest last, trimmed to the recent tail. */
  const bellOutcomes = new Map<string, { sessionId: string; state: 'armed' | 'sent' | 'failed'; at: number }>();
  /** Last committed assistant text per session (from the session/event feed). */
  const lastAssistantText = new Map<string, string>();

  const recordOutcome = (messageId: string, sessionId: string, state: 'armed' | 'sent' | 'failed'): void => {
    bellOutcomes.set(messageId, { sessionId, state, at: Date.now() });
    while (bellOutcomes.size > 100) {
      const oldest = bellOutcomes.keys().next().value;
      if (oldest === undefined) break;
      bellOutcomes.delete(oldest);
    }
  };

  const notifyTargetChat = (): string | undefined => {
    // The store mixes Feishu and Weixin chats; a Feishu REST send needs an
    // oc_… chat id, so the bell targets the most recently active Feishu chat.
    const rows = store.list().filter((row) => row.chatId.startsWith('oc_'));
    return rows.length > 0 ? rows[rows.length - 1].chatId : undefined;
  };

  /** Which channels the bell can try, in its fallback order. */
  const notifyChannels = (): { weixin: boolean; feishu: boolean } => ({
    weixin: weixinCfg.enabled || existsSync(weixinCfg.authFile),
    feishu: validCreds(view.feishu),
  });

  /**
   * Deliver one bell notice: Weixin first (the bound user), Feishu as the
   * fallback when Weixin is unconfigured or the send fails. Resolves with
   * the channel used, or null when neither channel is configured. Throws
   * only when both configured channels failed.
   */
  const sendBellNotice = async (body: string): Promise<{ channel: string } | null> => {
    const channels = notifyChannels();
    if (channels.weixin) {
      try {
        await sendWeixin(body);
        return { channel: 'weixin' };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log.warn(`notify: weixin send failed; falling back to feishu: ${msg}`);
      }
    }
    if (channels.feishu) {
      const chatId = notifyTargetChat();
      if (chatId) {
        await sendFeishuText(view.feishu, chatId, body);
        return { channel: 'feishu' };
      }
    }
    return null;
  };

  const extractAssistantText = (event: { data?: { message?: { content?: Array<{ type?: string; text?: string }> } } }): string => {
    const blocks = event.data?.message?.content ?? [];
    return blocks
      .filter((b) => b?.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text as string)
      .join('')
      .trim();
  };

  function armNotify(sessionId: string, messageId: string, active: boolean): { armed: boolean } {
    if (active) {
      armedBells.set(sessionId, messageId);
      if (messageId) recordOutcome(messageId, sessionId, 'armed');
    } else {
      armedBells.delete(sessionId);
      if (messageId) bellOutcomes.delete(messageId);
    }
    return { armed: armedBells.has(sessionId) };
  }

  /** Outcome table + channel availability for the page's bell rendering. */
  function notifyState(): {
    outcomes: Array<{ messageId: string; sessionId: string; state: string; at: number }>;
    channels: { weixin: boolean; feishu: boolean };
  } {
    return {
      outcomes: Array.from(bellOutcomes.entries()).map(([messageId, o]) => ({
        messageId, sessionId: o.sessionId, state: o.state, at: o.at,
      })),
      channels: notifyChannels(),
    };
  }

  // Subscribe before the bridges start; the plugin context owns the
  // registrations and drops them on dispose.
  const notifyCompletion = async (id: string, kind: string): Promise<void> => {
    const messageId = armedBells.get(id) ?? '';
    armedBells.delete(id);
    const answer = lastAssistantText.get(id) ?? '';
    const excerpt = answer.length > 500 ? `${answer.slice(0, 500)}…` : answer;
    const head = kind === 'completed' ? '✅ DSH 任务完成'
      : kind === 'error' ? '❌ DSH 任务失败'
        : `ℹ️ DSH 回合结束（${kind}）`;
    const body = `${head}\n\n${excerpt || '（该轮没有文本回复）'}`;
    let outcome: 'sent' | 'failed' = 'failed';
    let detail = '';
    try {
      const used = await sendBellNotice(body);
      if (used) {
        outcome = 'sent';
        detail = `channel=${used.channel}`;
      } else {
        detail = 'neither weixin nor feishu is configured';
      }
    } catch (err) {
      detail = err instanceof Error ? err.message : String(err);
    }
    if (outcome === 'sent') {
      log.info(`notify: completion notice sent via ${detail} for session ${id}`);
    } else {
      log.error(`notify: completion notice failed for session ${id}: ${detail}`);
    }
    if (messageId) recordOutcome(messageId, id, outcome);
  };

  // ONE subscription carries both halves of the bell: the durable session
  // event feed is the only harness-wide channel a root plugin receives —
  // `agent/status` and sibling-plugin `api-session/status` emits stay inside
  // their own scope subtrees (probe-verified). `assistant/message` keeps the
  // last answer text; `turn/end` fires the armed notice.
  const disposeSessionFeed = ctx.on('session/event', (session: { id?: string }, event: { type?: string; data?: any }) => {
    const id = session?.id;
    const type = event?.type;
    if (typeof id !== 'string') return;
    if (type === 'assistant/message') {
      const text = extractAssistantText(event);
      if (text) lastAssistantText.set(id, text);
      return;
    }
    if (type === 'turn/end') {
      if (!armedBells.has(id)) return;
      void notifyCompletion(id, String(event?.data?.reason?.kind ?? 'completed'));
    }
  });

  // Registered through an optional `ctx.inject(['webServer','connection'])`
  // child, so headless compositions without a web server skip it silently.
  const disposeWebApi = registerFeishuWebApi(ctx, webApi);

  // Teardown rides a Cordis effect: the returned disposer runs when the
  // plugin fiber unloads. Cordis has NO `dispose` context event (`ctx.on(
  // 'dispose', …)` never fires), so the old attempt leaked the Feishu
  // long-connection, the Weixin poller and every timer on each reload —
  // undead instances kept consuming events with stale code and stale stores.
  // Register the cleanup BEFORE the bridge starts: a remount landing during
  // `startBridge` would otherwise orphan the just-started connection.
  let timer: NodeJS.Timeout | undefined;
  let disposed = false;

  ctx.effect(() => async () => {
    log.info('disposing im-connect');
    disposed = true;
    if (timer) clearInterval(timer);
    timer = undefined;
    disposeWebApi();
    disposeWeixinTool();
    disposeFeishuTool();
    if (typeof disposeSessionFeed === 'function') disposeSessionFeed();
    armedBells.clear();
    lastAssistantText.clear();
    await chain.catch(() => {});
    weixinLogin.abort();
    if (bridge) {
      const current = bridge;
      bridge = null;
      await current.stop().catch(() => {});
    }
    if (weixinBridge) {
      const current = weixinBridge;
      weixinBridge = null;
      await current.stop().catch(() => {});
    }
  });

  scheduleReconcile();
  await chain;

  if (disposed) return;

  timer = setInterval(scheduleReconcile, RECONNECT_POLL_MS);

  // Weixin (iLink bot) channel — independent of Feishu. Auto-connect when the
  // user has linked (auth file present) or when explicitly enabled; the
  // management panel can also connect/disconnect it live at any time.
  if (weixinCfg.enabled || existsSync(weixinCfg.authFile)) {
    await startWeixin();
  }
}
