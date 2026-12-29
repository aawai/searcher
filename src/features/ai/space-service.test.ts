import { test, expect, vi } from "vitest";
import { Hono } from "hono";
import { Routes } from "@internal/hono/routes.ts";
import { responseMiddleware } from "@internal/hono/middleware/response.ts";
import type { AppEnv, AppDeps } from "../../serve/env.ts";
import type { DatabaseStore } from "../../db/database.ts";
import {
    withAiTestStore,
    TEST_USER,
    SECOND_USER,
    ADMIN_USER,
    TEST_KEY,
} from "./test-helpers.ts";
import { DocumentsService } from "../documents/service.ts";
import { requireBranch } from "./branch.ts";
import { resolveReference, saveBackground } from "./context-references.ts";
import { sourceDigest } from "./source-service.ts";
import { ReplayAccess } from "./replay-access.ts";
import type { ContextReference, MessageContext } from "@shared/ai/context.ts";
import { AiService } from "./service.ts";
import { registerSpaceRoutes } from "./space.route.ts";
import {
    AiSpaceService,
    activeMemoryVersions,
    checkHistoryAnchors,
    requireSpace,
    requireSpaceNative,
    resolveSpaceContext,
    markMemoriesUsed,
} from "./space-service.ts";
import { aiEventStream, publishAiChange } from "./ai-events.ts";

const owner = TEST_USER.id;
async function setup(store: DatabaseStore) {
    const service = new AiSpaceService(store);
    const space = await service.create(owner, {
        name: "旅行",
        instruction: "按日期整理",
    });
    const other = await service.create(owner, { name: "旅行" });
    await store.nativeTransaction((db) => {
        const conversation = db.prepare(
            "INSERT INTO ai_conversations(id,user_id,title,history_enabled,space_id,created_at,updated_at) VALUES(?,?,?,?,?,1,1)",
        );
        for (const id of ["first", "second"])
            conversation.run(id, owner, id, 1, space.id);
        conversation.run("outside", owner, "同名", 1, other.id);
        conversation.run("temp", owner, "临时", 0, null);
        const message = db.prepare(
            "INSERT INTO ai_messages(id,conversation_id,role,content,projection,created_at) VALUES(?,?,?,?,?,1)",
        );
        for (const id of ["first", "second", "temp", "outside"])
            message.run(id + "-m", id, "user", "敏感原文", "预算 " + id);
        message.run("legacy", "second", "user", "预算 未投影", null);
        message.run(
            "excluded",
            "second",
            "assistant",
            "预算 排除",
            "预算 排除",
        );
        db.prepare("UPDATE ai_messages SET excluded=1 WHERE id=?").run(
            "excluded",
        );
        db.prepare(
            "INSERT INTO ai_conversation_contexts(conversation_id,summary_json,updated_at) VALUES(?,?,1)",
        ).run("first", "old");
    });
    return { service, space, other };
}

test("逐项移除失效固定背景时保留其他快照，但不能使用或改写失效项", () =>
    withAiTestStore(async (store) => {
        await setup(store);
        const docs = new DocumentsService(store);
        const pins: ContextReference[] = [];
        for (const title of ["甲", "乙", "丙"]) {
            const doc = await docs.create(owner, { title, body: title + "条款" });
            pins.push({ type: "document" as const, id: doc.id, version: doc.version, policy: "snapshot" as const });
        }
        await store.nativeTransaction((db) => {
            const save = (references: typeof pins) => {
                const branch = requireBranch(db, owner, "second");
                return saveBackground(db, owner, "second", {
                    references, expectedRevision: branch.revision,
                    expectedBranchRevision: branch.branchRevision,
                }, Date.now());
            };
            save(pins);
            db.prepare("UPDATE documents SET is_locked=1 WHERE id IN (?,?)").run(pins[0].id, pins[1].id);
            expect(() => save([{ ...pins[1], policy: "snapshot", version: 99 }, pins[2]])).toThrow();
            expect(save(pins.slice(1)).references).toEqual(pins.slice(1));
            expect(() => resolveReference(db, owner, "second", pins[1])).toThrow();
            expect(save(pins.slice(2)).references).toEqual([pins[2]]);
            expect(db.prepare("SELECT document_id FROM ai_document_snapshots WHERE conversation_id='second'").all())
                .toEqual([{ document_id: pins[2].id }]);
        });
    }));

