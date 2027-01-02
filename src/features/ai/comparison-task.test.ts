import { DocumentsService } from "../documents/service.ts";
import { prepareChat } from "./chat-plan.ts";
import { sourceIndexer, indexKind } from "./source-index.ts";
import { stageSource } from "./source-service.ts";
import { expect, test } from "vitest";
import {
    ADMIN_USER,
    SECOND_USER,
    TEST_USER,
    withAiService,
    collectChatStream,
    createTestProvider,
    sseContent,
    sseUsage,
    sseResponse,
    SSE_DONE,
} from "./test-helpers.ts";
import { comparisonExecutor } from "./comparison-task.ts";
import { comparisonView } from "./comparison-store.ts";
import type {
    ComparisonRequest,
    ComparisonView,
} from "../../shared/ai/comparison.ts";
import type { AiService } from "./service.ts";
import type { DatabaseStore } from "../../db/database.ts";

const owner = TEST_USER.id;
const success = () =>
    sseResponse([sseContent("独立结果"), sseUsage(23, 9), SSE_DONE]);
async function fixture(service: AiService, store: DatabaseStore) {
    await createTestProvider(service, owner, {
        name: "第二服务商",
        baseUrl: "https://second.example.com/v1",
    });
    service.tasks.register(
        "comparison",
        comparisonExecutor(store, service, Date.now),
    );
    const models = await service.listModels(owner);
    await store.nativeTransaction((db) => {
        db.prepare(
            `INSERT INTO ai_conversations(id,user_id,title,active_leaf_message_id,created_at,updated_at) VALUES('c',?,'测试','original',1,1)`,
        ).run(owner);
        db.exec(
            `INSERT INTO ai_messages(id,conversation_id,role,parent_message_id,content,created_at) VALUES ('old','c','user',NULL,'不可外发的历史',1),('q','c','user','old','本次问题',2),('original','c','assistant','q','原始回答',3),('other','c','assistant','q','未选回答',4)`,
        );
    });
    const view = (userId = owner): Promise<ComparisonView> =>
        store.nativeTransaction((db) =>
            comparisonView(db, userId, "c", "q", Date.now()),
        );
    const { question } = await view();
    const p: ComparisonRequest = {
        conversationId: "c",
        expectedBranchRevision: 0,
        expectedRevision: 0,
        question: { id: question.id, digest: question.digest },
        mode: "parallel",
        targets: models.map((m) => ({
            modelPk: m.id,
            configurationId: m.configurationId!,
        })),
        answers: [],
        sources: [],
        allowForwarding: false,
    };
    const submit = (
        payload = p,
        userId = owner,
        requestKey: string = crypto.randomUUID(),
    ) =>
        service.tasks.submit(userId, {
            kind: "comparison",
            payload,
            requestKey,
            confirmUnknownCost: true,
        });
    return { p, view, submit };
}
test("比较使用已存投影，不恢复脱敏问题或空白回答", async () => {
    await withAiService({ mock: { models: ["gpt-4o"] } }, async ({ store, service }) => {
        const { view } = await fixture(service, store);
        await store.nativeTransaction((db) => {
            db.exec(`UPDATE ai_messages SET projection=CASE id
                WHEN 'q' THEN '安全问题' WHEN 'original' THEN '安全回答' ELSE '' END
                WHERE conversation_id='c'`);
        });
        const snapshot = await view();
        expect(snapshot.question.text).toBe("安全问题");
        expect(snapshot.answers.map((a) => a.text)).toEqual(["安全回答"]);
    });
});
test("并行计量；一条 HTTP 失败保留兄弟分支，审阅与综合需另行授权且不混入历史", async () => {
    const sent: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    await withAiService(
        {
            mock: {
                models: ["gpt-4o"],
                onChat: async ({ body, url }) => {
                    sent.push(JSON.stringify(body));
                    if (sent.length === 2) release();
                    await gate;
                    return sent.length === 2 && url.includes("second.")
                        ? new Response(null, { status: 400 })
                        : success();
                },
            },
        },
        async ({ store, service }) => {
            const { p, submit, view } = await fixture(service, store);
            const [a, b] = await Promise.all([
                submit(p, owner, "same"),
                submit(p, owner, "same"),
            ]);
            expect(a.taskId).toBe(b.taskId);
            const done = await service.tasks.wait(owner, a.taskId);
            expect(done.status).toBe("partial");
            expect(done.attempts).toHaveLength(2);
            expect(new Set(done.attempts.map((a) => a.providerId)).size).toBe(
                2,
            );
            expect(sent).toHaveLength(2);
            for (const body of sent) {
                expect(body).toContain("本次问题");
                expect(body).not.toMatch(/不可外发|原始回答|未选回答/);
            }
            const before = await service.getConversation(owner, "c");
            expect(before.conversation.activeLeafMessageId).toBe("original");
            expect(
                before.messages.find((m) => m.id === done.resultId),
            ).toMatchObject({
                parentMessageId: "q",
                inputTokens: 23,
                outputTokens: 9,
            });
            const answer = (await view()).answers.find(
                (a) => a.id === done.resultId,
            )!;
            for (const mode of ["review", "synthesis"] as const) {
                const forwarded = {
                    ...p,
                    mode,
                    targets: p.targets.slice(0, 1),
                    answers: [{ id: answer.id, digest: answer.digest }],
                };
                await expect(submit(forwarded)).rejects.toMatchObject({
                    statusCode: 403,
                });
                const count = sent.length;
                const task = await submit({
                    ...forwarded,
                    allowForwarding: true,
                });
                const result = await service.tasks.wait(owner, task.taskId);
                expect(result.status).toBe("succeeded");
                expect(sent).toHaveLength(count + 1);
                expect(sent.at(-1)).toContain("独立结果");
                expect(sent.at(-1)).not.toMatch(/未选回答|不可外发|原始回答/);
                const item = (await view()).answers.find(
                    (a) => a.id === result.resultId,
                )!;
                expect(item.used).toEqual([answer.id]);
                expect(item.missing).toHaveLength(1);
            }
            const request = {
                conversationId: "c", message: "接着说", parentMessageId: answer.id,
                expectedActiveLeafMessageId: "original", expectedBranchRevision: 0,
                expectedRevision: 0, providerId: answer.providerId!, modelId: answer.modelId!,
            };
            const proposed = await service.chat.preview(owner, request);
            expect(proposed.problems).toEqual([]);
            expect(sent).toHaveLength(4);
            const selected = await service.updateConversation(owner, "c", {
                activeLeafMessageId: answer.id,
                expectedBranchRevision: 0,
            });
            expect(selected.activeLeafMessageId).toBe(answer.id);
            const checked = {
                ...request, expectedBranchRevision: selected.branchRevision,
                expectedActiveLeafMessageId: selected.activeLeafMessageId,
            };
            const actual = await service.chat.preview(owner, checked);
            expect(actual).toEqual(proposed);
            const alternative = (await service.listModels(owner)).find((m) => m.providerId !== request.providerId)!;
            const rerouted = { ...checked, providerId: alternative.providerId, modelId: alternative.modelId };
            expect((await service.chat.preview(owner, rerouted)).previewId).not.toBe(actual.previewId);
            await expect(collectChatStream(service.streamChat(owner, {
                ...rerouted, previewId: actual.previewId,
            }))).rejects.toMatchObject({ statusCode: 409 });
            expect(sent).toHaveLength(4);
            await service.conversations.updateMessage(owner, "c", "other", {
                excluded: true,
                expectedRevision: 0,
            });
            await expect(service.chat.preview(owner, checked)).rejects.toMatchObject({ statusCode: 409 });
            const current = { ...checked, expectedRevision: 1 };
            const preview = await service.chat.preview(owner, current);
            const plan = await prepareChat(
                {
                    store,
                    providers: service.providers,
                    webSearch: service.webSearch,
                    now: Date.now,
                },
                owner,
                { ...current, previewId: preview.previewId },
            );
            expect(plan.chain.map((m) => m.id)).toEqual([
                "old",
                "q",
                answer.id,
            ]);
            const turn = await collectChatStream(
                service.streamChat(owner, plan.request),
            );
            expect(sent.at(-1)).toContain("独立结果");
            expect(sent.at(-1)).not.toMatch(/未选回答|原始回答/);
            const continued = await service.getConversation(owner, "c");
            expect(
                continued.messages.find(
                    (m) => m.id === turn.meta?.userMessageId,
                )?.parentMessageId,
            ).toBe(answer.id);
            expect(continued.conversation.activeLeafMessageId).toBe(
                turn.meta?.messageId,
            );
            await expect(
                service.updateConversation(owner, "c", {
                    activeLeafMessageId: "original",
                    expectedBranchRevision: 0,
                }),
            ).rejects.toMatchObject({ statusCode: 409 });
            await expect(submit()).rejects.toMatchObject({ statusCode: 409 });
        },
    );
});
test("跨账户、撤销、忙碌与失效资料不产生调用，已占额度不再次派发", async () => {
    let calls = 0;
    await withAiService(
        {
            mock: {
                models: ["gpt-4o"],
                onChat: () => {
                    calls++;
                    return success();
                },
            },
        },
        async ({ store, service }) => {
            const { p, submit, view } = await fixture(service, store);
            for (const { id } of [SECOND_USER, ADMIN_USER]) {
                await expect(view(id)).rejects.toMatchObject({
                    statusCode: 404,
                });
                await expect(submit(p, id)).rejects.toMatchObject({
                    statusCode: 404,
                });
            }
            await expect(
                submit({
                    ...p,
                    sources: [
                        {
                            sourceId: "missing",
                            versionId: "missing",
                            revision: 0,
                        },
                    ],
                }),
            ).rejects.toMatchObject({ statusCode: 404 });
            await store.nativeTransaction((db) =>
                db.exec(
                    "UPDATE ai_messages SET status='streaming' WHERE id='other'",
                ),
            );
            await expect(submit()).rejects.toMatchObject({ statusCode: 409 });
            await store.nativeTransaction((db) =>
                db.exec(
                    "UPDATE ai_messages SET status='complete' WHERE id='other'",
                ),
            );
            await store.nativeTransaction((db) =>
                db.prepare("UPDATE ai_providers SET scope='system', owner_user_id=NULL").run(),
            );
            const modelsAfterScope = await service.providers.listModels(owner);
            const refreshedTargets = p.targets.map((target) => ({
                ...target,
                configurationId: modelsAfterScope.find((m) => m.id === target.modelPk)!.configurationId!,
            }));
            const scopedPayload = { ...p, targets: refreshedTargets };
            const secondary = modelsAfterScope.find((m) => m.id === refreshedTargets[1].modelPk)!;
            const setPending = (pending: number) => store.nativeTransaction((db) =>
                db.prepare("UPDATE ai_providers SET shared_usage_pending=? WHERE id=?").run(pending, secondary.providerId),
            );
            await setPending(1);
            await expect(submit(scopedPayload)).rejects.toMatchObject({ statusCode: 403 });
            expect(calls).toBe(0);
            await setPending(0);
            const { limits, revision } = await service.tasks.limits("system");
            await service.tasks.setLimits(
                "system",
                { ...limits, maxCalls: 1 },
                revision,
            );
            const a = await submit(scopedPayload);
            expect((await service.tasks.wait(owner, a.taskId)).status).toBe(
                "partial",
            );
            const b = await submit(scopedPayload);
            expect((await service.tasks.wait(owner, b.taskId)).status).toBe(
                "failed",
            );
            expect(calls).toBe(1);
            await store.nativeTransaction((db) =>
                db
                    .prepare("UPDATE ai_models SET enabled=0 WHERE id=?")
                    .run(p.targets[0].modelPk),
            );
            await expect(submit(scopedPayload)).rejects.toMatchObject({ statusCode: 404 });
            expect(calls).toBe(1);
        },
    );
});

