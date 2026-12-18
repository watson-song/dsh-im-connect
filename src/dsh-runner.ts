import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DshConfig } from './config.js';
import { createLogger } from './logger.js';

const log = createLogger('dsh');

/**
 * Bundled patch that re-enables dsh's local credential store in the headless
 * profile. Without it, a provider's `apiKeyEnv` can only be satisfied from the
 * process environment, and the bridge would have to know and inject a specific
 * key — which cannot work for arbitrary deployments. With it, dsh resolves the
 * key itself from `~/.dsh/.credentials.yaml` (the Web Models page store), so
 * the bridge stays key-agnostic.
 */
const CREDENTIALS_PATCH = fileURLToPath(
  new URL('../headless-credentials.yml', import.meta.url),
);

/** Events emitted by `dsh --profile headless --json` on stdout (NDJSON). */
export type DshEvent =
  | { type: 'session'; sessionId: string; cwd: string }
  | {
      type: 'status';
      phase: string;
      turn?: number;
      step?: number;
      reason?: DshTurnReason;
      usage?: DshUsage;
    }
  | { type: 'thinking'; text: string }
  | { type: 'text'; text: string }
  | { type: 'final'; sessionId: string; reason: DshTurnReason; text: string }
  | { type: string; [key: string]: unknown };

export interface DshTurnReason {
  kind?: string;
  error?: { message?: string; code?: string };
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

export class DshError extends Error {
  constructor(
    message: string,
    readonly exitCode: number | null,
    readonly stderrTail: string,
  ) {
    super(message);
    this.name = 'DshError';
  }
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
 * Headless's messages for a session it may not adopt. Each is terminal for
 * the saved session id in this run: the caller resets the chat's id and
 * retries the task without `--session-id`.
 */
const PRESET_REJECTED =
  /runs under agent preset "[^"]+", which the one-shot runner does not compose/;
const ADOPTION_REJECTED =
  /is a subagent session and cannot be driven directly|recorded no working directory, so it cannot be adopted|was recorded in "[^"]*", not in |was observed without its agent preset projection, so it cannot be adopted|is live in this process, so the one-shot runner cannot own an exclusive run interval/;

/**
 * Classify a failed run as a rejected saved session id.
 *
 * dsh reports the reason as a JSON `error` event on stdout (captured into the
 * DshError message) and mirrors it to stderr, so both are checked. Ordinary
 * task failures (provider errors, tool failures) are not adoption failures and
 * return null — their saved session stays valid.
 */
export function classifySessionAdoptionFailure(err: unknown): SessionAdoptionFailure | null {
  if (!(err instanceof DshError)) return null;
  const text = `${err.message}\n${err.stderrTail}`;
  if (/session "[^"]+" does not exist\b/.test(text)) return 'missing';
  if (PRESET_REJECTED.test(text)) return 'preset';
  if (ADOPTION_REJECTED.test(text)) return 'incompatible';
  return null;
}

/**
 * Run one dsh headless task and resolve with the final answer.
 *
 * `dsh --profile headless` answers exactly one task per process, so the bridge
 * spawns a new process per message and relies on `--session-id` for multi-turn
 * continuity (dsh reloads the persisted session and continues the turn count).
 */