test("private spaces check owner before revisions and counts; stale delete rolls back and detaches without rewriting messages", () =>
    withAiTestStore(async (store) => {
        const { service, space, other } = await setup(store);
        await service.remember(owner, {
            scope: "space",
            spaceId: space.id,
            topic: "交通",
            content: "铁路",
        });
        for (const user of [SECOND_USER, ADMIN_USER]) {
            expect(await service.list(user.id)).toEqual([]);
            await expect(
                store.read((db) => requireSpace(db, user.id, space.id, 999)),
            ).rejects.toMatchObject({ statusCode: 404 });
            await expect(
                service.update(user.id, space.id, 999, { name: "覆盖" }),
            ).rejects.toMatchObject({ statusCode: 404 });
            await expect(
                service.listMemories(user.id, space.id),
            ).rejects.toMatchObject({ statusCode: 404 });
        }
        const impact = await service.impact(owner, space.id);
        expect(impact).toMatchObject({
            sourceCount: 0,
            memoryCount: 1,
            conversationCount: 2,
        });
        expect(await service.list(owner)).toContainEqual(
            expect.objectContaining({
                conversationCount: 2,
                sourceCount: 0,
                memoryCount: 1,
                id: space.id,
            }),
        );
        await expect(
            service.remove(owner, space.id, 1, "stale"),
        ).rejects.toMatchObject({ statusCode: 409 });
        const changed = await service.update(owner, space.id, 1, {
            instruction: "只列预算",
        });
        await expect(
            service.remove(owner, space.id, 1, impact.token),
        ).rejects.toMatchObject({ statusCode: 409 });
        expect(await service.listMemories(owner, space.id)).toMatchObject([
            { content: "铁路" },
        ]);
        await service.remove(
            owner,
            space.id,
            changed.revision,
            (await service.impact(owner, space.id)).token,
        );
        await store.nativeTransaction((db) => {
            expect(() => requireSpaceNative(db, owner, space.id)).toThrow();
            expect(
                db
                    .prepare(
                        "SELECT space_id,revision FROM ai_conversations WHERE id='first'",
                    )
                    .get(),
            ).toMatchObject({ space_id: null, revision: 1 });
            expect(
                db
                    .prepare(
                        "SELECT content FROM ai_messages WHERE id='first-m'",
                    )
                    .get()?.content,
            ).toBe("敏感原文");
            expect(
                db
                    .prepare(
                        "SELECT space_id FROM ai_conversations WHERE id='outside'",
                    )
                    .get()?.space_id,
            ).toBe(other.id);
        });
    }));

