import { createRef, useImperativeHandle, useState, type Ref } from "react";
import { expect, test, vi } from "vitest";
import { useImageWorkspace } from "./useImageWorkspace.ts";
import type { TaskAttempt, TaskSnapshot } from "@shared/ai/tasks.ts";
import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";
import { okEnvelopeResponse, requestPath, withMockFetch } from "../../testing/helpers.ts";
import { withMounted } from "../../testing/react.ts";
import { AnswerActions, AnswerEvidence } from "./AnswerActions.tsx";
import { ImageBatchStatus } from "./ImageBatchStatus.tsx";
import { ImageInteractionProvider, ImageStudio } from "./ImageStudio.tsx";
import { imageSlotState, projectImageBatch, type ImageCell } from "./image-batch.ts";
import { makeAiMessage } from "./test-helpers.ts";
import type { AskSession } from "./useAskSession.ts";
import { useChatTasks } from "./useChatTasks.ts";

function attempt(status: TaskAttempt["status"], id = "1"): TaskAttempt {
    return { status, attemptId: id, images: 1, requestedImages: 1, providerId: "provider", modelId: "brush",
        upperMicros: null, costMicros: null, currency: "USD", priceVersion: null, durationMs: null,
        inputTokens: null, outputTokens: null, upstreamId: null, overLimit: false };
}
function snapshot(taskId: string, overrides: Partial<TaskSnapshot> = {}): TaskSnapshot {
    return { taskId, kind: "image-generation", status: "partial", conversationId: "c-1", seq: 1, generation: 1,
        modelId: "brush", providerId: "provider", reason: null, createdAt: 1, updatedAt: 2, resultId: null,
        progress: { saved: 1, failed: [2], count: 2 }, attempts: [attempt("settled"), attempt("settled", "2")],
        budget: { maxCalls: 2, maxImages: 2, maxDurationMs: 10000, maxCostMicros: null, currency: "USD" }, ...overrides };
}
const pending = { taskId: "active", type: "image-pending", prompt: "phone", size: "9:16", position: 2 } as const;
const failed = { ...pending, type: "image-failed", modelPk: "drawing", reason: "配额不足" } as const;
const saved = { ...pending, type: "image-result", position: 1, prompt: "wide", size: "4096x256", modelPk: "drawing",
    imageId: "image", assetId: "asset", modelId: "brush", providerName: "Art", mimeType: "image/png", bytes: 100, sourceId: null } as const;
const running = snapshot("active", { status: "running", progress: { saved: 1, failed: [], count: 2 },
    attempts: [attempt("settled"), attempt("dispatching", "2")] });

test("只有消息、串行派发和检查点一致时才报当前格；删除不改变位置", () => {
    const project = (changes: Partial<TaskSnapshot>, cells: ImageCell[] = [saved, pending]) =>
        projectImageBatch("active", cells, { ...running, ...changes });
    expect(project({}).generating).toBe(2);
    expect(project({}, [{ type: "image-deleted", position: 1 }, pending]).generating).toBe(2);
    expect(project({}, [{ ...pending, position: 1 }, pending]).generating).toBeUndefined();
    expect(project({}, [saved, { ...pending, position: 1 }]).generating).toBeUndefined();
    expect(project({}, [saved, { ...pending, taskId: "other" }]).generating).toBeUndefined();
    expect(project({ progress: { saved: 0, failed: [1], count: 2 } }).generating).toBeUndefined();
    for (const attempts of [[attempt("dispatching")], [attempt("dispatching"), attempt("dispatching", "2")],
        [attempt("settled"), attempt("prepared", "2")], [attempt("settled"), attempt("settled", "2")],
        [attempt("settled"), attempt("dispatching")], [attempt("settled"), { ...attempt("dispatching", "2"), requestedImages: 2 }]]) {
        expect(project({ attempts }).generating).toBeUndefined();
    }
    expect(projectImageBatch("active", [saved, pending])).toMatchObject({ syncing: true, saved: 1, generating: undefined });
});

