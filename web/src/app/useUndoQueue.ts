import type { DocumentDto } from "@shared/documents.ts";
import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useRef,
    useState,
} from "react";
import type { ExtendedWebApp } from "../features/app-library/library-types.ts";
import type { HomeNoteItem } from "../features/home-layouts/home-notes.ts";
import { useCommittedRef } from "../lib/use-committed-ref.ts";
import type { UndoSubject } from "./undo-feedback.ts";

export type UndoRecordBase = {
    id: string;
    userId: string;
    expiresAt: number | null;
    remainingMs: number;
    isRestoring: boolean;
    error?: string;
};

export type AppUndoRecord = UndoRecordBase & {
    kind: "app";
    item: ExtendedWebApp;
};

export type HomeNoteUndoRecord = UndoRecordBase & {
    kind: "paper";
    item: HomeNoteItem;
};

/** A quick capture (Shift+Enter): undo trashes the new note; it can be pinned to home. */
export type CaptureUndoRecord = UndoRecordBase & {
    kind: "capture";
    item: DocumentDto;
    pinned: boolean;
    isPinning: boolean;
};

export type UndoRecord = AppUndoRecord | HomeNoteUndoRecord | CaptureUndoRecord;

export type UndoPayload =
    | { kind: "app"; item: ExtendedWebApp }
    | { kind: "paper"; item: HomeNoteItem }
    | { kind: "capture"; item: DocumentDto; pinned: false; isPinning: false };

export const UNDO_DURATION_MS = 10_000;

export function undoRecordName(record: UndoRecord): string {
    return record.kind === "app" ? record.item.name : record.item.displayTitle;
}

export function undoRecordSubject(record: UndoRecord): UndoSubject {
    return {
        kind: record.kind,
        name: undoRecordName(record),
        error: record.error,
        pinned: record.kind === "capture" ? record.pinned : undefined,
    };
}

export function createUndoRecord(params: {
    id: string;
    ownerId: string;
    payload: UndoPayload;
    paused: boolean;
    now: number;
    durationMs?: number;
}): UndoRecord {
    const durationMs = params.durationMs ?? UNDO_DURATION_MS;
    return {
        ...params.payload,
        id: params.id,
        userId: params.ownerId,
        expiresAt: params.paused ? null : params.now + durationMs,
        remainingMs: durationMs,
        isRestoring: false,
    };
}

const isUndoRecordBusy = (record: UndoRecord): boolean =>
    record.isRestoring || (record.kind === "capture" && record.isPinning);

export function applyUndoPauseState(
    items: readonly UndoRecord[],
    paused: boolean,
    now: number,
): UndoRecord[] {
    return items.map((record) => {
        if (isUndoRecordBusy(record)) return record;
        return paused
            ? {
                ...record,
                remainingMs: record.expiresAt === null
                    ? record.remainingMs
                    : Math.max(0, record.expiresAt - now),
                expiresAt: null,
            }
            : {
                ...record,
                expiresAt: now + record.remainingMs,
            };
    });
}

export function expireUndoRecord(
    items: readonly UndoRecord[],
    recordId: string,
    now: number,
): UndoRecord[] {
    return items.filter((item) =>
        item.id !== recordId || isUndoRecordBusy(item) ||
        item.expiresAt === null || item.expiresAt > now
    );
}

export function filterUndoByTrashItem(
    items: readonly UndoRecord[],
    domain: "webapps" | "documents",
    itemId: string,
): UndoRecord[] {
    return items.filter((record) => {
        const sameDomain = domain === "webapps"
            ? record.kind === "app"
            : record.kind !== "app";
        return !sameDomain || record.item.id !== itemId;
    });
}

export function markUndoRecordsRestoring(
    items: readonly UndoRecord[],
    selectedIds: ReadonlySet<string>,
): UndoRecord[] {
    return items.map((record) =>
        selectedIds.has(record.id)
            ? { ...record, isRestoring: true, expiresAt: null }
            : record
    );
}

export function settleUndoRestoreRecords(
    items: readonly UndoRecord[],
    selectedIds: ReadonlySet<string>,
    failures: ReadonlyMap<string, string>,
    paused: boolean,
    now: number,
    durationMs = UNDO_DURATION_MS,
): UndoRecord[] {
    return items.flatMap((record) => {
        if (!selectedIds.has(record.id)) return [record];
        const failure = failures.get(record.id);
        if (failure === undefined) return [];
        return [{
            ...record,
            isRestoring: false,
            error: failure,
            remainingMs: durationMs,
            expiresAt: paused ? null : now + durationMs,
        }];
    });
}

export function patchCaptureUndoRecord(
    items: readonly UndoRecord[],
    recordId: string,
    change: Partial<CaptureUndoRecord>,
): UndoRecord[] {
    return items.map((item) =>
        item.id === recordId && item.kind === "capture"
            ? { ...item, ...change }
            : item
    );
}

export interface UndoRestoreResult {
    restoredApps: ExtendedWebApp[];
    restoredNotes: HomeNoteItem[];
    trashedCaptureIds: Set<string>;
    hasDocChange: boolean;
}

