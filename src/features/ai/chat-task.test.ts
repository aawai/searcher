import { expect, test, vi } from "vitest";
import { parseSseEvents } from "../../testing/helpers.ts";
import {
    TEST_USER,
    createTestProvider,
    ADMIN_USER,
    sseChunk,
    SECOND_USER,
    withAiService,
    collectChatStream,
    sseResponse,
    sseContent,
    sseUsage,
    SSE_DONE,
    PNG_1X1_DATA_URL,
} from "./test-helpers.ts";
import type { TaskRequest } from "@shared/ai/tasks.ts";
import * as spaces from "./space-service.ts";
import * as changes from "./ai-events.ts";
import * as persistence from "./chat-persistence.ts";
import { DocumentsService } from "../documents/service.ts";
import { configurationId } from "./capability-policy.ts";
import { prepareChat } from "./chat-plan.ts";
import type { ChatProgress, ChatTaskExecutor } from "./chat-task.ts";
import type { ChatStreamRequest } from "./types.ts";
import { AiTaskService } from "./task-service.ts";
const owner = TEST_USER.id;
const reply = (text: string) =>
    sseResponse([sseContent(text), sseUsage(11, 7), SSE_DONE]);

test("任务、调用或回执不确定时，历史窗口和收藏响应保留警示并禁止重生成", async () => {
    await withAiService({ mock: { models: ["gpt-4o"], chatText: "回答" } }, async ({ service, store }) => {
        const task = await service.tasks.submit(owner, { kind: "chat", requestKey: "unknown-branch", payload: { message: "提问" } });
        const result = await service.tasks.wait(owner, task.taskId);
        const conversationId = result.conversationId!, messageId = result.resultId!;
        const first = (result.progress as ChatProgress).meta!;
        const next = (await collectChatStream(service.streamChat(owner, {
            message: "继续", conversationId, expectedBranchRevision: 1, expectedActiveLeafMessageId: messageId,
        }))).meta!;
        for (const reason of ["task", "attempt", "receipt"]) {
            await store.nativeTransaction((db) => {
                db.prepare("UPDATE ai_tasks SET status=? WHERE conversation_id=?").run(reason === "task" ? "unknown" : "failed", conversationId);
                db.prepare("UPDATE ai_task_attempts SET status=?, receipt_conflict=? WHERE task_id IN (SELECT id FROM ai_tasks WHERE conversation_id=?)")
                    .run(reason === "attempt" ? "unknown" : "settled", Number(reason === "receipt"), conversationId);
                db.prepare("UPDATE ai_messages SET status=? WHERE id=?").run(reason === "task" ? "interrupted" : reason === "attempt" ? "failed" : "complete", messageId);
            });
            for (const window of [undefined, { limit: 1, anchor: messageId }, { limit: 1, anchor: next.messageId }]) {
                const { messages } = await service.getConversation(owner, conversationId, window);
                const answer = messages.find((m) => m.id === messageId);
                expect(answer?.uncertainOutcome).toBe(true);
                if (window?.anchor === next.messageId) expect(answer?.unloaded).toBe(true);
                expect(answer).not.toHaveProperty("taskId");
                expect(messages.find((m) => m.id === first.userMessageId)?.uncertainOutcome).not.toBeTruthy();
            }
            const changed = await service.conversations.updateMessage(owner, conversationId, messageId, { favorite: true });
            expect(changed.uncertainOutcome).toBe(true);
            await expect(collectChatStream(service.streamChat(owner, { conversationId, regenerateMessageId: messageId, message: "" })))
                .rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining("结果未知") });
        }
        await store.nativeTransaction((db) => {
            db.prepare("UPDATE ai_task_attempts SET user_id=? WHERE task_id IN (SELECT id FROM ai_tasks WHERE conversation_id=?)")
                .run(SECOND_USER.id, conversationId);
        });
        const thread = await service.getConversation(owner, conversationId);
        expect(thread.messages.find((m) => m.id === messageId)?.uncertainOutcome).not.toBeTruthy();
        await expect(service.getConversation(SECOND_USER.id, conversationId)).rejects.toMatchObject({ statusCode: 404 });
    });
});

test("普通和临时即时提问不默认写入对话偏好", async () => {
    await withAiService({ mock: { models: ["gpt-4o"], chatText: "回答" } }, async ({ service }) => {
        for (const historyEnabled of [true, false]) {
            const stream = await service.chat.immediate(owner, { message: "提问", historyEnabled });
            expect(await new Response(stream).text()).toContain("event: done");
        }
        expect((await service.listConversations(owner))[0].interaction).toBeUndefined();
    });
});

function pauseExecution(chat: ChatTaskExecutor) {
    const gate = Promise.withResolvers<void>();
    const execute = chat.execute.bind(chat);
    const spy = vi.spyOn(chat, "execute").mockImplementation(async (ctx) => {
        await gate.promise;
        return execute(ctx);
    });
    return {
        resolve: gate.resolve,
        dispose() {
            gate.resolve();
            spy.mockRestore();
        },
    };
}

test("正式历史对话 meta 前断连仍完成，创建即广播，同键重连不重复派发", async () => {
    let calls = 0;
    await withAiService({ mock: { models: ["gpt-4o"], onChat() {
        calls++;
        return reply("后台完成");
    } } }, async ({ service }) => {
        const publish = vi.spyOn(changes, "publishAiChange");
        const gate = pauseExecution(service.chat);
        const input = { requestKey: "detach", message: "提问" };
        try {
            const stream = await service.chat.immediate(owner, input);
            await stream.cancel();
            const observer = await service.chat.immediate(owner, input);
            expect(observer.taskId).toBe(stream.taskId);
            await observer.cancel();
            gate.resolve();
            const done = await service.tasks.wait(owner, stream.taskId);
            expect(done).toMatchObject({ status: "succeeded", attempts: [{ status: "settled" }] });
            expect(publish).toHaveBeenCalledWith(owner, "conversation", done.conversationId);
            const replay = await service.chat.immediate(owner, input);
            expect(replay.taskId).toBe(stream.taskId);
            expect(await new Response(replay).text()).toContain("后台完成");
            expect(calls).toBe(1);
        } finally {
            gate.dispose();
            publish.mockRestore();
        }
    });
});

test.each([
    { entry: "inline" },
    { entry: "editor" },
    { historyEnabled: false },
] as const)("断连取消：%o", async (params) => {
    await withAiService({ mock: { models: ["gpt-4o"], chatText: "回答" } }, async ({ service }) => {
        const gate = pauseExecution(service.chat);
        try {
            const stream = await service.chat.immediate(owner, { message: "提问", ...params });
            await stream.cancel();
            gate.resolve();
            expect(await service.tasks.wait(owner, stream.taskId)).toMatchObject({ status: "cancelled", attempts: [] });
        } finally {
            gate.dispose();
        }
    });
});

test.each([true, false])("续问未携带 historyEnabled，断连以原对话历史设置 %s 为准", async (historyEnabled) => {
    await withAiService({ mock: { models: ["gpt-4o"], chatText: "回答" } }, async ({ service }) => {
        const first = await service.chat.immediate(owner, { message: "首问", historyEnabled });
        await new Response(first).text();
        const previous = await service.tasks.wait(owner, first.taskId);
        const gate = pauseExecution(service.chat);
        try {
            const stream = await service.chat.immediate(owner, {
                message: "继续", conversationId: previous.conversationId!,
                expectedRevision: 0, expectedBranchRevision: 1, expectedActiveLeafMessageId: previous.resultId,
            });
            await stream.cancel();
            gate.resolve();
            const done = await service.tasks.wait(owner, stream.taskId);
            expect(done.status).toBe(historyEnabled ? "succeeded" : "cancelled");
            expect(done.attempts).toHaveLength(historyEnabled ? 1 : 0);
        } finally {
            gate.dispose();
        }
    });
});

const toolModel = { id: "tool-model", supports_text: true, supports_streaming: true, supports_tools: true };

test("继承检索默认值需本人已开启，模型支持不是授权，单次显式选择仍可用", async () => {
    await withAiService({ mock: { models: [toolModel], chatText: "回答" } }, async ({ service }) => {
        for (const tool of ["documents", "apps", "webSearch"] as const)
            await expect(service.chat.immediate(owner, {
                message: "提问", tools: { [tool]: true }, inheritedTools: [tool],
            })).rejects.toMatchObject({ statusCode: 409, message: expect.stringContaining("个人检索") });
        const stream = await service.chat.immediate(owner, {
            message: "提问", tools: { apps: true }, inheritedTools: [],
        });
        expect(await new Response(stream).text()).toContain("event: done");
    });
});

