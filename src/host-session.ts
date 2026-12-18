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

import { randomUUID } from 'node:crypto';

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

interface SessionControllerLike {
  list(request: unknown, signal: AbortSignal): Promise<{ items?: unknown }>;
  state(request: { sessionId: string }, signal: AbortSignal): Promise<{ cursor: number }>;
  prompt(request: unknown, signal: AbortSignal): Promise<unknown>;
  wait(request: unknown, signal: AbortSignal): Promise<{
    reason: HostTurnStop;
    state?: { cursor?: number };
    output?: { records?: unknown };
  }>;
}

/** The largest timeout a single Host wait should carry (well within 2^31-1). */
const WAIT_CHUNK_MS = 30 * 60_000;
const WAIT_MAX_MS = 2_147_000_000;

function textOfAssistant(record: unknown): string {
  const event = (record as { event?: { type?: string; data?: any } } | undefined)?.event;
  if (event?.type !== 'assistant/message') return '';
  const content = event.data?.message?.content;
  if (!Array.isArray(content)) return '';
  let out = '';
  for (const block of content as Array<{ type?: string; text?: string }>) {
    if (block?.type === 'text' && typeof block.text === 'string') out += block.text;
  }
  return out.trim();
}

/** Newest assistant text in a `wait` output window (records are newest-first). */
function textOfOutput(output: unknown): string {
  const records = (output as { records?: unknown } | undefined)?.records;
  if (!Array.isArray(records)) return '';
  for (const record of records) {
    const text = textOfAssistant(record);
    if (text) return text;
  }
  return '';
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Build the Host runner over a live service lookup (`name => ctx.get(name)`).
 * `lookup` is called per operation, so a service that mounts later is found
 * without re-registering anything.
 */
export function createHostSessionRunner(lookup: (name: string) => unknown): HostSessionRunner {
  const controller = (): SessionControllerLike | undefined => {
    const value = lookup('sessionController');
    return value !== null && typeof value === 'object'
      ? (value as SessionControllerLike)
      : undefined;
  };
  const signal = (): AbortSignal => new AbortController().signal;

  return {
    available: () => controller() !== undefined,

    async list() {
      const sc = controller();
      if (!sc) return [];
      const result = await sc.list({}, signal());
      const items = Array.isArray(result?.items) ? (result.items as any[]) : [];
      const rows: HostSessionSummary[] = [];
      for (const item of items) {
        if (!item || typeof item.sessionId !== 'string') continue;
        // Subagent children are routed by their owner, not by direct prompt.
        if (item.origin === 'subagent') continue;
        rows.push({
          sessionId: item.sessionId,
          cwd: typeof item.cwd === 'string' && item.cwd ? item.cwd : undefined,
          updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : 0,
          running: item.running === true,
          blank: item.blank === true,
        });
      }
      return rows;
    },

    async runTurn(sessionId, task, timeoutMs) {
      const sc = controller();
      if (!sc) throw new Error('当前 profile 没有可用的桌面会话服务（sessionController）');
      const budget = Math.max(1_000, Math.min(timeoutMs > 0 ? timeoutMs : 24 * 3_600_000, WAIT_MAX_MS));
      const deadline = Date.now() + budget;
      const s = signal();

      // Capture the log cursor before admitting the prompt so the wait's
      // assistant output only covers what this turn (and its queue) produced.
      await sc.state({ sessionId }, s);
      const requestId = randomUUID();
      await sc.prompt(
        {
          requestId,
          sessionId,
          mode: 'queue',
          content: [{ type: 'text', text: task }],
        },
        s,
      );
      // Admission appends the user message; everything from here on belongs
      // to our request. `afterSeq` is exclusive, so take the cursor now.
      const afterSeq = (await sc.state({ sessionId }, s)).cursor;

      for (;;) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) return { text: '', stop: 'timeout' };
        const res = await sc.wait(
          {
            sessionId,
            afterSeq,
            timeoutMs: Math.max(1, Math.min(remaining, WAIT_CHUNK_MS)),
            maxMessages: 20,
          },
          s,
        );
        if (res.reason === 'input-required') {
          return { text: textOfOutput(res.output), stop: 'input-required' };
        }
        if (res.reason === 'timeout') {
          if (Date.now() >= deadline) return { text: '', stop: 'timeout' };
          continue;
        }
        // `idle` can fire in the instant between admission and the turn Run
        // loop reporting `running`; in that case nothing has been logged after
        // the prompt yet, so wait again rather than reporting an empty answer.
        const moved = (res.state?.cursor ?? afterSeq) > afterSeq;
        const text = textOfOutput(res.output);
        if (text || moved) return { text, stop: 'idle' };
        await sleep(120);
      }
    },
  };
}

