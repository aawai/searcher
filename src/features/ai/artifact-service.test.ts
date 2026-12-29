import { Hono } from "hono";
import { responseMiddleware } from "../../internal/hono/middleware/response.ts";
import { Routes } from "../../internal/hono/routes.ts";
import type { AppEnv, AppDeps } from "../../serve/env.ts";
import { registerArtifactRoutes } from "./artifact.route.ts";
import { AiService } from "./service.ts";
import { expect, test } from "vitest";
import type { DatabaseStore } from "../../db/database.ts";
import type { ArtifactWrite } from "../../shared/ai/artifacts.ts";
import { DocumentsService } from "../documents/service.ts";
import {
    ArtifactService,
    recordDocumentReferences,
} from "./artifact-service.ts";
import {
    withAiTestStore,
    TEST_KEY,
    TEST_USER,
    SECOND_USER,
    ADMIN_USER,
} from "./test-helpers.ts";

const user = TEST_USER.id;
function fixture(
    run: (
        store: DatabaseStore,
        service: ArtifactService,
        docs: DocumentsService,
    ) => Promise<void>,
) {
    return withAiTestStore(async (store) => {
        await store.nativeTransaction((db) => {
            db.prepare(
                "INSERT INTO ai_spaces(id,user_id,name,created_at,updated_at) VALUES('space',?,'项目',1,1)",
            ).run(user);
            db.prepare(
                "INSERT INTO ai_conversations(id,user_id,title,space_id,created_at,updated_at) VALUES('thread',?,'评审','space',1,1)",
            ).run(user);
            db.exec(
                "INSERT INTO ai_messages(id,conversation_id,role,content,created_at) VALUES ('question','thread','user','问题',1),('reply','thread','assistant','建议',2)",
            );
        });
        const docs = new DocumentsService(store);
        await run(store, new ArtifactService(store, docs), docs);
    });
}
const create: ArtifactWrite = {
    requestId: "new",
    messageId: "reply",
    body: "建议",
    target: { mode: "create", title: "报告" },
};
test("成果：并发重复提交只写一次；版本冲突后保留对端修改，恢复精确的写前版本", () =>
    fixture(async (_store, service, docs) => {
        const [first, again] = await Promise.all([
            service.save(user, create),
            service.save(user, create),
        ]);
        expect(first).toEqual(again);
        const { documentId } = first;
        expect(
            (await docs.list(user, { scope: { type: "all" } })).items.map(
                (row) => row.id,
            ),
        ).toEqual([documentId]);
        const append: ArtifactWrite = {
            ...create,
            requestId: "append",
            target: {
                mode: "append",
                documentId,
                expectedVersion: first.version,
            },
        };
        await docs.update(user, documentId, {
            version: first.version,
            body: "另一设备",
        });
        await expect(service.save(user, append)).rejects.toMatchObject({
            statusCode: 409,
        });
        expect((await docs.get(user, documentId)).body).toBe("另一设备");
        const refreshed: ArtifactWrite = {
            ...append,
            target: { mode: "append", documentId, expectedVersion: 2 },
        };
        const [a, b] = await Promise.all([
            service.save(user, refreshed),
            service.save(user, refreshed),
        ]);
        expect(a).toEqual(b);
        expect((await docs.get(user, documentId)).body).toBe(
            "另一设备\n\n---\n\n建议",
        );
        await expect(
            service.save(user, { ...refreshed, body: "重用旧键" }),
        ).rejects.toMatchObject({ statusCode: 409 });
        const restored = await docs.restoreVersion(
            user,
            documentId,
            2,
            a.version,
        );
        expect(restored.body).toBe("另一设备");
        await service.save(user, refreshed);
        expect((await docs.get(user, documentId)).body).toBe("另一设备");
        const next = await service.save(user, {
            ...create,
            body: "批准版",
            requestId: "replace",
            target: {
                mode: "replace",
                documentId,
                expectedVersion: restored.version,
            },
        });
        expect((await docs.get(user, next.documentId)).body).toBe("批准版");
    }));