test("停止只覆盖未完成项；先前失败、未知、过期和冲突不被停止或重试覆盖", () => {
    const cells = [{ ...failed, position: 1 }, failed];
    const task = snapshot("active", { status: "cancelled", progress: { saved: 0, failed: [1], count: 2 }, attempts: [attempt("settled")] });
    const batch = projectImageBatch("active", cells, task);
    expect(imageSlotState(cells[0], batch)).toBe("failed");
    expect(imageSlotState(failed, batch)).toBe("stopped");
    for (const next of [{ ...task, status: "unknown" as const }, { ...task, attempts: [...task.attempts, attempt("unknown", "2")] },
        { ...task, attempts: [{ ...attempt("settled"), receiptConflict: true }] }]) {
        const unsafe = projectImageBatch("active", cells, next);
        expect(imageSlotState(failed, unsafe)).toBe("unknown");
        expect(unsafe.settled).toBe(false);
    }
    expect(projectImageBatch("active", [cells[0], { ...failed, uncertain: true }], task).unknown).toBe(true);
    expect(projectImageBatch("active", cells, { ...task, expiresAt: 10 }, false, 10).settled).toBe(false);
    expect(projectImageBatch("active", cells, { ...task, progress: null }).settled).toBe(false);
});

function message(id: string, uncertain = false) {
    return makeAiMessage({ id, role: "assistant", parts: [{ ...saved, taskId: id }, { ...failed, taskId: id, uncertain }] });
}
const historyMessages = [message("unknown", true), message("conflict"), message("unavailable"), message("archive"), message("partial"),
    makeAiMessage({ id: "active", role: "assistant", status: "streaming", parts: [pending, saved] })];
const conversation = { id: "c-1", revision: 1, branchRevision: 1, activeLeafMessageId: "active", historyEnabled: true } as NonNullable<AskSession["conversation"]>;
function Surface({ recover, ref, messages = historyMessages, epoch = 0, standalone = false, recoveredTaskId }: {
    ref?: Ref<AskSession["tasks"]>; recover: (id: string) => void; messages?: typeof historyMessages; epoch?: number; standalone?: boolean; recoveredTaskId?: string;
}) {
    const tasks = useChatTasks({ accountId: "owner", conversationId: conversation.id, epoch, onSettled: vi.fn(), onLease: vi.fn() });
    useImperativeHandle(ref, () => tasks, [tasks]);
    const session = { tasks, conversation, messages, historyEnabled: true, spaceId: null, spaces: { epoch: 1 },
        studio: recoveredTaskId ? { draft: { initial: { recoveredTaskId } } } : undefined,
        view: { refresh: vi.fn() }, recoverImage: recover, canRecoverImage: (id: string) => id === "early" } as unknown as AskSession;
    return <EscapeLayerProvider><ImageInteractionProvider><AnswerActions session={session}>
        <ImageStudio inline={!standalone} historyEnabled conversation={conversation} onOpen={vi.fn()} />
        <ImageBatchStatus session={session} />
        {messages.map(item => <section key={item.id} id={item.id}><AnswerEvidence message={item} /></section>)}
    </AnswerActions></ImageInteractionProvider></EscapeLayerProvider>;
}

const target = { scope: "user", modelPk: "drawing", modelId: "brush", providerName: "Art",
    origin: "https://art.example", configurationId: "config", sizes: ["9:16", "auto"], edit: false, preferred: true };

