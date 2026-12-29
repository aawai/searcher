import { test } from "vitest";
import {
    assert,
    assertEquals,
    assertNotEquals,
    assertRejects,
} from "@std/assert";
import { documentOperations } from "../../db/schema.ts";
import type {
    DocumentDto,
    DocumentOperationReceipt,
} from "../../shared/documents.ts";
import { openDocsHttp, openDocsService } from "./test-helpers.ts";
import { DocumentsService } from "./service.ts";
import { DocumentOperationConflictError } from "./operations.ts";

const lookup = (requestId: string, kind = "create") =>
    `/api/document-operations/${kind}/${requestId}`;

test("create: simultaneous retries return one ID and a stable receipt, not stale content", async () => {
    await using env = await openDocsHttp();
    const requestId = crypto.randomUUID();
    const input = { requestId, title: "旅行", body: "第一段" };
    assertEquals(await (await env.req(lookup(requestId))).json(), {
        code: 200,
        status: true,
        data: null,
    });
    const [a, b] = await Promise.all([
        env.createDoc(input),
        env.createDoc(input),
    ]);
    assertEquals(a.id, b.id);
    assertEquals(await env.listIds("/api/documents"), [a.id]);
    const receipt = { requestId, kind: "create", documentId: a.id, version: 1 };
    assertEquals(a.receipt, receipt);
    assertEquals(await env.ok(lookup(requestId)), receipt);
    assertEquals(
        await (await env.req(lookup(requestId), "GET", undefined, 1)).json(),
        { code: 200, status: true, data: null },
    );
    assertNotEquals((await env.createDoc(input, 1)).id, a.id);
    assertNotEquals(
        (await env.createDoc({ ...input, requestId: crypto.randomUUID() })).id,
        a.id,
    );
    await env.patchDoc(a.id, { version: 1, body: "另一端改过" });
    const replay = await env.createDoc(input);
    assertEquals(replay.receipt, receipt);
    assertEquals(replay.version, 2);
    assertEquals(replay.body, "另一端改过");
    assertEquals(
        await env.status("/api/documents", "POST", {
            ...input,
            body: "不同载荷",
        }),
        409,
    );
    assertEquals(
        await env.status("/api/documents", "POST", {
            ...input,
            notebookId: "other",
        }),
        409,
    );
    assertEquals(
        await env.status("/api/documents", "POST", { ...input, requestId: "" }),
        400,
    );
    await env.deleteDoc(replay);
    assertEquals(await env.status(lookup(requestId)), 404);
    assertEquals(await env.status("/api/documents", "POST", input), 404);
    assertEquals(
        await env.status(`/api/documents/${a.id}/permanent`, "DELETE"),
        200,
    );
    assertEquals(await env.status(lookup(requestId)), 404);
    assertEquals(await env.status("/api/documents", "POST", input), 404);
});

test("append: an interrupted response can be checked after service restart; same key cannot target another note", async () => {
    await using env = await openDocsService();
    const owner = "user-1";
    const first = await env.service.create(owner, { body: "A" });
    const second = await env.service.create(owner, { body: "B" });
    const update = {
        version: 1,
        body: "A\n\n摘录",
        requestId: crypto.randomUUID(),
    };
    const [one, two] = await Promise.all([
        env.service.update(owner, first.id, update),
        env.service.update(owner, first.id, update),
    ]);
    assertEquals(one.receipt, two.receipt);
    assertEquals(one.version, 2);
    const restarted = new DocumentsService(env.store);
    assertEquals(
        await restarted.operationReceipt(owner, "update", update.requestId),
        one.receipt,
    );
    const latest = await restarted.update(owner, first.id, {
        version: 2,
        body: "保留后续输入",
    });
    assertEquals(
        (await restarted.update(owner, first.id, update)).body,
        latest.body,
    );
    await assertRejects(
        () => restarted.update(owner, second.id, update),
        DocumentOperationConflictError,
    );
    assertEquals((await restarted.get(owner, second.id)).body, "B");
    const rows = await env.store.read((db) =>
        db.select().from(documentOperations),
    );
    assertEquals(rows.length, 1);
    assert(!JSON.stringify(rows).includes("摘录"));
});

test("failed creates leave no committed identity and append receipts cannot bypass ownership", async () => {
    await using env = await openDocsHttp();
    const requestId = crypto.randomUUID();
    const path = "/api/documents";
    const foreign = await env.createDoc({ body: "仅限本人" }, 1);
    const copy = { requestId, copyFromId: foreign.id, body: "保留" };
    assertEquals(await env.status(path, "POST", copy), 404);
    assertEquals(await (await env.req(lookup(requestId, "copy"))).json(), {
        code: 200,
        status: true,
        data: null,
    });
    assertEquals(await env.listIds(path), []);
    const { id } = await env.createDoc({ body: "原文" });
    const append = {
        requestId,
        version: 1,
        source: "ai",
        body: "原文\n\n接受的内容",
    };
    const dto = await env.ok<DocumentDto>(`${path}/${id}`, "PATCH", append);
    const receipt = await env.ok<DocumentOperationReceipt>(
        lookup(requestId, "update"),
    );
    assertEquals(receipt.documentId, id);
    assertEquals(receipt.version, dto.version);
    assertEquals(await env.status(`${path}/${id}`, "PATCH", append, 1), 404);
    assertEquals(
        await (
            await env.req(lookup(requestId, "update"), "GET", undefined, 1)
        ).json(),
        { code: 200, status: true, data: null },
    );
});

test("append to a moved target is refused even when its Markdown version did not change", async () => {
    await using env = await openDocsHttp();
    const folder = await env.createNb("原目录");
    const doc = await env.createDoc({ title: "行程", notebookId: folder.id });
    const position = {
        notebookId: folder.id,
        positionRevision: doc.positionRevision,
        path: [{ id: folder.id, hierarchyRevision: folder.hierarchyRevision }],
    };
    const requestId = crypto.randomUUID();
    const path = "/api/documents/" + doc.id;
    const result = await env.req(
        "/api/document-notebooks/" + folder.id,
        "PATCH",
        { name: "目录已重命名" },
    );
    assertEquals(result.status, 200);
    assertEquals(
        await env.status(path, "PATCH", {
            position,
            requestId,
            body: "原来预览的追加",
            version: doc.version,
        }),
        409,
    );
    const current = await env.ok<DocumentDto>(path);
    assertEquals(current.body, doc.body);
    assertEquals(current.version, doc.version);
    assertEquals(await (await env.req(lookup(requestId, "update"))).json(), {
        code: 200,
        status: true,
        data: null,
    });
});
