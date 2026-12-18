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
export declare class SessionStore {
    private readonly file;
    /** Workspace used when a chat has not `cd`-ed elsewhere. */
    private readonly defaultWorkspace;
    private table;
    private timer;
    constructor(file: string, 
    /** Workspace used when a chat has not `cd`-ed elsewhere. */
    defaultWorkspace?: string);
    /** The backing file path, shown by the management panel. */
    path(): string;
    /** Session id for the chat's CURRENT workspace (undefined = start fresh). */
    get(chatId: string): string | undefined;
    set(chatId: string, sessionId: string): void;
    /** Model override for the chat, if the user selected one. */
    getModel(chatId: string): string | undefined;
    /** Persist a per-chat model override; the next turn uses it. */
    setModel(chatId: string, model: string): void;
    /** Drop the per-chat override; returns whether one existed. */
    clearModel(chatId: string): boolean;
    /** Effective workspace a chat is anchored to (absolute path). */
    getWorkspace(chatId: string): string;
    /**
     * Move a chat to a different workspace. The previous workspace's session is
     * remembered so switching back restores that directory's conversation; the
     * target workspace resumes its own last session, or starts fresh.
     */
    setWorkspace(chatId: string, workspace: string): void;
    /**
     * Drop only the CURRENT workspace's session while keeping the workspace
     * anchor. Returns whether a session existed.
     */
    resetSession(chatId: string): boolean;
    /** Drop one mapping; returns whether it existed. */
    clear(chatId: string): boolean;
    /** Snapshot of every mapping, oldest update first (stable for the panel). */
    list(): SessionRow[];
    /** Drop every mapping; returns how many were removed. */
    clearAll(): number;
    private scheduleSave;
    flush(): void;
}