test("直连自动对话在分配消息后改默认值，派发前拒绝，手选原模型仍可发送", async () => {
    const called: unknown[] = [];
    await withAiService({ mock: { models: ["one", "two"], onChat({ body }) {
        called.push(body.model);
        return reply("回答");
    } } }, async ({ service }) => {
        const [one, two] = await service.providers.listModels(owner);
        await service.providers.setPurposeDefault(owner, "chat", one.id);
        const request = { message: "提问", providerId: one.providerId, modelId: one.modelId };
        const stream = service.streamChat(owner, { ...request, automaticModel: true });
        expect((await stream.next()).value).toMatchObject({ event: "meta" });
        await service.providers.setPurposeDefault(owner, "chat", two.id);
        await expect(collectChatStream(stream)).rejects.toMatchObject({ statusCode: 409 });
        expect(called).toEqual([]);
        await collectChatStream(service.streamChat(owner, request));
        expect(called).toEqual([one.modelId]);
    });
});

test.each(["claim", "dispatch"])("自动对话在 %s 授权后默认模型变化，不发给旧模型或新模型", async stage => {
    let calls = 0;
    await withAiService({ mock: { models: ["one", "two"], onChat() { calls++; return reply("回答"); } } }, async ({ service }) => {
        const [one, two] = await service.providers.listModels(owner);
        await service.providers.setPurposeDefault(owner, "chat", one.id);
        const authorize = service.chat.authorize.bind(service.chat);
        vi.spyOn(service.chat, "authorize").mockImplementation(async (input, phase) => {
            const target = await authorize(input, phase);
            if (phase === stage) await service.providers.setPurposeDefault(owner, "chat", two.id);
            return target;
        });
        const task = await service.tasks.submit(owner, {
            kind: "chat", requestKey: stage,
            payload: { message: "提问", ...(stage === "dispatch" && {
                automaticModel: true, providerId: one.providerId, modelId: one.modelId,
            }) },
        });
        expect((await service.tasks.wait(owner, task.taskId)).status).not.toBe("succeeded");
        expect(calls).toBe(0);
    });
});

test("自动回答期间其他候选模型首次验证通过，不丢弃当前回答", async () => {
    let verifyOther: () => Promise<void>;
    await withAiService({ mock: { models: ["one", "two"], async onChat({ body }) {
        expect(body.model).toBe("one");
        await verifyOther();
        return reply("保留回答 KEEP-902");
    } } }, async ({ service, store }) => {
        const [one, two] = await service.providers.listModels(owner);
        await service.providers.updateModel(owner, one.id, { isDefault: true });
        const other = await service.providers.resolveTargetModel(owner, two.providerId, two.modelId);
        verifyOther = async () => {
            await store.nativeTransaction(db => db.prepare(
                "INSERT INTO ai_capability_checks(model_pk,purpose,configuration_id,checked_at) VALUES(?,'chat',?,?)",
            ).run(two.id, configurationId(other.provider, other.model, "chat"), Date.now()));
        };
        const events = await new Response(await service.chat.immediate(owner, { message: "提问" })).text();
        expect(events).toContain("KEEP-902");
        expect(events).toContain("event: done");
        const [result] = await service.tasks.recent(owner);
        expect(result.status).toBe("succeeded");
    });
});

test.each(["即时", "后台"].flatMap(mode => ["个人", "星标"].map(scope => ({ mode, scope }))))(
    "$mode 自动回答在派发后切换$scope 默认模型，丢弃迟到正文但结算用量", async ({ mode, scope }) => {
    let switchDefault: () => Promise<void>;
    await withAiService({ mock: { models: ["one", "two"], async onChat() {
        await switchDefault();
        return reply("过期回答 STALE-901");
    } } }, async ({ service }) => {
        const [one, two] = await service.providers.listModels(owner);
        const choose = async (id: string) => {
            if (scope === "星标") await service.providers.updateModel(owner, id, { isDefault: true });
            else await service.providers.setPurposeDefault(owner, "chat", id);
        };
        await choose(one.id);
        switchDefault = () => choose(two.id);
        const request = { message: "提问" };
        if (mode === "即时") {
            const events = await new Response(await service.chat.immediate(owner, request)).text();
            expect(events).toContain("event: error");
            expect(events).not.toContain("STALE-901");
        } else {
            const task = await service.tasks.submit(owner, {
                kind: "chat", requestKey: "stale-route", payload: request,
            });
            await service.tasks.wait(owner, task.taskId);
        }
        const [result] = await service.tasks.recent(owner);
        if ("redacted" in result) throw new Error("应可核对已结算用量");
        expect(result).toMatchObject({
            status: "failed", resultId: null, progress: null,
            attempts: [{ status: "settled", inputTokens: 11, outputTokens: 7 }],
        });
        const saved = await service.getConversation(owner, result.conversationId!);
        expect(saved.messages.filter(m => m.role === "assistant")).toEqual([]);
        expect(saved.conversation.activeLeafMessageId).toBeNull();
    });
});

test.each(["异步授权", "事务守卫"])("已有检查点在结果%s失效后不能借中断恢复", async stage => {
    await withAiService({ mock: { models: ["one", "two"], onChat: () => reply("CHECKPOINT-437") } }, async ({ service, store }) => {
        const [one, two] = await service.providers.listModels(owner);
        await service.providers.setPurposeDefault(owner, "chat", one.id);
        const authorize = service.chat.authorize.bind(service.chat);
        let checkpoint: unknown;
        vi.spyOn(service.chat, "authorize").mockImplementation(async (input, phase) => {
            if (phase !== "result") return authorize(input, phase);
            checkpoint = await store.nativeTransaction(db => db.prepare(
                "SELECT json_extract(progress_json,'$.text') AS text FROM ai_tasks WHERE id=?",
            ).get(input.taskId)?.text);
            const authorized = stage === "事务守卫" ? await authorize(input, phase) : undefined;
            await service.providers.setPurposeDefault(owner, "chat", two.id);
            if (authorized) return authorized;
            try {
                return await authorize(input, phase);
            } finally {
                await service.providers.setPurposeDefault(owner, "chat", one.id);
            }
        });
        const task = await service.tasks.submit(owner, {
            kind: "chat", requestKey: "denied-result", payload: { message: "提问" },
        });
        const done = await service.tasks.wait(owner, task.taskId);
        expect(checkpoint).toBe("CHECKPOINT-437");
        expect(done).toMatchObject({
            status: "failed", progress: null, resultId: null,
            attempts: [{ status: "settled", inputTokens: 11, outputTokens: 7 }],
        });
        const saved = await service.getConversation(owner, done.conversationId!);
        expect(saved.messages.filter(m => m.role === "assistant")).toEqual([]);
    });
});

test.each(["claim", "dispatch"])("继承工具在 %s 授权后被关闭时，事务内拒绝外发", async (stage) => {
    let calls = 0;
    await withAiService({ mock: { models: [toolModel], onChat() { calls++; return reply("回答"); } } }, async ({ service, store }) => {
        const setDefault = (documents: boolean) => store.nativeTransaction((db) => {
            db.prepare(`INSERT INTO preferences(user_id,ai_generation_defaults) VALUES(?,?)
                ON CONFLICT(user_id) DO UPDATE SET ai_generation_defaults=excluded.ai_generation_defaults`)
                .run(owner, JSON.stringify({ tools: { documents } }));
        });
        await setDefault(true);
        const authorize = service.chat.authorize.bind(service.chat);
        vi.spyOn(service.chat, "authorize").mockImplementation(async (input, phase) => {
            const target = await authorize(input, phase);
            if (phase === stage) await setDefault(false);
            return target;
        });
        const task = await service.tasks.submit(owner, {
            kind: "chat", requestKey: stage,
            payload: { message: "提问", tools: { documents: true }, inheritedTools: ["documents"] },
        });
        const result = await service.tasks.wait(owner, task.taskId);
        expect(result.status).not.toBe("succeeded");
        expect(calls).toBe(0);
    });
});

test.each([
    [9, 0], [0, 7], [0, 0], [9, null], [null, 7], [null, null],
])("用量 (%s, %s) 在直连流、任务即时流、重开消息和账本中一致", async (inputTokens, outputTokens) => {
    const usage = { inputTokens, outputTokens };
    const onChat = () => sseResponse([
        sseContent("回答"),
        ...(inputTokens === null && outputTokens === null ? [] : [
            sseChunk({}, { choices: [], usage: {
                prompt_tokens: inputTokens ?? undefined,
                completion_tokens: outputTokens ?? undefined,
            } }),
        ]),
        SSE_DONE,
    ]);
    await withAiService({ mock: { models: ["gpt-4o"], onChat } }, async ({ service }) => {
        const request = { message: "提问" };
        const direct = await collectChatStream(service.streamChat(owner, request));
        expect(direct.done).toMatchObject({ ...usage, usage });

        const stream = await service.chat.immediate(owner, request);
        const events = parseSseEvents(await new Response(stream).text());
        const [result] = await service.tasks.recent(owner);
        if ("redacted" in result) throw new Error("应返回已完成任务的用量");
        expect(result.attempts).toMatchObject([usage]);
        expect(events.find((event) => event.event === "done")?.data).toMatchObject({
            assistantMessageId: result.resultId, ...usage, usage,
        });
        const reopened = await service.getConversation(owner, result.conversationId!);
        expect(reopened.messages.find((message) => message.id === result.resultId)).toMatchObject(usage);
    });
});

