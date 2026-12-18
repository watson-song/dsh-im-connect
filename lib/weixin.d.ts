import type { BridgeConfig, DshConfig, WeixinConfig } from './config.js';
import type { SessionStore } from './session-store.js';
import { type HostSessionRunner } from './host-session.js';
export declare const DEFAULT_WEIXIN_BASE_URL = "https://ilinkai.weixin.qq.com";
/** Persisted QR-login credentials (written by `weixin-login`). */
export interface WeixinAuth {
    botToken: string;
    ilinkBotId: string;
    ilinkUserId: string;
    baseUrl: string;
    savedAt: number;
}
export declare function saveWeixinAuth(file: string, auth: WeixinAuth): void;
export declare function loadWeixinAuth(file: string): WeixinAuth;
/** A rejected `sendmessage`, carrying whether retrying after a new inbound message may help. */
export declare class WeixinSendError extends Error {
    readonly code: 'context-token' | 'send-failed';
    readonly ret?: number | undefined;
    /** Chunks delivered before the failure; > 0 means the recipient got a partial message. */
    readonly sentChunks: number;
    /** Total chunks this text was split into. */
    readonly totalChunks: number;
    constructor(message: string, code: 'context-token' | 'send-failed', ret?: number | undefined, 
    /** Chunks delivered before the failure; > 0 means the recipient got a partial message. */
    sentChunks?: number, 
    /** Total chunks this text was split into. */
    totalChunks?: number);
}
export interface WeixinLoginOptions {
    baseUrl?: string;
    botAgent?: string;
    /** Called with the QR content to render (usually `qrcode_img_content`). */
    onQr?: (content: string) => void;
    onStatus?: (status: string) => void;
    signal?: AbortSignal;
    maxQrRefreshes?: number;
}
/**
 * QR-scan login against the iLink bot backend. Polls `get_qrcode_status`
 * (35s long-poll) until `confirmed`, then returns the credentials to persist.
 */
export declare function loginWeixin(opts?: WeixinLoginOptions): Promise<WeixinAuth>;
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
export declare function createWeixinLoginManager(opts: {
    authFile(): string;
    baseUrl(): string;
    botAgent(): string;
    /** Invoked after a successful login once the auth file is written. */
    onConfirmed(auth: WeixinAuth): Promise<void> | void;
}): WeixinLoginManager;
export interface WeixinBridge {
    stop: () => Promise<void>;
    /** Send a plain-text message to the bound WeChat user. */
    send: (text: string) => Promise<void>;
}
export declare function startWeixinBridge(cfg: {
    dsh: DshConfig;
    bridge: BridgeConfig;
    weixin: WeixinConfig;
}, store: SessionStore, hostSessions?: HostSessionRunner): Promise<WeixinBridge>;
