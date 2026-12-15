import { assertEquals } from "@std/assert";
import type { DocumentDto } from "@shared/documents.ts";
import type { ExtendedWebApp } from "../features/app-library/library-types.ts";
import type { HomeNoteItem } from "../features/home-layouts/home-notes.ts";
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
} from "./useUndoQueue.ts";

const sampleApp: ExtendedWebApp = {
    id: "app-1",
    name: "Docs",
    url: "https://docs.example.com",
    openMode: "global",
    groupId: null,
    isHomeFixed: true,
    sortOrder: 0,
};

const sampleDoc: DocumentDto = {
    id: "doc-1",
    title: "Daily Note",
    displayTitle: "Daily Note",
    snippet: "hello",
    body: "hello",
    notebookId: null,
    isHomeFixed: true,
    isFavorite: false,
    homeSortOrder: 0,
    version: 1,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
};

const samplePaper: HomeNoteItem = sampleDoc;

Deno.test("useUndoQueue: creates, pauses, resumes, and expires records accurately", () => {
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

Deno.test("useUndoQueue: restore lifecycle preserves restoring lock and retries failed items", () => {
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

Deno.test("useUndoQueue: trash eviction and capture pin patching stay domain-scoped", () => {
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