test("新建持久对话：一次派发、同键重连、终态与活动叶同时可见；不同账户不能观察", async () => {
    let calls = 0;
    await withAiService(
        {
            mock: {
                models: ["gpt-4o"],
                onChat: () => {
                    calls++;
                    return reply("答案");
                },
            },
        },
        async ({ service }) => {
            const input: TaskRequest = {
                kind: "chat",
                payload: { message: "一次提交", interaction: { modelPk: null, tools: { webSearch: false } } },
                requestKey: "same",
            };
            const [a, b] = await Promise.all([
                service.tasks.submit(owner, input),
                service.tasks.submit(owner, input),
            ]);
            expect(a.taskId).toBe(b.taskId);
            const result = await service.tasks.wait(owner, a.taskId);
            expect(result).toMatchObject({
                status: "succeeded",
                attempts: [{ inputTokens: 11, outputTokens: 7 }],
            });
            expect(
                (await service.getConversation(owner, result.conversationId!))
                    .conversation,
            ).toMatchObject({
                activeLeafMessageId: result.resultId,
                branchRevision: 1,
                interaction: { modelPk: null, tools: { webSearch: false } },
            });
            expect((await service.tasks.submit(owner, input)).resultId).toBe(
                result.resultId,
            );
            expect(calls).toBe(1);
            await expect(
                service.tasks.get(SECOND_USER.id, a.taskId),
            ).rejects.toMatchObject({ statusCode: 404 });
            await expect(
                service.tasks.submit(owner, {
                    ...input,
                    payload: { message: "另一次" },
                }),
            ).rejects.toMatchObject({ statusCode: 409 });
        },
    );
});

test("对话偏好只允许本人可见的模型，更新使旧发送失效，转临时后彻底清除", async () => {
    await withAiService(
        { mock: { models: ["gpt-4o"], chatText: "回答" } },
        async ({ service, store }) => {
            const [mine] = await service.listModels(owner);
            await createTestProvider(service, SECOND_USER.id);
            const [other] = await service.listModels(SECOND_USER.id);
            const interaction = { modelPk: mine.id, tools: { apps: false } };
            const submit = (payload: object) => service.tasks.submit(owner, {
                kind: "chat", requestKey: crypto.randomUUID(),
                payload: { message: "测试", ...payload },
            });
            await expect(submit({ interaction: { modelPk: other.id } })).rejects.toMatchObject({ statusCode: 409 });
            await expect(submit({ interaction, historyEnabled: false })).rejects.toMatchObject({ statusCode: 409 });
            const created = await submit({ interaction });
            const result = await service.tasks.wait(owner, created.taskId);
            const id = result.conversationId!;
            expect((await service.listConversations(owner))[0].interaction).toEqual(interaction);
            const continuation = {
                conversationId: id, expectedRevision: 0, expectedBranchRevision: 1,
                expectedActiveLeafMessageId: result.resultId,
            };
            await expect(submit({ ...continuation, interaction })).rejects.toMatchObject({ statusCode: 409 });
            await expect(service.updateConversation(owner, id, {
                expectedRevision: 0, interaction: { modelPk: other.id },
            })).rejects.toMatchObject({ statusCode: 409 });
            await service.updateConversation(owner, id, { expectedRevision: 0, interaction: { modelPk: null } });
            await expect(submit(continuation)).rejects.toMatchObject({ statusCode: 409 });
            await service.updateConversation(owner, id, {
                expectedRevision: 1, historyEnabled: false, confirmTemporary: true,
            });
            await expect(service.updateConversation(owner, id, {
                expectedRevision: 2, interaction,
            })).rejects.toMatchObject({ statusCode: 409 });
            expect(await store.nativeTransaction((db) => db.prepare(
                "SELECT interaction_json FROM ai_conversations WHERE id=?",
            ).get(id)?.interaction_json)).toBeNull();
            expect(await store.nativeTransaction((db) => db.prepare(
                "SELECT json_type(payload_json,'$.interaction') AS copy FROM ai_tasks WHERE id=?",
            ).get(created.taskId)?.copy)).toBeNull();
            const restored = await service.updateConversation(owner, id, { expectedRevision: 2, historyEnabled: true });
            expect(restored.interaction).toBeUndefined();
        },
    );
});

test("旧自动标题在实时与同键重连均隔离引用，重放版本可直接续写，手工标题保留", async () => {
    await withAiService(
        { mock: { models: ["gpt-4o"], chatText: "答案" } },
        async ({ service, store }) => {
            const legacy =
                "<referenced_notes>\n[引用笔记 1] 机密标题\n私密内容\n</referenced_notes>\n\n原问题";
            const first = (
                await collectChatStream(
                    service.streamChat(owner, { message: "原问题" }),
                )
            ).meta!;
            const conversationId = first.conversationId;
            const raw = legacy.slice(0, 30);
            await store.nativeTransaction((db) => {
                db.prepare(
                    "UPDATE ai_conversations SET title=?,revision=5 WHERE id=?",
                ).run(raw, conversationId);
                db.prepare(
                    "UPDATE ai_messages SET content=?,projection=NULL WHERE id=?",
                ).run(legacy, first.userMessageId);
            });
            const request = {
                conversationId,
                message: "继续",
                requestKey: "reuse-title",
                expectedRevision: 5,
                expectedBranchRevision: 1,
                expectedActiveLeafMessageId: first.messageId,
            };
            async function send(input: typeof request) {
                const stream = await service.chat.immediate(owner, {
                    ...input,
                });
                const events = (await new Response(stream).text())
                    .trim()
                    .split("\n\n");
                return Object.fromEntries(
                    events.map((event) => {
                        const [type, data] = event.split("\n");
                        return [type.slice(7), JSON.parse(data.slice(6))];
                    }),
                );
            }
            const live = await send(request);
            expect(live.meta).toMatchObject({
                title: "原问题",
                revision: 5,
                branchRevision: 1,
            });
            const replay = await send(request);
            const current = {
                revision: 5,
                branchRevision: 2,
                activeLeafMessageId: live.meta.messageId,
            };
            expect(replay.meta).toMatchObject({ ...current, title: "原问题" });
            expect(replay.done).toMatchObject(current);
            expect(JSON.stringify(replay)).not.toContain("机密");
            await store.nativeTransaction((db) => {
                db.prepare("UPDATE ai_messages SET projection='' WHERE id=?").run(first.userMessageId);
            });
            expect((await send(request)).meta.title).toBe("新对话");
            const next = await send({
                ...request,
                requestKey: "reuse-follow",
                message: "接着说",
                expectedRevision: replay.meta.revision,
                expectedBranchRevision: replay.meta.branchRevision,
                expectedActiveLeafMessageId: replay.meta.activeLeafMessageId,
            });
            expect(next.done).toMatchObject({
                branchRevision: 3,
                advanced: true,
            });
            await store.nativeTransaction((db) =>
                db
                    .prepare(
                        "UPDATE ai_conversations SET title_manual=1 WHERE id=?",
                    )
                    .run(conversationId),
            );
            expect((await send(request)).meta).toMatchObject({
                title: raw,
                branchRevision: 3,
            });
        },
    );
});