test("比较仅发送本次勾选资料；双端选叶发生 ABA 后已派发候选仍保存到原问题", async () => {
    const sent: string[] = [];
    let resume!: () => void;
    const gate = new Promise<void>((resolve) => {
        resume = resolve;
    });
    let ready!: () => void;
    const dispatched = new Promise<void>((resolve) => {
        ready = resolve;
    });
    await withAiService(
        {
            mock: {
                models: ["gpt-4o"],
                onChat: async ({ body }) => {
                    sent.push(JSON.stringify(body));
                    if (sent.length === 2) ready();
                    await gate;
                    return success();
                },
            },
        },
        async ({ store, service }) => {
            const { p, submit, view } = await fixture(service, store);
            service.tasks.register(indexKind, sourceIndexer(store, Date.now));
            await store.nativeTransaction((db) => {
                db.prepare(
                    "INSERT INTO ai_spaces(id,user_id,name,created_at,updated_at) VALUES(?,?,?,1,1)",
                ).run("space", owner, "资料");
            });
            for (const text of ["允许的资料", "同空间不可外发"]) {
                const payload = await store.nativeTransaction((db) =>
                    stageSource(
                        db,
                        owner,
                        "space",
                        { kind: "text", title: text, text },
                        1,
                    ),
                );
                const task = await service.tasks.submit(owner, {
                    kind: indexKind,
                    requestKey: crypto.randomUUID(),
                    payload,
                });
                expect(
                    (await service.tasks.wait(owner, task.taskId)).status,
                ).toBe("succeeded");
                if (!p.sources.length)
                    p.sources.push({
                        sourceId: payload.sourceId,
                        versionId: payload.versionId,
                        revision: payload.revision + 1,
                    });
            }
            const task = await submit();
            await dispatched;
            try {
                await service.updateConversation(owner, "c", {
                    activeLeafMessageId: "other",
                    expectedBranchRevision: 0,
                });
                await service.updateConversation(owner, "c", {
                    activeLeafMessageId: "original",
                    expectedBranchRevision: 1,
                });
            } finally {
                resume();
            }
            const result = await service.tasks.wait(owner, task.taskId);
            expect(result.status).toBe("succeeded");
            for (const body of sent) {
                expect(body).toContain("允许的资料");
                expect(body).not.toContain("同空间不可外发");
            }
            const latest = await view();
            expect(
                latest.answers.filter((a) => a.mode === "parallel"),
            ).toHaveLength(2);
            expect(latest.branchRevision).toBe(2);
            expect(
                (await service.getConversation(owner, "c")).conversation
                    .activeLeafMessageId,
            ).toBe("original");
        },
    );
});