test("刷新后未知批次不提供更早建议的重发捷径，仍可单独新建", () => {
    const proposal = makeAiMessage({ id: "proposal", role: "assistant", parts: [
        { type: "image-proposal", prompt: "旧建议", edit: false, count: 1 },
    ] });
    const messages = [proposal,
        makeAiMessage({ id: "followup", parentMessageId: proposal.id, role: "user" }),
        makeAiMessage({ id: "leaf", parentMessageId: "followup", role: "assistant" }),
        makeAiMessage({ id: "request", parentMessageId: "leaf", role: "user" }),
        { ...message("unknown", true), parentMessageId: "request", createdAt: 2000 },
        { ...proposal, id: "later", createdAt: 3000 },
    ];
    const posts: string[] = [];
    return withMockFetch(async (input, init) => {
        const path = requestPath(input);
        if (init?.method === "POST") posts.push(path);
        if (path.includes("/targets")) return okEnvelopeResponse([target]);
        return okEnvelopeResponse([snapshot("unknown", { status: "unknown", createdAt: 1999 })]);
    }, () => withMounted(async ctx => {
        await ctx.render(<Surface standalone messages={messages} recover={vi.fn()} />);
        await ctx.actFlush(() => {});
        expect(ctx.query('#proposal [data-ask-action="image-confirm"], #proposal [data-ask-action="image-review"]')).toBeNull();
        expect(ctx.mustQuery('#later [data-ask-action="image-review"]').textContent).toBe("修改参数");
        expect(ctx.host.querySelectorAll('[data-ask-action="verify-image-batch"]')).toHaveLength(1);
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-create"]').click());
        expect(ctx.mustQuery<HTMLTextAreaElement>("textarea").value).toBe("");
        expect(posts).toEqual([]);
    }));
});

test("首张明确失败、下一张额度预占被拒：只重试已结算的失败张", () => {
    const task = snapshot("active", { progress: { saved: 0, failed: [1], count: 2 }, attempts: [attempt("settled")], reason: "额度不足" });
    const first = { ...failed, position: 1, prompt: "portrait", reason: "未返回有效图片" };
    const cells = [first, { ...failed, reason: "生成未完成" }];
    for (const invalid of [{ ...task, attempts: [] }, { ...task, attempts: [attempt("released")] },
        { ...task, progress: { saved: 0, failed: [], count: 2 }, attempts: [] }]) {
        expect(projectImageBatch(task.taskId, cells, invalid).settled).toBe(false);
    }
    const messages = [makeAiMessage({ id: task.taskId, role: "assistant", status: "interrupted", parts: cells })];
    const calls: string[] = [];
    return withMockFetch(async (input, init) => {
        const path = requestPath(input);
        if (path.includes("/targets")) return okEnvelopeResponse([target]);
        calls.push((init?.method ?? "GET") + " " + path);
        return okEnvelopeResponse(path === "/api/ai/tasks" ? [task] : task);
    }, () => withMounted(async ctx => {
        await ctx.render(<Surface messages={messages} recover={vi.fn()} />);
        await ctx.actFlush(() => {});
        expect(ctx.query('[data-ask-image-batch="active"]')).toBeNull();
        expect(ctx.mustQuery('#active [data-ask-position="1"]').textContent).toContain(first.reason);
        expect(ctx.host.querySelectorAll('[data-ask-action="image-retry"]')).toHaveLength(1);
        expect(ctx.mustQuery('#active [data-ask-position="2"] button').textContent).toBe("重新编辑");
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-action="image-retry"]').click());
        expect(ctx.mustQuery<HTMLTextAreaElement>("textarea").value).toBe(first.prompt);
        expect(ctx.mustQuery('[data-ask-action="image-ratio"]').textContent).toContain(first.size);
        expect(ctx.mustQuery('[data-ask-action="image-submit"]').textContent).toBe("生成 1 张");
        expect(calls).toEqual(["GET /api/ai/tasks", "GET /api/ai/tasks/active"]);
    }));
});

