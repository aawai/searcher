import type { DocumentDto } from "@shared/documents.ts";
import { ApiError } from "../../lib/api.ts";
import {
    captureDocumentWrite,
    onDocumentReadOnly,
    runDocumentWrite,
} from "../documents/document-readonly.ts";
import {
    replayTaskToggles,
    taskRowText,
    type TaskToggle,
} from "./note-tasks.ts";

/** Checkbox changes on one note inside this window are saved as one PATCH. */
export const TASK_SAVE_DEBOUNCE_MS = 1500;

export interface HomeNoteTaskSaverDeps {
    currentUserId(): string | null;
    /** A rendered card can contain an editor draft or cached optimistic edits. */
    readBase(card: DocumentDto, owner: string): Promise<DocumentDto>;
    /** Rejects with ApiError; a 409 carries the latest DocumentDto in `data`. */
    save(paper: DocumentDto, body: string): Promise<DocumentDto>;
    /** Replaces the card with a server state: success, conflict or rollback. */
    render(paper: DocumentDto): void;
    /** Shows an optimistic body that the server has not acknowledged yet. */
    show(id: string, body: string): void;
    conflict(latest: DocumentDto): void;
    failed(error: unknown): void;
    schedule(run: () => void, delayMs: number): () => void;
}

export interface HomeNoteTaskSaver {
    /** Returns false when `index` is not a task of the card's current body. */
    toggle(paper: DocumentDto, index: number, checked: boolean): boolean;
    /**
     * Hands unacknowledged checkbox toggles for `id` over to an opening editor
     * session, cancelling any debounce timer and awaiting any in-flight PATCH
     * so the editor loads the settled version and applies remaining toggles.
     */
    takePending(id: string): Promise<TaskToggle[]>;
    /**
     * Returns handed-off toggles back to the saver if the editor failed to load
     * the document and was destroyed before adopting them.
     */
    restorePending(id: string, toggles: readonly TaskToggle[]): void;
}

interface NoteState {
    owner: string;
    canWrite: () => boolean;
    unsubscribe: () => void;
    id: string;
    /** Display-only until verified by a server read or write. */
    verified: boolean;
    base: DocumentDto;
    /** Every checkbox change not yet acknowledged, in order. */
    unacked: TaskToggle[];
    /** True while a PATCH request is actively in flight (cleared before `.finally()`). */
    sending: boolean;
    /** How many leading `unacked` toggles the in-flight PATCH carries; 0 if prepended by restorePending. */
    ackCount: number;
    /** True after one 409 retry on the current conflict cycle. */
    retried: boolean;
    cancelTimer: (() => void) | null;
    inFlight: Promise<void> | null;
    handedOff: boolean;
}

function conflictNote(error: unknown): DocumentDto | null {
    if (!(error instanceof ApiError) || error.code !== 409 || !error.data) {
        return null;
    }
    return error.data as DocumentDto;
}

/**
 * Optimistic, coalesced saver for checkbox toggles on home cards. State is held
 * per note inside the returned saver, so each home surface owns its own queue.
 */