export interface UndoRestoreHandlers {
    restoreApp: (item: ExtendedWebApp) => Promise<ExtendedWebApp>;
    restoreNote: (item: HomeNoteItem) => Promise<HomeNoteItem | null>;
    trashCapture: (item: DocumentDto) => Promise<void>;
    formatError: (cause: unknown) => string;
    onSettled: (ownerId: string, result: UndoRestoreResult) => void;
}

export interface UndoPinHandlers {
    pin: (
        item: DocumentDto,
    ) => Promise<{ pinned: DocumentDto; paper: HomeNoteItem | null }>;
    onPinned: (ownerId: string, paper: HomeNoteItem | null) => void;
    onError: (ownerId: string, cause: unknown) => void;
}

export function useUndoQueue(options: {
    userId: string | null;
    overlayActive: boolean;
    durationMs?: number;
}) {
    const { userId, overlayActive, durationMs = UNDO_DURATION_MS } = options;
    const [undoQueue, setUndoQueue] = useState<UndoRecord[]>([]);
    const [undoPaused, setUndoPaused] = useState(overlayActive);

    const mountedRef = useRef(true);
    useLayoutEffect(() => {
        mountedRef.current = true;
        return () => {
            mountedRef.current = false;
        };
    }, []);
    const userIdRef = useRef<string | null>(userId);
    const ownerEpochRef = useRef(0);
    const isOwnerActive = useCallback(
        (ownerId: string, ownerEpoch: number) =>
            mountedRef.current && userIdRef.current === ownerId &&
            ownerEpochRef.current === ownerEpoch,
        [],
    );

    const undoQueueRef = useCommittedRef(undoQueue);
    const undoPausedRef = useRef(overlayActive);
    const undoInteractionPausedRef = useRef(false);
    const undoOverlayPausedRef = useRef(overlayActive);
    const restoringUndoIdsRef = useRef<Set<string>>(new Set());
    const pinningUndoIdsRef = useRef<Set<string>>(new Set());
    const undoIdRef = useRef(0);

    const updateUndoPauseState = useCallback(() => {
        const paused = undoInteractionPausedRef.current ||
            undoOverlayPausedRef.current;
        if (undoPausedRef.current === paused) return;
        undoPausedRef.current = paused;
        setUndoPaused(paused);
        const now = Date.now();
        setUndoQueue((items) => applyUndoPauseState(items, paused, now));
    }, []);

    const pauseUndoQueue = useCallback((paused: boolean) => {
        undoInteractionPausedRef.current = paused;
        updateUndoPauseState();
    }, [updateUndoPauseState]);

    useLayoutEffect(() => {
        undoOverlayPausedRef.current = overlayActive;
        if (userIdRef.current !== userId) {
            userIdRef.current = userId;
            ownerEpochRef.current += 1;
            undoInteractionPausedRef.current = false;
            restoringUndoIdsRef.current.clear();
            pinningUndoIdsRef.current.clear();
            setUndoQueue([]);
        }
        updateUndoPauseState();
    }, [userId, overlayActive, updateUndoPauseState]);

    useEffect(() => {
        if (undoPaused) return;
        const timers: ReturnType<typeof globalThis.setTimeout>[] = [];
        const now = Date.now();
        const ownerEpoch = ownerEpochRef.current;
        for (const record of undoQueue) {
            if (isUndoRecordBusy(record) || record.expiresAt === null) continue;
            timers.push(globalThis.setTimeout(() => {
                if (!isOwnerActive(record.userId, ownerEpoch)) return;
                const expiredAt = Date.now();
                setUndoQueue((items) =>
                    expireUndoRecord(items, record.id, expiredAt)
                );
            }, Math.max(0, record.expiresAt - now)));
        }
        return () => {
            timers.forEach(globalThis.clearTimeout);
        };
    }, [undoPaused, undoQueue, isOwnerActive]);

    useEffect(() => {
        if (undoQueue.length === 0 && undoInteractionPausedRef.current) {
            undoInteractionPausedRef.current = false;
            updateUndoPauseState();
        }
    }, [undoQueue.length, updateUndoPauseState]);

    const enqueueUndo = useCallback(
        (ownerId: string, payload: UndoPayload) => {
            if (!mountedRef.current || userIdRef.current !== ownerId) return;
            if (undoQueueRef.current.length === 0) {
                undoInteractionPausedRef.current = false;
                const nextPaused = undoOverlayPausedRef.current;
                if (undoPausedRef.current !== nextPaused) {
                    undoPausedRef.current = nextPaused;
                    setUndoPaused(nextPaused);
                }
            }
            const record = createUndoRecord({
                id: `${ownerId}:${++undoIdRef.current}`,
                ownerId,
                payload,
                paused: undoPausedRef.current,
                now: Date.now(),
                durationMs,
            });
            setUndoQueue((items) => [...items, record]);
        },
        [durationMs, undoQueueRef],
    );

    const removeByTrashItem = useCallback(
        (domain: "webapps" | "documents", itemId: string) => {
            setUndoQueue((records) =>
                filterUndoByTrashItem(records, domain, itemId)
            );
        },
        [],
    );

    const restoreUndoItems = useCallback(
        async (ids: string[], handlers: UndoRestoreHandlers) => {
            const ownerId = userIdRef.current;
            const ownerEpoch = ownerEpochRef.current;
            if (!ownerId || !mountedRef.current) return;
            const requestedIds = new Set(ids);
            const selected = undoQueueRef.current.filter((record) =>
                requestedIds.has(record.id) && record.userId === ownerId &&
                !isUndoRecordBusy(record) &&
                !restoringUndoIdsRef.current.has(record.id) &&
                !pinningUndoIdsRef.current.has(record.id)
            );
            if (selected.length === 0) return;

            const selectedIds = new Set(selected.map((record) => record.id));
            for (const record of selected) {
                restoringUndoIdsRef.current.add(record.id);
            }
            setUndoQueue((records) =>
                markUndoRecordsRestoring(records, selectedIds)
            );

            try {
                const restoredApps: ExtendedWebApp[] = [];
                const restoredNotes: HomeNoteItem[] = [];
                const failures = new Map<string, string>();
                const trashedCaptureIds = new Set<string>();
                let hasDocChange = false;
                await Promise.all(
                    selected.map(async (record) => {
                        try {
                            if (record.kind === "app") {
                                restoredApps.push(
                                    await handlers.restoreApp(record.item),
                                );
                            } else if (record.kind === "capture") {
                                await handlers.trashCapture(record.item);
                                trashedCaptureIds.add(record.item.id);
                                hasDocChange = true;
                            } else {
                                const restored = await handlers.restoreNote(
                                    record.item,
                                );
                                if (restored) restoredNotes.push(restored);
                                hasDocChange = true;
                            }
                        } catch (cause) {
                            failures.set(
                                record.id,
                                handlers.formatError(cause),
                            );
                        }
                    }),
                );
                if (!isOwnerActive(ownerId, ownerEpoch)) return;
                handlers.onSettled(ownerId, {
                    restoredApps,
                    restoredNotes,
                    trashedCaptureIds,
                    hasDocChange,
                });
                const paused = undoPausedRef.current;
                const settledAt = Date.now();
                setUndoQueue((records) =>
                    settleUndoRestoreRecords(
                        records,
                        selectedIds,
                        failures,
                        paused,
                        settledAt,
                        durationMs,
                    )
                );
            } finally {
                if (ownerEpochRef.current === ownerEpoch) {
                    for (const record of selected) {
                        restoringUndoIdsRef.current.delete(record.id);
                    }
                }
            }
        },
        [durationMs, isOwnerActive, undoQueueRef],
    );

    const pinCapture = useCallback(
        async (recordId: string, handlers: UndoPinHandlers) => {
            const ownerId = userIdRef.current;
            const ownerEpoch = ownerEpochRef.current;
            const record = undoQueueRef.current.find((item) =>
                item.id === recordId
            );
            if (
                !ownerId || !mountedRef.current || record?.kind !== "capture" ||
                record.userId !== ownerId || record.pinned ||
                record.isPinning || record.isRestoring ||
                pinningUndoIdsRef.current.has(recordId) ||
                restoringUndoIdsRef.current.has(recordId)
            ) return;
            pinningUndoIdsRef.current.add(recordId);
            const update = (change: Partial<CaptureUndoRecord>) =>
                setUndoQueue((items) =>
                    patchCaptureUndoRecord(items, recordId, change)
                );
            update({ isPinning: true, expiresAt: null });
            try {
                const { pinned, paper } = await handlers.pin(record.item);
                if (!isOwnerActive(ownerId, ownerEpoch)) return;
                if (
                    !undoQueueRef.current.some((item) => item.id === recordId)
                ) {
                    return;
                }
                handlers.onPinned(ownerId, paper);
                update({
                    item: pinned,
                    pinned: true,
                    isPinning: false,
                    remainingMs: durationMs,
                    expiresAt: undoPausedRef.current
                        ? null
                        : Date.now() + durationMs,
                });
            } catch (cause) {
                if (isOwnerActive(ownerId, ownerEpoch)) {
                    update({
                        isPinning: false,
                        remainingMs: durationMs,
                        expiresAt: undoPausedRef.current
                            ? null
                            : Date.now() + durationMs,
                    });
                    handlers.onError(ownerId, cause);
                }
            } finally {
                if (ownerEpochRef.current === ownerEpoch) {
                    pinningUndoIdsRef.current.delete(recordId);
                }
            }
        },
        [durationMs, isOwnerActive, undoQueueRef],
    );

    const currentUndoQueue = undoQueue.filter((record) =>
        record.userId === userId
    );

    return {
        currentUndoQueue,
        enqueueUndo,
        pauseUndoQueue,
        removeByTrashItem,
        restoreUndoItems,
        pinCapture,
    };
}
