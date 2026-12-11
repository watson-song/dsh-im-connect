/** Minimal timestamped logger. Levels: debug < info < warn < error. */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

let threshold: number = ORDER.info;

export function setLogLevel(level: LogLevel): void {
  threshold = ORDER[level] ?? ORDER.info;
}

function ts(): string {
  return new Date().toISOString().replace('T', ' ').replace('Z', '');
}

function emit(level: LogLevel, scope: string, args: unknown[]): void {
  if (ORDER[level] < threshold) return;
  const line = `${ts()} ${level.toUpperCase().padEnd(5)} [${scope}]`;
  // Route warn/error to stderr so stdout stays clean for any piping.
  const sink = level === 'warn' || level === 'error' ? console.error : console.log;
  sink(line, ...args);
}

export function createLogger(scope: string) {
  return {
    debug: (...a: unknown[]) => emit('debug', scope, a),
    info: (...a: unknown[]) => emit('info', scope, a),
    warn: (...a: unknown[]) => emit('warn', scope, a),
    error: (...a: unknown[]) => emit('error', scope, a),
  };
}

export type Logger = ReturnType<typeof createLogger>;
