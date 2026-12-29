import { test } from "vitest";
import { assertEquals, assertObjectMatch, assertRejects } from "@std/assert";
import { documents } from "../../db/schema.ts";
import { DocumentNotFoundError, DocumentValidationError } from "./errors.ts";
import { getNotebookPath } from "../../shared/documents.ts";
import type { DocumentNotebooksService } from "./notebooks.ts";
import { openNotebooksService } from "./test-helpers.ts";

async function move(
    service: DocumentNotebooksService,
    userId: string,
    id: string,
    parentId: string | null,
    anchor: { beforeId?: string; afterId?: string } = {},
) {
    const notebooks = await service.list(userId);
    const path = (key: string | null) =>
        notebooks.some((n) => n.id === key)
            ? getNotebookPath(notebooks, key)
            : [];
    return service.move(userId, id, parentId, {
        ...anchor,
        sourcePath: path(id),
        targetPath: path(parentId),
        anchorRevision: notebooks.find(
            (n) => n.id === (anchor.beforeId ?? anchor.afterId),
        )?.hierarchyRevision,
    });
}

const emptyOrder = { targetPath: [], revisions: [] };

test("notebooks hierarchy: depth <= 1 enforced on create/move, self-move rejected", async () => {
    await using ctx = await openNotebooksService();
    const { service, userA } = ctx;

    const root1 = await service.create(userA, { name: "Root 1" });
    assertObjectMatch(root1, { parentId: null, name: "Root 1", sortOrder: 0 });
    const child1 = await service.create(userA, {
        name: "Child 1",
        parentId: root1.id,
    });
    assertObjectMatch(child1, {
        parentId: root1.id,
        name: "Child 1",
        sortOrder: 0,
    });
    const root2 = await service.create(userA, { name: "Root 2" });
    const child2 = await service.create(userA, {
        name: "Child 2",
        parentId: root2.id,
    });

    const invalidMoves: [() => Promise<unknown>, string][] = [
        [
            () =>
                service.create(userA, {
                    name: "Grandchild",
                    parentId: child1.id,
                }),
            "不支持嵌套超过两层",
        ],
        [
            () => move(service, userA, child1.id, child2.id),
            "不支持嵌套超过两层",
        ],
        [
            () => move(service, userA, root1.id, root2.id),
            "包含子文件夹的文件夹不能再移入其他文件夹",
        ],
        [
            () => move(service, userA, root1.id, root1.id),
            "不能将文件夹移动到自身",
        ],
    ];
    for (const [op, msg] of invalidMoves) {
        await assertRejects(op, DocumentValidationError, msg);
    }
});

test("notebooks owner isolation: foreign parent, foreign notebook mutations hidden as 404", async () => {
    await using ctx = await openNotebooksService();
    const { service, userA, userB } = ctx;
    const notebookB = await service.create(userB, { name: "User B Notebook" });
    const notebookA = await service.create(userA, { name: "User A Notebook" });

    const hiddenOps: [() => Promise<unknown>, string][] = [
        [
            () =>
                service.create(userA, {
                    name: "User A Child",
                    parentId: notebookB.id,
                }),
            "上级文件夹不存在",
        ],
        [
            () => service.rename(userA, notebookB.id, "Hacked Name"),
            "文件夹不存在",
        ],
        [() => service.delete(userA, notebookB.id), "文件夹不存在"],
        [() => move(service, userA, notebookB.id, null), "文件夹不存在"],
        [
            () => move(service, userA, notebookA.id, notebookB.id),
            "上级文件夹不存在",
        ],
        [
            () => service.reorder(userA, notebookB.id, [], emptyOrder),
            "上级文件夹不存在",
        ],
    ];
    for (const [op, msg] of hiddenOps) {
        await assertRejects(op, DocumentNotFoundError, msg);
    }

    assertEquals((await service.list(userA)).map((n) => n.id), [notebookA.id]);
    await assertRejects(
        () => service.reorder(userA, null, [notebookB.id], emptyOrder),
        DocumentValidationError,
    );
});

test("notebooks name: trim nonempty and duplicate name allowed in same parent", async () => {
    await using ctx = await openNotebooksService();
    const { service, userA } = ctx;

    await assertRejects(
        () => service.create(userA, { name: "   " }),
        DocumentValidationError,
        "文件夹名称不能为空",
    );
    const nb1 = await service.create(userA, { name: "  Original  " });
    assertEquals(nb1.name, "Original");

    await assertRejects(
        () => service.rename(userA, nb1.id, "   "),
        DocumentValidationError,
        "文件夹名称不能为空",
    );
    assertEquals(
        (await service.rename(userA, nb1.id, "  Updated  ")).name,
        "Updated",
    );

    const nb2 = await service.create(userA, { name: "Updated" });
    assertEquals(nb2.name, "Updated");
    assertEquals(nb2.id !== nb1.id, true);
    assertEquals((await service.list(userA)).map((n) => n.name), [
        "Updated",
        "Updated",
    ]);
});