test("同名空间之间移动、独立与临时两步转换：旧修订不能夺回归属，拒绝后仍可找回原文", () =>
    withAiTestStore(async (store) => {
        const { service: spaces, space, other } = await setup(store);
        const chat = new AiService({ store, encryptionKey: TEST_KEY });
        const move = (
            revision: number,
            target: { id: string; revision: number } | null,
        ) =>
            chat.updateConversation(owner, "first", {
                expectedRevision: revision,
                spaceId: target?.id ?? null,
                expectedSpaceRevision: target?.revision,
            });
        const counts = async () => {
            const rows = await spaces.list(owner);
            return [space, other].map(
                ({ id }) =>
                    rows.find((row) => row.id === id)?.conversationCount,
            );
        };
        expect(await move(0, other)).toMatchObject({
            spaceId: other.id,
            revision: 1,
        });
        await expect(move(0, space)).rejects.toMatchObject({ statusCode: 409 });
        expect(await counts()).toEqual([1, 2]);
        expect(await move(1, null)).toMatchObject({
            spaceId: null,
            revision: 2,
        });
        expect(await counts()).toEqual([1, 1]);
        expect(await move(2, space)).toMatchObject({
            spaceId: space.id,
            revision: 3,
        });
        await expect(
            chat.updateConversation(owner, "first", {
                historyEnabled: false,
                expectedRevision: 3,
            }),
        ).rejects.toMatchObject({ statusCode: 409 });
        expect(await counts()).toEqual([2, 1]);
        const temp = await chat.updateConversation(owner, "first", {
            historyEnabled: false,
            confirmTemporary: true,
            expectedRevision: 3,
        });
        expect(temp).toMatchObject({
            spaceId: null,
            historyEnabled: false,
            revision: 4,
        });
        expect(await counts()).toEqual([1, 1]);
        expect(
            (await chat.listConversations(owner)).some((c) => c.id === "first"),
        ).toBe(false);
        await expect(move(4, other)).rejects.toMatchObject({ statusCode: 409 });
        await expect(
            chat.updateConversation(owner, "first", {
                historyEnabled: true,
                spaceId: other.id,
                expectedRevision: 4,
                expectedSpaceRevision: other.revision,
            }),
        ).rejects.toMatchObject({ statusCode: 409 });
        await chat.updateConversation(owner, "first", {
            historyEnabled: true,
            expectedRevision: 4,
        });
        const renamed = await spaces.update(owner, other.id, other.revision, {
            name: "改名",
        });
        await expect(move(5, other)).rejects.toMatchObject({ statusCode: 409 });
        expect(await chat.listConversations(owner)).toContainEqual(
            expect.objectContaining({
                id: "first",
                historyEnabled: true,
                spaceId: null,
                revision: 5,
            }),
        );
        await move(5, renamed);
        await expect(
            chat.purgeTemporaryConversation(
                owner,
                "first",
                temp.temporaryLease!.id,
            ),
        ).rejects.toMatchObject({ statusCode: 404 });
        const restored = await chat.getConversation(owner, "first");
        expect(restored.conversation.spaceId).toBe(other.id);
        expect(restored.messages).toMatchObject([
            { id: "first-m", content: "敏感原文" },
        ]);
        expect(await counts()).toEqual([1, 2]);
    }));

test("cross-conversation retrieval explicitly enabled, projection-only, owner-scoped and invalidated on revocation", () =>
    withAiTestStore(async (store) => {
        const { service, space } = await setup(store);
        const resolve = (strict = false) =>
            store.read((db) =>
                resolveSpaceContext(db, owner, {
                    conversationId: "first",
                    spaceId: space.id,
                    query: "预算",
                    strict,
                }),
            );
        expect(await resolve()).toMatchObject({
            space: { instruction: "按日期整理" },
            history: [],
        });
        await service.update(owner, space.id, 1, { historySearch: true });
        const authorized = await resolve();
        expect(authorized.history).toEqual([
            {
                conversationId: "second",
                messageId: "second-m",
                text: "预算 second",
                digest: sourceDigest("预算 second"),
            },
        ]);
        expect(await resolve(true)).toMatchObject({
            space: null,
            history: [],
            memories: [],
        });
        await store.nativeTransaction((db) => {
            db.prepare(
                "UPDATE ai_messages SET content='已撤销' WHERE id='second-m'",
            ).run();
        });
        expect((await resolve()).history).toEqual([]);
        await service.update(owner, space.id, 2, { historySearch: false });
        const revoked = await resolve();
        expect(revoked.history).toEqual([]);
        expect(revoked.fingerprint).not.toBe(authorized.fingerprint);
        await expect(
            store.read((db) =>
                resolveSpaceContext(db, owner, {
                    spaceId: space.id,
                    conversationId: "outside",
                }),
            ),
        ).rejects.toMatchObject({ statusCode: 404 });
    }));

