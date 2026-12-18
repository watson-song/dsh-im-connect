import type { LogLevel } from './logger.js';
export interface FeishuConfig {
    appId: string;
    appSecret: string;
    /** Optional — needed only if your app enables event encryption. */
    encryptKey?: string;
    /** Optional — needed only if your app enables event signature verification. */
    verificationToken?: string;
}
export interface DshConfig {
    /** dsh executable. Default: "dsh" (resolved from PATH). */
    binPath: string;
    /** Profile to boot, e.g. "headless". */
    profile: string;
    /**
     * Extra patch overlay (provider/model config) applied after the profile layer.
     * Relative paths are resolved against the config file's directory.
     */
    patchFile?: string;
    /** Working directory for the dsh process (the project the agent operates on). */
    workspace: string;
    /** Permission preset, e.g. "workspace-write". Omit for dsh default. */
    permissionMode?: string;
    /** Approval behaviour when a tool needs approval: "never" (headless default) or "ask". */
    approvalPolicy?: 'ask' | 'never';
    /** Extra directories to grant under workspace-write. */
    addDirs?: string[];
    /** Default model id for every chat; `/model` overrides it per chat. */
    model?: string;
    /** Provider paired with `model` in the generated per-run overlay. */
    modelProvider?: string;
    /** Model ids offered by `/model` and validated for per-chat selection. */
    models?: string[];
    /**
     * Idle timeout: the longest the dsh child may run WITHOUT emitting any output
     * before it is killed. Activity (thinking/text/tool events on stdout, or
     * stderr) re-arms the window, so a long but active task is never killed.
     * Default: 30 minutes; 0 disables.
     */
    timeoutMinutes: number;
}
export interface BridgeConfig {
    /** Only respond to these chat_id values. Empty/omitted = all chats. */
    allowChatIds?: string[];
    /** Only respond to these sender open_id values. Empty/omitted = all senders. */
    allowSenderIds?: string[];
    /** Show "thinking" progress in the streaming card. Default: true. */
    showThinking: boolean;
    /** Min ms between streaming card updates. Default: 1200. */
    streamThrottleMs: number;
    /** Text of the immediate acknowledgement reply. */
    ackText: string;
    /** Prefix for error messages shown in chat. */
    errorText: string;
}
/**
 * Weixin (iLink Bot) channel — Tencent's long-poll bot backend
 * (`https://ilinkai.weixin.qq.com`). Enable it after running
 * `dsh-im-connect weixin-login`, which writes {@link WeixinConfig.authFile}.
 */
export interface WeixinConfig {
    /** Start the Weixin long-poll bridge. */
    enabled: boolean;
    /** Where the QR-login credentials (bot_token etc.) are persisted. */
    authFile: string;
    /** API base URL; defaults to the public iLink host. */
    baseUrl: string;
    /** Observability identifier sent as `base_info.bot_agent`. */
    botAgent: string;
}
export interface AppConfig {
    logLevel: LogLevel;
    feishu: FeishuConfig;
    dsh: DshConfig;
    bridge: BridgeConfig;
    weixin: WeixinConfig;
    /** Where chat→session mapping is persisted. Relative to config dir. */
    sessionStore: string;
    /** Resolved absolute path of the config file (for relative resolution). */
    _configDir: string;
}
/** Loose shape accepted from config.json or a cordis plugin `config:` block. */
export interface RawConfig {
    logLevel?: LogLevel;
    feishu?: Partial<FeishuConfig>;
    dsh?: Partial<DshConfig>;
    bridge?: Partial<BridgeConfig>;
    weixin?: Partial<WeixinConfig>;
    sessionStore?: string;
}
/**
 * Normalize the Feishu credentials section. Called with a live snapshot each
 * time the bridge reads it, so environment fallbacks re-evaluate per read.
 */
export declare function normalizeFeishu(raw?: Partial<FeishuConfig>): FeishuConfig;
/** Normalize the dsh spawn section; relative paths resolve against `baseDir`. */
export declare function normalizeDsh(raw?: Partial<DshConfig>, baseDir?: string): DshConfig;
/** Normalize the bridge behavior section. */
export declare function normalizeBridge(raw?: Partial<BridgeConfig>): BridgeConfig;
/** Normalize the Weixin channel section; relative authFile resolves against `baseDir`. */
export declare function normalizeWeixin(raw?: Partial<WeixinConfig>, baseDir?: string): WeixinConfig;
/** Resolve the session-store path (relative paths sit under `baseDir`). */
export declare function normalizeSessionStore(raw: string | undefined, baseDir: string): string;
/**
 * Normalize a raw config object into a complete {@link AppConfig}.
 *
 * Used by the standalone CLI (which reads config.json). The cordis plugin
 * instead calls the per-section normalizers on each live read of its
 * `.volatile()` config subtrees. Relative paths resolve against `baseDir`.
 * Secrets fall back to environment variables so a patch file never has to
 * embed them:
 *   FEISHU_APP_ID, FEISHU_APP_SECRET, FEISHU_ENCRYPT_KEY,
 *   FEISHU_VERIFICATION_TOKEN.
 *
 * The model-provider key is deliberately NOT read here: dsh resolves the
 * provider's `apiKeyEnv` through its own credential store (`~/.dsh/
 * .credentials.yaml`) or the launch environment. The bridge never handles it.
 */
export declare function normalizeConfig(raw: RawConfig, baseDir?: string): AppConfig;
/** Load and validate config.json, with env-var overrides for secrets. */
export declare function loadConfig(path?: string): AppConfig;
