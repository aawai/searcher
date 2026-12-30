import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { createElement, startTransition } from "react";
import type { DocumentDto } from "@shared/documents.ts";
import type { ExtendedWebApp } from "../features/app-library/library-types.ts";
import type { HomeNoteItem } from "../features/home-layouts/home-notes.ts";
import { withMounted } from "../testing/react.ts";
import {
    applyUndoPauseState,
    createUndoRecord,
    expireUndoRecord,
    filterUndoByTrashItem,
    markUndoRecordsRestoring,
    patchCaptureUndoRecord,
    settleUndoRestoreRecords,
    UNDO_DURATION_MS,
    undoRecordName,
    undoRecordSubject,
    useUndoQueue,
} from "./useUndoQueue.ts";

const sampleApp: ExtendedWebApp = {
    id: "app-1",
    name: "Docs",
    url: "https://docs.example.com",
    openMode: "global",
    groupId: null,
    sortOrder: 0,
};

const sampleDoc: DocumentDto = {
    id: "doc-1",
    title: "Daily Note",
    displayTitle: "Daily Note",
    snippet: "hello",
    body: "hello",
    kind: "doc",
    openTaskCount: 0,
    totalTaskCount: 0,
    primaryCommand: null,
    primaryCommandLang: null,
    notebookId: null,
    isHomeFixed: true,
    isFavorite: false,
    positionRevision: 1,
    homeSortOrder: 0,
    version: 1,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
};

const samplePaper: HomeNoteItem = sampleDoc;

test("useUndoQueue: creates, pauses, resumes, and expires records accurately", () => {
    const t0 = 1_000;
    const appRec = createUndoRecord({
        id: "u1:1",
        ownerId: "u1",
        payload: { kind: "app", item: sampleApp },
        paused: false,
        now: t0,
    });
    assertEquals(appRec.expiresAt, t0 + UNDO_DURATION_MS);
    assertEquals(appRec.remainingMs, UNDO_DURATION_MS);
    assertEquals(undoRecordName(appRec), "Docs");
    assertEquals(undoRecordSubject(appRec), {
        kind: "app",
        name: "Docs",
        error: undefined,
        pinned: undefined,
    });

    // Pause after 4s -> 6s remaining, expiresAt cleared.
    const paused = applyUndoPauseState([appRec], true, t0 + 4_000);
    assertEquals(paused[0].expiresAt, null);
    assertEquals(paused[0].remainingMs, 6_000);

    // Paused records do not expire even if timer fires late.
    assertEquals(expireUndoRecord(paused, "u1:1", t0 + 99_000).length, 1);

    // Resume at t0 + 20s -> new deadline is t0 + 26s.
    const resumed = applyUndoPauseState(paused, false, t0 + 20_000);
    assertEquals(resumed[0].expiresAt, t0 + 26_000);
    assertEquals(expireUndoRecord(resumed, "u1:1", t0 + 25_999).length, 1);
    assertEquals(expireUndoRecord(resumed, "u1:1", t0 + 26_000).length, 0);
});

test("useUndoQueue: restore lifecycle preserves restoring lock and retries failed items", () => {
    const t0 = 5_000;
    const r1 = createUndoRecord({
        id: "u1:1",
        ownerId: "u1",
        payload: { kind: "app", item: sampleApp },
        paused: false,
        now: t0,
    });
    const r2 = createUndoRecord({
        id: "u1:2",
        ownerId: "u1",
        payload: { kind: "paper", item: samplePaper },
        paused: false,
        now: t0,
    });

    const selectedIds = new Set(["u1:1", "u1:2"]);
    const restoring = markUndoRecordsRestoring([r1, r2], selectedIds);
    assertEquals(restoring.map((r) => [r.isRestoring, r.expiresAt]), [
        [true, null],
        [true, null],
    ]);
    // Restoring records are untouched by pause transitions and expiry checks.
    assertEquals(applyUndoPauseState(restoring, true, t0 + 100), restoring);
    assertEquals(expireUndoRecord(restoring, "u1:1", t0 + 99_000).length, 2);

    // r1 succeeds, r2 fails -> r1 is removed, r2 returns with error and fresh deadline.
    const settled = settleUndoRestoreRecords(
        restoring,
        selectedIds,
        new Map([["u1:2", "恢复失败"]]),
        false,
        t0 + 2_000,
    );
    assertEquals(settled.length, 1);
    assertEquals(settled[0].id, "u1:2");
    assertEquals(settled[0].isRestoring, false);
    assertEquals(settled[0].error, "恢复失败");
    assertEquals(settled[0].expiresAt, t0 + 2_000 + UNDO_DURATION_MS);
});

