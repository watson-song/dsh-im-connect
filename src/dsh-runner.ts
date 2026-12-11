import { spawn } from 'node:child_process';
import { appendFileSync, existsSync } from 'node:fs';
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

// [DEBUG-feishu-exit1] temporary trace of every spawned dsh child; the
// desktop process's stderr is unreachable, so exits land in a file instead.
// Remove together with the fix that supersedes it.
const TRACE_FILE = '/tmp/dsh-bridge-debug.log';
function trace(line: string): void {
  try {
    appendFileSync(TRACE_FILE, `${new Date().toISOString()} ${line}\n`);
  } catch {
    /* best effort */
  }
}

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
    // [DEBUG-feishu-exit1] argv minus the task text.
    trace(`spawn resume=${Boolean(opts.sessionId)} args=${JSON.stringify(args.slice(0, -1))}`);
    const child = spawn(cfg.binPath, args, {
      cwd: opts.cwd ?? cfg.workspace,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdoutBuf = '';
    let stderrTail = '';
    let sessionId = opts.sessionId ?? '';
    let final: RunDshResult | null = null;
    let settled = false;

    const timeoutMs = cfg.timeoutMinutes > 0 ? cfg.timeoutMinutes * 60_000 : 0;
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            if (settled) return;
            log.warn(`task timed out after ${cfg.timeoutMinutes}m; killing dsh`);
            child.kill('SIGKILL');
          }, timeoutMs)
        : null;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      fn();
    };

    child.stdout.on('data', (chunk: Buffer) => {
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
        try {
          opts.onEvent?.(ev);
        } catch (err) {
          log.debug('onEvent handler threw:', err);
        }
      }
    });

    child.stderr.on('data', (chunk: Buffer) => {
      const s = chunk.toString('utf8');
      stderrTail = (stderrTail + s).slice(-4000);
      log.debug('stderr:', s.trimEnd());
    });

    child.on('error', (err) => {
      trace(`spawn-error ${err.message}`);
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
          } catch {
            /* ignore */
          }
        }
        // [DEBUG-feishu-exit1]
        trace(`exit=${code} final=${final ? 'yes' : 'no'} stderr=${JSON.stringify(stderrTail.slice(-800))} stdoutTail=${JSON.stringify(stdoutBuf.trim().slice(-300))}`);
        if (final) {
          resolve(final);
          return;
        }
        const reason = code === 0 ? 'dsh exited without a final event' : `dsh exited with code ${code}`;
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
