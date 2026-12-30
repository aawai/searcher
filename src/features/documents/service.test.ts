import { test } from "vitest";
import { assertEquals, assertObjectMatch, assertRejects } from "@std/assert";
import { eq, sql } from "drizzle-orm";
import {
    documentNotebooks,
    documents,
    documentVersions,
} from "../../db/schema.ts";
import {
    DOCUMENT_BODY_MAX_LENGTH,
    DOCUMENT_PAGE_MAX_LIMIT,
    DOCUMENT_SNAPSHOT_INTERVAL_MS,
    DOCUMENT_TITLE_MAX_LENGTH,
    type DocumentUpdatedEvent,
    type DocumentSummaryDto,
} from "../../shared/documents.ts";
import {
    DocumentConflictError,
    DocumentHomeOrderConflictError,
    DocumentNotFoundError,
    DocumentValidationError,
} from "./errors.ts";
import { DocumentsService } from "./service.ts";
import { type ListScope, openDocsService } from "./test-helpers.ts";

const INVALID_CURSOR_MSG = "分页参数无效，请刷新页面重试";

async function collectScopeIds(
    service: DocumentsService,
    userId: string,
    scope: ListScope,
    limit = 1,
): Promise<string[]> {
    const result: string[] = [];
    let cursor: string | undefined;
    do {
        const page = await service.list(userId, { scope, limit, cursor });
        result.push(...page.items.map((item) => item.id));
        cursor = page.nextCursor ?? undefined;
    } while (cursor);
    return result;
}

test("DocumentsService - create: version 1, initial snapshot, validation limits, and notebook ownership", async () => {
    await using ctx = await openDocsService();
    const { service } = ctx;

    const doc = await service.create("user-1", {
        title: "Initial Doc",
        body: "# Hello\n\nWorld text.",
        notebookId: "nb-u1-1",
    });
    assertObjectMatch(doc, {
        title: "Initial Doc",
        body: "# Hello\n\nWorld text.",
        version: 1,
        isFavorite: false,
        notebookId: "nb-u1-1",
        notebookName: "Work Notebook",
        snippet: "Hello World text.",
    });

    const versions = await service.versions("user-1", doc.id);
    assertEquals(versions.length, 1);
    assertEquals("body" in versions[0], false);
    assertObjectMatch(await service.versionDetail("user-1", doc.id, 1), {
        version: 1,
        reason: "snapshot",
        title: "Initial Doc",
        body: "# Hello\n\nWorld text.",
    });

    for (
        const input of [
            { title: "A".repeat(DOCUMENT_TITLE_MAX_LENGTH + 1) },
            { body: "B".repeat(DOCUMENT_BODY_MAX_LENGTH + 1) },
        ]
    ) {
        await assertRejects(
            () => service.create("user-1", input),
            DocumentValidationError,
        );
    }
    for (const notebookId of ["nb-u2-1", "non-existent"]) {
        await assertRejects(
            () => service.create("user-1", { title: "Doc", notebookId }),
            DocumentNotFoundError,
            "文件夹不存在",
        );
    }
});

test("DocumentsService - get & update: owner isolation, deleted reading, and optimistic version conflict", async () => {
    await using ctx = await openDocsService();
    const { service } = ctx;

    const doc = await service.create("user-1", {
        title: "User 1 Doc",
        body: "Secret info",
    });
    assertObjectMatch(await service.get("user-1", doc.id), {
        id: doc.id,
        body: "Secret info",
    });
    await assertRejects(
        () => service.get("user-2", doc.id),
        DocumentNotFoundError,
    );
    await assertRejects(
        () => service.get("user-1", "random-id"),
        DocumentNotFoundError,
    );

    const err = await assertRejects(
        () =>
            service.update("user-1", doc.id, { version: 99, title: "Updated" }),
        DocumentConflictError,
    );
    assertObjectMatch((err as DocumentConflictError).currentDocument, {
        version: 1,
        title: "User 1 Doc",
    });

    await service.softDelete("user-1", doc.id, doc.version);
    assertObjectMatch(await service.get("user-1", doc.id), {
        id: doc.id,
        title: "User 1 Doc",
    });
});

function positionOf(doc: DocumentSummaryDto) {
    return {
        notebookId: doc.notebookId,
        positionRevision: doc.positionRevision,
        path: doc.notebookId
            ? [{ id: doc.notebookId, hierarchyRevision: 1 }]
            : [],
    };
}

test("DocumentsService - position orders root and notebook pages without changing content metadata", async () => {
    await using ctx = await openDocsService();
    const { service, advanceTime, listIds } = ctx;
    const root = { type: "uncategorized" } as const;
    const notebook = { type: "notebook", notebookId: "nb-u1-1" } as const;
    const ids = (scope: ListScope) => collectScopeIds(service, "user-1", scope);

    const a = await service.create("user-1", { title: "a" });
    advanceTime(1);
    const b = await service.create("user-1", { title: "b" });
    advanceTime(1);
    const c = await service.create("user-1", { title: "c" });
    const n1 = await service.create("user-1", { notebookId: "nb-u1-1" });
    const n2 = await service.create("user-1", { notebookId: "nb-u1-1" });
    assertEquals(await ids(root), [c.id, b.id, a.id]);
    assertEquals(await ids(notebook), [n2.id, n1.id]);

    const recentBefore = await listIds({ type: "recent" });
    advanceTime(100);

    const move = async (
        doc: DocumentSummaryDto,
        notebookId: string | null,
        anchor: { beforeId?: string; afterId?: string },
    ) => {
        const anchorId = anchor.beforeId ?? anchor.afterId;
        const current = await service.get("user-1", doc.id);
        return service.position("user-1", doc.id, {
            source: positionOf(current),
            notebookId,
            targetPath: notebookId
                ? [{ id: notebookId, hierarchyRevision: 1 }]
                : [],
            anchorRevision: anchorId
                ? (await service.get("user-1", anchorId)).positionRevision
                : undefined,
            ...anchor,
        });
    };
    await move(a, null, {
        beforeId: b.id,
    });
    assertEquals(await ids(root), [c.id, a.id, b.id]);
    await move(c, null, { afterId: b.id });
    assertEquals(await ids(root), [a.id, b.id, c.id]);
    await move(c, null, {});
    assertEquals(await ids(root), [c.id, a.id, b.id]);
    await move(c, null, { afterId: b.id });
    assertEquals(await ids(root), [a.id, b.id, c.id]);
    await move(b, "nb-u1-1", {
        beforeId: n1.id,
    });
    assertEquals(await ids(root), [a.id, c.id]);
    assertEquals(await ids(notebook), [n2.id, b.id, n1.id]);
    await move(n1, "nb-u1-1", {
        beforeId: n2.id,
    });
    assertEquals(await ids(notebook), [n1.id, n2.id, b.id]);
    await move(n1, null, {
        afterId: c.id,
    });
    assertEquals(await ids(root), [a.id, c.id, n1.id]);
    assertEquals(await ids(notebook), [n2.id, b.id]);

    for (const original of [a, b, c, n1, n2]) {
        assertObjectMatch(await service.get("user-1", original.id), {
            version: original.version,
            updatedAt: original.updatedAt,
        });
    }
    assertEquals(await listIds({ type: "recent" }), recentBefore);

    const rootPage = await service.list("user-1", { scope: root, limit: 1 });
    await assertRejects(
        () =>
            service.list("user-1", {
                scope: notebook,
                cursor: rootPage.nextCursor!,
            }),
        DocumentValidationError,
    );
    const nbPage = await service.list("user-1", { scope: notebook, limit: 1 });
    await assertRejects(
        () =>
            service.list("user-2", {
                scope: notebook,
                cursor: nbPage.nextCursor!,
            }),
        DocumentValidationError,
    );
});