test("useUndoQueue: trash eviction and capture pin patching stay domain-scoped", () => {
    const appRec = createUndoRecord({
        id: "u1:1",
        ownerId: "u1",
        payload: { kind: "app", item: sampleApp },
        paused: false,
        now: 100,
    });
    const captureRec = createUndoRecord({
        id: "u1:2",
        ownerId: "u1",
        payload: {
            kind: "capture",
            item: sampleDoc,
            pinned: false,
            isPinning: false,
        },
        paused: true,
        now: 100,
    });

    assertEquals(
        filterUndoByTrashItem([appRec, captureRec], "webapps", "app-1").map(
            (r) => r.id,
        ),
        ["u1:2"],
    );
    assertEquals(
        filterUndoByTrashItem([appRec, captureRec], "documents", "doc-1").map(
            (r) => r.id,
        ),
        ["u1:1"],
    );
    // Cross-domain ID match does not evict the other domain.
    assertEquals(
        filterUndoByTrashItem([appRec, captureRec], "webapps", "doc-1").length,
        2,
    );

    const pinned = patchCaptureUndoRecord([appRec, captureRec], "u1:2", {
        pinned: true,
        isPinning: false,
    });
    assertEquals(pinned[0], appRec);
    assertEquals(undoRecordSubject(pinned[1]), {
        kind: "capture",
        name: "Daily Note",
        error: undefined,
        pinned: true,
    });
});

test("useUndoQueue helpers protect isPinning records and preserve remainingMs when already paused", () => {
    const t0 = 2_000;
    const pinningCapture = patchCaptureUndoRecord(
        [
            createUndoRecord({
                id: "u1:pin",
                ownerId: "u1",
                payload: {
                    kind: "capture",
                    item: sampleDoc,
                    pinned: false,
                    isPinning: false,
                },
                paused: true,
                now: t0,
            }),
        ],
        "u1:pin",
        { isPinning: true },
    )[0];
    assertEquals(applyUndoPauseState([pinningCapture], false, t0 + 100), [
        pinningCapture,
    ]);
    assertEquals(applyUndoPauseState([pinningCapture], true, t0 + 100), [
        pinningCapture,
    ]);
    assertEquals(
        expireUndoRecord([pinningCapture], "u1:pin", t0 + 99_000).length,
        1,
    );

    // Double pause with expiresAt === null keeps remainingMs intact (does not zero to 0).
    const alreadyPaused = createUndoRecord({
        id: "u1:paused",
        ownerId: "u1",
        payload: { kind: "app", item: sampleApp },
        paused: true,
        now: t0,
        durationMs: 4_000,
    });
    const repaused = applyUndoPauseState([alreadyPaused], true, t0 + 1_000);
    assertEquals(repaused[0].remainingMs, 4_000);
    assertEquals(repaused[0].expiresAt, null);
});

test("a suspended account switch leaves the visible owner's undo countdown active", async () => {
    await withMounted(async (ctx) => {
        const pending = Promise.withResolvers<void>();
        let attemptedSwitch = false;
        function Harness({ userId }: { userId: string }) {
            const { enqueueUndo, currentUndoQueue } = useUndoQueue({
                userId,
                overlayActive: userId === "u2",
            });
            if (userId === "u2") {
                attemptedSwitch = true;
                throw pending.promise;
            }
            return createElement("button", {
                onClick: () => enqueueUndo(userId, { kind: "app", item: sampleApp }),
            }, currentUndoQueue[0]?.expiresAt != null ? "running" : "idle");
        }
        await ctx.render(createElement(Harness, { userId: "u1" }));
        await ctx.actFlush(() => {
            startTransition(() => ctx.root.render(createElement(Harness, { userId: "u2" })));
        });
        assertEquals(attemptedSwitch, true);
        await ctx.actFlush(() => ctx.mustQuery("button").click());
        assertEquals(ctx.mustQuery("button").textContent, "running");
    });
});

