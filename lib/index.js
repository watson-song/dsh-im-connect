import Schema from '@deepseek-ai/schemastery';
import { existsSync } from 'node:fs';
import { normalizeBridge, normalizeDsh, normalizeFeishu, normalizeSessionStore, normalizeWeixin, } from './config.js';
import { startBridge } from './feishu.js';
import { createLogger, setLogLevel } from './logger.js';
import { SessionStore } from './session-store.js';
import { startWeixinBridge, createWeixinLoginManager, loadWeixinAuth } from './weixin.js';
import { registerFeishuWebApi } from './web-api.js';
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
export const inject = [];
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
const log = createLogger('plugin');
/** Register the tool through an optional child context; profiles without the
 *  `tools` service keep the bridge running but expose no agent tool. */
function registerWeixinTool(ctx, tool) {
    const child = ctx.inject(['tools'], (services) => {
        const dispose = services.tools?.register?.(tool);
        return () => {
            if (typeof dispose === 'function')
                dispose();
        };
    });
    return () => {
        if (typeof child === 'function')
            child();
    };
}
/** Read the current value of a possibly-volatile config node. */
function live(section) {
    if (section !== null && typeof section === 'object' && typeof section.get === 'function') {
        return section.get();
    }
    return section;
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
export async function apply(ctx, config) {
    const baseDir = process.env.DSH_HOME ?? process.cwd();
    const configuredLevel = typeof config?.logLevel === 'string' ? config.logLevel : 'info';
    setLogLevel(['debug', 'info', 'warn', 'error'].includes(configuredLevel)
        ? configuredLevel
        : 'info');
    const store = new SessionStore(normalizeSessionStore(config?.sessionStore, baseDir), normalizeDsh(live(config?.dsh), baseDir).workspace);
    // Live view over the volatile subtrees; every property access re-reads.
    const view = {
        get feishu() {
            return normalizeFeishu(live(config?.feishu));
        },
        get dsh() {
            return normalizeDsh(live(config?.dsh), baseDir);
        },
        get bridge() {
            return normalizeBridge(live(config?.bridge));
        },
    };
    const weixinCfg = normalizeWeixin(config?.weixin, baseDir);
    let bridge = null;
    let weixinBridge = null;
    /** In-flight `startWeixinBridge`; keeps remounts from starting two pollers. */
    let weixinStarting = null;
    let weixinError = null;
    let lastCreds = '';
    let lastError = null;
    let chain = Promise.resolve();
    // Weixin channel run-time control: the management panel connects/disconnects
    // it live (QR login → start bridge); credentials persist in `authFile`, so a
    // restart reconnects automatically.
    const weixinView = {
        get dsh() {
            return view.dsh;
        },
        get bridge() {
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
    const startWeixin = () => {
        if (disposed || weixinBridge)
            return Promise.resolve();
        if (weixinStarting)
            return weixinStarting;
        weixinStarting = (async () => {
            try {
                const started = await startWeixinBridge(weixinView, store);
                // A remount may dispose this apply while the bridge was starting:
                // tear the fresh poller down instead of leaking it.
                if (disposed) {
                    await started.stop().catch(() => { });
                    return;
                }
                weixinBridge = started;
                weixinError = null;
                log.info('weixin bridge active');
            }
            catch (err) {
                weixinError = err instanceof Error ? err.message : String(err);
                log.error(`failed to start Weixin bridge: ${weixinError}`);
            }
            finally {
                weixinStarting = null;
            }
        })();
        return weixinStarting;
    };
    const stopWeixin = async () => {
        // A stop can race an in-flight start (remount / disconnect): wait for the
        // start to settle so the fresh bridge is the one that gets stopped.
        if (weixinStarting)
            await weixinStarting.catch(() => { });
        if (!weixinBridge)
            return;
        const current = weixinBridge;
        weixinBridge = null;
        await current.stop().catch(() => { });
    };
    const sendWeixin = async (text) => {
        if (!weixinBridge)
            await startWeixin();
        if (!weixinBridge) {
            throw new Error(weixinError ?? 'WeChat is not connected; bind WeChat in the plugin panel first.');
        }
        try {
            await weixinBridge.send(text);
        }
        catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            throw new Error(`weixin_send failed: ${msg}`);
        }
    };
    const weixinTool = {
        name: 'weixin_send',
        description: 'Send a text message to the bound WeChat user. Call this whenever the user asks you to notify, remind, or message them on WeChat (发微信、微信通知、微信提醒、通知我微信). There is exactly one bound recipient; do not ask for a recipient id.',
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
            const text = typeof args?.text === 'string'
                ? args.text
                : '';
            if (!text.trim())
                throw new Error('weixin_send: text is required');
            await sendWeixin(text);
            return { sent: true, text };
        },
    };
    const disposeWeixinTool = registerWeixinTool(ctx, weixinTool);
    const weixinLogin = createWeixinLoginManager({
        authFile: () => weixinCfg.authFile,
        baseUrl: () => weixinCfg.baseUrl,
        botAgent: () => weixinCfg.botAgent,
        onConfirmed: async () => {
            await startWeixin();
        },
    });
    const weixinStatus = () => {
        const snap = weixinLogin.snapshot();
        let identity;
        if (snap.linked) {
            try {
                const a = loadWeixinAuth(weixinCfg.authFile);
                identity = {
                    botId: a.ilinkBotId || undefined,
                    userId: a.ilinkUserId || undefined,
                    linkedAt: a.savedAt || undefined,
                };
            }
            catch {
                /* file vanished between the exists check and the read */
            }
        }
        return { ...snap, active: weixinBridge !== null, error: weixinError ?? snap.error, identity };
    };
    const credsSignature = (f) => JSON.stringify([f.appId, f.appSecret, f.encryptKey ?? '', f.verificationToken ?? '']);
    const validCreds = (f) => /^cli_[0-9a-f]{16}$/i.test(f.appId) && f.appSecret.length > 0;
    const reconcile = async () => {
        const f = view.feishu;
        const signature = credsSignature(f);
        if (signature === lastCreds)
            return;
        lastCreds = signature;
        if (!validCreds(f)) {
            if (bridge) {
                const previous = bridge;
                bridge = null;
                await previous.stop().catch(() => { });
            }
            lastError = 'feishu.appId/appSecret missing or invalid (expected cli_ + 16 hex chars)';
            log.error(`${lastError}; bridge inactive. ` +
                'Set them on the plugin configuration page (Plugins → IM 连接) or via FEISHU_APP_ID / FEISHU_APP_SECRET.');
            return;
        }
        const previous = bridge;
        bridge = null;
        try {
            bridge = await startBridge(view, store);
            lastError = null;
            const d = view.dsh;
            log.info(`im-connect active (workspace: ${d.workspace}, profile: ${d.profile})`);
            // The plugin may have been disposed while the long-connection was still
            // starting: tear the fresh bridge down instead of leaking it.
            if (disposed) {
                const orphan = bridge;
                bridge = null;
                await orphan.stop().catch(() => { });
                return;
            }
        }
        catch (err) {
            bridge = null;
            const msg = err instanceof Error ? err.message : String(err);
            lastError = `failed to start Feishu bridge: ${msg}`;
            log.error(`${lastError}; retrying when the configuration changes.`);
        }
        finally {
            if (previous)
                await previous.stop().catch(() => { });
        }
    };
    /**
     * Stop every outbound channel and let the next reconcile start from scratch
     * if the profile declares us again. Resetting `lastCreds` matters: otherwise
     * `reconcile` would short-circuit on the unchanged credential signature.
     */
    const scheduleReconcile = () => {
        chain = chain
            .then(() => reconcile())
            .catch((err) => {
            const msg = err instanceof Error ? err.message : String(err);
            log.error('credential reconcile failed:', msg);
        });
    };
    // Live bridge facts for the web management panel; never includes secrets.
    const status = () => {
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
    const webApi = {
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
    };
    // Registered through an optional `ctx.inject(['webServer','connection'])`
    // child, so headless compositions without a web server skip it silently.
    const disposeWebApi = registerFeishuWebApi(ctx, webApi);
    // The dispose handler must exist BEFORE the bridge starts: a remount that
    // lands during `startBridge` would otherwise leave the just-started Feishu
    // long-connection orphaned — an undead second instance that keeps consuming
    // events with stale code.
    let timer;
    let disposed = false;
    ctx.on('dispose', async () => {
        log.info('disposing im-connect');
        disposed = true;
        if (timer)
            clearInterval(timer);
        timer = undefined;
        disposeWebApi();
        disposeWeixinTool();
        await chain.catch(() => { });
        weixinLogin.abort();
        if (bridge) {
            const current = bridge;
            bridge = null;
            await current.stop().catch(() => { });
        }
        if (weixinBridge) {
            const current = weixinBridge;
            weixinBridge = null;
            await current.stop().catch(() => { });
        }
    });
    scheduleReconcile();
    await chain;
    if (disposed)
        return;
    timer = setInterval(scheduleReconcile, RECONNECT_POLL_MS);
    // Weixin (iLink bot) channel — independent of Feishu. Auto-connect when the
    // user has linked (auth file present) or when explicitly enabled; the
    // management panel can also connect/disconnect it live at any time.
    if (weixinCfg.enabled || existsSync(weixinCfg.authFile)) {
        await startWeixin();
    }
}