/** Match an exact Session id, `session-`-less id, or a unique-shortening prefix. */
export function matchHostSessions(
  rows: readonly HostSessionSummary[],
  ref: string,
): HostSessionSummary[] {
  const r = ref.trim();
  if (!r) return [];
  const exact = rows.filter(
    (row) => row.sessionId === r || row.sessionId === `session-${r}`,
  );
  if (exact.length > 0) return exact;
  const needle = r.startsWith('session-') ? r : `session-${r}`;
  return rows.filter((row) => row.sessionId.startsWith(needle));
}

/** A short Chinese list of recent ordinary Sessions for the `/use` hint. */
export function formatHostSessionList(rows: readonly HostSessionSummary[], limit = 10): string {
  const recent = [...rows].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, limit);
  if (recent.length === 0) return '没有可接管的 dsh 会话。';
  const lines = recent.map((row) => {
    const tail = row.sessionId.startsWith('session-') ? row.sessionId.slice(8) : row.sessionId;
    const when = row.updatedAt
      ? new Date(row.updatedAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
      : '';
    const dir = row.cwd ? row.cwd.split('/').filter(Boolean).pop() ?? row.cwd : '';
    const state = row.running ? '运行中' : row.blank ? '空白' : '空闲';
    return `• ${tail.slice(0, 8)} · ${dir} · ${when} · ${state}`;
  });
  return `最近的 dsh 会话：\n${lines.join('\n')}`;
}

export interface HostSessionChoice {
  ok: boolean;
  /** User-facing reply, either the success line or an explanation. */
  message: string;
  session?: HostSessionSummary;
}

/** Resolve `/use <ref>` against the Host's Session list for a chat command. */
export async function chooseHostSession(
  runner: HostSessionRunner | undefined,
  ref: string,
): Promise<HostSessionChoice> {
  if (!runner?.available()) {
    return { ok: false, message: '当前 profile 没有可用的桌面会话服务（sessionController），无法接管会话。' };
  }
  let rows: HostSessionSummary[];
  try {
    rows = await runner.list();
  } catch (err) {
    return { ok: false, message: `❌ 读取桌面会话列表失败：${err instanceof Error ? err.message : String(err)}` };
  }
  if (!ref) {
    return { ok: false, message: `${formatHostSessionList(rows)}\n\n用法：/use <session-id 或 id 前缀>` };
  }
  const matches = matchHostSessions(rows, ref);
  if (matches.length === 0) {
    return { ok: false, message: `❌ 没有找到匹配「${ref}」的会话。\n\n${formatHostSessionList(rows)}` };
  }
  if (matches.length > 1) {
    const lines = matches.slice(0, 10).map((row) =>
      `• ${row.sessionId}${row.cwd ? ` · ${row.cwd}` : ''} · ${row.running ? '运行中' : '空闲'}`,
    );
    return { ok: false, message: `匹配到 ${matches.length} 个会话，请写更完整的 id：\n${lines.join('\n')}` };
  }
  const session = matches[0];
  if (!session.cwd) {
    return { ok: false, message: '该会话没有记录工作目录，无法接管。' };
  }
  const dir = session.cwd.split('/').filter(Boolean).pop() ?? session.cwd;
  return {
    ok: true,
    message:
      `✅ 已接管会话 ${session.sessionId}（工作目录 ${session.cwd}）。\n` +
      `接下来在飞书直接发消息即可继续这个会话；桌面端与飞书读写的是同一份会话记录（${dir}）。` +
      (session.running ? '\n该会话此刻在桌面端运行中，新消息会排队在它之后。' : ''),
    session,
  };
}