test("历史锚点覆盖摘录以外的修订，旧锚点不可复用", () =>
    withAiTestStore(async (store) => {
        const { service, space } = await setup(store);
        await service.update(owner, space.id, 1, { historySearch: true });
        const projection = "编号 " + "甲".repeat(500) + "周一";
        await store.nativeTransaction((db) => {
            db.prepare("UPDATE ai_messages SET projection=?,content=? WHERE id='second-m'").run(projection, projection);
        });
        const { history } = await store.read((db) => resolveSpaceContext(db, owner, {
            spaceId: space.id, conversationId: "first", query: "编号",
        }));
        expect(history[0].text).not.toContain("周一");
        expect(history[0].digest).toBe(sourceDigest(projection));
        await store.nativeTransaction((db) => {
            const context = {
                historyIds: ["second-m"], historyAnchors: history, memories: [],
            };
            const check = () => checkHistoryAnchors(db, owner, space.id, context);
            check();
            db.prepare("UPDATE ai_messages SET projection=?,content=? WHERE id='second-m'")
                .run(projection.replace("周一", "周二"), projection.replace("周一", "周二"));
            expect(check).toThrow("内容不存在");
        });
    }));

test("Unicode 同主题替换与重新启用使用一致的比较规则", () =>
    withAiTestStore(async (store) => {
        const { service } = await setup(store);
        const draft = { scope: "global", topic: "École", content: "旧" } as const;
        const initial = await service.remember(owner, draft);
        const updated = { ...draft, topic: "école", content: "新" };
        await expect(service.remember(owner, updated)).rejects.toMatchObject({ statusCode: 409 });
        const replaced = await service.remember(owner, { ...updated, replace: { id: initial.id, revision: 1 } });
        await service.changeMemory(owner, replaced.id, { enabled: false, expectedRevision: 1 }, 1);
        await service.remember(owner, draft);
        await expect(service.changeMemory(owner, replaced.id, { enabled: true, expectedRevision: 2 }, 2))
            .rejects.toMatchObject({ statusCode: 409 });
    }));

test("explicit replacement is revision-bound, scoped, revocable, traceable and skipped on expiry", () =>
    withAiTestStore(async (store) => {
        const { service, space } = await setup(store);
        const now = Date.now();
        const resolve = (excludeMemoryIds: string[] = [], time = now) =>
            store.read((db) =>
                resolveSpaceContext(db, owner, {
                    spaceId: space.id,
                    conversationId: "first",
                    excludeMemoryIds,
                    now: time,
                }),
            );
        const draft = {
            scope: "space",
            spaceId: space.id,
            topic: "饮食",
            content: "素食",
            sourceMessageId: "second-m",
            expiresAt: now + 60000,
        } as const;
        for (const sourceMessageId of [
            "outside-m",
            "temp-m",
            "excluded",
            "legacy",
        ])
            await expect(
                service.remember(owner, { ...draft, sourceMessageId }),
            ).rejects.toMatchObject({ statusCode: 404 });
        await expect(
            service.remember(owner, {
                scope: "conversation",
                conversationId: "temp",
                topic: "决定",
                content: "临时",
            }),
        ).rejects.toMatchObject({ statusCode: 404 });
        const first = await service.remember(owner, draft);
        await expect(service.remember(owner, draft)).rejects.toMatchObject({
            statusCode: 409,
        });
        await expect(
            service.remember(owner, {
                ...draft,
                replace: { ...first, revision: 2 },
            }),
        ).rejects.toMatchObject({ statusCode: 409 });
        const replacement = await service.remember(owner, {
            ...draft,
            content: "不吃辣",
            replace: { ...first, revision: 1 },
        });
        const context = await resolve();
        expect(context.memories).toMatchObject([
            {
                content: "不吃辣",
                sourceConversationId: "second",
                lastUsedAt: null,
            },
        ]);
        await markMemoriesUsed(store, owner, context.memories);
        expect((await resolve()).memories[0].lastUsedAt).toBeGreaterThanOrEqual(
            now,
        );
        expect((await resolve([replacement.id])).memories).toEqual([]);
        expect((await resolve([], draft.expiresAt)).memories).toEqual([]);
        await service.changeMemory(
            owner,
            replacement.id,
            { expectedRevision: 1, enabled: false },
            1,
        );
        expect((await resolve()).memories).toEqual([]);
        await expect(
            service.changeMemory(owner, replacement.id, null, 1),
        ).rejects.toMatchObject({ statusCode: 409 });
        await service.changeMemory(
            owner,
            replacement.id,
            { expectedRevision: 2, content: "少辣", enabled: true },
            2,
        );
        expect((await resolve()).memories[0].content).toBe("少辣");
        await store.nativeTransaction((db) => {
            db.prepare(
                "UPDATE ai_conversations SET space_id=NULL WHERE id='second'",
            ).run();
        });
        expect((await resolve()).memories).toEqual([]);
        expect(await service.listMemories(owner, space.id)).toMatchObject([
            { status: "unavailable", content: "", sourceMessageId: null },
        ]);
        await service.changeMemory(owner, replacement.id, null, 3);
        expect(await service.listMemories(owner, space.id)).toEqual([]);
    }));

