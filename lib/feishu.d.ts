import type { AppConfig } from './config.js';
import type { SessionStore } from './session-store.js';
import { type HostSessionRunner } from './host-session.js';
export interface Bridge {
    stop: () => Promise<void>;
}
export declare function startBridge(cfg: Pick<AppConfig, 'feishu' | 'dsh' | 'bridge'>, store: SessionStore, hostSessions?: HostSessionRunner): Promise<Bridge>;
