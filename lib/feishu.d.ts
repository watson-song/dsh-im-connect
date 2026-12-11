import type { AppConfig } from './config.js';
import type { SessionStore } from './session-store.js';
export interface Bridge {
    stop: () => Promise<void>;
}
export declare function startBridge(cfg: Pick<AppConfig, 'feishu' | 'dsh' | 'bridge'>, store: SessionStore): Promise<Bridge>;
