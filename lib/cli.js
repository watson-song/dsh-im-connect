#!/usr/bin/env node
import { resolve } from 'node:path';
import qrcode from 'qrcode-terminal';
import { loadConfig } from './config.js';
import { runDsh } from './dsh-runner.js';
import { startBridge } from './feishu.js';
import { createLogger, setLogLevel } from './logger.js';
import { SessionStore } from './session-store.js';
import { DEFAULT_WEIXIN_BASE_URL, loginWeixin, saveWeixinAuth } from './weixin.js';
const log = createLogger('cli');
/** `--flag value` lookup; returns undefined when the flag is absent. */
function flagValue(args, name) {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
}
/** Where `weixin-login` writes credentials by default (matches the profile). */
function defaultAuthFile() {
    const base = process.env.DSH_HOME;
    if (base)
        return resolve(base, '.dsh-weixin-auth.json');
    return resolve(process.env.HOME ?? process.cwd(), '.dsh', '.dsh-weixin-auth.json');
}
/**
 * `weixin-login` / `weixin login` — QR-scan bind against the Tencent iLink bot
 * backend, then persist the bot token so the bridge can long-poll for messages.
 */
async function runWeixinLogin(args) {
    const authFile = flagValue(args, '--auth-file') ?? defaultAuthFile();
    const baseUrl = flagValue(args, '--base-url') ?? DEFAULT_WEIXIN_BASE_URL;
    const botAgent = flagValue(args, '--bot-agent') ?? 'dsh-im-connect';
    log.info(`weixin login → ${baseUrl}`);
    const auth = await loginWeixin({
        baseUrl,
        botAgent,
        onQr: (content) => {
            log.info('请用手机微信扫码登录：');
            qrcode.generate(content, { small: true });
        },
        onStatus: (status) => log.info(`status: ${status}`),
    });
    saveWeixinAuth(authFile, auth);
    log.info(`登录成功，凭据已保存到 ${authFile}`);
    log.info('下一步：在插件配置中设置 weixin.enabled = true 并重启 DeepSeek Harness。');
}
/**
 * Standalone entry point: `dsh-im-connect` (or `npm start`).
 *
 * This is the no-harness runner — useful for local development and for hosts
 * that simply need a long-lived Feishu connection without loading the bundle
 * into a dsh profile. It reads `config.json` (or $DSH_FEISHU_CONFIG).
 */
async function main() {
    const argv = process.argv.slice(2);
    if (argv[0] === 'weixin-login' || (argv[0] === 'weixin' && argv[1] === 'login')) {
        await runWeixinLogin(argv.slice(argv[0] === 'weixin' ? 2 : 1));
        return;
    }
    const cfg = loadConfig();
    setLogLevel(cfg.logLevel);
    // Local smoke test: `npm start -- --task "say hi"` runs dsh once, no Feishu.
    const taskFlag = argv.indexOf('--task');
    if (taskFlag >= 0) {
        const task = argv.slice(taskFlag + 1).join(' ') || 'Reply with exactly: OK';
        log.info(`dry run in ${cfg.dsh.workspace}`);
        const result = await runDsh(cfg.dsh, {
            task,
            onEvent: (ev) => {
                if (ev.type === 'text')
                    log.info('stream text:', JSON.stringify(ev.text));
            },
        });
        console.log('\n--- final ---');
        console.log(result.finalText);
        console.log('session:', result.sessionId);
        return;
    }
    log.info('starting dsh-im-connect (standalone)');
    log.info(`workspace: ${cfg.dsh.workspace}`);
    log.info(`profile:   ${cfg.dsh.profile}${cfg.dsh.patchFile ? `  patch: ${cfg.dsh.patchFile}` : ''}`);
    const store = new SessionStore(cfg.sessionStore, cfg.dsh.workspace);
    const bridge = await startBridge(cfg, store);
    let shuttingDown = false;
    const shutdown = async (signal) => {
        if (shuttingDown)
            return;
        shuttingDown = true;
        log.info(`received ${signal}; shutting down…`);
        await bridge.stop();
        process.exit(0);
    };
    process.on('SIGINT', () => void shutdown('SIGINT'));
    process.on('SIGTERM', () => void shutdown('SIGTERM'));
}
main().catch((err) => {
    log.error(err instanceof Error ? err.stack ?? err.message : String(err));
    process.exit(1);
});