test("DocumentsService - position validates notebooks, moving to root, and rejects invalid targets", async () => {
    await using ctx = await openDocsService();
    const { service } = ctx;
    const root = await service.create("user-1", {});
    const anchor = await service.create("user-1", {});
    const notebook = await service.create("user-1", { notebookId: "nb-u1-1" });
    const foreign = await service.create("user-2", {});
    const deleted = await service.create("user-1", {});
    await service.softDelete("user-1", deleted.id, deleted.version);

    for (const id of ["missing", foreign.id, deleted.id]) {
        await assertRejects(
            () =>
                service.position("user-1", id, {
                    notebookId: null,
                    targetPath: [],
                    source: positionOf(root),
                }),
            DocumentNotFoundError,
        );
        await assertRejects(
            () =>
                service.position("user-1", root.id, {
                    notebookId: null,
                    beforeId: id,
                    anchorRevision: 1,
                    targetPath: [],
                    source: positionOf(root),
                }),
            DocumentNotFoundError,
        );
    }
    for (const notebookId of ["missing", "nb-u2-1"]) {
        await assertRejects(
            () =>
                service.position("user-1", root.id, {
                    notebookId,
                    targetPath: [],
                    source: positionOf(root),
                }),
            DocumentNotFoundError,
        );
    }
    for (
        const pos of [
            { notebookId: null, beforeId: notebook.id },
            { notebookId: null, beforeId: anchor.id, afterId: anchor.id },
        ]
    ) {
        await assertRejects(
            () =>
                service.position("user-1", root.id, {
                    ...pos,
                    source: positionOf(root),
                    targetPath: [],
                    anchorRevision: 1,
                }),
            DocumentValidationError,
        );
    }

    await service.position("user-1", notebook.id, {
        notebookId: null,
        targetPath: [],
        source: positionOf(notebook),
    });
    assertObjectMatch(await service.get("user-1", notebook.id), {
        notebookId: null,
        version: notebook.version,
    });
    assertEquals((await service.get("user-1", root.id)).notebookId, null);
});

test("DocumentsService - restore places a note at the top of its original scope", async () => {
    await using ctx = await openDocsService();
    const { service, listIds } = ctx;
    for (const notebookId of [null, "nb-u1-1"]) {
        const first = await service.create("user-1", { notebookId });
        const second = await service.create("user-1", { notebookId });
        await service.softDelete("user-1", first.id, first.version);
        const third = await service.create("user-1", { notebookId });
        await service.restore("user-1", first.id);
        const scope: ListScope = notebookId
            ? { type: "notebook", notebookId }
            : { type: "uncategorized" };
        assertEquals(await listIds(scope), [first.id, third.id, second.id]);
    }
});

test("DocumentsService - last opened is owner isolated, skips trash, and does not modify content metadata", async () => {
    await using ctx = await openDocsService();
    const { service, advanceTime, listIds } = ctx;

    assertEquals(await service.lastOpened("user-1"), null);
    const first = await service.create("user-1", {});
    advanceTime(1);
    const second = await service.create("user-1", {});
    const foreign = await service.create("user-2", {});
    const recentBefore = await listIds({ type: "recent" });

    advanceTime(1);
    await service.markOpened("user-1", first.id);
    advanceTime(1);
    await service.markOpened("user-1", second.id);
    await service.markOpened("user-2", foreign.id);
    assertEquals(await service.lastOpened("user-1"), { id: second.id });
    assertEquals(await service.lastOpened("user-2"), { id: foreign.id });

    assertObjectMatch(await service.get("user-1", first.id), {
        version: first.version,
        updatedAt: first.updatedAt,
    });
    assertEquals(await listIds({ type: "recent" }), recentBefore);

    for (const id of ["missing", foreign.id]) {
        await assertRejects(
            () => service.markOpened("user-1", id),
            DocumentNotFoundError,
        );
    }
    await service.softDelete("user-1", second.id, second.version);
    await assertRejects(
        () => service.markOpened("user-1", second.id),
        DocumentNotFoundError,
    );
    assertEquals(await service.lastOpened("user-1"), { id: first.id });
    await service.softDelete("user-1", first.id, first.version);
    assertEquals(await service.lastOpened("user-1"), null);
    assertEquals(await service.lastOpened("user-2"), { id: foreign.id });
});

test("DocumentsService - snapshot: throttling, unchanged skip, and manual/conflict_resolution force", async () => {
    await using ctx = await openDocsService();
    const { service, advanceTime } = ctx;

    // 1. Autosave throttling (< 10min skips, >= 10min inserts)
    const throttled = await service.create("user-1", {
        title: "Note 1",
        body: "Initial text",
    });
    assertEquals((await service.versions("user-1", throttled.id)).length, 1);

    advanceTime(3 * 60 * 1000);
    const u1 = await service.update("user-1", throttled.id, {
        version: 1,
        body: "Text edit after 3 mins",
        origin: "autosave",
    });
    assertEquals(u1.version, 2);
    assertEquals((await service.versions("user-1", throttled.id)).length, 1);

    advanceTime(8 * 60 * 1000);
    const u2 = await service.update("user-1", throttled.id, {
        version: 2,
        body: "Text edit after 11 mins total",
        origin: "autosave",
    });
    assertEquals(u2.version, 3);
    let history = await service.versions("user-1", throttled.id);
    assertEquals(history.length, 2);
    assertObjectMatch(
        await service.versionDetail("user-1", throttled.id, history[0].version),
        {
            version: 3,
            body: "Text edit after 11 mins total",
            reason: "snapshot",
        },
    );

    // 2. Unchanged title/body does not snapshot even after 15min
    const meta = await service.create("user-1", {
        title: "Title",
        body: "Body",
    });
    advanceTime(15 * 60 * 1000);
    const fav = await service.update("user-1", meta.id, {
        version: 1,
        isFavorite: true,
        origin: "autosave",
    });
    assertObjectMatch(fav, { isFavorite: true, version: 2 });
    assertEquals((await service.versions("user-1", meta.id)).length, 1);

    // 3. manual and conflict_resolution force immediate snapshots
    const forced = await service.create("user-1", {
        title: "Title",
        body: "Body",
    });
    advanceTime(60 * 1000);
    const m1 = await service.update("user-1", forced.id, {
        version: 1,
        body: "Manual save edit",
        origin: "manual",
    });
    history = await service.versions("user-1", forced.id);
    assertEquals([m1.version, history.length], [2, 2]);
    assertObjectMatch(history[0], { version: 2, reason: "manual" });

    advanceTime(10 * 1000);
    const m2 = await service.update("user-1", forced.id, {
        version: 2,
        body: "Conflict resolution save edit",
        origin: "conflict_resolution",
    });
    history = await service.versions("user-1", forced.id);
    assertEquals([m2.version, history.length], [3, 3]);
    assertObjectMatch(history[0], {
        version: 3,
        reason: "conflict_resolution",
    });
});