test("notebooks reorder: exact siblings coverage, rejects duplicate/missing/foreign/outscope", async () => {
    await using ctx = await openNotebooksService();
    const { service, userA } = ctx;
    const root1 = await service.create(userA, { name: "Root 1" });
    const root2 = await service.create(userA, { name: "Root 2" });
    const root3 = await service.create(userA, { name: "Root 3" });
    const child1 = await service.create(userA, {
        name: "Child 1",
        parentId: root1.id,
    });

    const invalidOrders: [string[], string][] = [
        [[root1.id, root1.id, root3.id], "排序列表中存在重复文件夹 ID"],
        [[root1.id, root2.id], "排序列表必须精确包含该层级的全部文件夹"],
        [
            [root1.id, root2.id, "non-existent-id"],
            "排序列表中包含不属于当前层级的文件夹 ID",
        ],
        [
            [root1.id, root2.id, child1.id],
            "排序列表中包含不属于当前层级的文件夹 ID",
        ],
    ];
    for (const [ids, msg] of invalidOrders) {
        await assertRejects(
            () => service.reorder(userA, null, ids, emptyOrder),
            DocumentValidationError,
            msg,
        );
    }

    const reordered = await service.reorder(
        userA,
        null,
        [root3.id, root2.id, root1.id],
        { targetPath: [], revisions: [root1, root2, root3] },
    );
    assertEquals(
        reordered.map((r) => r.id),
        [root3.id, root2.id, root1.id],
    );
    assertEquals(
        reordered.map((r) => r.sortOrder),
        [0, 1, 2],
    );
    assertEquals(
        (await service.list(userA)).map((r) => r.id),
        [root3.id, root2.id, root1.id, child1.id],
    );
});

test("notebooks move: independent mutation, append to parent scope sortOrder, no-op same parent", async () => {
    await using ctx = await openNotebooksService();
    const { service, userA } = ctx;
    const root1 = await service.create(userA, { name: "Root 1" });
    const root2 = await service.create(userA, { name: "Root 2" });
    const child1 = await service.create(userA, {
        name: "Child 1",
        parentId: root1.id,
    });
    const child2 = await service.create(userA, {
        name: "Child 2",
        parentId: root1.id,
    });

    assertObjectMatch(await move(service, userA, child1.id, root2.id), {
        parentId: root2.id,
        sortOrder: 0,
    });
    assertObjectMatch(await move(service, userA, child2.id, root2.id), {
        parentId: root2.id,
        sortOrder: 1,
    });
    assertObjectMatch(await move(service, userA, child2.id, null), {
        parentId: null,
        sortOrder: 2,
    });
    assertObjectMatch(await move(service, userA, child2.id, null), {
        parentId: null,
        sortOrder: 2,
    });
    assertObjectMatch(await move(service, userA, root1.id, root2.id), {
        parentId: root2.id,
        sortOrder: 1,
    });
});

test("notebooks move: positions within and across scopes and rejects invalid anchors atomically", async () => {
    await using ctx = await openNotebooksService();
    const { service, userA, userB } = ctx;
    const a = await service.create(userA, { name: "A" });
    const b = await service.create(userA, { name: "B" });
    const c = await service.create(userA, { name: "C" });
    const child = await service.create(userA, {
        name: "Child",
        parentId: a.id,
    });
    const foreign = await service.create(userB, { name: "Foreign" });
    const scopeIds = async (parentId: string | null) =>
        (await service.list(userA))
            .filter((n) => n.parentId === parentId)
            .map((n) => n.id);

    await move(service, userA, c.id, null, { beforeId: a.id });
    assertEquals(await scopeIds(null), [c.id, a.id, b.id]);
    await move(service, userA, c.id, null, { afterId: a.id });
    assertEquals(await scopeIds(null), [a.id, c.id, b.id]);
    await move(service, userA, a.id, null);
    assertEquals(await scopeIds(null), [c.id, b.id, a.id]);
    await move(service, userA, b.id, a.id, { beforeId: child.id });
    assertEquals(await scopeIds(a.id), [b.id, child.id]);

    const before = await service.list(userA);
    for (
        const pos of [
            { beforeId: child.id, afterId: b.id },
            { beforeId: b.id },
            { beforeId: c.id },
        ]
    ) {
        await assertRejects(
            () => move(service, userA, b.id, a.id, pos),
            DocumentValidationError,
        );
    }
    for (const anchor of [foreign.id, crypto.randomUUID()]) {
        await assertRejects(
            () => move(service, userA, b.id, a.id, { afterId: anchor }),
            DocumentNotFoundError,
        );
    }
    assertEquals(await service.list(userA), before);
});

