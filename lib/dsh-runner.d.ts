import type { DshConfig } from './config.js';
/** Events emitted by `dsh --profile headless --json` on stdout (NDJSON). */
export type DshEvent = {
    type: 'session';
    sessionId: string;
    cwd: string;
} | {
    type: 'status';
    phase: string;
    turn?: number;
    step?: number;
    reason?: DshTurnReason;
    usage?: DshUsage;
} | {
    type: 'thinking';
    text: string;
} | {
    type: 'text';
    text: string;
} | {
    type: 'final';
    sessionId: string;
    reason: DshTurnReason;
    text: string;
} | {
    type: string;
    [key: string]: unknown;
};
export interface DshTurnReason {
    kind?: string;
    error?: {
        message?: string;
        code?: string;
    };
}
export interface DshUsage {
    inputTokens?: number;
    outputTokens?: number;
    totalTokens?: number;
    cacheReadTokens?: number;
}
export interface RunDshOptions {
    /** Task text to send. */
    task: string;
    /** Resume an existing session; omit to start a new one. */
    sessionId?: string;
    /** Per-call working directory override (the sandbox writable root follows it). */
    cwd?: string;
    /** Per-call model id; overrides `cfg.model` for this run. */
    model?: string;
    /** Called for every parsed event as it streams in. */
    onEvent?: (event: DshEvent) => void;
}
export interface RunDshResult {
    sessionId: string;
    finalText: string;
    reason: DshTurnReason;
}
export declare class DshError extends Error {
    readonly exitCode: number | null;
    readonly stderrTail: string;
    constructor(message: string, exitCode: number | null, stderrTail: string);
}
/**
 * Why dsh refused a saved session id before the task could start.
 * - `missing`: the session was pruned / unknown; retrying without the id is
 *   the right move.
 * - `preset`: the session runs under a desktop agent preset this headless
 *   profile does not compose. The desktop Host can still continue it through
 *   its in-process session controller.
 * - `incompatible`: any other Session the one-shot runner may not adopt
 *   (subagent child, cwd conflict, …); the chat needs a fresh session.
 */
export type SessionAdoptionFailure = 'missing' | 'preset' | 'incompatible';
/**
 * Classify a failed run as a rejected saved session id.
 *
 * dsh reports the reason as a JSON `error` event on stdout (captured into the
 * DshError message) and mirrors it to stderr, so both are checked. Ordinary
 * task failures (provider errors, tool failures) are not adoption failures and
 * return null — their saved session stays valid.
 */
export declare function classifySessionAdoptionFailure(err: unknown): SessionAdoptionFailure | null;
/**
 * Run one dsh headless task and resolve with the final answer.
 *
 * `dsh --profile headless` answers exactly one task per process, so the bridge
 * spawns a new process per message and relies on `--session-id` for multi-turn
 * continuity (dsh reloads the persisted session and continues the turn count).
 */
export declare function runDsh(cfg: DshConfig, opts: RunDshOptions): Promise<RunDshResult>;