export function createHomeNoteTaskSaver(
    deps: HomeNoteTaskSaverDeps,
): HomeNoteTaskSaver {
    const notes = new Map<string, NoteState>();
    const handedOffBases = new Map<string, NoteState>();

    function writable(note: NoteState) {
        return note.owner === deps.currentUserId() && note.canWrite();
    }

    function reject(note: NoteState, paper = note.base) {
        note.unacked = [];
        forget(note);
        if (note.owner === deps.currentUserId()) deps.render(paper);
    }

    function forget(note: NoteState) {
        note.unsubscribe();
        note.cancelTimer?.();
        note.cancelTimer = null;
        if (notes.get(note.id) === note) notes.delete(note.id);
    }

    function rollback(note: NoteState, paper: DocumentDto) {
        forget(note);
        deps.render(paper);
    }

    function flush(note: NoteState) {
        if (note.sending || note.unacked.length === 0) return;
        if (!writable(note)) return reject(note);
        if (!note.verified) {
            note.sending = true;
            const read = deps.readBase(note.base, note.owner).then(
                (latest) => {
                    note.sending = false;
                    if (!writable(note)) return reject(note);
                    if (latest.version < note.base.version) {
                        if (!note.handedOff) {
                            rollback(note, note.base);
                            deps.conflict(note.base);
                        }
                        return;
                    }
                    note.base = latest;
                    note.verified = true;
                    if (latest.isLocked || (!latest.isHomeFixed && latest.kind !== "inbox")) {
                        return reject(note);
                    }
                    if (!note.handedOff) flush(note);
                },
                (error: unknown) => failed(note, error),
            ).finally(() => {
                if (note.inFlight === read) note.inFlight = null;
            });
            note.inFlight = read;
            return;
        }
        const body = replayTaskToggles(note.base.body, note.unacked);
        if (body === null) {
            rollback(note, note.base);
            deps.conflict(note.base);
            return;
        }
        note.sending = true;
        note.ackCount = note.unacked.length;
        const request = runDocumentWrite(note.owner, note.id, () =>
            deps.save(note.base, body),
        )
            .then(
                (paper) => saved(note, paper),
                (error: unknown) => failed(note, error),
            )
            .finally(() => {
                if (note.inFlight === request) note.inFlight = null;
            });
        note.inFlight = request;
    }

    function saved(note: NoteState, paper: DocumentDto) {
        note.sending = false;
        // A card refresh may already have passed this delayed PATCH receipt.
        // Acknowledge only the sent prefix; never compare later clicks to stale text.
        const stale = paper.version < note.base.version;
        if (stale) paper = note.base;
        else note.base = paper;
        if (!writable(note)) return reject(note);
        note.unacked = note.unacked.slice(note.ackCount);
        note.ackCount = 0;
        note.retried = false;
        if (note.handedOff) {
            const body = note.unacked.length > 0
                ? replayTaskToggles(paper.body, note.unacked)
                : null;
            forget(note);
            deps.render(body !== null ? { ...paper, body } : paper);
            return;
        }
        if (note.unacked.length === 0) return rollback(note, paper);
        if (stale) return flush(note);
        const body = replayTaskToggles(paper.body, note.unacked);
        if (body === null) {
            rollback(note, paper);
            deps.conflict(paper);
            return;
        }
        if (body === paper.body) return rollback(note, paper);
        deps.render(paper);
        deps.show(note.id, body);
        flush(note);
    }

    function failed(note: NoteState, error: unknown) {
        note.sending = false;
        note.ackCount = 0;
        if (!writable(note)) {
            const latest = conflictNote(error);
            return reject(note, latest && latest.version >= note.base.version ? latest : note.base);
        }
        if (note.handedOff) {
            forget(note);
            return;
        }
        const latest = conflictNote(error);
        if (latest === null) {
            rollback(note, note.base);
            deps.failed(error);
            return;
        }
        if (latest.version < note.base.version) {
            if (note.retried) {
                rollback(note, note.base);
                deps.conflict(note.base);
                return;
            }
            note.retried = true;
            return flush(note);
        }
        if (latest.isLocked || (!latest.isHomeFixed && latest.kind !== "inbox")) {
            return reject(note, latest);
        }
        if (!note.retried) {
            const body = replayTaskToggles(latest.body, note.unacked);
            if (body !== null) {
                note.base = latest;
                note.retried = true;
                deps.show(note.id, body);
                flush(note);
                return;
            }
        }
        rollback(note, latest);
        deps.conflict(latest);
    }

    function ensureNote(
        id: string,
        base: DocumentDto,
        owner: string,
    ): NoteState {
        const existing = notes.get(id);
        if (existing) return existing;
        const created: NoteState = {
            owner,
            canWrite: captureDocumentWrite(owner, id),
            unsubscribe: onDocumentReadOnly(owner, id, () => reject(created)),
            id,
            verified: false,
            base,
            unacked: [],
            sending: false,
            ackCount: 0,
            retried: false,
            cancelTimer: null,
            inFlight: null,
            handedOff: false,
        };
        notes.set(id, created);
        return created;
    }

    function scheduleFlush(note: NoteState) {
        note.cancelTimer?.();
        note.cancelTimer = deps.schedule(() => {
            note.cancelTimer = null;
            if (notes.get(note.id) === note) flush(note);
        }, TASK_SAVE_DEBOUNCE_MS);
    }

    return {
        toggle(paper, index, checked) {
            const owner = deps.currentUserId();
            if (!owner || !captureDocumentWrite(owner, paper.id)())
                return false;
            const previous = notes.get(paper.id);
            if (previous && !writable(previous)) reject(previous);
            const existing = notes.get(paper.id);
            // A refresh may append tasks while the first checkbox is debouncing.
            // Retain the queued intents, not the older displayed body.
            const newer = existing && paper.version > existing.base.version;
            const base = existing && !newer ? existing.base : paper;
            const unacked = existing?.unacked ?? [];
            const current = replayTaskToggles(base.body, unacked);
            if (current === null) return false;
            const text = taskRowText(paper.body, index);
            if (text === null || (current !== paper.body && taskRowText(current, index) !== text)) {
                return false;
            }
            const next = [...unacked, { index, text, checked }];
            const body = replayTaskToggles(base.body, next);
            if (body === null) return false;

            const note = ensureNote(paper.id, base, owner);
            if (newer) {
                note.base = paper;
                note.verified = false;
            }
            note.unacked = next;
            deps.show(note.id, body);
            if (!note.handedOff) scheduleFlush(note);
            return true;
        },
        async takePending(id) {
            const note = notes.get(id);
            if (!note) return [];
            if (!writable(note)) {
                reject(note);
                return [];
            }
            note.cancelTimer?.();
            note.cancelTimer = null;
            if (!note.sending && !note.inFlight) {
                handedOffBases.set(id, note);
                forget(note);
                return note.unacked.splice(0);
            }
            note.handedOff = true;
            while (note.inFlight) {
                await note.inFlight;
            }
            if (!writable(note)) return [];
            handedOffBases.set(id, note);
            forget(note);
            return note.unacked.splice(0);
        },
        restorePending(id, toggles) {
            if (toggles.length === 0) return;
            const existing = notes.get(id);
            const handedOff = handedOffBases.get(id);
            handedOffBases.delete(id);
            if (!handedOff || !writable(handedOff)) return;
            const base = existing?.base ?? handedOff.base;
            const combined = [...toggles, ...(existing?.unacked ?? [])];
            const body = replayTaskToggles(base.body, combined);
            if (body === null) {
                deps.conflict(base);
                return;
            }
            const note = ensureNote(id, base, handedOff.owner);
            if (existing?.sending) {
                note.ackCount = 0;
            }
            if (!existing) {
                note.handedOff = false;
            }
            note.unacked = combined;
            deps.show(id, body);
            if (!note.handedOff && !note.sending) {
                scheduleFlush(note);
            }
        },
    };
}