test("space decisions are inspectable but not injected into sibling conversations; summaries invalidated on correction", () =>
    withAiTestStore(async (store) => {
        const { service, space } = await setup(store);
        await service.remember(owner, {
            scope: "global",
            topic: "偏好",
            content: "中文",
        });
        await service.remember(owner, {
            scope: "conversation",
            conversationId: "second",
            topic: "行程",
            content: "周末",
            sourceMessageId: "second-m",
        });
        expect(await service.decisions(owner, space.id)).toMatchObject([
            { title: "second", content: "周末" },
        ]);
        expect(
            await service.listMemories(owner, space.id, "first"),
        ).toMatchObject([{ content: "中文" }]);
        expect(
            await store.nativeTransaction(
                (db) =>
                    db
                        .prepare(
                            "SELECT summary_json FROM ai_conversation_contexts WHERE conversation_id='first'",
                        )
                        .get()?.summary_json,
            ),
        ).toBeNull();
    }));

test("AI notifications isolate subscribers, carry only IDs and revisions, and stop on abort", async () => {
    const controller = new AbortController();
    const reader = aiEventStream(owner, controller.signal).body!.getReader();
    await reader.read();
    publishAiChange(SECOND_USER.id, "task", "private");
    publishAiChange(owner, "memory", "visible", 4);
    const event = new TextDecoder().decode((await reader.read()).value);
    expect(JSON.parse(event.slice(6))).toEqual({
        sequence: 1,
        kind: "memory",
        id: "visible",
        revision: 4,
    });
    controller.abort();
    expect((await reader.read()).done).toBe(true);
});

test("space HTTP validators reject missing revisions and empty names; scope comes from URL", () =>
    withAiTestStore(async (store) => {
        const app = new Hono<AppEnv>();
        app.use("*", responseMiddleware);
        const routes = new Routes<AppEnv>();
        registerSpaceRoutes(
            routes,
            { store, auth: {} as AppDeps["auth"], origin: "http://localhost" },
            new AiService({ store, encryptionKey: TEST_KEY }),
        );
        routes.mount(app, [
            async (c, next) => {
                c.set("user", TEST_USER);
                await next();
            },
        ]);
        const request = (method: string, path: string, body?: object) =>
            app.request("/api/ai/spaces" + path, {
                method,
                headers: { "content-type": "application/json" },
                body: JSON.stringify(body),
            });
        expect((await request("POST", "", { name: " " })).status).toBe(400);
        const response = await request("POST", "", { name: "出行" });
        const { data } = await response.json();
        expect(data.name).toBe("出行");
        expect(
            (await request("GET", "")).headers.get("cache-control"),
        ).toContain("no-store");
        const path = "/" + data.id;
        expect((await request("PATCH", path, { name: "覆盖" })).status).toBe(
            400,
        );
        expect(
            (
                await request("POST", path + "/memories", {
                    scope: "global",
                    topic: "饮食",
                    content: "清淡",
                })
            ).status,
        ).toBe(200);
        const preview = await request("POST", path + "/memories", { topic: "饮食", preview: true });
        expect((await preview.json()).data).toEqual({ conflict: { id: expect.any(String), revision: 1 } });
        expect((await request("POST", path + "/memories", { topic: "新主题" })).status).toBe(400);
        const memories = await (
            await request("GET", path + "/memories")
        ).json();
        expect(memories.data).toMatchObject([
            { scope: "space", spaceId: data.id },
        ]);
        const postMemory = (body: object) =>
            app.request("/api/ai/memories", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(body),
            });
        const global = { scope: "global", topic: "预算" };
        expect((await postMemory({ ...global, content: "三千" })).status).toBe(200);
        for (const invalid of [
            { scope: "conversation" },
            { scope: "conversation", conversationId: null },
            { scope: "global", conversationId: "other" },
        ]) {
            for (const action of [{ preview: true }, { content: "五千" }])
                expect((await postMemory({ ...global, ...invalid, ...action })).status).toBe(400);
        }
        const valid = await postMemory({ ...global, conversationId: null, preview: true });
        expect((await valid.json()).data).toEqual({ conflict: { id: expect.any(String), revision: 1 } });
    }));