test("成果：关系与正文一起回滚；严格证据未通过、临时、撤销授权与他人不可反查", () =>
    fixture(async (store, service, docs) => {
        const changeContext = (context: unknown) =>
            store.nativeTransaction((db) =>
                db
                    .prepare(
                        "UPDATE ai_messages SET context_json=? WHERE id='reply'",
                    )
                    .run(context ? JSON.stringify(context) : null),
            );
        await changeContext({ mode: "strict", verification: "pending" });
        await expect(service.save(user, create)).rejects.toMatchObject({
            statusCode: 409,
        });
        await changeContext({
            mode: "normal",
            references: [{ type: "document", id: "removed" }],
        });
        await expect(service.save(user, create)).rejects.toMatchObject({
            statusCode: 404,
        });
        expect(
            (await docs.list(user, { scope: { type: "all" } })).items,
        ).toEqual([]);
        await changeContext(null);
        const { documentId, version } = await service.save(user, create);
        await store.nativeTransaction((db) =>
            recordDocumentReferences(
                db,
                user,
                "question",
                [
                    { documentId, version },
                    { documentId, version },
                ],
                10,
            ),
        );
        const links = await service.list(user, { documentId });
        expect(
            links.map((row) => row.kind).sort((a, b) => a.localeCompare(b)),
        ).toEqual(["answer", "artifact", "reference"]);
        expect(links.find((row) => row.kind === "answer")).toMatchObject({
            messageId: "reply",
            conversationId: "thread",
            version,
        });
        expect(
            await service.list(user, { messageId: "question" }),
        ).toMatchObject([{ documentId, version }]);
        for (const other of [SECOND_USER.id, ADMIN_USER.id]) {
            await expect(service.save(other, create)).rejects.toMatchObject({
                statusCode: 404,
            });
            await expect(
                service.list(other, { documentId }),
            ).rejects.toMatchObject({ statusCode: 404 });
            await expect(
                service.list(other, { spaceId: "space" }),
            ).rejects.toMatchObject({ statusCode: 404 });
            expect(await service.list(other, { messageId: "reply" })).toEqual(
                [],
            );
            await expect(
                service.unlink(other, links[0].id, version),
            ).rejects.toMatchObject({ statusCode: 404 });
        }
        await store.nativeTransaction((db) =>
            db.exec(
                "UPDATE ai_conversations SET history_enabled=0,space_id=NULL",
            ),
        );
        expect(
            (await service.list(user, { documentId })).map((row) => row.kind),
        ).toEqual(["artifact"]);
        await store.nativeTransaction((db) =>
            db.exec(
                "UPDATE ai_conversations SET history_enabled=1,deleted_at=1",
            ),
        );
        expect(await service.list(user, { messageId: "reply" })).toEqual([]);
        await expect(service.save(user, create)).rejects.toMatchObject({
            statusCode: 404,
        });
        await store.nativeTransaction((db) =>
            db.exec("UPDATE documents SET is_locked=1"),
        );
        await expect(service.list(user, { documentId })).rejects.toMatchObject({
            statusCode: 423,
        });
        expect(await service.list(user, { spaceId: "space" })).toEqual([]);
    }));

test("成果：移除空间决策不会删除正文、收藏或其他关系", () =>
    fixture(async (_store, service, docs) => {
        const doc = await docs.create(user, { body: "决定", isFavorite: true });
        const mark = {
            documentId: doc.id,
            expectedVersion: doc.version,
            spaceId: "space",
            kind: "decision",
        } as const;
        const link = await service.mark(user, mark);
        expect(await service.mark(user, mark)).toEqual(link);
        await service.mark(user, { ...mark, kind: "artifact" });
        await service.unlink(user, link.id, doc.version);
        expect(
            (await service.list(user, { spaceId: "space" })).map(
                (row) => row.kind,
            ),
        ).toEqual(["artifact"]);
        expect(await docs.get(user, doc.id)).toMatchObject({
            body: "决定",
            isFavorite: true,
            version: doc.version,
        });
    }));