test("消息和检查点错开仍可分别停止运行与排队批次，重新授权前不保留停止键", () => {
    const queued = snapshot("early", { status: "queued", progress: null, attempts: [] });
    const recheck = Promise.withResolvers<Response>();
    let lists = 0;
    const recover = vi.fn();
    return withMockFetch(async input => {
        if (requestPath(input).includes("/targets")) return okEnvelopeResponse([target]);
        if (requestPath(input) === "/api/ai/tasks/early/cancel")
            return okEnvelopeResponse({ ...queued, seq: 2, status: "cancelled" });
        return ++lists === 1 ? okEnvelopeResponse([running, queued]) : recheck.promise;
    }, () => withMounted(async ctx => {
        const render = (messages: typeof historyMessages, epoch = 0) => ctx.render(<Surface messages={messages} recover={recover} epoch={epoch} />);
        const stop = '[data-ask-action="stop-image-batch"]';
        const active = makeAiMessage({ id: running.taskId, role: "assistant", status: "streaming", parts: [pending, saved] });
        for (const messages of [[], [{ ...active, parts: [{ ...pending, position: 1 }, pending] }], [active]]) {
            await render(messages);
            await ctx.actFlush(() => {});
            for (const id of [running.taskId, queued.taskId]) {
                const buttons = ctx.host.querySelectorAll<HTMLButtonElement>('[data-ask-image-batch="' + id + '"] ' + stop);
                expect(buttons).toHaveLength(1);
                expect(buttons[0].disabled).toBe(false);
            }
            expect(lists).toBe(1);
        }
        await render([active], 1);
        await ctx.actFlush(() => {});
        expect(ctx.query(stop)).toBeNull();
        expect(lists).toBe(2);
        await ctx.actFlush(() => recheck.resolve(okEnvelopeResponse([running, queued])));
        expect(ctx.host.querySelectorAll(stop)).toHaveLength(2);
        await ctx.actFlush(() => ctx.mustQuery('[data-ask-image-batch="early"] ' + stop).click());
        expect(ctx.host.querySelectorAll(stop)).toHaveLength(1);
        const restore = '[data-ask-action="recover-image-draft"]';
        expect(ctx.host.querySelectorAll(restore)).toHaveLength(1);
        await ctx.actFlush(() => ctx.mustQuery(restore).click());
        expect(recover).toHaveBeenCalledExactlyOnceWith("early");
        expect(ctx.query(restore)).not.toBeNull();
        const load = (recoveredTaskId?: string) => ctx.render(<Surface messages={[active]} epoch={1} recover={recover} recoveredTaskId={recoveredTaskId} />);
        await load("other");
        await ctx.actFlush(() => ctx.mustQuery(restore).click());
        expect(recover).toHaveBeenCalledTimes(2);
        expect(ctx.query(restore)).not.toBeNull();
        await load("early");
        expect(ctx.query(restore)).toBeNull();
        await load();
        expect(ctx.query(restore)).toBeNull();
    }));
});

