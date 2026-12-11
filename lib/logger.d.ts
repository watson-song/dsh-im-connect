/** Minimal timestamped logger. Levels: debug < info < warn < error. */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export declare function setLogLevel(level: LogLevel): void;
export declare function createLogger(scope: string): {
    debug: (...a: unknown[]) => void;
    info: (...a: unknown[]) => void;
    warn: (...a: unknown[]) => void;
    error: (...a: unknown[]) => void;
};
export type Logger = ReturnType<typeof createLogger>;