test("聊天按用途选模型，负向探测同时阻止新请求、历史图片和已准备的请求", async () => {
    const sent: Record<string, unknown>[] = [];
    await withAiService(
        {
            mock: {
                models: [
                    { id: "basic", supports_text: true },
                    {
                        id: "special", supports_text: true,
                        supports_vision: true,
                        supports_tools: true,
                    },
                ],
                onChat({ body }) {
                    sent.push(body);
                    return reply("普通文本");
                },
            },
        },
        async ({ service, store }) => {
            const { providers, tasks } = service;
            const models = await providers.listModels(owner);
            const basic = models.find((m) => m.modelId === "basic")!;
            const special = models.find((m) => m.modelId === "special")!;
            const configured = await providers.updateModel(owner, special.id, {
                reasoningOverride: { enabled: true, levels: ["high"] },
            });
            await providers.setPurposeDefault(owner, "chat", basic.id);
            for (const purpose of ["vision", "tools", "reasoning"] as const)
                await providers.setPurposeDefault(owner, purpose, special.id);
            const picture = {
                message: "看图",
                attachments: [
                    {
                        id: "img",
                        name: "one.png",
                        mimeType: "image/png",
                        type: "image" as const,
                        data: PNG_1X1_DATA_URL,
                    },
                ],
            };
            const tools = { message: "用工具", tools: { documents: true } };
            const reasoning = {
                message: "推理",
                reasoningEffort: "high" as const,
            };
            const ask = (request: ChatStreamRequest) =>
                collectChatStream(service.streamChat(owner, request));
            const initial = await ask(picture);
            const conversationId = initial.meta!.conversationId;
            const history = { message: "再说一遍", conversationId };
            const window = await service.getConversation(owner, conversationId, { limit: 1 });
            expect(window.messages.find(m => m.id === initial.meta!.userMessageId)).toMatchObject({
                unloaded: true, hasImageInput: true, content: "",
            });
            const followUp = { ...history, automaticModel: true, providerId: special.providerId, modelId: special.modelId };
            await expect(ask({ ...followUp, modelId: basic.modelId })).rejects.toMatchObject({ statusCode: 409 });
            await ask(followUp);
            expect(JSON.stringify(sent.at(-1))).toContain("data:image/");
            await ask(tools);
            await ask(reasoning);
            expect(sent.map((b) => b.model)).toEqual([
                "special",
                "special",
                "special",
                "special",
            ]);
            expect(sent[2]).toHaveProperty("tools");
            expect(sent[3]).toHaveProperty("reasoning_effort", "high");
            await expect(
                ask({ ...picture, modelId: basic.id }),
            ).rejects.toThrow();
            const prepared = await prepareChat(
                {
                    store,
                    providers,
                    webSearch: service.webSearch,
                    now: Date.now,
                },
                owner,
                picture,
            );
            tasks.register("capability.probe", providers.capabilityExecutor());
            for (const purpose of ["vision", "tools", "reasoning"] as const) {
                const probe = await tasks.submit(owner, {
                    kind: "capability.probe",
                    requestKey: "deny-" + purpose,
                    payload: {
                        purpose,
                        modelPk: special.id,
                        configurationId: configured.configurationId,
                    },
                });
                expect((await tasks.wait(owner, probe.taskId)).status).toBe(
                    "failed",
                );
            }
            const count = sent.length;
            await expect(
                store.nativeTransaction((db) => prepared.guard(db, true)),
            ).rejects.toMatchObject({ statusCode: 409 });
            for (const request of [picture, history, tools, reasoning])
                await expect(ask(request)).rejects.toThrow();
            expect(sent).toHaveLength(count);
            await ask({
                ...history,
                context: { excludeHistoricalImages: true },
            });
            expect(sent.at(-1)?.model).toBe("basic");
            expect(JSON.stringify(sent.at(-1))).not.toContain("data:image/");
        },
    );
});

test.each([false, true])("即时内容逐条检查原提问撤权（重新生成 %s）", async (regenerate) => {
    await withAiService(
        { mock: { models: ["gpt-4o"], onChat: () =>
            sseResponse([sseContent("首段"), sseContent("迟到内容"), SSE_DONE]) } },
        async ({ service }) => {
            const question = { message: "普通提问" };
            const first = regenerate
                ? (await collectChatStream(service.streamChat(owner, question))).meta
                : null;
            const stream = service.streamChat(owner, first ? {
                message: "",
                conversationId: first.conversationId,
                regenerateMessageId: first.messageId,
            } : question);
            const meta = (await stream.next()).value?.data as NonNullable<typeof first>;
            expect((await stream.next()).value).toMatchObject({ event: "token", data: "首段" });
            await service.conversations.updateMessage(owner, meta.conversationId, meta.userMessageId, {
                excluded: true,
                expectedRevision: 0,
            });
            await expect(stream.next()).rejects.toMatchObject({ statusCode: 409 });
        },
    );
});

test.each([false, true])("记录记忆期间撤权或写入失败均不会留下已派发调用（失败 %s）", async (fail) => {
    let calls = 0;
    await withAiService(
        { mock: { models: ["gpt-4o"], onChat: () => { calls++; return reply("不应请求"); } } },
        async ({ service, store }) => {
            await new spaces.AiSpaceService(store).remember(owner, {
                scope: "global", topic: "日程", content: "周三 10:00",
            });
            const doc = await new DocumentsService(store).create(owner, {
                title: "日程", body: "不可外发",
            });
            const mark = vi.spyOn(spaces, "markMemoriesUsed").mockImplementationOnce(async () => {
                if (fail) throw new Error("记录失败");
                await store.nativeTransaction((db) => {
                    db.prepare("UPDATE documents SET is_locked=1 WHERE id=?").run(doc.id);
                });
            });
            try {
                const task = await service.tasks.submit(owner, {
                    kind: "chat", requestKey: "dispatch",
                    payload: { message: "我的日程", context: { references: [
                        { type: "document", id: doc.id, version: doc.version },
                    ] } },
                });
                // Once locked, even the owner cannot observe this task via the public reader.
                await vi.waitFor(async () => {
                    const state = await store.nativeTransaction((db) => ({
                        task: db.prepare("SELECT status FROM ai_tasks WHERE id=?").get(task.taskId),
                        attempts: db.prepare(
                            "SELECT status FROM ai_task_attempts WHERE task_id=? AND status!='released'",
                        ).all(task.taskId),
                    }));
                    expect(state).toEqual({ task: { status: "failed" }, attempts: [] });
                }, { interval: 5 });
                expect(mark).toHaveBeenCalledOnce();
                expect(calls).toBe(0);
            } finally {
                mark.mockRestore();
            }
        },
    );
});

test.each([false, true])("普通重新生成不重复计算原提问，排除纯图后阻止发送（纯图 %s）", async (image) => {
    const sent: unknown[] = [];
    await withAiService(
        { mock: {
            models: [{ id: "small", supports_text: true, supports_streaming: true, context_length: 4096 }, { id: "visual", supports_text: true, supports_streaming: true, supports_vision: true }],
            onChat: ({ body }) => { sent.push(body.messages); return reply("回答"); },
        } },
        async ({ service }) => {
            const text = "问".repeat(2500);
            const first = (await collectChatStream(service.streamChat(owner, {
                message: image ? "" : text,
                modelId: image ? "visual" : "small",
                maxTokens: 200,
                attachments: image ? [{ id: "img", name: "one.png", mimeType: "image/png", type: "image", data: PNG_1X1_DATA_URL }] : undefined,
            }))).meta!;
            const request = {
                conversationId: first.conversationId, regenerateMessageId: first.messageId,
                message: "", modelId: "small", maxTokens: 200,
                context: { excludeHistoricalImages: true },
            };
            const preview = await service.chat.preview(owner, request);
            if (image) {
                expect(preview.problems.join()).toContain("保留历史图片");
                await expect(collectChatStream(service.streamChat(owner, request))).rejects.toMatchObject({ statusCode: 409 });
                expect(sent).toHaveLength(1);
            } else {
                expect(preview.problems).toEqual([]);
                await collectChatStream(service.streamChat(owner, request));
                expect(sent[1]).toEqual([{ role: "user", content: text }]);
            }
        },
    );
});

test.each(["先建议", "后建议", "超限"])("工具读取与生图建议：%s", async (order) => {
    const sent: unknown[] = [];
    let documentId = "";
    await withAiService(
        { mock: {
            models: [{ id: "tool-model", supports_text: true, supports_streaming: true, supports_tools: true, context_length: 4096 }],
            onChat: ({ body }) => {
                sent.push(body.messages);
                if (sent.length > 1) return reply("综合回答");
                const calls = [
                    { name: "generate_image", arguments: JSON.stringify({ prompt: "海面" }) },
                    { name: "read_document", arguments: JSON.stringify({ documentId, maxChars: 6000 }) },
                ];
                if (order === "后建议") calls.reverse();
                return sseResponse([sseChunk({ tool_calls: calls.map((fn, index) => ({
                    index, id: fn.name, type: "function", function: fn,
                })) }), SSE_DONE]);
            },
        } },
        async ({ store, service }) => {
            documentId = (await new DocumentsService(store).create(owner, {
                title: "说明", body: order === "超限" ? "读".repeat(6000) : "证据 SAMPLE-673",
            })).id;
            const result = await collectChatStream(service.streamChat(owner, {
                message: "阅读并配图", tools: { documents: true, images: true }, maxTokens: 200,
            }));
            if (order === "超限") {
                expect(result.error).toContain("超出容量");
                expect(sent).toHaveLength(1);
                return;
            }
            expect(JSON.stringify(sent[1])).toContain("SAMPLE-673");
            expect(result.tokens).toContain("综合回答");
            const saved = await service.getConversation(owner, result.meta!.conversationId);
            expect(saved.messages.at(-1)?.parts).toContainEqual(expect.objectContaining({
                type: "image-proposal", prompt: "海面",
            }));
        },
    );
});