test("notebooks delete: appends documents to root in scope order without changing metadata", async () => {
    await using ctx = await openNotebooksService();
    const { store, service, userA, userB, now } = ctx;
    const notebook = await service.create(userA, { name: "Notebook" });
    const row = (
        id: string,
        sortOrder: number,
        extra: Partial<typeof documents.$inferInsert> = {},
    ) => ({
        id,
        userId: userA,
        title: id,
        currentBody: "",
        sortOrder,
        createdAt: now,
        updatedAt: now,
        ...extra,
    });

    await store.run((db) =>
        db.insert(documents).values([
            row("root", 10),
            row("second", 4, { notebookId: notebook.id }),
            row("first", 2, { notebookId: notebook.id }),
            row("trash", 3, { notebookId: notebook.id, deletedAt: now }),
            row("foreign", 99, { userId: userB }),
        ])
    );
    await service.delete(userA, notebook.id);

    await store.run(async (db) => {
        const byId = new Map(
            (await db.select().from(documents).all()).map((r) => [r.id, r]),
        );
        assertEquals(
            ["root", "first", "trash", "second"].map((id) =>
                byId.get(id)!.sortOrder
            ),
            [10, 11, 12, 13],
        );
        for (const id of ["first", "trash", "second"]) {
            assertEquals(byId.get(id)!.notebookId, null);
            assertEquals(byId.get(id)!.updatedAt, now);
        }
        assertEquals(byId.get("trash")!.deletedAt, now);
        assertEquals(byId.get("foreign")!.sortOrder, 99);
    });
});

test("notebooks delete: detaches active/trash docs, promotes children without dedup, rejects missing", async () => {
    await using ctx = await openNotebooksService();
    const { store, service, userA, now } = ctx;
    const otherRoot = await service.create(userA, { name: "Existing Root" });
    const rootToDelete = await service.create(userA, {
        name: "Root To Delete",
    });
    const child1 = await service.create(userA, {
        name: "Child 1",
        parentId: rootToDelete.id,
    });
    const child2 = await service.create(userA, {
        name: "Existing Root",
        parentId: rootToDelete.id,
    });

    const [doc1Id, doc2Id, doc3Id] = [
        crypto.randomUUID(),
        crypto.randomUUID(),
        crypto.randomUUID(),
    ];
    const row = (
        id: string,
        notebookId: string,
        title: string,
        currentBody: string,
        deletedAt: number | null = null,
    ) => ({
        id,
        userId: userA,
        notebookId,
        title,
        currentBody,
        createdAt: now,
        updatedAt: now,
        deletedAt,
    });

    await store.run((db) =>
        db.insert(documents).values([
            row(doc1Id, rootToDelete.id, "Active in root", "body1"),
            row(doc2Id, rootToDelete.id, "Trash in root", "body2", now),
            row(doc3Id, child1.id, "Doc in child", "body3"),
        ])
    );

    await service.delete(userA, rootToDelete.id);

    const remaining = await service.list(userA);
    assertEquals(remaining.some((n) => n.id === rootToDelete.id), false);
    assertEquals(remaining.some((n) => n.id === otherRoot.id), true);

    await store.run(async (db) => {
        const byId = new Map(
            (await db.select().from(documents).all()).map((r) => [r.id, r]),
        );
        assertEquals(byId.get(doc1Id)!.notebookId, null);
        assertEquals(byId.get(doc2Id)!.notebookId, null);
        assertEquals(byId.get(doc3Id)!.notebookId, child1.id);
    });

    const p1 = remaining.find((n) => n.id === child1.id);
    const p2 = remaining.find((n) => n.id === child2.id);
    assertObjectMatch(p1!, { parentId: null, sortOrder: 1 });
    assertObjectMatch(p2!, {
        parentId: null,
        sortOrder: 2,
        name: "Existing Root",
    });

    await assertRejects(
        () => service.delete(userA, "non-existent-id"),
        DocumentNotFoundError,
        "文件夹不存在",
    );
});