test("未知状态仅核实，进行中仅停止，普通失败仅恢复指定格", () => {
    const calls: string[] = [];
    const owners: (string | null)[] = [];
    const recover = vi.fn();
    const unknown = snapshot("unknown", { status: "unknown" });
    const queued = snapshot("queued", { status: "queued", progress: null, attempts: [] });
    const early = snapshot("early", { status: "failed", progress: null, attempts: [], reason: "模型已停用" });
    const cancel = Promise.withResolvers<Response>();
    let checks = 0;
    return withMockFetch(async (input, init) => {
        const path = requestPath(input);
        if (path.includes("/targets")) return okEnvelopeResponse([target]);
        if (path === "/api/ai/tasks" && init?.method !== "POST") return okEnvelopeResponse([running, queued, early, unknown,
            snapshot("partial"), snapshot("conflict"), snapshot("other", { conversationId: "c-2", status: "running" })]);
        calls.push((init?.method ?? "GET") + " " + path);
        owners.push(new Headers(init?.headers).get("X-Expected-User-Id"));
        if (path.endsWith("unknown")) return okEnvelopeResponse(unknown);
        if (path.endsWith("archive")) return okEnvelopeResponse(snapshot("archive", { status: "cancelled",
            progress: { saved: 1, failed: [], count: 2 }, attempts: [attempt("settled")] }));
        if (path.endsWith("conflict")) return okEnvelopeResponse(snapshot("conflict", { seq: 2, attempts: [{ ...attempt("settled"), receiptConflict: true }] }));
        if (path.endsWith("unavailable")) return Response.json({ status: false, message: "不可用" }, { status: 404 });
        if (path.endsWith("/cancel")) return cancel.promise;
        if (path.endsWith("partial")) {
            checks++;
            if (checks === 1) throw new TypeError("断网");
            if (checks === 2) return Response.json({ status: false, message: "暂时不可用" }, { status: 503 });
        }
        return okEnvelopeResponse(snapshot("partial"));
    }, () => withMounted(async ctx => {
        await ctx.render(<Surface recover={recover} />);
        await ctx.actFlush(() => {});
        const click = (selector: string) => ctx.actFlush(() => ctx.mustQuery(selector).click());
        const action = (name: string) => `[data-ask-action="${name}"]`;
        const row = (id: string) => `[data-ask-image-batch="${id}"]`;
        expect(ctx.mustQuery(row("active")).textContent).toContain("正在生成第 2 张，共 2 张");
        expect(ctx.mustQuery('#active [data-ask-position="2"]').dataset.askImageState).toBe("generating");
        expect(ctx.query('#active [role="status"]')).toBeNull();
        expect(ctx.host.querySelectorAll(action("stop-image-batch"))).toHaveLength(2);
        expect(ctx.mustQuery(row("queued")).textContent).toContain("排队");
        expect(ctx.mustQuery(row("early")).textContent).toContain("模型已停用");
        await click(action("recover-image-draft"));
        expect(recover).toHaveBeenCalledExactlyOnceWith("early");
        expect(ctx.query(row("other"))).toBeNull();
        expect(ctx.mustQuery(row("unknown")).textContent).toContain("结果未知，可能已计费");
        expect(ctx.mustQuery("#unknown").textContent).not.toContain("重试");
        expect(ctx.mustQuery("#unknown img").getAttribute("alt")).toBe("wide");
        expect(ctx.host.querySelectorAll(`${row("unknown")} button`)).toHaveLength(1);
        await click(`${row("unknown")} ${action("verify-image-batch")}`);
        expect(ctx.mustQuery(row("unknown")).textContent).toContain("状态未变");
        await click(`#conflict ${action("image-retry")}`);
        expect(ctx.query(`#conflict ${action("image-retry")}`)).toBeNull();
        expect(ctx.mustQuery(row("conflict")).textContent).toContain("可能已计费");
        await click(`#unavailable ${action("verify-image-batch")}`);
        expect(ctx.query("#unavailable img, #unavailable button")).toBeNull();
        expect(ctx.query(`#archive ${action("image-retry")}`)).toBeNull();
        await click(`#archive ${action("verify-image-batch")}`);
        expect(ctx.mustQuery('#archive [data-ask-position="2"]').dataset.askImageState).toBe("stopped");
        expect(ctx.mustQuery(`#archive ${action("image-reedit")}`).textContent).toBe("重新编辑");
        expect(ctx.query("textarea")).toBeNull();
        const stop = ctx.mustQuery(`${row("active")} ${action("stop-image-batch")}`);
        await ctx.actFlush(() => { stop.click(); stop.click(); });
        expect(ctx.mustQuery(row("active")).textContent).toContain("正在停止");
        await ctx.actFlush(() => cancel.resolve(okEnvelopeResponse({ ...running, seq: 2, status: "cancel_requested" })));
        expect(ctx.query(`${row("active")} button`)).toBeNull();
        for (const note of ["断网", "暂时不可用"]) {
            await click(`#partial ${action("image-retry")}`);
            expect(ctx.mustQuery("#partial").textContent).toContain(note);
            expect(ctx.query("textarea")).toBeNull();
        }
        await click(`#partial ${action("image-retry")}`);
        expect(calls).toEqual(["GET /api/ai/tasks/unknown", "GET /api/ai/tasks/conflict", "GET /api/ai/tasks/unavailable",
            "GET /api/ai/tasks/archive", "POST /api/ai/tasks/active/cancel", ...Array(3).fill("GET /api/ai/tasks/partial")]);
        expect(owners.every(owner => owner === "owner")).toBe(true);
        expect(ctx.mustQuery<HTMLTextAreaElement>("textarea").value).toBe("phone");
        expect(ctx.mustQuery(action("image-ratio")).textContent).toContain("9:16");
        expect(ctx.mustQuery(action("image-submit")).textContent).toBe("生成 1 张");
    }));
});

const oldProposal = makeAiMessage({ id: "suggest", role: "assistant", parts: [
    { type: "image-proposal", prompt: "旧建议", edit: false, count: 1 },
] });
const oldFailure = { ...message("old-task"), id: "past", createdAt: 2000 };
const page = [oldProposal, { ...oldFailure, unloaded: true, parts: [] }, ...Array.from({ length: 60 }, (_, n) =>
    makeAiMessage({ id: "recent" + n, role: "assistant", createdAt: 3000 + n }))];