test("已绑定临时任务重新打开时不借用其他窗口的租约", async () => {
    let reopen: () => Promise<void>;
    let renewed = false;
    await withAiService(
        { mock: { models: ["gpt-4o"], async onChat() { await reopen(); return reply("完成"); } } },
        async ({ store, service }) => {
            const payload = { message: "临时提问", historyEnabled: false };
            const plan = await prepareChat({ store, providers: service.providers, webSearch: service.webSearch, now: Date.now }, owner, payload);
            reopen = async () => {
                const binding = await store.nativeTransaction((db) => db.prepare(
                    "SELECT t.id,l.conversation_id,l.id AS lease FROM ai_tasks t JOIN ai_temporary_leases l ON t.conversation_id=l.conversation_id WHERE t.user_id=? AND t.status='running'",
                ).get(owner)!);
                const id = String(binding.conversation_id);
                const other = await service.acquireTemporaryLease(owner, id);
                await service.purgeTemporaryConversation(owner, id, String(binding.lease));
                const opened = await store.nativeTransaction((db) => persistence.openChat(db, owner, plan, Date.now(), String(binding.id)));
                expect(opened.temporaryLease!.id).not.toBe(other.id);
                await service.purgeTemporaryConversation(owner, id, opened.temporaryLease!.id);
                renewed = (await service.renewTemporaryLease(owner, id, other.id)).id === other.id;
            };
            const task = await service.tasks.submit(owner, { kind: "chat", requestKey: "lease", payload });
            await service.tasks.wait(owner, task.taskId);
            expect(renewed).toBe(true);
        },
    );
});

function requestDocument(id: string) {
    return sseResponse([
        sseChunk({
            tool_calls: [
                {
                    index: 0,
                    id: "read",
                    type: "function",
                    function: {
                        name: "read_document",
                        arguments: JSON.stringify({ documentId: id }),
                    },
                },
            ],
        }),
        SSE_DONE,
    ]);
}

test("工具文档在第二次请求发出后被锁定，实时流不发送迟到内容", async () => {
    let documentId = "",
        calls = 0;
    let lock: () => Promise<void>;
    await withAiService(
        {
            mock: {
                models: [{ id: "tool-model", supports_text: true, supports_streaming: true, supports_tools: true }],
                async onChat() {
                    if (++calls === 1) return requestDocument(documentId);
                    await lock();
                    return reply("撤权后不得出现 LATE-898");
                },
            },
        },
        async ({ store, service }) => {
            documentId = (
                await new DocumentsService(store).create(owner, {
                    title: "说明",
                    body: "测试来源 SAMPLE-673",
                })
            ).id;
            lock = () =>
                store.nativeTransaction((db) => {
                    db.prepare(
                        "UPDATE documents SET is_locked=1 WHERE id=?",
                    ).run(documentId);
                });
            const stream = await service.chat.immediate(owner, {
                message: "读说明",
                tools: { documents: true },
            });
            const events = await new Response(stream).text();
            expect(calls).toBe(2);
            expect(events).toContain("event: error");
            expect(events).not.toContain("LATE-898");
            expect(
                JSON.stringify(await service.tasks.recent(owner)),
            ).not.toContain("LATE-898");
        },
    );
});

test.each(["有效", "文档锁定", "自动路由变化"])(
    "工具回答在检查点后断电：重启只保留仍获授权的可见正文（%s）",
    async (scenario) => {
        const locked = scenario === "文档锁定";
        let documentId = "",
            calls = 0;
        await withAiService(
            {
                mock: {
                    models: [toolModel, { ...toolModel, id: "other-tool" }],
                    onChat: () =>
                        ++calls === 1
                            ? requestDocument(documentId)
                            : reply(
                                  "<think>不要保留 HIDDEN-876</think>已读 CHECK-785",
                              ),
                },
            },
            async ({ store, service }) => {
                documentId = (
                    await new DocumentsService(store).create(owner, {
                        title: "说明",
                        body: "正文 CHECK-785",
                    })
                ).id;
                const ready = Promise.withResolvers<void>(),
                    release = Promise.withResolvers<void>();
                const old = new AiTaskService({ store });
                const { chat, tasks: restart } = service;
                const [one, two] = await service.providers.listModels(owner);
                await service.providers.setPurposeDefault(owner, "chat", one.id);
                old.register("chat", {
                    authorize: chat.authorize.bind(chat),
                    guard: chat.guard.bind(chat),
                    guardRead: chat.guardRead.bind(chat),
                    interrupt: chat.interrupt.bind(chat),
                    queued: chat.queued.bind(chat),
                    execute: (ctx) =>
                        chat.execute({
                            ...ctx,
                            checkpoint: async (progress, guard) => {
                                await ctx.checkpoint(progress, guard);
                                if (
                                    (progress as ChatProgress).text.includes(
                                        "CHECK-785",
                                    )
                                ) {
                                    ready.resolve();
                                    await release.promise;
                                }
                            },
                        }),
                });
                try {
                    const { taskId } = await old.submit(owner, {
                        kind: "chat",
                        requestKey: "recover-tool",
                        payload: {
                            message: "读取说明",
                            tools: { documents: true },
                        },
                    });
                    await ready.promise;
                    const before = await old.get(owner, taskId);
                    const parts = (before.progress as ChatProgress).parts;
                    expect(parts).toMatchObject([
                        { type: "tool-call", callId: "read", toolName: "documents", args: { documentId } },
                        { type: "tool-result", callId: "read", toolName: "documents" },
                        { type: "sources", sources: [{ type: "document", documentId }] },
                    ]);
                    expect(parts?.[1] && "result" in parts[1] ? parts[1].result : undefined).toBeUndefined();
                    expect(JSON.stringify(parts)).not.toContain("正文 CHECK-785");
                    expect(JSON.stringify(parts)).not.toContain("snippet");
                    expect((before.progress as ChatProgress).text).toContain(
                        "CHECK-785",
                    );
                    await store.nativeTransaction((db) => {
                        const row = db
                            .prepare(
                                "SELECT context_json FROM ai_messages WHERE task_id=? AND role='assistant'",
                            )
                            .get(taskId);
                        expect(
                            JSON.parse(String(row?.context_json)).references,
                        ).toMatchObject([
                            {
                                type: "document",
                                id: documentId,
                                origin: "tool",
                            },
                        ]);
                        if (locked)
                            db.prepare(
                                "UPDATE documents SET is_locked=1 WHERE id=?",
                            ).run(documentId);
                    });
                    if (locked)
                        await expect(
                            old.get(owner, taskId),
                        ).rejects.toMatchObject({ statusCode: 404 });
                    if (scenario === "自动路由变化")
                        await service.providers.setPurposeDefault(owner, "chat", two.id);
                    await restart.recover();
                    const done = await restart.get(owner, taskId);
                    expect(done.status).toBe("unknown");
                    expect(done.attempts.map((a) => a.status)).toEqual([
                        "settled",
                        "unknown",
                    ]);
                    const { messages, conversation } =
                        await service.getConversation(
                            owner,
                            before.conversationId!,
                        );
                    expect(conversation.activeLeafMessageId).toBeNull();
                    const assistant = messages.filter(
                        (m) => m.role === "assistant",
                    );
                    if (scenario !== "有效") {
                        expect(done.progress).toBeNull();
                        expect(done.resultId).toBeNull();
                        expect(assistant).toEqual([]);
                    } else {
                        expect(done.resultId).toBe(
                            (before.progress as ChatProgress).meta!
                                .assistantMessageId,
                        );
                        expect(done.progress).toMatchObject({
                            text: "已读 CHECK-785",
                        });
                        expect(assistant).toMatchObject([
                            {
                                id: done.resultId,
                                content: "已读 CHECK-785",
                                parts: [{ type: "text", text: "已读 CHECK-785" }, ...parts!],
                                status: "interrupted",
                            },
                        ]);
                    }
                    expect(calls).toBe(2);
                } finally {
                    release.resolve();
                    await old.shutdown();
                }
            },
        );
    },
);