test("DocumentsService - snapshot retention: keeps newest 100 'snapshot' rows while preserving other reasons", async () => {
    await using ctx = await openDocsService();
    const { store, service, setTime } = ctx;
    const doc = await service.create("user-1", {
        title: "Retention Doc",
        body: "Initial",
    });
    const ver = (
        id: string,
        version: number,
        reason: "snapshot" | "manual" | "restore" | "conflict_resolution",
        body: string,
        createdAt: number,
    ) => ({
        id,
        documentId: doc.id,
        userId: "user-1",
        version,
        title: "Retention Doc",
        body,
        reason,
        createdAt,
    });

    await store.run(async (db) => {
        await db.insert(documentVersions).values([
            ...Array.from({ length: 105 }, (_, idx) => {
                const v = idx + 2;
                return ver(
                    `snap-${v}`,
                    v,
                    "snapshot",
                    `Body ${v}`,
                    1_000_000 + v * 1_000_000,
                );
            }),
            ver("manual-1", 200, "manual", "Manual 1", 200_000_000),
            ver("restore-1", 201, "restore", "Restore 1", 201_000_000),
            ver(
                "conflict-1",
                202,
                "conflict_resolution",
                "Conflict 1",
                202_000_000,
            ),
        ]);
        await db
            .update(documentVersions)
            .set({ protected: true })
            .where(eq(documentVersions.id, "snap-2"));
        await db
            .update(documents)
            .set({ currentVersion: 202 })
            .where(eq(documents.id, doc.id));
    });

    setTime(300_000_000);
    await service.update("user-1", doc.id, {
        version: 202,
        body: "Newest body triggering prune",
        origin: "autosave",
    });

    const all = await service.versions("user-1", doc.id);
    assertEquals(all.length, 50);
    while (true) {
        const next = await service.versions(
            "user-1",
            doc.id,
            undefined,
            all.at(-1)!.version,
        );
        if (!next.length) break;
        all.push(...next);
    }
    const count = (reason: string) =>
        all.filter((v) => v.reason === reason).length;
    assertEquals(count("snapshot"), 101);
    assertEquals(all.at(-1)?.version, 2);
    assertEquals(count("manual"), 1);
    assertEquals(count("restore"), 1);
    assertEquals(count("conflict_resolution"), 1);
});

test("restore protects unsnapped edits, binds previews and releases just the confirmed version", async () => {
    await using ctx = await openDocsService();
    const { service, advanceTime } = ctx;
    const { id } = await service.create("user-1", {
        title: "A",
        body: "first",
    });
    advanceTime(180_000);
    await service.update("user-1", id, {
        version: 1,
        body: "second",
        title: "B",
        origin: "autosave",
        source: "manual",
    });
    assertEquals((await service.versions("user-1", id)).length, 1);
    const first = await service.previewRestore("user-1", id, 1, 2);
    await assertRejects(
        () => service.restoreVersion("user-1", id, 1, 2, "changed"),
        DocumentValidationError,
    );
    const a = await service.restoreVersion(
        "user-1",
        id,
        1,
        2,
        first.fingerprint,
    );
    assertObjectMatch(a, { title: "A", version: 3, body: "first" });
    assertObjectMatch(await service.versionDetail("user-1", id, 2), {
        protected: true,
        source: "manual",
        body: "second",
    });
    await assertRejects(
        () => service.versionDetail("user-2", id, 2),
        DocumentNotFoundError,
    );
    const second = await service.previewRestore("user-1", id, 2, 3);
    const b = await service.restoreVersion(
        "user-1",
        id,
        2,
        3,
        second.fingerprint,
    );
    assertObjectMatch(b, { title: "B", version: 4, body: "second" });
    assertObjectMatch(await service.versionDetail("user-1", id, 3), {
        protected: true,
        reason: "restore",
    });
    await assertRejects(
        () => service.restoreVersion("user-1", id, 1, 2, first.fingerprint),
        DocumentConflictError,
    );
    const cleanup = await service.previewCleanup("user-1", id, 2, 4);
    await assertRejects(
        () => service.cleanupVersion("user-1", id, 3, 4, cleanup.fingerprint),
        DocumentValidationError,
    );
    await service.cleanupVersion("user-1", id, 2, 4, cleanup.fingerprint);
    assertEquals(
        (await service.versions("user-1", id)).map((v) => v.version),
        [4, 3, 1],
    );
});

test("DocumentsService - restoreVersion: version monotonically increments", async () => {
    await using ctx = await openDocsService();
    const { service } = ctx;
    const doc = await service.create("user-1", {
        title: "Title v1",
        body: "Content v1",
    });
    await service.update("user-1", doc.id, {
        version: 1,
        title: "Title v2",
        body: "Content v2",
        origin: "manual",
    });
    const v3 = await service.update("user-1", doc.id, {
        version: 2,
        title: "Title v3",
        body: "Content v3",
        origin: "manual",
    });
    assertEquals(v3.version, 3);
    assertEquals((await service.get("user-1", doc.id)).version, 3);

    await assertRejects(
        () => service.restoreVersion("user-1", doc.id, 1, 999, "stale"),
        DocumentConflictError,
    );

    const restored = await service.restoreVersion(
        "user-1",
        doc.id,
        1,
        3,
        (await service.previewRestore("user-1", doc.id, 1, 3)).fingerprint,
    );
    assertObjectMatch(restored, {
        version: 4,
        title: "Title v1",
        body: "Content v1",
    });
    const history = await service.versions("user-1", doc.id);
    assertObjectMatch(history[0], { version: 4, reason: "restore" });
});