const checkHistory = '#suggest [data-ask-action="check-image-history"]';
const review = '#suggest [data-ask-action="image-review"]';

test("未加载和已加载的明确失败共用授权快照，后续未知快照立即收起原建议", () => {
    const reads: string[] = [];
    const observer = createRef<AskSession["tasks"]>();
    return withMockFetch(async input => {
        const path = requestPath(input);
        if (path.includes("/targets")) return okEnvelopeResponse([target]);
        reads.push(path);
        if (path === "/api/ai/tasks") return okEnvelopeResponse([snapshot("old-task")]);
        return okEnvelopeResponse({ conversation, messages: [oldProposal, oldFailure] });
    }, () => withMounted(async ctx => {
        const render = (messages: typeof page) => ctx.render(<Surface standalone messages={messages} recover={vi.fn()}
            ref={observer} />);
        await render(page);
        await ctx.actFlush(() => {});
        expect(ctx.query(review)).toBeNull();
        await ctx.actFlush(() => ctx.mustQuery(checkHistory).click());
        expect(ctx.query(review)).not.toBeNull();
        await render([oldProposal, oldFailure]);
        expect(ctx.query(review)).not.toBeNull();
        await render(page);
        await ctx.actFlush(() => ctx.mustQuery(checkHistory).click());
        await ctx.actFlush(() => observer.current!.track(snapshot("old-task", { seq: 2, status: "unknown" })));
        expect(ctx.query(review)).toBeNull();
        expect(reads).toEqual(["/api/ai/tasks", "/api/ai/conversations/c-1", "/api/ai/conversations/c-1"]);
    }));
});

test("历史失败只按需核实建议之后缺失的任务，断网重试复用已核实的消息", () => {
    const earlier = { ...message("earlier"), createdAt: 500 };
    const messages = [{ ...earlier, unloaded: true, parts: [] }, ...page];
    const reads: string[] = [];
    let offline = true;
    return withMockFetch(async input => {
        const path = requestPath(input);
        if (path.includes("/targets")) return okEnvelopeResponse([target]);
        reads.push(path);
        if (path === "/api/ai/tasks") return okEnvelopeResponse([]);
        if (path === "/api/ai/conversations/c-1") return okEnvelopeResponse({ conversation, messages: [earlier, oldProposal, oldFailure] });
        if (offline) { offline = false; throw new TypeError("offline"); }
        return okEnvelopeResponse(snapshot("old-task"));
    }, () => withMounted(async ctx => {
        await ctx.render(<Surface standalone messages={messages} recover={vi.fn()} />);
        await ctx.actFlush(() => {});
        expect(reads).toEqual(["/api/ai/tasks"]);
        await ctx.actFlush(() => { ctx.mustQuery(checkHistory).click(); ctx.mustQuery(checkHistory).click(); });
        expect(ctx.query(review)).toBeNull();
        expect(ctx.mustQuery("#suggest").textContent).toContain("未能核实");
        await ctx.actFlush(() => ctx.mustQuery(checkHistory).click());
        expect(ctx.query(review)).not.toBeNull();
        expect(reads).toEqual(["/api/ai/tasks", "/api/ai/conversations/c-1", "/api/ai/tasks/old-task", "/api/ai/tasks/old-task"]);
    }));
});