test.each([
    "断连",
    "超时",
    "HTTP 202",
    "HTTP 408",
    "HTTP 504",
    "响应体中断",
    "HTTP 429",
])(
    "外部搜索 %s：不确定时留下待核对的尝试且不再调用模型，明确拒绝可继续",
    async (fault) => {
        let calls = 0,
            searches = 0;
        await withAiService(
            {
                mock: {
                    models: [{ id: "tool-model", supports_text: true, supports_streaming: true, supports_tools: true }],
                    onRequest(url) {
                        if (!url.includes("google.serper.dev")) return null;
                        searches++;
                        if (fault === "断连")
                            throw new TypeError("connection reset");
                        if (fault === "超时")
                            throw new DOMException("timeout", "TimeoutError");
                        if (fault === "HTTP 202") return Response.json({ job_id: "queued-search" }, { status: 202 });
                        if (fault === "响应体中断")
                            return new Response(
                                new ReadableStream({
                                    start(sink) {
                                        sink.error(
                                            new Error("interrupted body"),
                                        );
                                    },
                                }),
                            );
                        return new Response(null, {
                            status: Number(fault.slice(-3)),
                        });
                    },
                    onChat: () =>
                        ++calls === 1
                            ? sseResponse([
                                  sseChunk({
                                      tool_calls: [
                                          {
                                              index: 0,
                                              id: "search",
                                              type: "function",
                                              function: {
                                                  name: "web_search",
                                                  arguments: JSON.stringify({
                                                      query: "本轮搜索",
                                                  }),
                                              },
                                          },
                                      ],
                                  }),
                                  SSE_DONE,
                              ])
                            : reply("搜索未成功"),
                },
            },
            async ({ service }) => {
                await service.saveWebSearchConfig(ADMIN_USER.id, {
                    providerType: "serper",
                    enabled: true,
                    apiKey: "serper-key",
                });
                const request = {
                    kind: "chat",
                    requestKey: "search-receipt",
                    payload: { message: "搜索", tools: { webSearch: true } },
                };
                const task = await service.tasks.submit(owner, request);
                const result = await service.tasks.wait(owner, task.taskId);
                const refused = fault === "HTTP 429";
                if (fault === "HTTP 202") expect(result.attempts[1].upstreamId).toBe("queued-search");
                expect(result.status).toBe(refused ? "succeeded" : "unknown");
                expect(result.attempts[1]).toMatchObject({
                    providerId: "search:serper",
                    status: refused ? "settled" : "unknown",
                });
                expect((await service.tasks.usage(owner)).reservedMs > 0).toBe(
                    !refused,
                );
                expect(
                    (await service.tasks.submit(owner, request)).taskId,
                ).toBe(task.taskId);
                expect(searches).toBe(1);
                expect(calls).toBe(refused ? 2 : 1);
            },
        );
    },
);

test("空的截断回答不保留结果锚点，也不推进主线", async () => {
    await withAiService(
        {
            mock: {
                models: ["gpt-4o"],
                onChat: () =>
                    sseResponse([
                        sseChunk(
                            {},
                            {
                                choices: [
                                    {
                                        index: 0,
                                        delta: {},
                                        finish_reason: "length",
                                    },
                                ],
                            },
                        ),
                        SSE_DONE,
                    ]),
            },
        },
        async ({ service }) => {
            const task = await service.tasks.submit(owner, {
                kind: "chat",
                requestKey: "empty-cut",
                payload: { message: "问题" },
            });
            const result = await service.tasks.wait(owner, task.taskId);
            expect(result).toMatchObject({ status: "failed", resultId: null });
            const { conversation, messages } = await service.getConversation(
                owner,
                result.conversationId!,
            );
            expect(messages.map((m) => m.role)).toEqual(["user"]);
            expect(conversation.activeLeafMessageId).toBeNull();
        },
    );
});

test.each([false, true])("未知工具、空查询与被拦截网页不记尝试，外部搜索和公开网页按真实派发分开计量（派发前停用 %s）", async (disable) => {
    let searches = 0;
    const calls = [
        "unknown_tool",
        "web_search",
        "fetch_webpage",
        "web_search",
        "fetch_webpage",
    ];
    let pages = 0;
    await withAiService(
        {
            mock: {
                models: [{ id: "tool-model", supports_text: true, supports_streaming: true, supports_tools: true }],
                onRequest(url) {
                    if (url === "https://1.1.1.1/") {
                        pages++;
                        return new Response("公开网页", {
                            headers: { "content-type": "text/plain" },
                        });
                    }
                    if (!url.includes("google.serper.dev")) return null;
                    searches++;
                    return Response.json({ organic: [] });
                },
                onChat: ({ callIndex }) =>
                    callIndex === 1
                        ? sseResponse([
                              sseChunk({
                                  tool_calls: calls.map((name, index) => ({
                                      index,
                                      id: "call" + index,
                                      type: "function",
                                      function: {
                                          name,
                                          arguments: JSON.stringify(
                                              name === "fetch_webpage"
                                                  ? {
                                                        url:
                                                            index === 2
                                                                ? "http://127.0.0.1/"
                                                                : "https://1.1.1.1/",
                                                    }
                                                  : {
                                                        query:
                                                            index === 1
                                                                ? ""
                                                                : "实际搜索",
                                                    },
                                          ),
                                      },
                                  })),
                              }),
                              SSE_DONE,
                          ])
                        : reply("完成"),
            },
        },
        async ({ service, providerId, store }) => {
            if (disable) {
                const authorize = service.chat.authorize.bind(service.chat);
                let dispatches = 0;
                vi.spyOn(service.chat, "authorize").mockImplementation(async (input, phase) => {
                    const target = await authorize(input, phase);
                    if (phase === "dispatch" && ++dispatches === 2)
                        await store.nativeTransaction((db) => {
                            db.prepare("UPDATE ai_web_search_configs SET enabled=0").run();
                        });
                    return target;
                });
            }
            await service.saveWebSearchConfig(ADMIN_USER.id, {
                providerType: "serper",
                enabled: true,
                apiKey: "serper-key",
            });
            const task = await service.tasks.submit(owner, {
                kind: "chat",
                requestKey: "metered-search",
                payload: { message: "请搜索", tools: { webSearch: true } },
            });
            const result = await service.tasks.wait(owner, task.taskId);
            if (disable) {
                expect(result.status).not.toBe("succeeded");
                expect(searches).toBe(0);
                expect(pages).toBe(0);
                return;
            }
            expect(result.status).toBe("succeeded");
            expect(searches).toBe(1);
            expect(pages).toBe(1);
            expect(result.attempts).toMatchObject([
                { providerId, status: "settled" },
                {
                    providerId: "search:serper",
                    modelId: "web-search",
                    status: "settled",
                },
                {
                    providerId: "public-web",
                    modelId: "fetch-webpage",
                    status: "settled",
                },
                { providerId, status: "settled" },
            ]);
        },
    );
});

test("更新会话偏好后，只有本人能停止后台续问且不返回旧正文", async () => {
    const started = Promise.withResolvers<AbortSignal>();
    const release = Promise.withResolvers<Response>();
    let first = true;
    await withAiService({ mock: {
        models: ["gpt-4o"],
        onChat: ({ signal }) => {
            if (first) {
                first = false;
                return reply("首轮");
            }
            started.resolve(signal!);
            return release.promise;
        },
    } }, async ({ service }) => {
        const root = (await collectChatStream(service.streamChat(owner, { message: "根节点" }))).meta!;
        const { taskId } = await service.tasks.submit(owner, {
            kind: "chat", requestKey: "stop-stale",
            payload: { conversationId: root.conversationId, expectedRevision: 0, expectedBranchRevision: 1,
                expectedActiveLeafMessageId: root.messageId, message: "续问" },
        });
        try {
            const upstream = await started.promise;
            await service.updateConversation(owner, root.conversationId, {
                expectedRevision: 0, interaction: { modelPk: null },
            });
            await expect(service.tasks.get(owner, taskId)).rejects.toMatchObject({ statusCode: 404 });
            const control = { taskId, status: "running", redacted: true };
            expect(await service.tasks.recent(owner)).toContainEqual(control);
            expect(await service.tasks.control(owner, taskId)).toEqual(control);
            expect(await service.tasks.recent(SECOND_USER.id)).toEqual([]);
            await expect(service.tasks.control(SECOND_USER.id, taskId)).rejects.toMatchObject({ statusCode: 404 });
            await expect(service.tasks.observe(owner, taskId).next()).rejects.toMatchObject({ statusCode: 404 });
            await expect(service.tasks.cancel(SECOND_USER.id, taskId)).rejects.toMatchObject({ statusCode: 404 });
            expect(upstream.aborted).toBe(false);
            expect(await service.tasks.cancel(owner, taskId)).toEqual({ taskId, status: "cancel_requested", redacted: true });
            expect(upstream.aborted).toBe(true);
            await expect(service.tasks.get(owner, taskId)).rejects.toMatchObject({ statusCode: 404 });
            await expect(service.tasks.control(owner, taskId)).rejects.toMatchObject({ statusCode: 404 });
            expect((await service.tasks.recent(owner)).some((row) => row.taskId === taskId)).toBe(false);
        } finally {
            release.resolve(reply("过期正文"));
            await service.tasks.shutdown();
        }
    });
});

