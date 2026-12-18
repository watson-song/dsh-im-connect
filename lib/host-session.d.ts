/**
 * In-process continuation of Sessions the desktop Host already owns.
 *
 * The bridge's normal path spawns `dsh --profile headless --session-id …`.
 * That one-shot profile composes no agent-preset roster, so it rejects a
 * Session the desktop switched to a preset (e.g. `standard`):
 *
 *   session "…" runs under agent preset "standard", which the one-shot runner
 *   does not compose
 *
 * The desktop Host itself has the roster: `ctx.sessionController` resumes an
 * Agent under the Session's recorded preset, admits a prompt, and waits for
 * the turn to settle. This module adapts that Host service to the small
 * interface the chat bridges need, so a Feishu / Weixin chat can continue the
 * very same Session shown in the desktop GUI.
 *
 * Every service lookup is optional: the headless profile (and any profile
 * without the API session controller) simply gets no Host runner.
 */
/** Stopping reason reported by `sessionController.wait`. */
export type HostTurnStop = 'idle' | 'input-required' | 'timeout';
export interface HostTurnOutcome {
    /** Last assistant text of the turn (empty when the turn produced none). */
    text: string;
    stop: HostTurnStop;
}
/** One ordinary Session row the chat `/use` picker may show. */
export interface HostSessionSummary {
    sessionId: string;
    cwd?: string;
    updatedAt: number;
    running: boolean;
    blank: boolean;
}
export interface HostSessionRunner {
    /** Whether the Host's session controller is available in this profile. */
    available(): boolean;
    /** List ordinary (non-subagent) Sessions. */
    list(): Promise<HostSessionSummary[]>;
    /** Admit `task` as a user prompt and wait for that turn to settle. */
    runTurn(sessionId: string, task: string, timeoutMs: number): Promise<HostTurnOutcome>;
}
/**
 * Build the Host runner over a live service lookup (`name => ctx.get(name)`).
 * `lookup` is called per operation, so a service that mounts later is found
 * without re-registering anything.
 */
export declare function createHostSessionRunner(lookup: (name: string) => unknown): HostSessionRunner;
/** Match an exact Session id, `session-`-less id, or a unique-shortening prefix. */
export declare function matchHostSessions(rows: readonly HostSessionSummary[], ref: string): HostSessionSummary[];
/** A short Chinese list of recent ordinary Sessions for the `/use` hint. */
export declare function formatHostSessionList(rows: readonly HostSessionSummary[], limit?: number): string;
export interface HostSessionChoice {
    ok: boolean;
    /** User-facing reply, either the success line or an explanation. */
    message: string;
    session?: HostSessionSummary;
}
/** Resolve `/use <ref>` against the Host's Session list for a chat command. */
export declare function chooseHostSession(runner: HostSessionRunner | undefined, ref: string): Promise<HostSessionChoice>;