test("DocumentsService - softDelete, restore, and permanentDelete lifecycle", async () => {
    await using ctx = await openDocsService();
    const { store, service } = ctx;
    const doc = await service.create("user-1", {
        title: "Lifecycle Doc",
        body: "Lifecycle content",
        notebookId: "nb-u1-1",
    });

    await assertRejects(
        () => service.softDelete("user-1", doc.id, 999),
        DocumentConflictError,
    );
    await service.softDelete("user-1", doc.id, 1);
    assertEquals(
        (await service.list("user-1")).items.some((i) => i.id === doc.id),
        false,
    );
    assertEquals(
        (await service.listTrash("user-1")).items.some((i) => i.id === doc.id),
        true,
    );

    await store.run((db) =>
        db.delete(documentNotebooks).where(eq(documentNotebooks.id, "nb-u1-1"))
    );
    const restored = await service.restore("user-1", doc.id);
    assertEquals(restored.notebookId, null);
    assertEquals(restored.notebookName, undefined);

    await service.permanentDelete("user-1", doc.id, restored.version);
    await assertRejects(
        () => service.get("user-1", doc.id),
        DocumentNotFoundError,
    );
    assertEquals(
        (await service.listTrash("user-1")).items.some((i) => i.id === doc.id),
        false,
    );
    await assertRejects(
        () => service.versions("user-1", doc.id),
        DocumentNotFoundError,
    );
});

test("DocumentsService - uncategorized scope isolates active documents and paginates in notebook order", async () => {
    await using ctx = await openDocsService();
    const { service, advanceTime } = ctx;
    const scope = { type: "uncategorized" } as const;
    assertEquals(await service.list("user-1", { scope }), {
        items: [],
        nextCursor: null,
    });

    const older = await service.create("user-1", {
        title: "older",
        isFavorite: true,
    });
    advanceTime(1);
    const tiedA = await service.create("user-1", { title: "tied A" });
    const tiedB = await service.create("user-1", { title: "tied B" });
    await service.create("user-1", { notebookId: "nb-u1-1" });
    await service.create("user-2", { title: "other user" });
    const deleted = await service.create("user-1", { title: "deleted" });
    await service.softDelete("user-1", deleted.id, deleted.version);

    const first = await service.list("user-1", { scope, limit: 1 });
    assertEquals(first.items.map((i) => i.id), [tiedB.id]);
    if (!first.nextCursor) throw new Error("Expected a next cursor");
    const second = await service.list("user-1", {
        scope,
        limit: 2,
        cursor: first.nextCursor,
    });
    assertEquals(
        [...first.items, ...second.items].map((i) => i.id),
        [tiedB.id, tiedA.id, older.id],
    );
    assertEquals(second.nextCursor, null);

    await assertRejects(
        () => service.list("user-2", { scope, cursor: first.nextCursor! }),
        DocumentValidationError,
    );
    await assertRejects(
        () =>
            service.list("user-1", {
                scope: { type: "recent" },
                cursor: first.nextCursor!,
            }),
        DocumentValidationError,
    );
});

test("DocumentsService - list: deterministic ordering across scopes and no body in projection", async () => {
    await using ctx = await openDocsService();
    const { service, setTime, listIds } = ctx;

    setTime(100);
    const d1 = await service.create("user-1", {
        title: "Doc 1",
        body: "Very long body that should NOT be in summary",
        notebookId: "nb-u1-1",
    });
    setTime(200);
    const d2 = await service.create("user-1", {
        title: "Doc 2",
        body: "Second long body",
        notebookId: "nb-u1-1",
    });
    setTime(300);
    const d3 = await service.create("user-1", {
        title: "Doc 3",
        body: "Third long body",
    });
    setTime(400);
    await service.update("user-1", d1.id, { version: 1, isFavorite: true });

    const allPage = await service.list("user-1", { scope: { type: "all" } });
    assertEquals(allPage.items.map((i) => i.id), [d1.id, d3.id, d2.id]);
    assertEquals("body" in allPage.items[0], false);
    assertEquals(typeof allPage.items[0].snippet, "string");

    const scopeCases: [ListScope, string[]][] = [
        [{ type: "recent" }, [d1.id, d3.id, d2.id]],
        [{ type: "favorite" }, [d1.id]],
        [{ type: "notebook", notebookId: "nb-u1-1" }, [d2.id, d1.id]],
    ];
    for (const [scope, expected] of scopeCases) {
        assertEquals(await listIds(scope), expected);
    }
});

test("DocumentsService - list: opaque cursor pagination stability and tamper/limit validation", async () => {
    await using ctx = await openDocsService();
    const { service, setTime } = ctx;

    const createdIds: string[] = [];
    for (let i = 1; i <= 5; i++) {
        setTime(100 * i);
        createdIds.push(
            (await service.create("user-1", {
                title: `Item ${i}`,
                body: `Body ${i}`,
            })).id,
        );
    }
    const expected = [...createdIds].reverse();

    const p1 = await service.list("user-1", { limit: 2 });
    assertEquals(p1.items.map((i) => i.id), expected.slice(0, 2));
    assertEquals(Boolean(p1.nextCursor), true);

    const p2 = await service.list("user-1", {
        limit: 2,
        cursor: p1.nextCursor!,
    });
    assertEquals(p2.items.map((i) => i.id), expected.slice(2, 4));
    assertEquals(Boolean(p2.nextCursor), true);

    const p3 = await service.list("user-1", {
        limit: 2,
        cursor: p2.nextCursor!,
    });
    assertEquals(p3.items.map((i) => i.id), expected.slice(4, 5));
    assertEquals(p3.nextCursor, null);

    const cursor = p1.nextCursor!;
    for (
        const [userId, opts] of [
            ["user-1", { cursor: "not-a-valid-base64-json" }],
            ["user-2", { cursor }],
            ["user-1", { scope: { type: "favorite" as const }, cursor }],
        ] as const
    ) {
        await assertRejects(
            () => service.list(userId, opts),
            DocumentValidationError,
            INVALID_CURSOR_MSG,
        );
    }
    for (const limit of [0, DOCUMENT_PAGE_MAX_LIMIT + 1]) {
        await assertRejects(
            () => service.list("user-1", { limit }),
            DocumentValidationError,
        );
    }
});

test("DocumentsService - search: FTS matching, snippet, trash/owner exclusion, and cursor", async () => {
    await using ctx = await openDocsService();
    const { service } = ctx;

    const d1 = await service.create("user-1", {
        title: "Rust and SQLite Guide",
        body: "Full-text search engine concepts in database systems.",
    });
    const d2 = await service.create("user-1", {
        title: "Web Frontend Architecture",
        body: "Designing React apps with SQLite local-first storage.",
        notebookId: "nb-u1-1",
    });
    const d3 = await service.create("user-1", {
        title: "Deleted SQLite Document",
        body: "SQLite notes that are now soft-deleted.",
    });
    await service.softDelete("user-1", d3.id, 1);
    await service.create("user-2", {
        title: "User 2 SQLite Document",
        body: "SQLite notes for user 2.",
    });

    assertEquals(await service.search("user-1", "   "), {
        items: [],
        nextCursor: null,
    });
    const sqlite = await service.search("user-1", "SQLite");
    assertEquals(
        new Set(sqlite.items.map((i) => i.id)),
        new Set([d1.id, d2.id]),
    );
    assertEquals(
        sqlite.items.find((i) => i.id === d2.id)?.notebookName,
        "Work Notebook",
    );

    const fts1 = await service.search("user-1", "SQLite", { limit: 1 });
    assertEquals(fts1.items.length, 1);
    assertEquals(Boolean(fts1.nextCursor), true);
    const fts2 = await service.search("user-1", "SQLite", {
        limit: 1,
        cursor: fts1.nextCursor!,
    });
    assertEquals(fts2.items.length, 1);
    assertEquals(fts2.items[0].id !== fts1.items[0].id, true);
    await assertRejects(
        () =>
            service.search("user-1", "DifferentQuery", {
                cursor: fts1.nextCursor!,
            }),
        DocumentValidationError,
        INVALID_CURSOR_MSG,
    );

    // Plain-text snippet extraction
    const snippetDoc = await service.create("user-1", {
        title: "Snippet Doc",
        body: "# Heading\n\nAlpha beta gamma.",
    });
    const beta = await service.search("user-1", "beta");
    assertEquals(beta.items.map((i) => i.id), [snippetDoc.id]);
    assertEquals(beta.items[0].snippet.includes("Alpha beta gamma."), true);
    assertEquals(beta.items[0].match?.bodyTerms, ["beta"]);
});

