import { readFileSync, existsSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
const DEFAULTS = {
    logLevel: 'info',
    profile: 'headless',
    timeoutMinutes: 30,
    showThinking: true,
    streamThrottleMs: 1200,
    ackText: '收到，正在执行…',
    errorText: '⚠️ 执行失败：',
    sessionStore: '.dsh-sessions.json',
};
function resolveFrom(dir, p) {
    if (!p)
        return undefined;
    return isAbsolute(p) ? p : resolve(dir, p);
}
/**
 * Normalize the Feishu credentials section. Called with a live snapshot each
 * time the bridge reads it, so environment fallbacks re-evaluate per read.
 */
export function normalizeFeishu(raw) {
    const f = raw ?? {};
    return {
        appId: process.env.FEISHU_APP_ID ?? f.appId ?? '',
        appSecret: process.env.FEISHU_APP_SECRET ?? f.appSecret ?? '',
        encryptKey: process.env.FEISHU_ENCRYPT_KEY ?? f.encryptKey,
        verificationToken: process.env.FEISHU_VERIFICATION_TOKEN ?? f.verificationToken,
    };
}
/** Normalize the dsh spawn section; relative paths resolve against `baseDir`. */
export function normalizeDsh(raw, baseDir = process.cwd()) {
    const d = raw ?? {};
    return {
        binPath: d.binPath ?? 'dsh',
        profile: d.profile ?? DEFAULTS.profile,
        patchFile: resolveFrom(baseDir, d.patchFile),
        workspace: resolveFrom(baseDir, d.workspace ?? baseDir),
        permissionMode: d.permissionMode,
        approvalPolicy: d.approvalPolicy,
        addDirs: (d.addDirs ?? []).map((dir) => resolveFrom(baseDir, dir)),
        model: d.model,
        modelProvider: d.modelProvider ?? 'sf-llm',
        models: d.models ?? [],
        timeoutMinutes: d.timeoutMinutes ?? DEFAULTS.timeoutMinutes,
    };
}
/** Normalize the bridge behavior section. */
export function normalizeBridge(raw) {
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
export function normalizeWeixin(raw, baseDir = process.cwd()) {
    const w = raw ?? {};
    return {
        enabled: w.enabled ?? false,
        authFile: resolveFrom(baseDir, w.authFile ?? '.dsh-weixin-auth.json'),
        baseUrl: w.baseUrl ?? 'https://ilinkai.weixin.qq.com',
        botAgent: w.botAgent ?? 'dsh-im-connect',
    };
}
/** Resolve the session-store path (relative paths sit under `baseDir`). */
export function normalizeSessionStore(raw, baseDir) {
    return resolveFrom(baseDir, raw ?? DEFAULTS.sessionStore);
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
export function normalizeConfig(raw, baseDir = process.cwd()) {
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
export function loadConfig(path = process.env.DSH_FEISHU_CONFIG ?? 'config.json') {
    const absPath = resolve(process.cwd(), path);
    if (!existsSync(absPath)) {
        throw new Error(`config file not found: ${absPath}\nCopy config.example.json to config.json and fill it in.`);
    }
    const raw = JSON.parse(readFileSync(absPath, 'utf8'));
    return normalizeConfig(raw, dirname(absPath));
}