test("派发后撤销首个模型，第二个独立结算且下一批仍能派发", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    let dispatched!: () => void;
    const ready = new Promise<void>((resolve) => {
        dispatched = resolve;
    });
    await withAiService(
        {
            mock: {
                models: ["gpt-4o"],
                onChat: async ({ callIndex }) => {
                    if (callIndex === 2) dispatched();
                    await gate;
                    return success();
                },
            },
        },
        async ({ store, service }) => {
            await createTestProvider(service, owner, {
                name: "第三服务商",
                baseUrl: "https://third.example.com/v1",
            });
            const { p, submit, view } = await fixture(service, store);
            const task = await submit();
            await ready;
            try {
                await store.nativeTransaction((db) =>
                    db
                        .prepare(
                            "UPDATE ai_models SET visible_to_users=0 WHERE id=?",
                        )
                        .run(p.targets[0].modelPk),
                );
            } finally {
                release();
            }
            const result = await service.tasks.wait(owner, task.taskId);
            expect(result.status).toBe("partial");
            expect(result.attempts.map((a) => a.outputTokens)).toEqual([9, 9, 9]);
            const candidates = (await view()).answers.filter(
                (a) => a.mode === "parallel",
            );
            expect(candidates).toHaveLength(2);
            expect(candidates.map((a) => a.providerId)).not.toContain(result.providerId);
        },
    );
});