test("成果：引用的材料撤权后不再返回回答入口；临时授权到期不能再另存", () =>
    fixture(async (store, service, docs) => {
        const origin = await docs.create(user, { body: "内部材料" });
        await store.nativeTransaction((db) =>
            db
                .prepare("UPDATE ai_messages SET parts_json=? WHERE id='reply'")
                .run(
                    JSON.stringify([
                        {
                            type: "sources",
                            sources: [
                                { type: "document", documentId: origin.id },
                            ],
                        },
                    ]),
                ),
        );
        const receipt = await service.save(user, create);
        const lookup = () =>
            service.list(user, { documentId: receipt.documentId });
        expect((await lookup()).some((l) => l.messageId === "reply")).toBe(
            true,
        );
        await docs.softDelete(user, origin.id, origin.version);
        expect((await lookup()).some((l) => l.messageId === "reply")).toBe(
            false,
        );
        await expect(
            service.save(user, { ...create, requestId: "no-access" }),
        ).rejects.toMatchObject({ statusCode: 404 });
        await store.nativeTransaction((db) =>
            db.exec(
                "UPDATE ai_messages SET parts_json=NULL; UPDATE ai_conversations SET history_enabled=0,space_id=NULL",
            ),
        );
        await expect(
            service.save(user, { ...create, requestId: "no-lease" }),
        ).rejects.toMatchObject({ statusCode: 404 });
        await store.nativeTransaction((db) =>
            db
                .prepare(
                    "INSERT INTO ai_temporary_leases(id,conversation_id,user_id,expires_at) VALUES('lease','thread',?,?)",
                )
                .run(user, Date.now() + 60000),
        );
        const saved = await service.save(user, {
            ...create,
            requestId: "temp",
        });
        expect(
            (await service.list(user, { documentId: saved.documentId })).map(
                (row) => row.kind,
            ),
        ).toEqual(["artifact"]);
    }));

test("成果路由：写入和移除带版本校验，非所有者不能重放请求", () =>
    fixture(async (store, _service, docs) => {
        const app = new Hono<AppEnv>();
        app.use("*", responseMiddleware);
        const routes = new Routes<AppEnv>();
        let viewer = TEST_USER;
        registerArtifactRoutes(
            routes,
            { store, origin: "http://localhost", auth: {} as AppDeps["auth"] },
            new AiService({ store, encryptionKey: TEST_KEY }),
        );
        routes.mount(app, [
            async (c, next) => {
                c.set("user", viewer);
                await next();
            },
        ]);
        const request = (path: string, method: string, body: unknown) =>
            app.request("/api/ai/artifacts" + path, {
                method,
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body),
            });
        const made = await request("", "POST", create);
        expect(made.status).toBe(200);
        const {
            data: { documentId },
        } = await made.json();
        const response = await app.request("/api/ai/artifacts?spaceId=space");
        const { data: links } = await response.json();
        expect(links).toMatchObject([
            { documentId, kind: "artifact", currentVersion: 1 },
        ]);
        const path = "/" + links[0].id;
        expect(
            (await request(path, "DELETE", { expectedVersion: 2 })).status,
        ).toBe(409);
        expect(
            (await request(path, "DELETE", { expectedVersion: 1 })).status,
        ).toBe(200);
        expect((await docs.get(user, documentId)).body).toBe("建议");
        const appended = await request("", "POST", {
            ...create,
            requestId: "append",
            target: { documentId, mode: "append", expectedVersion: 1 },
        });
        const { data: receipt } = await appended.json();
        const undo = { receiptId: receipt.receiptId, expectedVersion: receipt.version };
        viewer = ADMIN_USER;
        expect((await request("/undo", "POST", undo)).status).toBe(404);
        viewer = TEST_USER;
        expect((await request("/undo", "POST", undo)).status).toBe(200);
        expect((await docs.get(user, documentId)).body).toBe("建议");
        const remaining = await app.request("/api/ai/artifacts?spaceId=space");
        expect((await remaining.json()).data).toEqual([]);
        viewer = ADMIN_USER;
        expect((await request("", "POST", create)).status).toBe(404);
    }));