test("核实发现新增的未决后续批次，不再逐个读取其余缺失任务", () => {
    const followup = { ...message("followup"), createdAt: 4000 };
    const checks: string[] = [];
    return withMockFetch(async input => {
        const path = requestPath(input);
        if (path.includes("/targets")) return okEnvelopeResponse([target]);
        if (path === "/api/ai/tasks") return okEnvelopeResponse([snapshot("old-task")]);
        if (path === "/api/ai/conversations/c-1") return okEnvelopeResponse({ conversation,
            messages: [oldProposal, oldFailure, followup, { ...message("unneeded"), createdAt: 5000 }] });
        checks.push(path);
        return okEnvelopeResponse(snapshot("followup", { status: "unknown", createdAt: 4000 }));
    }, () => withMounted(async ctx => {
        await ctx.render(<Surface standalone messages={page} recover={vi.fn()} />);
        await ctx.actFlush(() => {});
        await ctx.actFlush(() => ctx.mustQuery(checkHistory).click());
        expect(ctx.query(review)).toBeNull();
        expect(ctx.mustQuery("#suggest").textContent).toContain("避免重复提交");
        expect(checks).toEqual(["/api/ai/tasks/followup"]);
    }));
});

test("核实缺失任务期间到达更新的未决快照，迟到的结算结果不能放行", () => {
    const late = Promise.withResolvers<Response>();
    const observer = createRef<AskSession["tasks"]>();
    let checks = 0;
    return withMockFetch(async input => {
        const path = requestPath(input);
        if (path.includes("/targets")) return okEnvelopeResponse([target]);
        if (path === "/api/ai/tasks") return okEnvelopeResponse([]);
        if (path === "/api/ai/conversations/c-1") return okEnvelopeResponse({ conversation, messages: [oldProposal, oldFailure] });
        checks++;
        return late.promise;
    }, () => withMounted(async ctx => {
        await ctx.render(<Surface standalone messages={page} recover={vi.fn()} ref={observer} />);
        await ctx.actFlush(() => {});
        await ctx.actFlush(() => ctx.mustQuery(checkHistory).click());
        expect(checks).toBe(1);
        expect(ctx.query(review)).toBeNull();
        await ctx.actFlush(() => observer.current!.track(snapshot("old-task", { seq: 2, attempts: [{ ...attempt("settled"), receiptConflict: true }] })));
        await ctx.actFlush(() => late.resolve(okEnvelopeResponse(snapshot("old-task"))));
        expect(ctx.query(review)).toBeNull();
        expect(ctx.mustQuery("#suggest").textContent).toContain("避免重复提交");
    }));
});

for (const race of ["撤权", "更新为未知", "已有结算快照"]) {
    test("读取历史期间" + race + "，采用当前授权状态而非发起时快照", () => {
        const history = Promise.withResolvers<Response>();
        const observer = createRef<AskSession["tasks"]>();
        let checks = 0;
        return withMockFetch(async input => {
            const path = requestPath(input);
            if (path.includes("/targets")) return okEnvelopeResponse([target]);
            if (path === "/api/ai/tasks") return okEnvelopeResponse([]);
            if (path === "/api/ai/conversations/c-1") return history.promise;
            checks++;
            return Response.json({ status: false, message: "不可用" }, { status: 403 });
        }, () => withMounted(async ctx => {
            await ctx.render(<Surface standalone messages={page} recover={vi.fn()} ref={observer} />);
            await ctx.actFlush(() => ctx.mustQuery(checkHistory).click());
            await ctx.actFlush(async () => {
                if (race === "撤权") await expect(observer.current!.verify("old-task", "image")).rejects.toThrow();
                else observer.current!.track(snapshot("old-task", { seq: 2, status: race === "更新为未知" ? "unknown" : "partial" }));
            });
            await ctx.actFlush(() => history.resolve(okEnvelopeResponse({ conversation, messages: [oldProposal, oldFailure] })));
            expect(!!ctx.query(review)).toBe(race === "已有结算快照");
            expect(checks).toBe(race === "撤权" ? 1 : 0);
        }));
    });
}

