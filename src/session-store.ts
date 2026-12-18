import { readFileSync, writeFileSync } from 'node:fs';
import { existsSync } from 'node:fs';

interface Entry {
  sessionId: string;
  updatedAt: number;
  /** Current workspace override (absolute path). undefined = default workspace. */
  workspace?: string;
  /** Session id per workspace, so `/cd` back to a dir restores its session. */
  byWorkspace?: Record<string, string>;
  /** Per-chat model override selected with `/model`. */
  model?: string;
}

type Table = Record<string, Entry>;

/** One chat→session mapping as served to the web management panel. */
export interface SessionRow {
  chatId: string;
  sessionId: string;
  /** Effective workspace (absolute path) the chat is currently anchored to. */
  workspace: string;
  updatedAt: number;
  /** Per-chat model override, when the user selected one with `/model`. */
  model?: string;
}

/**
 * Persists the mapping from a Feishu chat_id to a dsh sessionId so that
 * follow-up messages resume the same conversation via `--session-id`.
 *
 * Writes are debounced to avoid a disk write per event.
 */
export class SessionStore {
  private table: Table = {};
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly file: string,
    /** Workspace used when a chat has not `cd`-ed elsewhere. */
    private readonly defaultWorkspace: string = '',
  ) {
    if (existsSync(file)) {
      try {
        this.table = JSON.parse(readFileSync(file, 'utf8')) as Table;
      } catch {
        // Corrupt file: start fresh rather than crash the bridge.
        this.table = {};
      }
    }
  }

  /** The backing file path, shown by the management panel. */
  path(): string {
    return this.file;
  }

  /** Session id for the chat's CURRENT workspace (undefined = start fresh). */
  get(chatId: string): string | undefined {
    return this.table[chatId]?.sessionId || undefined;
  }

  set(chatId: string, sessionId: string): void {
    const entry = this.table[chatId] ?? { sessionId: '', updatedAt: 0 };
    const ws = entry.workspace ?? this.defaultWorkspace;
    entry.sessionId = sessionId;
    entry.updatedAt = Date.now();
    entry.byWorkspace ??= {};
    entry.byWorkspace[ws] = sessionId;
    this.table[chatId] = entry;
    this.scheduleSave();
  }

  /** Model override for the chat, if the user selected one. */
  getModel(chatId: string): string | undefined {
    return this.table[chatId]?.model || undefined;
  }

  /** Persist a per-chat model override; the next turn uses it. */
  setModel(chatId: string, model: string): void {
    const entry = this.table[chatId] ?? { sessionId: '', updatedAt: 0 };
    entry.model = model;
    entry.updatedAt = Date.now();
    this.table[chatId] = entry;
    this.scheduleSave();
  }

  /** Drop the per-chat override; returns whether one existed. */
  clearModel(chatId: string): boolean {
    const entry = this.table[chatId];
    if (!entry?.model) return false;
    delete entry.model;
    entry.updatedAt = Date.now();
    this.scheduleSave();
    return true;
  }

  /** Effective workspace a chat is anchored to (absolute path). */
  getWorkspace(chatId: string): string {
    return this.table[chatId]?.workspace ?? this.defaultWorkspace;
  }

  /**
   * Move a chat to a different workspace. The previous workspace's session is
   * remembered so switching back restores that directory's conversation; the
   * target workspace resumes its own last session, or starts fresh.
   */
  setWorkspace(chatId: string, workspace: string): void {
    const entry = this.table[chatId] ?? { sessionId: '', updatedAt: 0 };
    const prevWs = entry.workspace ?? this.defaultWorkspace;
    entry.byWorkspace ??= {};
    if (entry.sessionId) entry.byWorkspace[prevWs] = entry.sessionId;
    entry.workspace = workspace;
    entry.sessionId = entry.byWorkspace[workspace] ?? '';
    entry.updatedAt = Date.now();
    this.table[chatId] = entry;
    this.scheduleSave();
  }

  /**
   * Drop only the CURRENT workspace's session while keeping the workspace
   * anchor. Returns whether a session existed.
   */
  resetSession(chatId: string): boolean {
    const entry = this.table[chatId];
    if (!entry) return false;
    const ws = entry.workspace ?? this.defaultWorkspace;
    const had = Boolean(entry.sessionId);
    entry.sessionId = '';
    if (entry.byWorkspace) delete entry.byWorkspace[ws];
    entry.updatedAt = Date.now();
    this.scheduleSave();
    return had;
  }

  /** Drop one mapping; returns whether it existed. */
  clear(chatId: string): boolean {
    if (this.table[chatId]) {
      delete this.table[chatId];
      this.scheduleSave();
      return true;
    }
    return false;
  }

  /** Snapshot of every mapping, oldest update first (stable for the panel). */
  list(): SessionRow[] {
    return Object.entries(this.table)
      .map(([chatId, entry]) => ({
        chatId,
        sessionId: entry.sessionId,
        workspace: entry.workspace ?? this.defaultWorkspace,
        updatedAt: entry.updatedAt,
        model: entry.model,
      }))
      .sort((a, b) => a.updatedAt - b.updatedAt);
  }

  /** Drop every mapping; returns how many were removed. */
  clearAll(): number {
    const count = Object.keys(this.table).length;
    if (count > 0) {
      this.table = {};
      this.scheduleSave();
    }
    return count;
  }

  private scheduleSave(): void {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, 200);
  }

  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    try {
      writeFileSync(this.file, JSON.stringify(this.table, null, 2), 'utf8');
    } catch {
      // Non-fatal: worst case the next message starts a new session.
    }
  }
}
