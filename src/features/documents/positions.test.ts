import { test } from "vitest";
import { assertEquals, assertObjectMatch, assertRejects } from "@std/assert";
import {
    type DocumentAssetDto,
    type DocumentDto,
    type DocumentMoveResult,
    type DocumentNotebookDto,
    type DocumentSummaryDto,
    getDocumentPosition,
    getNotebookPath,
} from "../../shared/documents.ts";
import { openDocsHttp, openDocsService } from "./test-helpers.ts";

const path = (folder: DocumentNotebookDto) =>
    getNotebookPath([folder], folder.id);
const item = (
    doc: DocumentSummaryDto,
    folders: DocumentNotebookDto[] = [],
) => ({
    id: doc.id,
    source: getDocumentPosition(doc, folders),
});

test("B09: reject stale source, anchor and ancestor even after an ABA move", async () => {
    await using env = await openDocsHttp();
    const root = await env.createNb("项目");
    const child = await env.createNb("预算", root.id);
    const peer = await env.createNb("其他");
    const doc = await env.createDoc({ title: "预算" });
    const other = await env.createDoc({ title: "预算" });
    const endpoint = `/api/documents/${doc.id}/position`;
    const fromRoot = {
        source: getDocumentPosition(doc, []),
        notebookId: peer.id,
        targetPath: path(peer),
    };
    const moved = await env.ok<DocumentSummaryDto>(endpoint, "POST", fromRoot);
    assertEquals(await env.status(endpoint, "POST", fromRoot), 409);
    await env.ok(endpoint, "POST", {
        source: getDocumentPosition(moved, [peer]),
        notebookId: null,
        targetPath: [],
    });
    assertEquals(await env.status(endpoint, "POST", fromRoot), 409);
    assertEquals(
        await env.status(`/api/documents/${other.id}/position`, "POST", {
            source: getDocumentPosition(other, []),
            notebookId: null,
            targetPath: [],
            beforeId: doc.id,
            anchorRevision: doc.positionRevision,
        }),
        409,
    );
    const target = {
        notebookId: child.id,
        targetPath: getNotebookPath([root, child], child.id),
    };
    const request = { ...target, source: getDocumentPosition(other, []) };
    const folder = `/api/document-notebooks/${root.id}`;
    for (const name of ["临时名称", root.name])
        await env.ok(folder, "PATCH", { name });
    assertEquals(
        await env.status(
            `/api/documents/${other.id}/position`,
            "POST",
            request,
        ),
        409,
    );
    const notebooks = await env.ok<DocumentNotebookDto[]>(
        "/api/document-notebooks",
    );
    const frozen = getNotebookPath(notebooks, child.id);
    const childMove = `/api/document-notebooks/${child.id}/move`;
    const away = await env.ok<DocumentNotebookDto>(childMove, "POST", {
        sourcePath: frozen,
        parentId: peer.id,
        targetPath: path(peer),
    });
    const parent = notebooks.find((n) => n.id === root.id)!;
    await env.ok(childMove, "POST", {
        sourcePath: getNotebookPath([peer, away], child.id),
        parentId: root.id,
        targetPath: path(parent),
    });
    assertEquals(
        await env.status(`/api/documents/${other.id}/position`, "POST", {
            ...request,
            targetPath: frozen,
        }),
        409,
    );
    assertObjectMatch(await env.ok<DocumentDto>(`/api/documents/${doc.id}`), {
        version: doc.version,
        updatedAt: doc.updatedAt,
        positionRevision: doc.positionRevision + 2,
    });
    assertEquals(await env.listIds("/api/documents?scope=uncategorized"), [
        doc.id,
        other.id,
    ]);
});

test("folder order and anchors reject stale hierarchy snapshots without touching children", async () => {
    await using env = await openDocsHttp();
    const source = await env.createNb("甲");
    const anchor = await env.createNb("乙");
    const doc = await env.createDoc({ notebookId: source.id });
    const frozen = {
        parentId: null,
        targetPath: [],
        sourcePath: path(source),
        beforeId: anchor.id,
        anchorRevision: anchor.hierarchyRevision,
    };
    const reorder = {
        parentId: null,
        targetPath: [],
        ids: [anchor.id, source.id],
        revisions: [...path(source), ...path(anchor)],
    };
    const endpoint = "/api/document-notebooks/reorder";
    assertEquals(await env.status(endpoint, "PUT", reorder), 200);
    assertEquals(await env.status(endpoint, "PUT", reorder), 409);
    assertEquals(
        await env.status(
            `/api/document-notebooks/${source.id}/move`,
            "POST",
            frozen,
        ),
        409,
    );
    const after = await env.ok<DocumentNotebookDto[]>(
        "/api/document-notebooks",
    );
    assertEquals(
        after.map((folder) => folder.id),
        reorder.ids,
    );
    assertEquals(await env.ok<DocumentDto>(`/api/documents/${doc.id}`), doc);
    const stale = {
        source: getDocumentPosition(doc, [source]),
        notebookId: null,
        targetPath: [],
    };
    assertEquals(
        await env.status(`/api/documents/${doc.id}/position`, "POST", stale),
        409,
    );
});

