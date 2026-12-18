import type { SessionRow } from './session-store.js';
import type { WeixinChannelStatus, WeixinLoginSnapshot } from './weixin.js';
/**
 * Web management API for the im-connect plugin.
 *
 * The plugin's client half (the sidebar panel) cannot reach the SessionStore
 * through any generic remote — settings/configForms only serves plugin
 * configuration — so the Host side registers one HTTP route on the shared
 * web server (`ctx.webServer`), the same extension point the shipped
 * packages use for their own browser-facing endpoints. The route declares
 * `auth: 'required'`, so the shared web server authenticates the GUI's
 * browser-session cookie before the handler runs and passes the admitted
 * `peer`; the handler must not call `connection.admit()` a second time.
 * (DSH 0.3.0 changed that method's request shape, and a duplicate admission
 * attempt throws, which surfaced as HTTP 500 in the panel.)
 *
 * Endpoints (all JSON, `Cache-Control: no-store`):
 *   GET  /im-connect/api/state              → bridge status + all mappings
 *   POST /im-connect/api/sessions/clear     → body { chatId }, drops one mapping
 *   POST /im-connect/api/sessions/clear-all → drops every mapping
 *
 * Mutations double-check the Origin header when the browser sent one, so a
 * cross-site form post cannot ride an authenticated cookie.
 */
/** Prefix claimed on the web server. `/plugins/*` belongs to bundle assets. */
export declare const FEISHU_API_PREFIX = "/im-connect";
/** Live bridge facts the panel renders; the secret value never crosses. */
export interface FeishuBridgeStatus {
    active: boolean;
    error: string | null;
    credentials: {
        /** Effective app id, shown verbatim by the panel (an identifier, not a secret). */
        appId: string;
        appIdSet: boolean;
        appIdValid: boolean;
        /** Presence only — the client renders a fixed-length mask for it. */
        appSecretSet: boolean;
    };
}
/** Operations the route handler needs from the plugin's apply() closure. */
export interface FeishuWebApi {
    status(): FeishuBridgeStatus;
    listSessions(): SessionRow[];
    clearSession(chatId: string): boolean;
    clearAllSessions(): number;
    storePath(): string;
    /** Live Weixin (iLink) channel facts for the panel. */
    weixinStatus(): WeixinChannelStatus;
    /** Begin a QR login (non-blocking); returns the current snapshot. */
    weixinLoginStart(): Promise<WeixinLoginSnapshot>;
    /** Abort login, delete the auth file, and stop the bridge. */
    weixinDisconnect(): Promise<void>;
    /**
     * Arm or disarm the completion notification for one session. When armed,
     * the plugin sends a Feishu message to the most recently active chat once
     * that session's current turn settles.
     */
    armNotify(sessionId: string, messageId: string, active: boolean): {
        armed: boolean;
    };
    /** Recent bell outcomes (armed / sent / failed) keyed by messageId, plus which channels can deliver. */
    notifyState(): {
        outcomes: Array<{
            messageId: string;
            sessionId: string;
            state: string;
            at: number;
        }>;
        channels: {
            weixin: boolean;
            feishu: boolean;
        };
    };
}
/** Minimal cordis Context face used here (the real Context is structural). */
interface PluginContext {
    inject(services: string[], callback: (services: Record<string, any>) => void | (() => void)): unknown;
}
/**
 * Register the management route while `webServer` and `connection` are
 * available. Returns a disposer for the registration (the plugin also tears
 * everything down through its own `dispose` event).
 */
export declare function registerFeishuWebApi(ctx: PluginContext, api: FeishuWebApi): () => void;
export {};