test("比较按实际容量发送预留上限，严格推理只使用 completion 参数", async () => {
    const sent: unknown[] = [];
    await withAiService(
        {
            mock: {
                models: ["gpt-4o"],
                onChat: ({ body }) => {
                    sent.push(body);
                    return success();
                },
            },
        },
        async ({ store, service }) => {
            await store.nativeTransaction((db) => db.exec(
                `UPDATE ai_models SET metadata_json=json_patch(metadata_json, '{"context_length":4096,"strictReasoning":true}')`,
            ));
            const { submit } = await fixture(service, store);
            const task = await submit();
            expect((await service.tasks.wait(owner, task.taskId)).status).toBe("succeeded");
            expect(sent).toContainEqual(expect.objectContaining({ max_tokens: 2048 }));
            expect(sent).toContainEqual(expect.objectContaining({ max_completion_tokens: 1024 }));
            for (const body of sent)
                expect(body).not.toMatchObject({ max_tokens: expect.anything(), max_completion_tokens: expect.anything() });
        },
    );
});

test("停止并行任务保留已结算分支，迟到结果不写入，重放不再次派发", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
        release = resolve;
    });
    let calls = 0;
    let overlap!: () => void;
    const both = new Promise<void>((resolve) => {
        overlap = resolve;
    });
    await withAiService(
        {
            mock: {
                models: ["gpt-4o"],
                onChat: async () => {
                    calls++;
                    if (calls === 2) {
                        overlap();
                        await gate;
                    } else await both;
                    return success();
                },
            },
        },
        async ({ store, service }) => {
            const { submit, p, view } = await fixture(service, store);
            const task = await submit(p, owner, "stop");
            try {
                for await (const state of service.tasks.observe(
                    owner,
                    task.taskId,
                )) {
                    if (
                        state.attempts.some((a) => a.status === "settled") &&
                        state.attempts.some(
                            (a) => a.status === "dispatching",
                        ) &&
                        calls === 2
                    )
                        break;
                }
                await service.tasks.cancel(owner, task.taskId);
            } finally {
                release();
            }
            expect((await service.tasks.wait(owner, task.taskId)).status).toBe(
                "cancelled",
            );
            expect(
                (await view()).answers.filter((a) => a.mode === "parallel"),
            ).toHaveLength(1);
            expect((await submit(p, owner, "stop")).taskId).toBe(task.taskId);
            expect(calls).toBe(2);
        },
    );
});