for (const scenario of ["只沿已推进的前驱续写", "遇 A→B→A 停止，不把旧结果当成活动分支", "前驱新增图片时停止", "前驱新增文本附件时停止"])
    test(`排队续问${scenario}`, async () => {
        const switchAway = scenario.startsWith("遇");
        const attachments = scenario.includes("图片")
            ? [{ id: "img", name: "one.png", mimeType: "image/png", type: "image", data: PNG_1X1_DATA_URL }]
            : scenario.includes("文本附件")
              ? [{ id: "txt", name: "one.txt", mimeType: "text/plain", type: "text", data: "附件正文" }]
              : undefined;
        const started = Promise.withResolvers<void>(),
            release = Promise.withResolvers<void>();
        const calls: string[] = [];
        await withAiService(
            {
                mock: {
                    models: [{ id: "gpt-4o", supports_vision: true }],
                    onChat: async ({ body }) => {
                        calls.push(JSON.stringify(body));
                        if (calls.length === 2) {
                            started.resolve();
                            await release.promise;
                        }
                        return reply("回答" + calls.length);
                    },
                },
            },
            async ({ service }) => {
                const [model] = await service.listModels(owner);
                await service.providers.setPurposeDefault(owner, "chat", model.id);
                await service.providers.setPurposeDefault(owner, "vision", model.id);
                const first = (
                    await collectChatStream(
                        service.streamChat(owner, { message: "根节点" }),
                    )
                ).meta!;
                const { conversationId } = first;
                const payload = {
                    conversationId,
                    expectedRevision: 0,
                    expectedBranchRevision: 1,
                    expectedActiveLeafMessageId: first.messageId,
                    message: "问题二",
                };
                const submit: TaskRequest = {
                    kind: "chat",
                    requestKey: "second",
                    payload: { ...payload, attachments },
                };
                const next = await service.tasks.submit(owner, submit);
                await started.promise;
                const queued = await service.tasks.submit(owner, {
                    ...submit,
                    requestKey: "third",
                    payload: { ...payload, message: "问题三" },
                    predecessorId: next.taskId,
                });
                try {
                    expect(await service.tasks.originalQuestion(owner, queued.taskId)).toEqual({ message: "问题三" });
                    await expect(service.tasks.originalQuestion(SECOND_USER.id, queued.taskId)).rejects.toMatchObject({ statusCode: 404 });
                    await expect(service.tasks.originalQuestion(owner, next.taskId)).rejects.toMatchObject({ statusCode: 404 });
                    expect((await service.tasks.get(owner, queued.taskId)).status).toBe("queued");
                    expect(calls).toHaveLength(2);
                    if (switchAway) {
                        await service.updateConversation(
                            owner,
                            conversationId,
                            {
                                expectedBranchRevision: 1,
                                activeLeafMessageId: first.userMessageId,
                            },
                        );
                        await service.updateConversation(
                            owner,
                            conversationId,
                            {
                                expectedBranchRevision: 2,
                                activeLeafMessageId: first.messageId,
                            },
                        );
                    }
                } finally {
                    release.resolve();
                }
                const second = await service.tasks.wait(owner, next.taskId);
                expect(second.status).toBe("succeeded");
                const third = await service.tasks.wait(owner, queued.taskId);
                const { conversation, messages } =
                    await service.getConversation(owner, conversationId);
                expect(
                    messages.find((m) => m.id === second.resultId)?.content,
                ).toBe("回答2");
                if (switchAway || attachments) {
                    expect(third.status).toBe("failed");
                    await expect(
                        service.tasks.originalQuestion(owner, third.taskId),
                    ).resolves.toEqual({ message: "问题三" });
                    await expect(
                        service.tasks.originalQuestion(
                            SECOND_USER.id,
                            third.taskId,
                        ),
                    ).rejects.toMatchObject({ statusCode: 404 });
                    expect(calls).toHaveLength(2);
                    expect(conversation.activeLeafMessageId).toBe(
                        switchAway ? first.messageId : second.resultId,
                    );
                } else {
                    expect(third.status, third.reason).toBe("succeeded");
                    await expect(
                        service.tasks.originalQuestion(owner, third.taskId),
                    ).rejects.toMatchObject({ statusCode: 404 });
                    expect(calls[2]).toContain("回答2");
                    expect(
                        messages.find((m) => m.content === "问题三")
                            ?.parentMessageId,
                    ).toBe(second.resultId);
                    expect(conversation.activeLeafMessageId).toBe(
                        third.resultId,
                    );
                }
            },
        );
    });

test.each([400, 408, 502, 504])(
    "HTTP %i：只有明确拒绝释放预占，同键不重发",
    async (status) => {
        let calls = 0;
        await withAiService(
            {
                mock: {
                    models: ["gpt-4o"],
                    onChat: () => {
                        calls++;
                        return new Response(null, { status });
                    },
                },
            },
            async ({ service }) => {
                const request = {
                    kind: "chat",
                    requestKey: "upstream-status",
                    payload: { message: "一次请求" },
                };
                const first = await service.tasks.submit(owner, request);
                const task = await service.tasks.wait(owner, first.taskId);
                const refused = status === 400;
                expect(task.status).toBe(refused ? "failed" : "unknown");
                expect(task.attempts.map((a) => a.status)).toEqual([
                    refused ? "settled" : "unknown",
                ]);
                const usage = await service.tasks.usage(owner);
                // HTTP status settles acceptance, not a missing price. Do not infer zero cost.
                expect(usage.outstanding).toBe(1);
                expect(usage.unknown).toBe(1);
                expect(task.attempts[0].costMicros).toBeNull();
                if (refused) expect(usage.reservedMs).toBe(0);
                else expect(usage.reservedMs).toBeGreaterThan(0);
                expect(
                    (await service.tasks.submit(owner, request)).taskId,
                ).toBe(task.taskId);
                expect(calls).toBe(1);
            },
        );
    },
);

test.each([
    [false, false, false],
    [true, false, false],
    [false, true, false],
    [false, false, true],
])(
    "真实聊天执行器：暂存后断电（已预占 %s，恢复暂存授权失败 %s，首次旁支 %s）保留提问和附件",
    async (reserved, denied, side) => {
        const calls: string[] = [];
        await withAiService(
            {
                mock: {
                    models: [{ id: "gpt-4o", supports_text: true, supports_streaming: true, supports_vision: true }],
                    onChat: ({ body }) => {
                        calls.push(JSON.stringify(body));
                        return reply("唯一回答");
                    },
                },
            },
            async ({ store, service }) => {
                const ready = Promise.withResolvers<void>(),
                    release = Promise.withResolvers<void>();
                const old = new AiTaskService({ store }),
                    restart = new AiTaskService({ store });
                const chat = service.chat;
                let hold: string | undefined;
                old.register("chat", {
                    authorize: chat.authorize.bind(chat),
                    guard: chat.guard.bind(chat),
                    interrupt: chat.interrupt.bind(chat),
                    queued: chat.queued.bind(chat),
                    execute: (ctx) =>
                        chat.execute({
                            ...ctx,
                            reserve: async (quote) => {
                                if (reserved) hold = await ctx.reserve(quote);
                                ready.resolve();
                                await release.promise;
                                throw new Error(
                                    "old worker lost its generation",
                                );
                            },
                        }),
                });
                restart.register("chat", chat);
                try {
                    const main = side ? (await collectChatStream(
                        service.streamChat(owner, { message: "主线" }),
                    )).meta : undefined;
                    calls.length = 0;
                    const first = await old.submit(owner, {
                        kind: "chat",
                        requestKey: "once",
                        payload: {
                            ...(main && {
                                conversationId: main.conversationId,
                                expectedActiveLeafMessageId: main.messageId,
                                expectedRevision: 0,
                                expectedBranchRevision: 1,
                                parentMessageId: main.messageId,
                                sideThreadId: "first-side-thread",
                            }),
                            message: "唯一提问",
                            attachments: [
                                {
                                    id: "img",
                                    name: "one.png",
                                    mimeType: "image/png",
                                    type: "image",
                                    data: PNG_1X1_DATA_URL,
                                },
                            ],
                        },
                    });
                    await ready.promise;
                    const state = () =>
                        store.nativeTransaction((db) => ({
                            conversations: db
                                .prepare(
                                    "SELECT id FROM ai_conversations WHERE user_id=?",
                                )
                                .all(owner),
                            rows: db
                                .prepare(
                                    "SELECT id,role,parent_message_id FROM ai_messages WHERE task_id=? ORDER BY rowid",
                                )
                                .all(first.taskId),
                            assets: db
                                .prepare(
                                    "SELECT id FROM ai_blobs WHERE user_id=?",
                                )
                                .all(owner),
                        }));
                    const staged = await state();
                    if (denied) {
                        const open = persistence.openChat;
                        vi.spyOn(
                            persistence,
                            "openChat",
                        ).mockImplementationOnce((db, user, plan, now, id) => {
                            const opened = open(db, user, plan, now, id);
                            plan.guard = () => {
                                throw new Error("暂存授权已失效");
                            };
                            return opened;
                        });
                    }
                    await restart.recover();
                    const done = await restart.wait(owner, first.taskId);
                    if (denied) {
                        expect(done.status).toBe("failed");
                        const after = await state();
                        expect(after.conversations).toEqual(
                            staged.conversations,
                        );
                        expect(after.assets).toEqual(staged.assets);
                        expect(after.rows).toEqual([staged.rows[0]]);
                        expect(calls).toEqual([]);
                        return;
                    }
                    expect(done.status).toBe("succeeded");
                    expect(done.attempts).toHaveLength(1);
                    if (reserved) expect(done.attempts[0].attemptId).toBe(hold);
                    expect(staged.conversations).toEqual([
                        { id: done.conversationId },
                    ]);
                    expect(staged.rows).toMatchObject([
                        { role: "user" },
                        {
                            role: "assistant",
                            id: done.resultId,
                            parent_message_id: staged.rows[0].id,
                        },
                    ]);
                    expect(staged.assets).toHaveLength(1);
                    expect(await state()).toEqual(staged);
                    if (main) {
                        expect((await service.getConversation(owner, main.conversationId)).conversation)
                            .toMatchObject({ activeLeafMessageId: main.messageId, branchRevision: 1 });
                        await expect(service.chat.preview(owner, {
                            conversationId: main.conversationId,
                            parentMessageId: main.messageId,
                            sideThreadId: "first-side-thread",
                            message: "不能占用",
                        })).rejects.toThrow("该旁支已经存在");
                    }
                    expect(calls).toHaveLength(1);
                    expect(calls[0]).toContain(PNG_1X1_DATA_URL);
                } finally {
                    if (denied) vi.mocked(persistence.openChat).mockRestore();
                    release.resolve();
                    await old.shutdown();
                    await restart.shutdown();
                }
            },
        );
    },
);

