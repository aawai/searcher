import type { DocumentDto } from "@shared/documents.ts";
import type { HomeNoteItem } from "../home-layouts/home-notes.ts";

/** Normalizes quick-todo input by collapsing line breaks and repeated whitespace. */
export function normalizeQuickTodoText(rawText: string): string {
    return rawText.replace(/[\r\n]+/gu, " ").replace(/\s+/gu, " ").trim();
}

/**
 * Safely appends `- [ ] <text>` to the end of a Markdown document body.
 * Returns null when `rawText` is blank after collapsing whitespace/line breaks.
 */
export function appendTaskToMarkdown(
    body: string,
    rawText: string,
): string | null {
    const clean = normalizeQuickTodoText(rawText);
    if (!clean) return null;
    const line = `- [ ] ${clean}`;
    if (body.length === 0) return line;
    return body.endsWith("\n") ? `${body}${line}` : `${body}\n${line}`;
}

export interface OptimisticQuickTodoEntry {
    id: string;
    noteId: string;
    text: string;
    baseVersion: number;
    baseBody: string;
    status: "pending" | "settled";
    savedDocument?: DocumentDto;
}

export interface OptimisticQuickTodoOverlay {
    notes: readonly HomeNoteItem[];
    pendingCountsByNoteId: Map<string, number>;
}

/**
 * Overlays in-flight and recently-settled quick todos onto the server `notes`
 * list so a newly added task renders immediately on Enter and stays seamless
 * until parent `notes` catches up via SSE or refresh.
 */
export function applyOptimisticQuickTodos(
    notes: readonly HomeNoteItem[],
    entries: readonly OptimisticQuickTodoEntry[],
): OptimisticQuickTodoOverlay {
    const pendingCountsByNoteId = new Map<string, number>();
    if (entries.length === 0) {
        return { notes, pendingCountsByNoteId };
    }

    const byNote = new Map<string, OptimisticQuickTodoEntry[]>();
    for (const entry of entries) {
        const list = byNote.get(entry.noteId);
        if (list) list.push(entry);
        else byNote.set(entry.noteId, [entry]);
    }

    const overlaid = notes.map((note) => {
        const noteEntries = byNote.get(note.id);
        if (!noteEntries || noteEntries.length === 0) return note;

        let base: HomeNoteItem = note;
        for (const entry of noteEntries) {
            if (
                entry.status === "settled" &&
                entry.savedDocument &&
                entry.savedDocument.version > base.version
            ) {
                base = {
                    ...note,
                    ...entry.savedDocument,
                    homeSortOrder: note.homeSortOrder,
                };
            }
        }

        const settledWithoutDoc: OptimisticQuickTodoEntry[] = [];
        const pending: OptimisticQuickTodoEntry[] = [];
        for (const entry of noteEntries) {
            if (entry.status === "pending") {
                pending.push(entry);
            } else if (
                !entry.savedDocument &&
                base.version === entry.baseVersion &&
                base.body === entry.baseBody
            ) {
                settledWithoutDoc.push(entry);
            }
        }

        let body = base.body;
        for (const entry of settledWithoutDoc) {
            const next = appendTaskToMarkdown(body, entry.text);
            if (next !== null) body = next;
        }
        let pendingAppended = 0;
        for (const entry of pending) {
            const next = appendTaskToMarkdown(body, entry.text);
            if (next !== null) {
                body = next;
                pendingAppended++;
            }
        }

        if (pendingAppended > 0) {
            pendingCountsByNoteId.set(note.id, pendingAppended);
        }

        return body === base.body ? base : { ...base, body };
    });

    return { notes: overlaid, pendingCountsByNoteId };
}

/** Drops settled optimistic entries once the parent `notes` prop has caught up. */
export function pruneReconciledQuickTodos(
    notes: readonly HomeNoteItem[],
    entries: readonly OptimisticQuickTodoEntry[],
): OptimisticQuickTodoEntry[] {
    if (entries.length === 0) return [];
    const noteById = new Map(notes.map((note) => [note.id, note]));
    let changed = false;
    const next = entries.filter((entry) => {
        if (entry.status === "pending") return true;
        const serverNote = noteById.get(entry.noteId);
        if (!serverNote) {
            changed = true;
            return false;
        }
        if (entry.savedDocument) {
            if (serverNote.version >= entry.savedDocument.version) {
                changed = true;
                return false;
            }
            return true;
        }
        if (
            serverNote.version > entry.baseVersion ||
            serverNote.body !== entry.baseBody
        ) {
            changed = true;
            return false;
        }
        return true;
    });
    return changed ? next : (entries as OptimisticQuickTodoEntry[]);
}