test("DocumentsService - search: CJK/short-term matching, title-before-body ranking, and cursor", async () => {
    await using ctx = await openDocsService();
    const { service, advanceTime, searchIds } = ctx;

    const inspiration = await service.create("user-1", {
        title: "灵感",
        body: "今天的灵感来源是散步",
    });
    advanceTime(10);
    const mentioned = await service.create("user-1", {
        title: "周记",
        body: "今天写点灵感随笔",
    });
    advanceTime(10);
    const coffee = await service.create("user-1", {
        title: null,
        body: "傍晚在咖啡馆写代码 AB-12",
    });
    const trashedCjk = await service.create("user-1", {
        title: "灵感回收",
        body: "来源已删除",
    });
    await service.softDelete("user-1", trashedCjk.id, 1);
    await service.create("user-2", { title: "灵感", body: "别人的来源" });

    const cjkCases: [string, string[]][] = [
        ["灵感来源", [inspiration.id]],
        ["咖啡馆", [coffee.id]],
        ["来源", [inspiration.id]],
        ["灵感", [inspiration.id, mentioned.id]],
        ["咖", [coffee.id]],
        ["ab-1", [coffee.id]],
        ["ab", [coffee.id]],
        ["咖啡 ab", [coffee.id]],
        ["aB 12", [coffee.id]],
        ["灵感 ab", []],
        ["灵感来源 散步", [inspiration.id]],
        ["来源 咖啡馆", []],
        ["来源 咖", []],
    ];
    for (const [q, expected] of cjkCases) {
        assertEquals(await searchIds(q), expected);
    }

    const shortDocs: string[] = [];
    for (let i = 0; i < 3; i++) {
        advanceTime(10);
        shortDocs.push(
            (await service.create("user-1", { body: `第${i}条 记录条目` })).id,
        );
    }
    const s1 = await service.search("user-1", "记录", { limit: 2 });
    assertEquals(s1.items.map((i) => i.id), [shortDocs[2], shortDocs[1]]);
    const s2 = await service.search("user-1", "记录", {
        limit: 2,
        cursor: s1.nextCursor!,
    });
    assertEquals(s2.items.map((i) => i.id), [shortDocs[0]]);
    assertEquals(s2.nextCursor, null);
    await assertRejects(
        () =>
            service.search("user-1", "条目", {
                limit: 2,
                cursor: s1.nextCursor!,
            }),
        DocumentValidationError,
        INVALID_CURSOR_MSG,
    );
});

test("DocumentsService - search treats FTS syntax characters as literal text", async () => {
    await using ctx = await openDocsService();
    const { service, searchIds } = ctx;
    const dash = await service.create("user-1", {
        body: "release foo-bar done",
    });
    const or = await service.create("user-1", { body: "cats OR dogs" });
    const quoted = await service.create("user-1", {
        body: 'say "hello" loudly',
    });
    const paren = await service.create("user-1", { body: "call fn(a, b) now" });
    const star = await service.create("user-1", {
        body: "glob *.ts and NEAR/2",
    });

    const syntaxCases: [string, string[]][] = [
        ["foo-bar", [dash.id]],
        ["-bar", [dash.id]],
        ["cats OR dogs", [or.id]],
        ["OR", [or.id]],
        ['"hello"', [quoted.id]],
        ['"', [quoted.id]],
        ["fn(a,", [paren.id]],
        ["(", [paren.id]],
        ["*.ts", [star.id]],
        ["NEAR/2", [star.id]],
        ['foo-bar "', []],
        ["AND", [star.id]],
        ["NOT", []],
        ["^", []],
    ];
    for (const [q, expected] of syntaxCases) {
        assertEquals(await searchIds(q), expected);
    }
});

test("DocumentsService - rollback invariant: multi-mutation operations roll back completely on failure", async () => {
    await using ctx = await openDocsService();
    const { store, service } = ctx;
    const events: DocumentUpdatedEvent[] = [];
    service.events.on("user-1", (event) => events.push(event));

    // 1. Rollback on create
    await store.run((db) =>
        db.run(sql`
            CREATE TRIGGER fail_create_version BEFORE INSERT ON document_versions
            WHEN NEW.title = 'TRIGGER_FAIL_CREATE'
            BEGIN SELECT RAISE(ABORT, 'forced create version failure'); END;
        `)
    );
    await assertRejects(
        () =>
            service.create("user-1", {
                title: "TRIGGER_FAIL_CREATE",
                body: "Should be rolled back",
            }),
        Error,
    );
    assertEquals(events, []);
    assertEquals(
        (await store.run((db) =>
            db.select().from(documents).where(
                eq(documents.title, "TRIGGER_FAIL_CREATE"),
            )
        )).length,
        0,
    );
    assertEquals(
        (await store.run((db) =>
            db.select().from(documentVersions).where(
                eq(documentVersions.title, "TRIGGER_FAIL_CREATE"),
            )
        )).length,
        0,
    );

    // 2. Rollback on update
    const stableDoc = await service.create("user-1", {
        title: "Stable Doc",
        body: "Stable Body",
    });
    assertEquals(stableDoc.version, 1);
    await store.run((db) =>
        db.run(sql`
            CREATE TRIGGER fail_update_version BEFORE INSERT ON document_versions
            WHEN NEW.title = 'TRIGGER_FAIL_UPDATE'
            BEGIN SELECT RAISE(ABORT, 'forced update version failure'); END;
        `)
    );
    await assertRejects(
        () =>
            service.update("user-1", stableDoc.id, {
                version: 1,
                title: "TRIGGER_FAIL_UPDATE",
                body: "Updated Body",
                origin: "manual",
            }),
        Error,
    );
    assertEquals(events.map((e) => e.version), [1]);
    assertObjectMatch(await service.get("user-1", stableDoc.id), {
        version: 1,
        title: "Stable Doc",
        body: "Stable Body",
    });

    // 3. Rollback on restoreVersion
    const updatedDoc = await service.update("user-1", stableDoc.id, {
        version: 1,
        title: "Version 2 Doc",
        body: "Version 2 Body",
        origin: "manual",
    });
    assertEquals(updatedDoc.version, 2);
    await store.run((db) =>
        db.run(sql`
            CREATE TRIGGER fail_restore_version BEFORE INSERT ON document_versions
            WHEN NEW.reason = 'restore' AND NEW.title = 'Stable Doc'
            BEGIN SELECT RAISE(ABORT, 'forced restore version failure'); END;
        `)
    );
    await assertRejects(
        async () =>
            service.restoreVersion(
                "user-1",
                stableDoc.id,
                1,
                2,
                (await service.previewRestore("user-1", stableDoc.id, 1, 2))
                    .fingerprint,
            ),
        Error,
    );
    assertEquals(
        (await service.versionDetail("user-1", stableDoc.id, 2)).protected,
        false,
    );
    assertEquals(
        events.map((e) => e.version),
        [1, 2],
    );
    assertObjectMatch(await service.get("user-1", stableDoc.id), {
        version: 2,
        title: "Version 2 Doc",
        body: "Version 2 Body",
    });
});

