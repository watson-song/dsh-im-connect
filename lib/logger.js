/** Minimal timestamped logger. Levels: debug < info < warn < error. */
const ORDER = { debug: 10, info: 20, warn: 30, error: 40 };
let threshold = ORDER.info;
export function setLogLevel(level) {
    threshold = ORDER[level] ?? ORDER.info;
}
function ts() {
    return new Date().toISOString().replace('T', ' ').replace('Z', '');
}
function emit(level, scope, args) {
    if (ORDER[level] < threshold)
        return;
    const line = `${ts()} ${level.toUpperCase().padEnd(5)} [${scope}]`;
    // Route warn/error to stderr so stdout stays clean for any piping.
    const sink = level === 'warn' || level === 'error' ? console.error : console.log;
    sink(line, ...args);
}
export function createLogger(scope) {
    return {
        debug: (...a) => emit('debug', scope, a),
        info: (...a) => emit('info', scope, a),
        warn: (...a) => emit('warn', scope, a),
        error: (...a) => emit('error', scope, a),
    };
}
