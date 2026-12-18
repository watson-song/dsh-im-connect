import { readFileSync, writeFileSync } from 'node:fs';
import { existsSync } from 'node:fs';
/**
 * Persists the mapping from a Feishu chat_id to a dsh sessionId so that
 * follow-up messages resume the same conversation via `--session-id`.
 *
 * Writes are debounced to avoid a disk write per event.
 */
export class SessionStore {
    file;
    defaultWorkspace;
    table = {};
    timer = null;
    constructor(file, 
    /** Workspace used when a chat has not `cd`-ed elsewhere. */
    defaultWorkspace = '') {
        this.file = file;
        this.defaultWorkspace = defaultWorkspace;
        if (existsSync(file)) {
            try {
                this.table = JSON.parse(readFileSync(file, 'utf8'));
            }
            catch {
                // Corrupt file: start fresh rather than crash the bridge.
                this.table = {};
            }
        }
    }
    /** The backing file path, shown by the management panel. */
    path() {
        return this.file;
    }
    /** Session id for the chat's CURRENT workspace (undefined = start fresh). */
    get(chatId) {
        return this.table[chatId]?.sessionId || undefined;
    }
    set(chatId, sessionId) {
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
    getModel(chatId) {
        return this.table[chatId]?.model || undefined;
    }
    /** Persist a per-chat model override; the next turn uses it. */
    setModel(chatId, model) {
        const entry = this.table[chatId] ?? { sessionId: '', updatedAt: 0 };
        entry.model = model;
        entry.updatedAt = Date.now();
        this.table[chatId] = entry;
        this.scheduleSave();
    }
    /** Drop the per-chat override; returns whether one existed. */
    clearModel(chatId) {
        const entry = this.table[chatId];
        if (!entry?.model)
            return false;
        delete entry.model;
        entry.updatedAt = Date.now();
        this.scheduleSave();
        return true;
    }
    /** Effective workspace a chat is anchored to (absolute path). */
    getWorkspace(chatId) {
        return this.table[chatId]?.workspace ?? this.defaultWorkspace;
    }
    /**
     * Move a chat to a different workspace. The previous workspace's session is
     * remembered so switching back restores that directory's conversation; the
     * target workspace resumes its own last session, or starts fresh.
     */
    setWorkspace(chatId, workspace) {
        const entry = this.table[chatId] ?? { sessionId: '', updatedAt: 0 };
        const prevWs = entry.workspace ?? this.defaultWorkspace;
        entry.byWorkspace ??= {};
        if (entry.sessionId)
            entry.byWorkspace[prevWs] = entry.sessionId;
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
    resetSession(chatId) {
        const entry = this.table[chatId];
        if (!entry)
            return false;
        const ws = entry.workspace ?? this.defaultWorkspace;
        const had = Boolean(entry.sessionId);
        entry.sessionId = '';
        if (entry.byWorkspace)
            delete entry.byWorkspace[ws];
        entry.updatedAt = Date.now();
        this.scheduleSave();
        return had;
    }
    /** Drop one mapping; returns whether it existed. */
    clear(chatId) {
        if (this.table[chatId]) {
            delete this.table[chatId];
            this.scheduleSave();
            return true;
        }
        return false;
    }
    /** Snapshot of every mapping, oldest update first (stable for the panel). */
    list() {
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
    clearAll() {
        const count = Object.keys(this.table).length;
        if (count > 0) {
            this.table = {};
            this.scheduleSave();
        }
        return count;
    }
    scheduleSave() {
        if (this.timer)
            return;
        this.timer = setTimeout(() => {
            this.timer = null;
            this.flush();
        }, 200);
    }
    flush() {
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        try {
            writeFileSync(this.file, JSON.stringify(this.table, null, 2), 'utf8');
        }
        catch {
            // Non-fatal: worst case the next message starts a new session.
        }
    }
}