test("Documents preserve nullable canonical titles across summaries, snapshots and restore", async () => {
    await using ctx = await openDocsService();
    const { service } = ctx;
    const body = "```\n" + "skip\n".repeat(100) + "```\n\n# Readable fallback";
    const doc = await service.create("user-1", { title: null, body });
    assertObjectMatch(doc, { title: null, displayTitle: "Readable fallback" });
    assertEquals((await service.create("user-1", {})).title, null);

    const blank = await service.create("user-1", {
        title: " \t\n\u3000",
        body,
    });
    assertObjectMatch(blank, {
        title: " \t\n\u3000",
        displayTitle: "Readable fallback",
    });
    assertEquals((await service.get("user-1", blank.id)).title, " \t\n\u3000");
    assertEquals(
        (await service.versionDetail("user-1", doc.id, 1)).title,
        null,
    );

    for (
        const page of [
            await service.list("user-1"),
            await service.search("user-1", "Readable"),
        ]
    ) {
        const summary = page.items.find((i) => i.id === doc.id);
        assertObjectMatch(summary!, {
            title: null,
            displayTitle: "Readable fallback",
        });
    }

    const named = await service.update("user-1", doc.id, {
        version: 1,
        title: "Named",
        origin: "manual",
    });
    const untitled = await service.update("user-1", doc.id, {
        version: named.version,
        title: null,
        origin: "manual",
    });
    assertEquals(untitled.title, null);
    const restored = await service.restoreVersion(
        "user-1",
        doc.id,
        1,
        untitled.version,
        (await service.previewRestore("user-1", doc.id, 1, untitled.version))
            .fingerprint,
    );
    assertEquals(restored.title, null);

    await service.softDelete("user-1", doc.id, restored.version);
    const trash = await service.listTrash("user-1");
    assertObjectMatch(trash.items[0], {
        title: null,
        displayTitle: "Readable fallback",
    });
});

test("Documents favorites and home ordering persist with scope-bound keyset cursors", async () => {
    await using ctx = await openDocsService();
    const { service, advanceTime, listIds } = ctx;
    const created = [];
    for (let i = 0; i < 5; i++) {
        advanceTime(1);
        created.push(
            await service.create("user-1", {
                isHomeFixed: true,
                homeSortOrder: i === 0 ? 5 : 1,
                isFavorite: i === 0,
                body: "Searchable note",
            }),
        );
    }
    const ordinary = await service.create("user-1", {});
    assertObjectMatch(ordinary, {
        isHomeFixed: false,
        homeSortOrder: 0,
        isFavorite: false,
    });
    await service.create("user-2", { isHomeFixed: true, homeSortOrder: -1 });

    const expected = [...created].sort((a, b) =>
        a.homeSortOrder - b.homeSortOrder ||
        a.createdAt - b.createdAt ||
        a.id.localeCompare(b.id)
    );
    assertEquals(
        await collectScopeIds(service, "user-1", { type: "home" }, 2),
        expected.map((i) => i.id),
    );

    const first = await service.list("user-1", {
        scope: { type: "home" },
        limit: 1,
    });
    await assertRejects(
        () =>
            service.list("user-1", {
                scope: { type: "recent" },
                cursor: first.nextCursor!,
            }),
        DocumentValidationError,
    );
    await assertRejects(
        () =>
            service.list("user-2", {
                scope: { type: "home" },
                cursor: first.nextCursor!,
            }),
        DocumentValidationError,
    );
    assertEquals(await listIds({ type: "favorite" }), [created[0].id]);

    const updated = await service.update("user-1", created[0].id, {
        version: 1,
        isHomeFixed: false,
        homeSortOrder: -5,
        isFavorite: false,
    });
    assertObjectMatch(updated, {
        isHomeFixed: false,
        homeSortOrder: -5,
        isFavorite: false,
    });
    await assertRejects(
        () =>
            service.update("user-1", updated.id, {
                version: 1,
                isHomeFixed: true,
            }),
        DocumentConflictError,
    );
    assertEquals(
        (await service.search("user-1", "Searchable")).items.find((i) =>
            i.id === updated.id
        )?.homeSortOrder,
        -5,
    );
    assertEquals((await service.versions("user-1", updated.id)).length, 1);
});

test("Documents pin-to-end on create/update and home-order batch reorder without versioning", async () => {
    await using ctx = await openDocsService();
    const { service, advanceTime, listIds } = ctx;
    const events: DocumentUpdatedEvent[] = [];
    const off = service.events.on("user-1", (event) => events.push(event));

    const first = await service.create("user-1", {
        title: "First",
        isHomeFixed: true,
    });
    advanceTime(10);
    const second = await service.create("user-1", {
        title: "Second",
        isHomeFixed: true,
    });
    advanceTime(10);
    const unpinned = await service.create("user-1", {
        title: "Unpinned",
        isHomeFixed: false,
    });
    assertEquals(first.homeSortOrder, 0);
    assertEquals(second.homeSortOrder, 1);
    assertEquals(unpinned.homeSortOrder, 0);

    advanceTime(10);
    const pinnedThird = await service.update("user-1", unpinned.id, {
        version: unpinned.version,
        isHomeFixed: true,
    });
    assertEquals(pinnedThird.homeSortOrder, 2);

    advanceTime(10);
    const editedFirst = await service.update("user-1", first.id, {
        version: first.version,
        body: "Edited body",
    });
    assertEquals(editedFirst.homeSortOrder, 0);

    const eventCountBefore = events.length;
    advanceTime(50);
    const reordered = await service.updateHomeOrder("user-1", {
        ids: [pinnedThird.id, first.id, second.id],
    });
    assertEquals(reordered, {
        items: [
            { id: pinnedThird.id, homeSortOrder: 0 },
            { id: first.id, homeSortOrder: 1 },
            { id: second.id, homeSortOrder: 2 },
        ],
    });
    assertEquals(events.length, eventCountBefore);
    assertObjectMatch(await service.get("user-1", first.id), {
        version: editedFirst.version,
        updatedAt: editedFirst.updatedAt,
        homeSortOrder: 1,
    });
    assertEquals((await service.versions("user-1", first.id)).length, 1);
    assertEquals(await listIds({ type: "home" }), [
        pinnedThird.id,
        first.id,
        second.id,
    ]);

    const otherUnpinned = await service.create("user-1", {
        title: "Still unpinned",
    });
    const foreign = await service.create("user-2", {
        title: "Foreign",
        isHomeFixed: true,
    });
    const errorCases: [string[], new (message?: string) => Error][] = [
        [[pinnedThird.id, first.id], DocumentHomeOrderConflictError],
        [
            [pinnedThird.id, first.id, second.id, otherUnpinned.id],
            DocumentHomeOrderConflictError,
        ],
        [[pinnedThird.id, first.id, foreign.id], DocumentNotFoundError],
        [[], DocumentValidationError],
        [[first.id, first.id], DocumentValidationError],
    ];
    for (const [ids, errClass] of errorCases) {
        await assertRejects(
            () => service.updateHomeOrder("user-1", { ids }),
            errClass,
        );
    }
    off();
});