test("A→B→A 后既不补齐旧客户端缺失的前置条件，也不接受旧修订", async () => {
    let calls = 0;
    await withAiService(
        {
            mock: {
                models: ["gpt-4o"],
                onChat: () => {
                    calls++;
                    return reply("原回答");
                },
            },
        },
        async ({ service }) => {
            const first = (
                await collectChatStream(
                    service.streamChat(owner, { message: "提问" }),
                )
            ).meta!;
            const { conversationId } = first;
            for (const [i, activeLeafMessageId] of [
                first.userMessageId,
                first.messageId,
            ].entries())
                await service.updateConversation(owner, conversationId, {
                    expectedBranchRevision: i + 1,
                    activeLeafMessageId,
                });
            for (const precondition of [
                {},
                { expectedRevision: 0, expectedBranchRevision: 3 },
                {
                    expectedBranchRevision: 3,
                    expectedActiveLeafMessageId: first.messageId,
                },
                {
                    expectedRevision: 0,
                    expectedActiveLeafMessageId: first.messageId,
                },
                {
                    expectedBranchRevision: 1,
                    expectedRevision: 0,
                    expectedActiveLeafMessageId: first.messageId,
                },
            ]) {
                await expect(
                    service.tasks.submit(owner, {
                        kind: "chat",
                        payload: {
                            message: "不可外发",
                            conversationId,
                            ...precondition,
                        },
                        requestKey: crypto.randomUUID(),
                    }),
                ).rejects.toMatchObject({ statusCode: 409 });
            }
            expect(calls).toBe(1);
        },
    );
});

test.each(["disabled=1", "soft_deleted_at=1"])("预占后停用账户（%s）释放预占且不再派发", async (change) => {
    let calls = 0;
    await withAiService({ mock: { models: ["gpt-4o"], onChat() {
        calls++;
        return reply("不可见");
    } } }, async ({ store, service }) => {
        const execute = service.chat.execute.bind(service.chat);
        vi.spyOn(service.chat, "execute").mockImplementation(ctx => execute({
            ...ctx,
            dispatch: async id => {
                await store.nativeTransaction(db => db.prepare(`UPDATE users SET ${change} WHERE id=?`).run(owner));
                return ctx.dispatch(id);
            },
        }));
        const task = await service.tasks.submit(owner, {
            kind: "chat", payload: { message: "仅内部" }, requestKey: "before-disable",
        });
        const result = await service.tasks.wait(owner, task.taskId);
        expect(result.status).toBe("failed");
        expect(result.attempts.map(a => a.status)).toEqual(["released"]);
        expect((await service.tasks.usage(owner)).reservedMs).toBe(0);
        await expect(service.tasks.submit(owner, {
            kind: "chat", payload: { message: "新请求" }, requestKey: "after-disable",
        })).rejects.toMatchObject({ statusCode: 403 });
        expect(calls).toBe(0);
    });
});

test("工具调用进度写入 progress.parts，documents 结果保持脱敏且中断不丢失", async () => {
    let documentId = "";
    let calls = 0;
    await withAiService(
        {
            mock: {
                models: [toolModel],
                onChat: () =>
                    ++calls === 1
                        ? requestDocument(documentId)
                        : reply("检索完成"),
            },
        },
        async ({ service, store }) => {
            const docs = new DocumentsService(store);
            documentId = (await docs.create(owner, { title: "私密笔记", body: "秘密原文片段" })).id;
            const task = await service.tasks.submit(owner, {
                kind: "chat",
                requestKey: "tool-progress-persist",
                payload: { message: "查笔记", tools: { documents: true } },
            });
            const done = await service.tasks.wait(owner, task.taskId);
            expect(done.status).toBe("succeeded");
            const progress = done.progress as ChatProgress;
            const callPart = progress.parts?.find((p) => p.type === "tool-call");
            const resultPart = progress.parts?.find((p) => p.type === "tool-result");
            expect(callPart).toMatchObject({ type: "tool-call", callId: "read", toolName: "documents" });
            expect(resultPart).toMatchObject({ type: "tool-result", callId: "read", toolName: "documents" });
            expect(resultPart && "result" in resultPart ? resultPart.result : undefined).toBeUndefined();
            expect(JSON.stringify(progress)).not.toContain("秘密原文片段");
        },
    );
});

test("shared_usage_pending 共享服务商断连取消任务且无实时流时拒绝派发", async () => {
    let calls = 0;
    await withAiService(
        {
            mock: {
                models: ["gpt-4o"],
                onChat: () => {
                    calls++;
                    return reply("不应后台派发");
                },
            },
        },
        async ({ service, store }) => {
            const provider = await createTestProvider(service, owner, { scope: "system" });
            await store.nativeTransaction((db) =>
                db.prepare("UPDATE ai_providers SET shared_usage_pending=1 WHERE id=?").run(provider.id),
            );
            const gate = pauseExecution(service.chat);
            try {
                const stream = await service.chat.immediate(owner, {
                    message: "待确认共享服务商断连",
                    providerId: provider.id,
                    modelId: "gpt-4o",
                });
                await stream.cancel();
                gate.resolve();
                const done = await service.tasks.wait(owner, stream.taskId);
                expect(done.status).toBe("cancelled");
                expect(done.attempts).toEqual([]);
                expect(calls).toBe(0);
            } finally {
                gate.dispose();
            }

            // Simulate a restart/detached worker where #live does not contain the taskId.
            const taskId = "detached-pending-task";
            const payload = { message: "重启恢复", providerId: provider.id, modelId: "gpt-4o" };
            await service.chat.authorize({ taskId, userId: owner, payload }, "submit");
            await expect(
                store.nativeTransaction((db) =>
                    service.chat.guard(db, { taskId, userId: owner, payload }, "claim"),
                ),
            ).rejects.toMatchObject({ statusCode: 403 });
            expect(calls).toBe(0);
        },
    );
});

test("同服务商多模型且默认模型不支持工具时，automaticModel 仅接受默认模型并拒绝 sibling 返回 409", async () => {
    await withAiService(
        {
            mock: {
                models: ["plain", "tool-capable"],
                onChat: () => reply("ok"),
            },
        },
        async ({ service }) => {
            const [provider] = await service.listProviders(owner);
            const models = await service.listModels(owner);
            const plain = models.find((m) => m.modelId === "plain")!;
            const toolModel = models.find((m) => m.modelId === "tool-capable")!;
            await service.updateModel(owner, plain.id, { isDefault: true, supportsTools: false });
            await service.updateModel(owner, toolModel.id, { isDefault: false, supportsTools: true });

            const okTask = await service.tasks.submit(owner, {
                kind: "chat",
                requestKey: "auto-route-plain",
                payload: {
                    message: "hello",
                    automaticModel: true,
                    providerId: provider.id,
                    modelId: plain.modelId,
                    tools: { documents: false },
                },
            });
            expect((await service.tasks.wait(owner, okTask.taskId)).status).toBe("succeeded");

            await expect(
                service.tasks.submit(owner, {
                    kind: "chat",
                    requestKey: "auto-route-sibling",
                    payload: {
                        message: "hello tools",
                        automaticModel: true,
                        providerId: provider.id,
                        modelId: toolModel.modelId,
                        tools: { documents: true },
                    },
                }),
            ).rejects.toMatchObject({ statusCode: 409 });
        },
    );
});