test("unverified answers and invalidated references never survive as memory, history or summary material", () =>
    withAiTestStore(async (store) => {
        const { service, space } = await setup(store);
        await service.update(owner, space.id, 1, { historySearch: true });
        const save = () =>
            service.remember(owner, {
                scope: "space",
                spaceId: space.id,
                topic: "日程",
                content: "明天",
                sourceMessageId: "answer",
            });
        await store.nativeTransaction((db) => {
            db.prepare(
                "INSERT INTO ai_messages(id,conversation_id,role,content,projection,context_json,created_at) VALUES('answer','second','assistant','明天','明天',?,2)",
            ).run(JSON.stringify({ mode: "strict", verification: "pending" }));
        });
        await expect(save()).rejects.toMatchObject({ statusCode: 404 });
        const update = (ctx: object) =>
            store.nativeTransaction((db) => {
                db.prepare(
                    "UPDATE ai_messages SET context_json=? WHERE id='answer'",
                ).run(JSON.stringify(ctx));
            });
        await update({
            mode: "strict",
            verification: "verified",
            references: [{ type: "message", id: "second-m" }],
        });
        const item = await save();
        const versions = () =>
            store.nativeTransaction((db) =>
                activeMemoryVersions(db, owner, space.id, "first", Date.now()),
            );
        expect(await versions()).toEqual([{ id: item.id, revision: 1 }]);
        await store.nativeTransaction((db) => {
            db.prepare(
                "UPDATE ai_messages SET excluded=1 WHERE id='second-m'",
            ).run();
        });
        expect(await versions()).toEqual([]);
        expect(
            await store.read((db) =>
                resolveSpaceContext(db, owner, {
                    spaceId: space.id,
                    query: "明天",
                }),
            ),
        ).toMatchObject({ history: [], memories: [] });
    }));
test("same-count source replacement forces a fresh deletion review and preserves unrelated space data", () =>
    withAiTestStore(async (store) => {
        const { service, space, other } = await setup(store);
        await store.nativeTransaction((db) => {
            const add = db.prepare(
                "INSERT INTO ai_sources(id,user_id,space_id,title,revision,updated_at) VALUES(?,?,?,?,1,1)",
            );
            add.run("a", owner, space.id, "文档");
            add.run("b", owner, other.id, "文档");
        });
        const before = await service.impact(owner, space.id);
        expect(before.sourceCount).toBe(1);
        await store.nativeTransaction((db) =>
            db.prepare("UPDATE ai_sources SET revision=2 WHERE id='a'").run(),
        );
        await expect(
            service.remove(owner, space.id, 1, before.token),
        ).rejects.toMatchObject({ statusCode: 409 });
        expect(await service.conversations(owner, space.id)).toEqual(
            expect.arrayContaining([expect.objectContaining({ id: "first" })]),
        );
        await service.remove(
            owner,
            space.id,
            1,
            (await service.impact(owner, space.id)).token,
        );
        expect(
            await store.nativeTransaction((db) =>
                db
                    .prepare("SELECT id FROM ai_sources WHERE user_id=?")
                    .all(owner),
            ),
        ).toEqual([{ id: "b" }]);
    }));