test("useUndoQueue hook: overlay keeps empty-queue enqueue paused, owner guard, pin/restore mutual exclusion, eviction guard, and A->B->A epoch", async () => {
    await withMounted(async (ctx) => {
        let api!: ReturnType<typeof useUndoQueue>;
        function Harness(
            { userId, overlayActive }: {
                userId: string | null;
                overlayActive: boolean;
            },
        ) {
            api = useUndoQueue({ userId, overlayActive, durationMs: 5_000 });
            return null;
        }

        // 1. Overlay active when queue is empty: newly enqueued record must stay paused.
        await ctx.render(
            createElement(Harness, { userId: "u1", overlayActive: true }),
        );
        await ctx.actFlush(() => {
            api.enqueueUndo("u2", { kind: "app", item: sampleApp }); // wrong owner ignored
            api.enqueueUndo("u1", {
                kind: "capture",
                item: sampleDoc,
                pinned: false,
                isPinning: false,
            });
        });
        assertEquals(api.currentUndoQueue.length, 1);
        assertEquals(api.currentUndoQueue[0].expiresAt, null);

        // 2. Same-tick pinCapture + restoreUndoItems are mutually exclusive.
        await ctx.render(
            createElement(Harness, { userId: "u1", overlayActive: false }),
        );
        const recId = api.currentUndoQueue[0].id;
        const pinGate = Promise.withResolvers<{
            pinned: DocumentDto;
            paper: HomeNoteItem | null;
        }>();
        let trashedCount = 0;
        let onPinnedCalls = 0;
        let pinPromise!: Promise<void>;
        let restorePromise!: Promise<void>;
        await ctx.actFlush(() => {
            pinPromise = api.pinCapture(recId, {
                pin: () => pinGate.promise,
                onPinned: () => {
                    onPinnedCalls += 1;
                },
                onError: () => {},
            });
            restorePromise = api.restoreUndoItems([recId], {
                restoreApp: (item) => Promise.resolve(item),
                restoreNote: () => Promise.resolve(null),
                trashCapture: () => {
                    trashedCount += 1;
                    return Promise.resolve();
                },
                formatError: String,
                onSettled: () => {},
            });
        });
        assertEquals(trashedCount, 0);
        await restorePromise;

        // If record is evicted while pinCapture is in flight, onPinned must not fire.
        await ctx.actFlush(() => {
            api.removeByTrashItem("documents", sampleDoc.id);
        });
        await ctx.actFlush(async () => {
            pinGate.resolve({ pinned: sampleDoc, paper: samplePaper });
            await pinPromise;
        });
        assertEquals(onPinnedCalls, 0);

        // 3. A -> B -> A user switch invalidates an in-flight restoreUndoItems from the first u1 session.
        await ctx.actFlush(() => {
            api.enqueueUndo("u1", { kind: "app", item: sampleApp });
        });
        const oldRecId = api.currentUndoQueue[0].id;
        const restoreGate = Promise.withResolvers<ExtendedWebApp>();
        let settledCalls = 0;
        let staleRestore!: Promise<void>;
        await ctx.actFlush(() => {
            staleRestore = api.restoreUndoItems([oldRecId], {
                restoreApp: () => restoreGate.promise,
                restoreNote: () => Promise.resolve(null),
                trashCapture: () => Promise.resolve(),
                formatError: String,
                onSettled: () => {
                    settledCalls += 1;
                },
            });
        });
        await ctx.render(
            createElement(Harness, { userId: "u2", overlayActive: false }),
        );
        await ctx.render(
            createElement(Harness, { userId: "u1", overlayActive: false }),
        );
        await ctx.actFlush(async () => {
            restoreGate.resolve(sampleApp);
            await staleRestore;
        });
        assertEquals(settledCalls, 0);
    });
});