test("Document events isolate users and service instances and publish committed lifecycle versions", async () => {
    await using ctx = await openDocsService();
    const { service, store, now, advanceTime } = ctx;
    const events: DocumentUpdatedEvent[] = [];
    const otherUser: DocumentUpdatedEvent[] = [];
    const otherInstance: DocumentUpdatedEvent[] = [];
    const reads: Promise<unknown>[] = [];

    const unsubscribe = service.events.on("user-1", (event) => {
        events.push(event);
        reads.push(
            service.get("user-1", event.documentId).then(
                (doc) => doc.version,
                () => null,
            ),
        );
    });
    service.events.on("user-2", (e) => otherUser.push(e));
    new DocumentsService(store, now).events.on(
        "user-1",
        (e) => otherInstance.push(e),
    );
    service.events.on("user-1", () => {
        throw new Error("Disconnected subscriber");
    });

    const doc = await service.create("user-1", { body: "Original" });
    advanceTime(1);
    await service.update("user-1", doc.id, {
        version: 1,
        body: "Saved",
        origin: "manual",
    });
    await assertRejects(
        () => service.update("user-1", doc.id, { version: 1, body: "Stale" }),
        DocumentConflictError,
    );
    advanceTime(1);
    await service.restoreVersion(
        "user-1",
        doc.id,
        1,
        2,
        (await service.previewRestore("user-1", doc.id, 1, 2)).fingerprint,
    );
    advanceTime(1);
    await service.softDelete("user-1", doc.id, 3);
    advanceTime(1);
    const restored = await service.restore("user-1", doc.id);
    advanceTime(1);
    await service.permanentDelete("user-1", doc.id, restored.version);

    assertEquals(
        events,
        [1, 2, 3, 4, 5, 6].map((version) => ({
            documentId: doc.id,
            version,
            updatedAt: 1_000_000 + version - 1,
            ...(version === 4 || version === 6 ? { restricted: true } : {}),
        })),
    );
    assertEquals(await Promise.all(reads), [1, 2, 3, 4, 5, null]);
    assertEquals(otherUser, []);
    assertEquals(otherInstance, []);

    unsubscribe();
    unsubscribe();
    await service.create("user-1", {});
    assertEquals(events.length, 6);
});

test("DocumentsService: softDelete moves to trash, bumps version, and preserves isHomeFixed for restore", async () => {
    await using env = await openDocsService();
    const { service, advanceTime } = env;

    const created = await service.create("user-1", {
        title: "Pinned Note",
        body: "Keep pin state across trash restore",
        isHomeFixed: true,
    });
    assertEquals(created.isHomeFixed, true);
    assertEquals(created.version, 1);

    advanceTime(10);
    await service.softDelete("user-1", created.id, created.version);

    const trashPage = await service.listTrash("user-1");
    const trashed = trashPage.items.find((item) => item.id === created.id);
    assertEquals(trashed?.id, created.id);
    assertEquals(trashed?.isHomeFixed, true);

    advanceTime(10);
    const restored = await service.restore("user-1", created.id);
    assertEquals((await service.listTrash("user-1")).items.length, 0);
    assertEquals(restored.isHomeFixed, true);
    assertEquals(restored.version, 3);
});

test("DocumentsService: restore on an already-live document is a no-op (keeps version, sortOrder, and emits no event)", async () => {
    await using env = await openDocsService();
    const { service, listIds } = env;

    const first = await service.create("user-1", {
        title: "First Live",
        body: "Body 1",
    });
    const second = await service.create("user-1", {
        title: "Second Live",
        body: "Body 2",
    });
    const orderBefore = await listIds({ type: "uncategorized" });
    const events: Array<{ documentId: string; version: number }> = [];
    const unsubscribe = service.events.on("user-1", (ev) => events.push(ev));

    try {
        const result = await service.restore("user-1", first.id);
        assertEquals(result.version, first.version);
        assertEquals(await listIds({ type: "uncategorized" }), orderBefore);
        assertEquals(events, []);
        assertEquals(
            (await service.get("user-1", second.id)).version,
            second.version,
        );
    } finally {
        unsubscribe();
    }
});

test("DocumentsService: concurrent ensureInbox is idempotent and legacy null metadata backfills lazily", async () => {
    await using ctx = await openDocsService();
    const { service, store } = ctx;

    const [a, b, c] = await Promise.all([
        service.ensureInbox("user-1"),
        service.ensureInbox("user-1"),
        service.ensureInbox("user-1"),
    ]);
    assertEquals(a.id, b.id);
    assertEquals(b.id, c.id);
    assertEquals(a.kind, "inbox");

    // Simulate a legacy row whose total_task_count is NULL.
    const legacy = await service.create("user-1", {
        title: "Legacy",
        body: "- [ ] 待回填\n\n```ts\nconsole.log(1)\n```",
    });
    await store.exclusiveNative((native) => {
        native.exec(
            `UPDATE documents SET open_task_count = 0, total_task_count = NULL, primary_command = NULL, primary_command_lang = NULL WHERE id = '${legacy.id}'`,
        );
        return Promise.resolve();
    });

    const overview = await service.tasksOverview("user-1");
    assertEquals(overview.items.map((item) => item.id), [legacy.id]);
    assertEquals(overview.items[0].openTaskCount, 1);
    assertEquals(overview.items[0].totalTaskCount, 1);
    assertEquals(overview.items[0].primaryCommandLang, "ts");

    const snippets = await service.list("user-1", {
        scope: { type: "snippets" },
    });
    assertEquals(snippets.items.map((item) => item.id), [legacy.id]);
});