test("memory expiry notifies connected devices without leaking the memory or requiring another mutation", () =>
    withAiTestStore(async (store) => {
        const service = new AiSpaceService(store);
        const abort = new AbortController();
        vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
        try {
            const { id } = await service.remember(owner, {
                scope: "global",
                topic: "期限",
                content: "仅当天",
                expiresAt: Date.now() + 1000,
            });
            const reader = aiEventStream(
                owner,
                abort.signal,
                store,
            ).body!.getReader();
            await reader.read();
            await vi.advanceTimersByTimeAsync(1000);
            publishAiChange(owner, "task", "after-expiry");
            const frame = new TextDecoder().decode((await reader.read()).value);
            expect(JSON.parse(frame.slice(6))).toEqual({
                kind: "memory",
                id,
                sequence: 1,
                revision: 1,
            });
            expect(
                await store.nativeTransaction((db) =>
                    activeMemoryVersions(db, owner, null, null, Date.now()),
                ),
            ).toEqual([]);
        } finally {
            abort.abort();
            vi.useRealTimers();
        }
    }));
test("omitting a memory or correcting its revision also excludes replies derived from it", () =>
    withAiTestStore(async (store) => {
        const { service, space } = await setup(store);
        await service.update(owner, space.id, 1, { historySearch: true });
        const { id } = await service.remember(owner, {
            scope: "space",
            spaceId: space.id,
            topic: "时间",
            content: "下周",
        });
        await store.nativeTransaction((db) => {
            db.prepare(
                "INSERT INTO ai_messages(id,conversation_id,role,content,projection,context_json,created_at) VALUES('derived','second','assistant','下周','下周',?,2)",
            ).run(JSON.stringify({ memories: [{ id, revision: 1 }] }));
        });
        const history = async (excludeMemoryIds: string[] = []) =>
            (
                await store.read((db) =>
                    resolveSpaceContext(db, owner, {
                        spaceId: space.id,
                        conversationId: "first",
                        query: "下周",
                        excludeMemoryIds,
                    }),
                )
            ).history;
        expect(await history()).toMatchObject([{ messageId: "derived" }]);
        expect(await history([id])).toEqual([]);
        await service.changeMemory(
            owner,
            id,
            { expectedRevision: 1, content: "本周" },
            1,
        );
        expect(await history()).toEqual([]);
    }));

test.each(["关闭检索", "排除历史", "修订来源", "旧锚点缺少摘要"])(
    "%s 后停用来源为历史检索回答的记忆",
    (action) =>
        withAiTestStore(async (store) => {
            const { service, space } = await setup(store);
            await service.update(owner, space.id, 1, { historySearch: true });
            await store.nativeTransaction((db) => {
                db.prepare(
                    "INSERT INTO ai_messages(id,conversation_id,role,content,projection,context_json,created_at) VALUES('derived','second','assistant','旧预算','旧预算',?,2)",
                ).run(
                    JSON.stringify({
                        spaceId: space.id,
                        historyIds: ["first-m"],
                        historyAnchors: [
                            { messageId: "first-m", conversationId: "first", digest: sourceDigest("预算 first") },
                        ],
                    }),
                );
            });
            const memory = await service.remember(owner, {
                scope: "space",
                spaceId: space.id,
                topic: "预算",
                content: "旧预算",
                sourceMessageId: "derived",
            });
            const active = () =>
                store.nativeTransaction((db) =>
                    activeMemoryVersions(
                        db,
                        owner,
                        space.id,
                        "first",
                        Date.now(),
                    ),
                );
            expect(await active()).toEqual([{ id: memory.id, revision: 1 }]);
            if (action === "关闭检索")
                await service.update(owner, space.id, 2, {
                    historySearch: false,
                });
            else
                await store.nativeTransaction((db) =>
                    db.exec(
                        action === "修订来源"
                            ? "UPDATE ai_messages SET projection='预算 周二',content='预算 周二' WHERE id='first-m'"
                            : action === "旧锚点缺少摘要"
                              ? "UPDATE ai_messages SET context_json=json_remove(context_json,'$.historyAnchors[0].digest') WHERE id='derived'"
                              : "UPDATE ai_messages SET excluded=1 WHERE id='first-m'",
                    ),
                );
            expect(await active()).toEqual([]);
            expect(await service.listMemories(owner, space.id)).toMatchObject([
                { status: "unavailable", content: "", sourceMessageId: null },
            ]);
            const context = await store.read((db) =>
                resolveSpaceContext(db, owner, {
                    spaceId: space.id,
                    conversationId: "first",
                    query: "旧预算",
                }),
            );
            expect(context.memories).toEqual([]);
            expect(context.history.map((h) => h.messageId)).not.toContain(
                "derived",
            );
        }),
);