test("撤销按回执恢复原成果版本和时间，保留独立关联，拒绝越权和过期版本", () =>
    fixture(async (_store, service, docs) => {
        const { documentId, version } = await service.save(user, create);
        const before = await service.list(user, { documentId });
        const receipt = await service.save(user, {
            ...create, requestId: "append", body: "追加",
            target: { mode: "append", documentId, expectedVersion: version },
        });
        const undo = { receiptId: receipt.receiptId, expectedVersion: receipt.version };
        const decision = await service.mark(user, {
            documentId, expectedVersion: receipt.version, spaceId: "space", kind: "decision",
        });
        await expect(service.undo(SECOND_USER.id, undo)).rejects.toMatchObject({ statusCode: 404 });
        await expect(service.undo(user, { ...undo, expectedVersion: version })).rejects.toMatchObject({ statusCode: 409 });
        const restored = await service.undo(user, undo);
        expect(restored.body).toBe(create.body);
        const after = await service.list(user, { documentId });
        expect(after).toHaveLength(before.length + 1);
        expect(after).toContainEqual(expect.objectContaining({ id: decision.id, kind: "decision" }));
        for (const link of before) {
            expect(after).toContainEqual({ ...link, currentVersion: restored.version });
        }
        await expect(service.undo(user, undo)).rejects.toMatchObject({ statusCode: 409 });
        expect((await docs.get(user, documentId)).version).toBe(restored.version);
    }));

test("撤销替换原子回滚；不误删同空间独立重建的成果", () =>
    fixture(async (store, service, docs) => {
        const doc = await docs.create(user, { body: "原文" });
        const filter = { documentId: doc.id };
        const receipt = await service.save(user, {
            ...create, target: { ...filter, mode: "replace", expectedVersion: doc.version },
        });
        const undo = { receiptId: receipt.receiptId, expectedVersion: receipt.version };
        const links = await service.list(user, filter);
        await store.nativeTransaction((db) => db.exec(
            "CREATE TRIGGER fail_undo BEFORE DELETE ON ai_artifact_links BEGIN SELECT RAISE(ABORT,'rollback'); END",
        ));
        await expect(service.undo(user, undo)).rejects.toThrow();
        expect((await docs.get(user, doc.id)).body).toBe(create.body);
        expect(await service.list(user, filter)).toEqual(links);
        await store.nativeTransaction((db) => db.exec("DROP TRIGGER fail_undo"));
        await service.unlink(user, links.find((link) => link.kind === "artifact")!.id, receipt.version);
        const mark = await service.mark(user, {
            ...filter, spaceId: "space", expectedVersion: receipt.version, kind: "artifact",
        });
        expect((await service.undo(user, undo)).body).toBe("原文");
        expect(await service.list(user, filter)).toMatchObject([{ id: mark.id }]);
    }));

test.each(["message", "inherit", "legacy"])("间接引用 %s 在文档锁定后禁止另存并隐藏回答反链", (edge) =>
    fixture(async (store, service, docs) => {
        const doc = await docs.create(user, { body: "来源" });
        await store.nativeTransaction((db) => {
            db.prepare(`INSERT INTO ai_messages(id,conversation_id,role,content,context_json,parts_json,created_at)
                VALUES('ancestor','thread','assistant','分析',?,?,1)`).run(
                edge === "legacy" ? null : JSON.stringify({ references: [{ type: "document", id: doc.id, version: doc.version }] }),
                edge === "legacy" ? JSON.stringify([{ type: "sources", sources: [{ type: "document", documentId: doc.id }] }]) : null,
            );
            db.prepare("UPDATE ai_messages SET context_json=? WHERE id='reply'").run(JSON.stringify(
                edge === "message" ? { references: [{ type: "message", id: "ancestor", conversationId: "thread" }] }
                    : { summary: true, inheritedAnswerIds: ["ancestor"] },
            ));
        });
        const { documentId } = await service.save(user, create);
        expect(await service.list(user, { messageId: "reply" })).toMatchObject([{ documentId }]);
        await store.nativeTransaction((db) => db.prepare("UPDATE documents SET is_locked=1 WHERE id=?").run(doc.id));
        expect(await service.list(user, { messageId: "reply" })).toEqual([]);
        expect(await service.list(user, { documentId })).toMatchObject([{ kind: "artifact", messageId: null }]);
        await expect(service.save(user, { ...create, requestId: "second" })).rejects.toMatchObject({ statusCode: 404 });
    }));