test("batch validates all items before moving, never reorders successes on retry, preserves assets and history", async () => {
    await using env = await openDocsHttp();
    const target = await env.createNb("目标");
    const foreign = await env.createDoc({}, 1);
    const a = await env.createDoc({ title: "甲", isFavorite: true });
    const b = await env.createDoc({ title: "乙" });
    const c = await env.createDoc({ title: "丙", notebookId: target.id });
    const endpoint = `/api/documents/${a.id}`;
    const form = new FormData();
    const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0]);
    form.set(
        "file",
        new File([bytes], "bundle.zip", { type: "application/zip" }),
    );
    const asset = await env.ok<DocumentAssetDto>(
        `${endpoint}/assets`,
        "POST",
        form,
    );
    const saved = await env.patchDoc(a.id, {
        version: a.version,
        body: `[[乙]]\n[bundle.zip](asset://${asset.assetId} "attachment")`,
    });
    const snapshot = () =>
        Promise.all(
            ["versions", "backlinks", "assets"].map((key) =>
                env.ok(`${endpoint}/${key}`),
            ),
        );
    const before = await snapshot();
    const batch = {
        notebookId: target.id,
        targetPath: path(target),
        items: [item(a), item(b), item(c, [target]), item(foreign)],
    };
    const list = `/api/documents?scope=notebook&notebookId=${target.id}`;
    const stale = await env.ok<DocumentSummaryDto>(
        `/api/documents/${b.id}/position`,
        "POST",
        {
            source: getDocumentPosition(b, []),
            notebookId: null,
            targetPath: [],
        },
    );
    const send = (items: typeof batch.items) =>
        env.ok<DocumentMoveResult[]>("/api/document-positions", "POST", {
            ...batch,
            items,
        });
    assertEquals(
        await env.status("/api/document-positions", "POST", {
            ...batch,
            items: [item(a), item(a)],
        }),
        400,
    );
    assertEquals(await env.listIds(list), [c.id]);
    const result = await send(batch.items);
    assertEquals(
        result.map((r) => r.status),
        ["moved", "failed", "moved", "skipped"],
    );
    assertEquals(await env.listIds(list), [a.id, c.id]);
    const [retry] = await send([item(stale)]);
    assertEquals(retry.status, "moved");
    assertEquals(await env.listIds(list), [b.id, a.id, c.id]);
    assertEquals(
        (await send(batch.items)).map((r) => r.status),
        ["failed", "failed", "failed", "skipped"],
    );
    assertEquals(await env.listIds(list), [b.id, a.id, c.id]);
    assertEquals(await snapshot(), before);
    assertEquals(
        new Uint8Array(
            await (
                await env.req(`${endpoint}/assets/${asset.assetId}`)
            ).arrayBuffer(),
        ),
        bytes,
    );
    assertEquals(
        await env.status(
            `${endpoint}/assets/${asset.assetId}`,
            "GET",
            undefined,
            1,
        ),
        404,
    );
    assertEquals(await env.ok<DocumentDto>(endpoint), {
        ...saved,
        notebookId: target.id,
        notebookName: target.name,
        positionRevision: saved.positionRevision + 1,
    });
    const fresh = await env.createDoc();
    await env.req(`/api/document-notebooks/${target.id}`, "DELETE");
    await env.createNb(target.name);
    assertEquals((await send([item(fresh)]))[0].status, "failed");
    assertEquals(
        (await env.ok<DocumentDto>(endpoint)).positionRevision,
        saved.positionRevision + 2,
    );
});

test("interrupted batch rolls back earlier items and publishes no partial position change", async () => {
    await using ctx = await openDocsService();
    const user = "user-1";
    const first = await ctx.service.create(user, { title: "before" });
    const second = await ctx.service.create(user, { title: "interrupt" });
    await ctx.store.exclusiveNative((db) => {
        db.exec(`CREATE TRIGGER interrupt_move BEFORE UPDATE OF position_revision ON documents
            WHEN old.title = 'interrupt' BEGIN SELECT RAISE(ABORT, 'interrupted'); END`);
        return Promise.resolve();
    });
    const notebookId = "nb-u1-1";
    const input = {
        items: [item(first), item(second)],
        notebookId,
        targetPath: [{ id: notebookId, hierarchyRevision: 1 }],
    };
    const events: Array<[string, number, number | undefined]> = [];
    ctx.service.events.on(user, (event) => {
        events.push([event.documentId, event.version, event.positionRevision]);
    });
    await assertRejects(() => ctx.service.moveBatch(user, input));
    assertEquals(await ctx.service.get(user, first.id), first);
    assertEquals(await ctx.service.get(user, second.id), second);
    await ctx.store.exclusiveNative((db) => {
        db.exec("DROP TRIGGER interrupt_move");
        return Promise.resolve();
    });
    await ctx.service.moveBatch(user, input);
    assertEquals(await ctx.listIds({ type: "notebook", notebookId }), [
        first.id,
        second.id,
    ]);
    await ctx.service.position(user, first.id, {
        source: {
            notebookId,
            positionRevision: first.positionRevision + 1,
            path: input.targetPath,
        },
        notebookId: null,
        targetPath: [],
    });
    assertEquals(events, [
        [first.id, first.version, first.positionRevision + 1],
        [second.id, second.version, second.positionRevision + 1],
        [first.id, first.version, first.positionRevision + 2],
    ]);
});