test("来源文档撤权后不再列出或转发已勾选的比较回答", async () => {
    let calls = 0;
    await withAiService(
        {
            mock: {
                models: ["gpt-4o"],
                onChat: () => {
                    calls++;
                    return success();
                },
            },
        },
        async ({ store, service }) => {
            const { p, view, submit } = await fixture(service, store);
            const doc = await new DocumentsService(store).create(owner, {
                title: "合同",
                body: "内部资料",
            });
            await store.nativeTransaction((db) => {
                db.prepare(
                    "UPDATE ai_messages SET context_json=? WHERE id='original'",
                ).run(
                    JSON.stringify({
                        mode: "normal",
                        references: [
                            {
                                type: "document",
                                id: doc.id,
                                version: doc.version,
                            },
                        ],
                    }),
                );
            });
            const { id, digest } = (await view()).answers.find(
                (a) => a.id === "original",
            )!;
            await store.nativeTransaction((db) =>
                db
                    .prepare("UPDATE documents SET is_locked=1 WHERE id=?")
                    .run(doc.id),
            );
            expect((await view()).answers.map((a) => a.id)).toEqual(["other"]);
            await expect(
                submit({
                    ...p,
                    mode: "review",
                    targets: p.targets.slice(0, 1),
                    answers: [{ id, digest }],
                    allowForwarding: true,
                }),
            ).rejects.toMatchObject({ statusCode: 404 });
            expect(calls).toBe(0);
        },
    );
});