export function runDsh(cfg: DshConfig, opts: RunDshOptions): Promise<RunDshResult> {
  const args: string[] = ['--profile', cfg.profile];
  // Enable dsh's own credential store first, so the provider's `apiKeyEnv`
  // resolves from it rather than from an env var the bridge would have to
  // hardcode.
  if (existsSync(CREDENTIALS_PATCH)) args.push('--patch', CREDENTIALS_PATCH);
  if (cfg.patchFile) args.push('--patch', cfg.patchFile);

  // Per-chat /model selection becomes a last overlay on `agent-default-model`.
  // It is created per run and removed when the child settles, so a model switch
  // never edits the user's profile patch on disk.
  let modelPatchDir: string | undefined;
  const selectedModel = opts.model ?? cfg.model;
  if (selectedModel) {
    modelPatchDir = mkdtempSync(join(tmpdir(), 'dsh-im-model-'));
    const modelPatch = join(modelPatchDir, 'model.yml');
    writeFileSync(
      modelPatch,
      [
        '- id: agent-default-model',
        '  config:',
        `    provider: ${JSON.stringify(cfg.modelProvider ?? 'sf-llm')}`,
        `    model: ${JSON.stringify(selectedModel)}`,
        '',
      ].join('\n'),
      'utf8',
    );
    args.push('--patch', modelPatch);
  }

  args.push('--json');
  if (opts.sessionId) args.push('--session-id', opts.sessionId);
  if (cfg.permissionMode) args.push('--permission-mode', cfg.permissionMode);
  if (cfg.approvalPolicy) args.push('--approval-policy', cfg.approvalPolicy);
  for (const dir of cfg.addDirs ?? []) args.push('--add-dir', dir);
  args.push(opts.task);

  log.debug('spawn', cfg.binPath, args.slice(0, -1).join(' '), '<task>');

  // The bridge runs inside the desktop host, whose process env carries
  // Electron/Node fork markers. A plain `dsh` child that inherits
  // NODE_CHANNEL_FD assumes it owns an IPC channel, and Node's
  // pre-execution crashes before main runs ("Cannot destructure property
  // 'initMessageChannel' of 'serialization[serializationMode]'"), exiting 1
  // for every message. Strip the fork markers so the spawned CLI boots as an
  // ordinary process.
  //
  // No API key is injected here: dsh resolves the provider's `apiKeyEnv` from
  // its credential store (see CREDENTIALS_PATCH) or, failing that, the launch
  // environment. Keeping this key-agnostic is what lets the plugin drive any
  // deployment's provider without knowing its credential name or value.
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of ['NODE_CHANNEL_FD', 'NODE_CHANNEL_SERIALIZATION_MODE', 'ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS']) {
    delete env[key];
  }

  return new Promise<RunDshResult>((resolve, reject) => {
    const child = spawn(cfg.binPath, args, {
      cwd: opts.cwd ?? cfg.workspace,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdoutBuf = '';
    let stderrTail = '';
    let sessionId = opts.sessionId ?? '';
    let final: RunDshResult | null = null;
    /** Last JSON `{"type":"error","message"}` line — the structured failure reason. */
    let runError = '';
    let settled = false;

    // Idle (inactivity) timeout — NOT total wall-clock time. `timeoutMinutes`
    // bounds how long the child may go WITHOUT emitting any output; every
    // stdout/stderr chunk re-arms the window. A task that is actively thinking
    // or working keeps producing events, so it is never killed no matter how
    // long it runs — only a child that has genuinely gone silent for the whole
    // window is. A total-time timer would wrongly kill a task that spent its
    // entire budget thinking and then started working.
    const timeoutMs = cfg.timeoutMinutes > 0 ? cfg.timeoutMinutes * 60_000 : 0;
    let timer: NodeJS.Timeout | undefined;
    const armIdleTimer = () => {
      if (timeoutMs <= 0) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (settled) return;
        log.warn(`task idle for ${cfg.timeoutMinutes}m (no output); killing dsh`);
        child.kill('SIGKILL');
      }, timeoutMs);
    };
    armIdleTimer();

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (modelPatchDir) {
        try {
          rmSync(modelPatchDir, { recursive: true, force: true });
        } catch {
          /* best effort */
        }
        modelPatchDir = undefined;
      }
      fn();
    };

    child.stdout.on('data', (chunk: Buffer) => {
      armIdleTimer(); // any output counts as activity
      stdoutBuf += chunk.toString('utf8');
      // Process complete lines only; keep any partial tail buffered.
      let idx: number;
      while ((idx = stdoutBuf.indexOf('\n')) >= 0) {
        const line = stdoutBuf.slice(0, idx).trim();
        stdoutBuf = stdoutBuf.slice(idx + 1);
        if (!line) continue;
        let ev: DshEvent;
        try {
          ev = JSON.parse(line) as DshEvent;
        } catch {
          log.debug('non-json stdout line:', line);
          continue;
        }
        if (ev.type === 'session' && typeof (ev as any).sessionId === 'string') {
          sessionId = (ev as any).sessionId;
        }
        if (ev.type === 'final') {
          const f = ev as Extract<DshEvent, { type: 'final' }>;
          sessionId = f.sessionId || sessionId;
          final = { sessionId, finalText: f.text ?? '', reason: f.reason ?? {} };
        }
        if (ev.type === 'error' && typeof (ev as any).message === 'string') {
          runError = (ev as any).message;
        }
        try {
          opts.onEvent?.(ev);
        } catch (err) {
          log.debug('onEvent handler threw:', err);
        }
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      armIdleTimer(); // stderr activity also re-arms the idle window
      const s = chunk.toString('utf8');
      stderrTail = (stderrTail + s).slice(-4000);
      log.debug('stderr:', s.trimEnd());
    });

    child.on('error', (err) => {
      finish(() => reject(new DshError(`failed to spawn dsh: ${err.message}`, null, stderrTail)));
    });

    child.on('close', (code) => {
      finish(() => {
        // Flush any trailing partial line.
        const tail = stdoutBuf.trim();
        if (tail) {
          try {
            const ev = JSON.parse(tail) as DshEvent;
            if (ev.type === 'final') {
              const f = ev as Extract<DshEvent, { type: 'final' }>;
              final = { sessionId: f.sessionId || sessionId, finalText: f.text ?? '', reason: f.reason ?? {} };
            }
            if (ev.type === 'error' && typeof (ev as any).message === 'string') {
              runError = (ev as any).message;
            }
          } catch {
            /* ignore */
          }
        }
        if (final) {
          resolve(final);
          return;
        }
        // Prefer dsh's structured error message (e.g. a rejected session id)
        // over the generic exit code, so callers can act on the actual reason.
        const reason =
          runError ||
          (code === 0 ? 'dsh exited without a final event' : `dsh exited with code ${code}`);
        // The stderr tail is the only diagnosis surface for boot failures
        // (e.g. a session write-handle conflict) — log it at error level, not
        // just the debug stream.
        if (code !== 0 && stderrTail.trim()) {
          log.error(`dsh exited with code ${code}; stderr:`, stderrTail.trim());
        }
        reject(new DshError(reason, code, stderrTail));
      });
    });
  });
}