test("空间记忆依赖链在原对话移出后整体失效；不能用派生回答替换上游记忆", () =>
    withAiTestStore(async (store) => {
        const { service, space, other } = await setup(store);
        const draft = { scope: "space" as const, spaceId: space.id, topic: "计划", content: "今天" };
        const original = await service.remember(owner, { ...draft, sourceMessageId: "first-m" });
        await store.nativeTransaction((db) => {
            db.prepare(`INSERT INTO ai_messages(id,conversation_id,role,content,projection,context_json,created_at)
                VALUES('derived','second','assistant','明天','明天',?,2)`).run(
                JSON.stringify({ memories: [{ id: original.id, revision: 1 }] }),
            );
            db.exec(`INSERT INTO ai_messages(id,conversation_id,role,content,projection,context_json,created_at)
                VALUES('summary','second','assistant','摘要','摘要','{"inheritedAnswerIds":["derived"]}',3)`);
        });
        const replace = { id: original.id, revision: 1 };
        await expect(service.remember(owner, {
            ...draft, replace, content: "明天", sourceMessageId: "summary",
        })).rejects.toThrow("手动纠正");
        const active = () => store.nativeTransaction((db) =>
            activeMemoryVersions(db, owner, space.id, "second", Date.now()),
        );
        expect(await active()).toEqual([replace]);
        await service.remember(owner, { ...draft, topic: "日期", sourceMessageId: "derived" });
        expect(await active()).toHaveLength(2);
        await store.nativeTransaction((db) => db.prepare("UPDATE ai_conversations SET space_id=? WHERE id='first'").run(other.id));
        expect(await active()).toEqual([]);
        expect(await service.memoryConflict(owner, draft.topic, space.id, null)).toEqual({ conflict: replace });
        expect(await service.memoryConflict(owner, draft.topic, other.id, null)).toEqual({ conflict: null });
        expect((await service.listMemories(owner, space.id)).find((item) => item.id === original.id))
            .toMatchObject({ status: "unavailable", content: "", topic: "来源失效" });
        const independent = await service.remember(owner, { ...draft, replace, sourceMessageId: "second-m" });
        expect(await active()).toEqual([{ id: independent.id, revision: 1 }]);
    }));

test("显式跨空间引用缓存不能授权同一回答的历史检索；仅未持久化的外层可待核验", () =>
    withAiTestStore(async (store) => {
        const { service, space } = await setup(store);
        await service.update(owner, space.id, 1, { historySearch: true });
        await store.nativeTransaction((db) => {
            db.exec(`INSERT INTO ai_messages(id,conversation_id,role,content,context_json,created_at)
                VALUES('bridge','second','assistant','比较','{"references":[{"type":"message","id":"outside-m","conversationId":"outside"}]}',2)`);
            const access = new ReplayAccess(db, owner, "first");
            const context = {
                mode: "strict", verification: "pending",
                references: [{ type: "message", id: "bridge", conversationId: "second", title: "比较" }],
                historyIds: ["bridge"], historyAnchors: [{ messageId: "bridge", conversationId: "second", digest: sourceDigest("比较") }],
            } as MessageContext;
            expect(access.permits("bridge")).toBe(true);
            expect(() => access.checkContext(context, "first", space.id)).toThrow("来源已失效");
            access.checkContext({ ...context, historyIds: [] }, "first", space.id);
            db.prepare("UPDATE ai_conversations SET space_id=? WHERE id='outside'").run(space.id);
            new ReplayAccess(db, owner, "first").checkContext(context, "first", space.id);
            db.exec(`UPDATE ai_messages SET context_json='{"mode":"strict","verification":"pending"}' WHERE id='bridge'`);
            expect(() => new ReplayAccess(db, owner, "first").checkContext(context, "first", space.id)).toThrow("来源已失效");
        });
    }));
