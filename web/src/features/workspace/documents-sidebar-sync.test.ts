import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { makeDocumentDto, withFakeTimers } from "../../testing/helpers.ts";
import { DocumentSelfEchoRegistry } from "../documents/document-self-echo.ts";
import type { NodePage } from "./notes-tree-model.ts";
import {
    EXTERNAL_SSE_DEBOUNCE_MS,
    patchDocumentInList,
    patchDocumentInPages,
    SidebarSseCoalescer,
} from "./documents-sidebar-sync.ts";

test("SidebarSseCoalescer: ignores self-echoes and debounces external updates by 500ms", async () => {
    await withFakeTimers(async (time) => {
        const selfEcho = new DocumentSelfEchoRegistry();
        selfEcho.record("u1", "doc-1", 3);

        const flushes: string[][] = [];
        const coalescer = new SidebarSseCoalescer({
            userId: "u1",
            selfEcho,
            onFlush: (ids) => flushes.push(ids),
        });

        // Self-echo is filtered out immediately.
        assertEquals(
            coalescer.handleEvent({
                documentId: "doc-1",
                version: 3,
                updatedAt: 100,
            }),
            false,
        );
        await time.tick(EXTERNAL_SSE_DEBOUNCE_MS + 100);
        assertEquals(flushes, []);

        // External updates coalesce and deduplicate into a single 500ms flush.
        assertEquals(
            coalescer.handleEvent({
                documentId: "doc-1",
                version: 4,
                updatedAt: 200,
            }),
            true,
        );
        await time.tick(300);
        assertEquals(flushes, []);

        assertEquals(
            coalescer.handleEvent({
                documentId: "doc-2",
                version: 1,
                updatedAt: 210,
            }),
            true,
        );
        assertEquals(
            coalescer.handleEvent({
                documentId: "doc-1",
                version: 5,
                updatedAt: 220,
            }),
            true,
        );
        await time.tick(499);
        assertEquals(flushes, []);

        await time.tick(1);
        assertEquals(flushes, [["doc-1", "doc-2"]]);

        // SSE arriving before PATCH resolves & records self-echo is suppressed at flush time.
        assertEquals(
            coalescer.handleEvent({
                documentId: "doc-race",
                version: 7,
                updatedAt: 300,
            }),
            true,
        );
        await time.tick(100);
        selfEcho.record("u1", "doc-race", 7);
        await time.tick(EXTERNAL_SSE_DEBOUNCE_MS);
        assertEquals(flushes, [["doc-1", "doc-2"]]);

        // A newer external version after a recorded self-echo still flushes.
        assertEquals(
            coalescer.handleEvent({
                documentId: "doc-race-2",
                version: 2,
                updatedAt: 400,
            }),
            true,
        );
        selfEcho.record("u1", "doc-race-2", 2);
        assertEquals(
            coalescer.handleEvent({
                documentId: "doc-race-2",
                version: 3,
                updatedAt: 410,
            }),
            true,
        );
        await time.tick(EXTERNAL_SSE_DEBOUNCE_MS);
        assertEquals(flushes, [["doc-1", "doc-2"], ["doc-race-2"]]);

        coalescer.dispose();
    });
});

test("patchDocumentInPages and patchDocumentInList update rows in place and detect notebook moves", () => {
    const initial = makeDocumentDto({
        id: "doc-1",
        title: "Old",
        displayTitle: "Old",
        snippet: "old snippet",
        notebookId: "nb-1",
        notebookName: "Folder 1",
        openTaskCount: 1,
        totalTaskCount: 2,
        updatedAt: 100,
    });
    const pages = new Map<string, NodePage>([
        ["nb:nb-1", {
            items: [initial],
            nextCursor: null,
            status: "loaded",
            error: null,
            loadingMore: false,
            loadMoreError: null,
        }],
    ]);

    // No-op when fields are identical.
    const unchanged = patchDocumentInPages(pages, initial);
    assertEquals(unchanged.changed, false);
    assertEquals(unchanged.openTaskDelta, 0);
    assertEquals(unchanged.movedFromNotebookId, undefined);

    // Same notebook update patches row in place and reports task delta.
    const updated = makeDocumentDto({
        ...initial,
        title: "New",
        displayTitle: "New",
        snippet: "new snippet",
        notebookName: undefined,
        openTaskCount: 3,
        totalTaskCount: 4,
        updatedAt: 200,
    });
    const patched = patchDocumentInPages(pages, updated);
    assertEquals(patched.changed, true);
    assertEquals(patched.openTaskDelta, 2);
    assertEquals(patched.movedFromNotebookId, undefined);
    const patchedItem = patched.pages.get("nb:nb-1")!.items[0];
    assertEquals(patchedItem.displayTitle, "New");
    assertEquals(patchedItem.notebookName, "Folder 1");

    const listPatched = patchDocumentInList([initial], updated);
    assertEquals(listPatched.changed, true);
    assertEquals(listPatched.items[0].displayTitle, "New");

    // Notebook move is surfaced without mutating the old page silently.
    const moved = makeDocumentDto({ ...updated, notebookId: "nb-2" });
    const moveResult = patchDocumentInPages(pages, moved);
    assertEquals(moveResult.changed, false);
    assertEquals(moveResult.movedFromNotebookId, "nb-1");
});