test("tasks backfill crosses the page boundary without counting deleted or other owners' tasks", async () => {
    await using ctx = await openDocsService();
    const { service, store } = ctx;
    const inbox = await service.ensureInbox("user-1");
    await store.nativeTransaction((db) => {
        const insert = db.prepare(`
            INSERT INTO documents (id, user_id, current_body, open_task_count,
                total_task_count, meta_synced, deleted_at, created_at, updated_at)
            VALUES (?, ?, '- [ ] 待办', ?, ?, ?, ?, 1, 1)
        `);
        for (let i = 0; i < 201; i++) {
            insert.run(`legacy-${i}`, "user-1", 0, i % 2 ? 0 : null, i % 2 ? 0 : 1, null);
        }
        insert.run("trash", "user-1", 1, 1, 1, 2);
        insert.run("other", "user-2", 1, 1, 1, null);
    });
    assertEquals(await service.tasksSummary("user-1"), {
        inboxId: inbox.id,
        inboxTitle: "待办",
        inboxOpenCount: 0,
        totalOpenCount: 201,
    });
    const overview = await service.tasksOverview("user-1");
    assertEquals(overview.inbox, inbox);
    assertEquals(
        overview.items.map(({ id }) => id).sort(),
        Array.from({ length: 201 }, (_, i) => `legacy-${i}`).sort(),
    );
});

test("DocumentsService: quickAddTask enforces body max length and records throttled snapshots", async () => {
    await using ctx = await openDocsService();
    const { service, advanceTime } = ctx;

    const fullDoc = await service.create("user-1", {
        title: "Full",
        body: "a".repeat(DOCUMENT_BODY_MAX_LENGTH - 4),
    });
    await assertRejects(
        () =>
            service.quickAddTask("user-1", {
                text: "overflow",
                targetDocumentId: fullDoc.id,
            }),
        DocumentValidationError,
    );

    const target = await service.create("user-1", {
        title: "Tasks",
        body: "- [ ] 初始任务",
    });
    const initialVersions = await service.versions("user-1", target.id);
    assertEquals(initialVersions.length, 1);

    // Within snapshot interval: no new snapshot created.
    advanceTime(1_000);
    await service.quickAddTask("user-1", {
        text: "间隔内任务",
        targetDocumentId: target.id,
    });
    assertEquals((await service.versions("user-1", target.id)).length, 1);

    // Past snapshot interval: a snapshot version is recorded.
    advanceTime(DOCUMENT_SNAPSHOT_INTERVAL_MS);
    const afterInterval = await service.quickAddTask("user-1", {
        text: "间隔后任务",
        targetDocumentId: target.id,
    });
    const versions = await service.versions("user-1", target.id);
    assertEquals(versions.length, 2);
    assertEquals(versions[0].version, afterInterval.document.version);
    assertEquals(versions[0].reason, "snapshot");
    assertEquals(
        (await service.versionDetail("user-1", target.id, versions[0].version))
            .body,
        afterInterval.document.body,
    );
});

test("DocumentsService: clearCompletedInboxTasks preserves completed parent with open subtasks", async () => {
    await using ctx = await openDocsService();
    const { service } = ctx;

    const inbox = await service.ensureInbox("user-1");
    const seeded = await service.update("user-1", inbox.id, {
        version: inbox.version,
        body: [
            "- [x] 父任务已完成",
            "  - [ ] 子任务仍未完成",
            "  - [x] 子任务已完成",
            "- [x] 独立已完成任务",
            "- [ ] 独立未完成任务",
        ].join("\n"),
    });

    const cleared = await service.clearCompletedInboxTasks(
        "user-1",
        seeded.version,
    );
    assertEquals(
        cleared.body,
        [
            "- [x] 父任务已完成",
            "  - [ ] 子任务仍未完成",
            "- [ ] 独立未完成任务",
        ].join("\n"),
    );
    assertEquals(cleared.openTaskCount, 2);
    assertEquals(cleared.totalTaskCount, 3);
});

test("DocumentsService: tasksSummary, tasksOverview dedupe, snippetLangs, and snippets lang filter", async () => {
    await using ctx = await openDocsService();
    const { service } = ctx;

    assertEquals(await service.tasksSummary("user-1"), {
        inboxId: null,
        inboxTitle: null,
        inboxOpenCount: 0,
        totalOpenCount: 0,
    });

    const added = await service.quickAddTask("user-1", { text: "独立待办" });
    assertEquals(added.document.title, "待办");
    const otherTaskDoc = await service.create("user-1", {
        title: "项目清单",
        body: "- [ ] 任务 A\n- [ ] 任务 B\n- [x] 任务 C",
    });
    // Inbox must be excluded from recent document listings and lastOpened.
    await service.markOpened("user-1", otherTaskDoc.id);
    await service.markOpened("user-1", added.document.id);
    assertEquals(await service.lastOpened("user-1"), { id: otherTaskDoc.id });
    const recent = await service.list("user-1", { scope: { type: "recent" } });
    assertEquals(
        recent.items.some((item) => item.id === added.document.id),
        false,
    );
    assertEquals(
        recent.items.some((item) => item.id === otherTaskDoc.id),
        true,
    );

    const renamedInbox = await service.update("user-1", added.document.id, {
        version: added.document.version,
        title: "灵感箱",
    });

    assertEquals(await service.tasksSummary("user-1"), {
        inboxId: renamedInbox.id,
        inboxTitle: "灵感箱",
        inboxOpenCount: 1,
        totalOpenCount: 3,
    });

    const overview = await service.tasksOverview("user-1");
    assertEquals(overview.inbox?.id, renamedInbox.id);
    assertEquals(overview.items.map((item) => item.id), [otherTaskDoc.id]);

    const bashSnippet = await service.create("user-1", {
        title: "部署脚本",
        kind: "snippet",
        body: "```bash\necho deploy\n```",
    });
    const tsSnippet = await service.create("user-1", {
        title: "TS 工具",
        kind: "snippet",
        body: "```ts\nconsole.log(1)\n```",
    });
    const docWithBash = await service.create("user-1", {
        title: "含命令文档",
        body: "说明\n\n```bash\nls -la\n```",
    });

    assertEquals(await service.snippetLangs("user-1"), {
        items: [
            { lang: "bash", count: 2 },
            { lang: "ts", count: 1 },
        ],
    });

    const bashList = await service.list("user-1", {
        scope: { type: "snippets", lang: "BASH" },
    });
    assertEquals(
        bashList.items.map((item) => item.id).sort(),
        [bashSnippet.id, docWithBash.id].sort(),
    );

    const tsList = await service.list("user-1", {
        scope: { type: "snippets", lang: "ts" },
    });
    assertEquals(tsList.items.map((item) => item.id), [tsSnippet.id]);

    // Legacy spelling variants must still contribute to one normalized group.
    await ctx.store.run((db) => db.update(documents)
        .set({ primaryCommandLang: " BASH " })
        .where(eq(documents.id, bashSnippet.id)).run());
    await service.create("user-2", { body: docWithBash.body });
    await service.softDelete("user-1", tsSnippet.id, tsSnippet.version);
    assertEquals(await service.snippetLangs("user-1"), {
        items: [{ lang: "bash", count: 2 }],
    });
});
