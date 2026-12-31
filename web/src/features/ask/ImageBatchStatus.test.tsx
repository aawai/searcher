import { expect, test, vi } from "vitest";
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
const messages = [message("unknown", true), message("conflict"), message("unavailable"), message("archive"), message("partial"),
    makeAiMessage({ id: "active", role: "assistant", status: "streaming", parts: [pending, saved] })];
const conversation = { id: "c-1", revision: 1, branchRevision: 1, activeLeafMessageId: "active", historyEnabled: true } as NonNullable<AskSession["conversation"]>;
function Surface({ recover }: { recover: (id: string) => void }) {
    const tasks = useChatTasks({ accountId: "owner", conversationId: conversation.id, epoch: 0, onSettled: vi.fn(), onLease: vi.fn() });
    const session = { tasks, conversation, messages, historyEnabled: true, spaceId: null, spaces: { epoch: 1 },
        view: { refresh: vi.fn() }, recoverImage: recover, canRecoverImage: (id: string) => id === "early" } as unknown as AskSession;
    return <EscapeLayerProvider><ImageInteractionProvider><AnswerActions session={session}>
        <ImageStudio inline historyEnabled conversation={conversation} onOpen={vi.fn()} />
        <ImageBatchStatus session={session} />
        {messages.map(item => <section key={item.id} id={item.id}><AnswerEvidence message={item} /></section>)}
    </AnswerActions></ImageInteractionProvider></EscapeLayerProvider>;
}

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
        if (path.includes("/targets")) return okEnvelopeResponse([{ scope: "user", modelPk: "drawing", modelId: "brush",
            providerName: "Art", origin: "https://art.example", configurationId: "config", sizes: ["9:16", "auto"], edit: false, preferred: true }]);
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
