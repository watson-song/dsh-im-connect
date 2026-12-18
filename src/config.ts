import { readFileSync, existsSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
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

const DEFAULTS = {
  logLevel: 'info' as LogLevel,
  profile: 'headless',
  timeoutMinutes: 30,
  showThinking: true,
  streamThrottleMs: 1200,
  ackText: '收到，正在执行…',
  errorText: '⚠️ 执行失败：',
  sessionStore: '.dsh-sessions.json',
};

/** Loose shape accepted from config.json or a cordis plugin `config:` block. */
export interface RawConfig {
  logLevel?: LogLevel;
  feishu?: Partial<FeishuConfig>;
  dsh?: Partial<DshConfig>;
  bridge?: Partial<BridgeConfig>;
  weixin?: Partial<WeixinConfig>;
  sessionStore?: string;
}

function resolveFrom(dir: string, p: string | undefined): string | undefined {
  if (!p) return undefined;
  return isAbsolute(p) ? p : resolve(dir, p);
}

/**
 * Normalize the Feishu credentials section. Called with a live snapshot each
 * time the bridge reads it, so environment fallbacks re-evaluate per read.
 */
export function normalizeFeishu(raw?: Partial<FeishuConfig>): FeishuConfig {
  const f = raw ?? {};
  return {
    appId: process.env.FEISHU_APP_ID ?? f.appId ?? '',
    appSecret: process.env.FEISHU_APP_SECRET ?? f.appSecret ?? '',
    encryptKey: process.env.FEISHU_ENCRYPT_KEY ?? f.encryptKey,
    verificationToken:
      process.env.FEISHU_VERIFICATION_TOKEN ?? f.verificationToken,
  };
}

/** Normalize the dsh spawn section; relative paths resolve against `baseDir`. */
export function normalizeDsh(raw?: Partial<DshConfig>, baseDir = process.cwd()): DshConfig {
  const d = raw ?? {};
  return {
    binPath: d.binPath ?? 'dsh',
    profile: d.profile ?? DEFAULTS.profile,
    patchFile: resolveFrom(baseDir, d.patchFile),
    workspace: resolveFrom(baseDir, d.workspace ?? baseDir)!,
    permissionMode: d.permissionMode,
    approvalPolicy: d.approvalPolicy,
    addDirs: (d.addDirs ?? []).map((dir) => resolveFrom(baseDir, dir)!),
    model: d.model,
    modelProvider: d.modelProvider ?? 'sf-llm',
    models: d.models ?? [],
    timeoutMinutes: d.timeoutMinutes ?? DEFAULTS.timeoutMinutes,
  };
}

/** Normalize the bridge behavior section. */
export function normalizeBridge(raw?: Partial<BridgeConfig>): BridgeConfig {
  const b = raw ?? {};
  return {
    allowChatIds: b.allowChatIds,
    allowSenderIds: b.allowSenderIds,
    showThinking: b.showThinking ?? DEFAULTS.showThinking,
    streamThrottleMs: b.streamThrottleMs ?? DEFAULTS.streamThrottleMs,
    ackText: b.ackText ?? DEFAULTS.ackText,
    errorText: b.errorText ?? DEFAULTS.errorText,
  };
}

/** Normalize the Weixin channel section; relative authFile resolves against `baseDir`. */
export function normalizeWeixin(raw?: Partial<WeixinConfig>, baseDir = process.cwd()): WeixinConfig {
  const w = raw ?? {};
  return {
    enabled: w.enabled ?? false,
    authFile: resolveFrom(baseDir, w.authFile ?? '.dsh-weixin-auth.json')!,
    baseUrl: w.baseUrl ?? 'https://ilinkai.weixin.qq.com',
    botAgent: w.botAgent ?? 'dsh-im-connect',
  };
}

/** Resolve the session-store path (relative paths sit under `baseDir`). */
export function normalizeSessionStore(raw: string | undefined, baseDir: string): string {
  return resolveFrom(baseDir, raw ?? DEFAULTS.sessionStore)!;
}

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
export function normalizeConfig(raw: RawConfig, baseDir = process.cwd()): AppConfig {
  return {
    logLevel: raw.logLevel ?? DEFAULTS.logLevel,
    feishu: normalizeFeishu(raw.feishu),
    dsh: normalizeDsh(raw.dsh, baseDir),
    bridge: normalizeBridge(raw.bridge),
    weixin: normalizeWeixin(raw.weixin, baseDir),
    sessionStore: normalizeSessionStore(raw.sessionStore, baseDir),
    _configDir: baseDir,
  };
}

/** Load and validate config.json, with env-var overrides for secrets. */
export function loadConfig(path = process.env.DSH_FEISHU_CONFIG ?? 'config.json'): AppConfig {
  const absPath = resolve(process.cwd(), path);
  if (!existsSync(absPath)) {
    throw new Error(
      `config file not found: ${absPath}\nCopy config.example.json to config.json and fill it in.`,
    );
  }
  const raw = JSON.parse(readFileSync(absPath, 'utf8')) as RawConfig;
  return normalizeConfig(raw, dirname(absPath));
}
