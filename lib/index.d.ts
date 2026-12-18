import Schema from '@deepseek-ai/schemastery';
import { type BridgeConfig, type DshConfig, type FeishuConfig, type WeixinConfig } from './config.js';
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
export declare const name = "im-connect";
/** This plugin talks to the outside world and needs no harness service. The
 *  optional web management API joins `webServer`/`connection` through a
 *  `ctx.inject` child when the profile serves browsers; the optional `tools`
 *  child registers `weixin_send` for agent sessions. */
export declare const inject: string[];
/** Schemastery schema for the `config:` block in `cordis.patch.yml`. */
export declare const Config: Schema<Schemastery.ObjectS<NoInfer<{
    logLevel: Schema<string, string, "defined">;
    feishu: Schema<NoInfer<Schemastery.ObjectS<NoInfer<{
        appId: Schema<string, string, "plain">;
        appSecret: Schema<string, string, "plain">;
        encryptKey: Schema<string, string, "plain">;
        verificationToken: Schema<string, string, "plain">;
    }>>>, NoInfer<Schemastery.ObjectT<NoInfer<{
        appId: Schema<string, string, "plain">;
        appSecret: Schema<string, string, "plain">;
        encryptKey: Schema<string, string, "plain">;
        verificationToken: Schema<string, string, "plain">;
    }>>>, "volatile-defined">;
    dsh: Schema<NoInfer<Schemastery.ObjectS<NoInfer<{
        binPath: Schema<string, string, "defined">;
        profile: Schema<string, string, "defined">;
        patchFile: Schema<string, string, "plain">;
        workspace: Schema<string, string, "plain">;
        permissionMode: Schema<string, string, "plain">;
        approvalPolicy: Schema<string, string, "plain">;
        addDirs: Schema<string[], string[], "defined">;
        model: Schema<string, string, "plain">;
        modelProvider: Schema<string, string, "defined">;
        models: Schema<string[], string[], "defined">;
        timeoutMinutes: Schema<number, number, "defined">;
    }>>>, NoInfer<Schemastery.ObjectT<NoInfer<{
        binPath: Schema<string, string, "defined">;
        profile: Schema<string, string, "defined">;
        patchFile: Schema<string, string, "plain">;
        workspace: Schema<string, string, "plain">;
        permissionMode: Schema<string, string, "plain">;
        approvalPolicy: Schema<string, string, "plain">;
        addDirs: Schema<string[], string[], "defined">;
        model: Schema<string, string, "plain">;
        modelProvider: Schema<string, string, "defined">;
        models: Schema<string[], string[], "defined">;
        timeoutMinutes: Schema<number, number, "defined">;
    }>>>, "volatile-defined">;
    bridge: Schema<NoInfer<Schemastery.ObjectS<NoInfer<{
        allowChatIds: Schema<string[], string[], "plain">;
        allowSenderIds: Schema<string[], string[], "plain">;
        showThinking: Schema<boolean, boolean, "defined">;
        streamThrottleMs: Schema<number, number, "defined">;
        ackText: Schema<string, string, "defined">;
        errorText: Schema<string, string, "defined">;
    }>>>, NoInfer<Schemastery.ObjectT<NoInfer<{
        allowChatIds: Schema<string[], string[], "plain">;
        allowSenderIds: Schema<string[], string[], "plain">;
        showThinking: Schema<boolean, boolean, "defined">;
        streamThrottleMs: Schema<number, number, "defined">;
        ackText: Schema<string, string, "defined">;
        errorText: Schema<string, string, "defined">;
    }>>>, "volatile-defined">;
    weixin: Schema<Schemastery.ObjectS<NoInfer<{
        enabled: Schema<boolean, boolean, "defined">;
        authFile: Schema<string, string, "plain">;
        baseUrl: Schema<string, string, "plain">;
        botAgent: Schema<string, string, "plain">;
    }>>, Schemastery.ObjectT<NoInfer<{
        enabled: Schema<boolean, boolean, "defined">;
        authFile: Schema<string, string, "plain">;
        baseUrl: Schema<string, string, "plain">;
        botAgent: Schema<string, string, "plain">;
    }>>, "defined">;
    sessionStore: Schema<string, string, "plain">;
}>>, Schemastery.ObjectT<NoInfer<{
    logLevel: Schema<string, string, "defined">;
    feishu: Schema<NoInfer<Schemastery.ObjectS<NoInfer<{
        appId: Schema<string, string, "plain">;
        appSecret: Schema<string, string, "plain">;
        encryptKey: Schema<string, string, "plain">;
        verificationToken: Schema<string, string, "plain">;
    }>>>, NoInfer<Schemastery.ObjectT<NoInfer<{
        appId: Schema<string, string, "plain">;
        appSecret: Schema<string, string, "plain">;
        encryptKey: Schema<string, string, "plain">;
        verificationToken: Schema<string, string, "plain">;
    }>>>, "volatile-defined">;
    dsh: Schema<NoInfer<Schemastery.ObjectS<NoInfer<{
        binPath: Schema<string, string, "defined">;
        profile: Schema<string, string, "defined">;
        patchFile: Schema<string, string, "plain">;
        workspace: Schema<string, string, "plain">;
        permissionMode: Schema<string, string, "plain">;
        approvalPolicy: Schema<string, string, "plain">;
        addDirs: Schema<string[], string[], "defined">;
        model: Schema<string, string, "plain">;
        modelProvider: Schema<string, string, "defined">;
        models: Schema<string[], string[], "defined">;
        timeoutMinutes: Schema<number, number, "defined">;
    }>>>, NoInfer<Schemastery.ObjectT<NoInfer<{
        binPath: Schema<string, string, "defined">;
        profile: Schema<string, string, "defined">;
        patchFile: Schema<string, string, "plain">;
        workspace: Schema<string, string, "plain">;
        permissionMode: Schema<string, string, "plain">;
        approvalPolicy: Schema<string, string, "plain">;
        addDirs: Schema<string[], string[], "defined">;
        model: Schema<string, string, "plain">;
        modelProvider: Schema<string, string, "defined">;
        models: Schema<string[], string[], "defined">;
        timeoutMinutes: Schema<number, number, "defined">;
    }>>>, "volatile-defined">;
    bridge: Schema<NoInfer<Schemastery.ObjectS<NoInfer<{
        allowChatIds: Schema<string[], string[], "plain">;
        allowSenderIds: Schema<string[], string[], "plain">;
        showThinking: Schema<boolean, boolean, "defined">;
        streamThrottleMs: Schema<number, number, "defined">;
        ackText: Schema<string, string, "defined">;
        errorText: Schema<string, string, "defined">;
    }>>>, NoInfer<Schemastery.ObjectT<NoInfer<{
        allowChatIds: Schema<string[], string[], "plain">;
        allowSenderIds: Schema<string[], string[], "plain">;
        showThinking: Schema<boolean, boolean, "defined">;
        streamThrottleMs: Schema<number, number, "defined">;
        ackText: Schema<string, string, "defined">;
        errorText: Schema<string, string, "defined">;
    }>>>, "volatile-defined">;
    weixin: Schema<Schemastery.ObjectS<NoInfer<{
        enabled: Schema<boolean, boolean, "defined">;
        authFile: Schema<string, string, "plain">;
        baseUrl: Schema<string, string, "plain">;
        botAgent: Schema<string, string, "plain">;
    }>>, Schemastery.ObjectT<NoInfer<{
        enabled: Schema<boolean, boolean, "defined">;
        authFile: Schema<string, string, "plain">;
        baseUrl: Schema<string, string, "plain">;
        botAgent: Schema<string, string, "plain">;
    }>>, "defined">;
    sessionStore: Schema<string, string, "plain">;
}>>, "plain">;
/** The subset of the cordis Context this plugin relies on. */
interface PluginContext {
    on(event: string, listener: (...args: any[]) => unknown): unknown;
    /** Optional-service child context (cordis `ctx.inject`). */
    inject(services: string[], callback: (services: Record<string, any>) => void | (() => void)): unknown;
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
/**
 * Plugin entry. Starts the Feishu bridge as soon as valid credentials are
 * visible (initially or after an in-place form edit), restarts it when the
 * credentials change, and keeps running until the host disposes the plugin.
 *
 * A misconfigured or unreachable Feishu app is logged and leaves the bridge
 * inactive instead of failing the whole host profile; the watcher retries
 * whenever the configuration changes.
 */
export declare function apply(ctx: PluginContext, config: ResolvedConfig): Promise<void>;
export {};