for (const unknown of [true, false]) {
    test("分页占位与最近 50 条任务不能证明旧建议安全，核实只读且可重试：" + (unknown ? "未知批次" : "普通聊天"), () => {
        const proposal = makeAiMessage({ id: "suggest", role: "assistant", parts: [
            { type: "image-proposal", prompt: "旧建议", edit: false, count: 1 },
        ] });
        const hidden = makeAiMessage({ id: "hidden", role: "assistant", createdAt: 2000, status: "interrupted", unloaded: true });
        const messages = [proposal, hidden, ...Array.from({ length: 60 }, (_, n) =>
            makeAiMessage({ id: "turn" + n, role: "assistant", createdAt: 3000 + n }))];
        const writes: string[] = [];
        let reads = 0;
        return withMockFetch(async (input, init) => {
            const path = requestPath(input);
            if (init?.method === "POST") writes.push(path);
            if (path.includes("/targets")) return okEnvelopeResponse([target]);
            if (path === "/api/ai/tasks") return okEnvelopeResponse(Array.from({ length: 50 }, (_, n) => snapshot("turn" + n, { status: "succeeded" })));
            if (path !== "/api/ai/conversations/c-1") throw new Error(path);
            if (++reads === 1) throw new TypeError("offline");
            return okEnvelopeResponse({ conversation, messages: [proposal, { ...hidden, unloaded: false,
                parts: unknown ? [{ ...failed, position: 1, taskId: hidden.id, uncertain: true }] : [] }, ...messages.slice(2)] });
        }, () => withMounted(async ctx => {
            await ctx.render(<Surface standalone messages={messages} recover={vi.fn()} />);
            const check = () => ctx.actFlush(() => ctx.mustQuery('[data-ask-action="check-image-history"]').click());
            const controls = '#suggest [data-ask-action="image-review"], #suggest [data-ask-action="image-confirm"]';
            expect(ctx.query(controls)).toBeNull();
            await check();
            expect(ctx.mustQuery("#suggest").textContent).toContain("未能核实");
            expect(ctx.query(controls)).toBeNull();
            await check();
            expect(reads).toBe(2);
            expect(!!ctx.query(controls)).toBe(!unknown);
            if (unknown) expect(ctx.mustQuery("#suggest").textContent).toContain("避免重复提交");
            expect(writes).toEqual([]);
        }));
    });
}

test("提交中未受理和保留原稿都不关闭恢复行，确认替换成功后才收起", () => {
    const early = snapshot("early", { status: "cancelled", progress: null, attempts: [] });
    let workspace: ReturnType<typeof useImageWorkspace>;
    function Recovery() {
        const studio = useImageWorkspace("recover");
        workspace = studio;
        const [request, setRequest] = useState(0);
        const tasks = useChatTasks({ accountId: "owner", conversationId: conversation.id, epoch: 0, onSettled: vi.fn(), onLease: vi.fn() });
        const session = { tasks, studio, conversation, messages: [], historyEnabled: true, spaceId: null, spaces: { epoch: 1 },
            view: { refresh: vi.fn() }, recoverImage: () => setRequest(n => n + 1), canRecoverImage: () => true } as unknown as AskSession;
        return <EscapeLayerProvider><ImageInteractionProvider><AnswerActions session={session}>
            <ImageStudio workspace={studio} historyEnabled conversation={conversation} onOpen={vi.fn()}
                command={{ kind: "generate", id: String(request), draft: request
                    ? { edit: false, count: 1, prompt: "已恢复", recoveredTaskId: early.taskId }
                    : { edit: false, count: 1, prompt: "原稿" } }} />
            <ImageBatchStatus session={session} />
        </AnswerActions></ImageInteractionProvider></EscapeLayerProvider>;
    }
    return withMockFetch(async input => okEnvelopeResponse(requestPath(input).includes("/targets") ? [target] : [early]), () => withMounted(async ctx => {
        await ctx.render(<Recovery />);
        const click = (label: string) => ctx.actFlush(() => [...ctx.document.querySelectorAll("button")].find(el => el.textContent === label)!.click());
        await ctx.actFlush(() => workspace.store.update({ phase: "submitting" }));
        await click("恢复图片草稿");
        await ctx.actFlush(() => workspace.store.update({ phase: undefined }));
        await click("恢复图片草稿");
        await click("保留原稿");
        expect(ctx.mustQuery<HTMLTextAreaElement>("textarea").value).toBe("原稿");
        await click("恢复图片草稿");
        await click("替换草稿");
        expect(ctx.mustQuery<HTMLTextAreaElement>("textarea").value).toBe("已恢复");
        expect(ctx.query('[data-ask-image-batch="early"]')).toBeNull();
    }));
});
