import { requireSharedApproval, requireStage, rollout } from "./rollout.ts";
import type { DatabaseSync } from "node:sqlite";
import { SESSION_REVOKED } from "../auth/service.ts";
import type {
    AiTaskService,
    TaskExecutor,
    TaskCompletion,
    TaskContext,
    TaskIdentity,
    TaskTarget,
} from "./task-service.ts";
import {
    chatSearchRecipient,
    publicWebRecipient,
    type AiChatStreamOrchestrator,
    type ChatStreamEvent,
    type PreparedChat,
} from "./chat-stream-orchestrator.ts";
import type { ChatStreamRequest, MessageContentPart } from "./types.ts";

import { checkTaskAnswer, createConversation } from "./chat-persistence.ts";
import { checkChatReferences } from "./chat-plan.ts";
import { chatRoute } from "./provider-service.ts";
import { assertVisible } from "./task-state.ts";
import { projectMessage } from "@shared/ai/projection.ts";
import { requireBranch } from "./branch.ts";
import { parseChatRequest } from "./chat-request.ts";
import { AiServiceError } from "./errors.ts";
import { isTaskActive } from "@shared/ai/tasks.ts";

function chatDisclosure(plan: PreparedChat) {
    const { manifest, request, search } = plan;
    const source = request.entry === "editor" ? "文档辅助：选区和必要上下文"
        : request.entry === "inline" ? "首页回答：问题和所选上下文" : "对话：问题和必要的上下文";
    const scopes = [source];
    if (plan.spaceId) scopes.push("空间背景");
    if (manifest.memories.length) scopes.push("记忆");
    if (manifest.mode !== "strict") scopes.push("当前分支历史消息（如有）");
    if (manifest.summary) scopes.push("阶段摘要");
    if (manifest.historyIds.length) scopes.push("空间历史消息");
    if (plan.crossProvider) scopes.push("跨服务商转发历史消息");
    if (manifest.references.some((ref) => ref.origin !== "tool") ||
        manifest.excerptBackground || request.context?.background) scopes.push("所选引用");
    if (manifest.retrieved.length || manifest.coverage.length) scopes.push("知识资料");
    if (request.attachments?.some((a) => a.type === "text")) scopes.push("本次文本附件");
    if (request.attachments?.some((a) => a.type === "image")) scopes.push("本次图片附件");
    if (plan.historyTextAttachments) scopes.push(`历史文本附件 ${plan.historyTextAttachments} 份`);
    if (plan.historyImages.size) scopes.push(`历史图片附件 ${plan.historyImages.size} 张`);
    if (request.tools?.documents) scopes.push("文档检索");
    if (request.tools?.apps) scopes.push("应用检索");
    if (search.channel !== "none") {
        scopes.push(
            search.channel === "external" || search.channel === "external_presearch"
                ? "外部联网搜索"
                : "原生联网搜索",
        );
    }
    if (plan.evidence.batches.length) scopes.push("分批全文分析");
    return {
        scope: scopes.join("、"),
        spaceId: plan.spaceId,
        estimatedInput: manifest.estimatedTokens,
    };
}

interface ChatTaskDeps {
    now: () => number;
    streams: AiChatStreamOrchestrator;
    tasks: AiTaskService;
}
export interface ChatProgress {
    meta?: {
        taskId?: string;
        conversationId: string;
        assistantMessageId: string;
        userMessageId: string;
        title: string;
        revision: number;
        branchRevision: number;
        activeLeafMessageId: string | null;
        temporaryLease?: { id: string; expiresAt: number };
    };
    text: string;
    parts?: MessageContentPart[];
    verification?: "pending";
    step?: string;
}

/** Disconnected history streams follow the same dispatch gates as background tasks. */
export class ChatTaskExecutor implements TaskExecutor {
    readonly #deps: ChatTaskDeps;
    readonly #plans = new WeakMap<object, PreparedChat>();
    readonly #live = new Map<string, (event: ChatStreamEvent) => void>();
    constructor(deps: ChatTaskDeps) {
        this.#deps = deps;
    }

    async preview(userId: string, request: ChatStreamRequest) {
        return (await this.#deps.streams.prepare(userId, request, true))
            .preview;
    }

    async authorize(
        input: TaskIdentity,
        phase: "submit" | "claim" | "dispatch" | "result" | "read",
    ): Promise<TaskTarget> {
        const { userId, payload, predecessor } = input;
        const request = parseChatRequest(payload);
        if (phase === "read") {
            await this.#deps.streams.checkReadable(userId, request);
            return { providerId: "", modelId: "", authorizationVersion: "" };
        }
        if (typeof payload !== "object" || !payload)
            throw new AiServiceError("对话参数有误");
        let plan = this.#plans.get(payload);
        if (!plan) {
            if (predecessor) {
                if (
                    request.sideThreadId ||
                    request.editMessageId ||
                    request.regenerateMessageId ||
                    request.expectedRevision !== predecessor.revision
                )
                    throw new AiServiceError(
                        "上轮上下文已变更，排队已暂停。",
                        409,
                    );
                request.parentMessageId = predecessor.resultId;
                request.expectedActiveLeafMessageId = predecessor.resultId;
                request.expectedBranchRevision = predecessor.branchRevision;
                delete request.previewId;
            }
            plan = await this.#deps.streams.prepare(
                userId,
                request,
                false,
                phase === "claim" ? input.taskId : undefined,
            );
            if (phase === "submit") {
                if (
                    plan.branch &&
                    (request.expectedBranchRevision === undefined ||
                        request.expectedActiveLeafMessageId === undefined ||
                        request.expectedRevision === undefined)
                )
                    throw new AiServiceError(
                        "续写必须确认原分支和上下文版本，请刷新后重新选择。",
                        409,
                    );
                // Store the checked scope with the queued payload.
                const { branch } = plan;
                Object.assign(payload, {
                    ...(!request.providerId && !request.modelId
                        ? { automaticModel: true } : {}),
                    providerId: plan.target.provider.id,
                    modelId: plan.target.model.modelId,
                    configurationId: plan.target.configurationId,
                    ...(branch
                        ? {
                              expectedRevision: branch.revision,
                              expectedBranchRevision: branch.branchRevision,
                              expectedActiveLeafMessageId:
                                  branch.activeLeafMessageId,
                          }
                        : {}),
                });
            }
            this.#plans.set(payload, plan);
        } else {
            await this.#deps.streams.reauthorize(userId, plan);
        }
        const search = chatSearchRecipient(plan.search);
        return {
            recipients: search
                ? plan.search.channel === "external"
                    ? [search, publicWebRecipient]
                    : [search]
                : undefined,
            disclosure: chatDisclosure(plan),
            localOnly: plan.preview.expectedCalls === 0 ? true : undefined,
            providerId: plan.target.provider.id,
            modelId: plan.target.model.modelId,
            conversationId: request.conversationId,
            authorizationVersion: plan.authorizationVersion,
            budget: {
                maxCalls: plan.evidence.batches.length
                    ? plan.preview.expectedCalls
                    : 30,
                maxImages: 0,
            },
        };
    }

    queued(db: DatabaseSync, input: TaskIdentity, now: number) {
        const plan = this.#plans.get(input.payload as object)!;
        if (input.queuedBehind && plan.evidence.batches.length)
            throw new AiServiceError(
                "请等上轮结束，再重新核对全文分析范围与调用次数。",
                409,
            );
        if (plan.evidence.batches.length) {
            const row = db.prepare(
                "SELECT json_extract(budget_json, '$.maxCalls') AS calls FROM ai_tasks WHERE id=? AND user_id=?",
            ).get(input.taskId, input.userId);
            if (Number(row!.calls) < plan.preview.expectedCalls)
                throw new AiServiceError("任务调用上限不足，请重新核对全文分析和综合次数。", 409);
        }
        if (plan.branch || plan.history) return;
        const created = createConversation(db, input.userId, plan, now);
        db.prepare(
            "UPDATE ai_tasks SET conversation_id=? WHERE id=? AND user_id=?",
        ).run(created.id, input.taskId, input.userId);
    }

    guard(
        db: DatabaseSync,
        input: TaskIdentity,
        phase: "submit" | "claim" | "dispatch" | "result",
    ) {
        const plan = this.#plans.get(input.payload as object);
        if (!plan) throw new AiServiceError("对话授权已过期", 409);
        if (phase !== "result") {
            const { userId } = input;
            const { request, manifest } = plan;
            const inSpace = plan.spaceId || manifest.memories.length || manifest.historyIds.length;
            const hasSources = manifest.references.some((r) => r.type === "source");
            const extendedChat = request.sideThreadId || request.context?.background ||
                manifest.excerptMessageIds?.length ||
                manifest.summary || manifest.references.some(
                    (r) => r.type === "message" || r.type === "conversation",
                );
            if (inSpace) requireStage(userId, "spaces", "send");
            if (request.tools?.images) requireStage(userId, "images", "send");
            if (hasSources) requireStage(userId, "knowledge", "send");
            if (extendedChat || (phase !== "submit" && !this.#live.has(input.taskId)))
                requireStage(userId, "chat", "send");
            if (inSpace || hasSources || extendedChat || request.tools?.images || plan.evidence.batches.length)
                requireSharedApproval(db, plan.target.provider.id);
        }
        plan.guard(db, phase === "submit" || phase === "claim");
        if (phase === "claim" && plan.request.automaticModel) {
            // A restarted worker has no in-memory plan. Bind recovery to the same
            // server-selected purposes and route, never to caller-supplied hints.
            const route = {
                preferred: plan.preferred,
                spaceId: plan.spaceId,
                fingerprint: plan.target.routingFingerprint,
            };
            db.prepare("UPDATE ai_tasks SET target_json=json_set(target_json,'$.chatRoute',json(?)) WHERE id=? AND user_id=?")
                .run(JSON.stringify(route), input.taskId, input.userId);
        }
        if (!plan.branch && phase !== "submit") {
            const binding = db
                .prepare(
                    "SELECT conversation_id FROM ai_tasks WHERE id=? AND user_id=?",
                )
                .get(input.taskId, input.userId);
            if (binding?.conversation_id) {
                const current = requireBranch(
                    db,
                    input.userId,
                    String(binding.conversation_id),
                );
                if (
                    current.revision !== 0 ||
                    current.historyEnabled !== plan.history ||
                    current.spaceId !== plan.spaceId ||
                    (phase === "claim" && current.branchRevision !== 0)
                )
                    throw new AiServiceError(
                        "新对话的生成范围已变化，请重新确认。",
                        409,
                    );
            }
        }
    }

    guardRead(db: DatabaseSync, { taskId, userId }: TaskIdentity) {
        checkTaskAnswer(db, userId, taskId, this.#deps.now);
    }

    interrupt(db: DatabaseSync, { taskId, userId, payload }: TaskIdentity) {
        const row = db
            .prepare(
                `SELECT m.id, m.conversation_id, t.progress_json, c.revision,
                    json_extract(t.target_json,'$.chatRoute') AS route
             FROM ai_messages m JOIN ai_tasks t ON t.id=m.task_id AND t.conversation_id=m.conversation_id
             JOIN ai_conversations c ON c.id=m.conversation_id AND c.user_id=t.user_id
             WHERE t.id=? AND t.user_id=? AND m.role='assistant' AND m.status='streaming'`,
            )
            .get(taskId, userId);
        const progress = row?.progress_json
            ? (JSON.parse(String(row.progress_json)) as ChatProgress)
            : undefined;
        let text = "";
        if (
            row && progress?.text &&
            progress.meta?.assistantMessageId === row.id &&
            progress.meta.revision === row.revision
        ) {
            try {
                assertVisible(
                    db,
                    userId,
                    String(row.conversation_id),
                    this.#deps.now(),
                );
                const request = parseChatRequest(payload);
                const plan = this.#plans.get(payload as object);
                if (plan) {
                    plan.guard(db, false);
                } else if (row.route || request.automaticModel) {
                    const route = row.route && JSON.parse(String(row.route));
                    if (!route || chatRoute(db, userId, route.spaceId, route.preferred) !== route.fingerprint)
                        throw new AiServiceError("自动模型已变化，无法恢复回答。", 409);
                }
                checkChatReferences(db, userId, request, this.#deps.now());
                const context = checkTaskAnswer(
                    db,
                    userId,
                    taskId,
                    this.#deps.now,
                );
                if (
                    context &&
                    (context.mode !== "strict" ||
                        context.verification === "verified")
                )
                    text = projectMessage("assistant", progress.text);
            } catch (error) {
                if (!(error instanceof AiServiceError)) throw error;
                // Revocation wins over recovery, including the task's previous checkpoint.
            }
        }
        if (!row || !text) {
            if (row) db.prepare("DELETE FROM ai_messages WHERE id=?").run(row.id);
            db.prepare("UPDATE ai_tasks SET progress_json=NULL, result_id=NULL WHERE id=? AND user_id=? AND (progress_json IS NOT NULL OR result_id IS NOT NULL)")
                .run(taskId, userId);
            return;
        }
        db.prepare(
            "UPDATE ai_messages SET content=?,projection=?,parts_json=?,status='interrupted' WHERE id=?",
        ).run(text, text, JSON.stringify([{ type: "text", text }, ...(progress?.parts ?? [])]), row.id);
        db.prepare(
            "UPDATE ai_tasks SET result_id=?, progress_json=json_set(progress_json,'$.text',?) WHERE id=?",
        ).run(row.id, text, taskId);
    }

    async execute(ctx: TaskContext): Promise<TaskCompletion> {
        const plan = this.#plans.get(ctx.payload as object);
        if (!plan) throw new AiServiceError("对话授权已过期", 409);
        const progress: ChatProgress = {
            text: "",
            ...(plan.preview.mode === "strict"
                ? { verification: "pending" as const }
                : {}),
        };
        let storedRefs = plan.manifest.references.length;
        const checkpoint = () =>
            ctx.checkpoint(progress, (db) => {
                plan.guardProgress(db);
                if (plan.resultRejected) {
                    progress.text = "";
                    delete progress.parts;
                    delete progress.step;
                    return;
                }
                // Persist the provenance before any text derived from a tool can be observed.
                if (
                    storedRefs !== plan.manifest.references.length ||
                    (progress.verification === "pending" &&
                        plan.manifest.verification !== "pending")
                ) {
                    db.prepare(
                        "UPDATE ai_messages SET context_json=? WHERE task_id=? AND role='assistant' AND status='streaming'",
                    ).run(JSON.stringify(plan.manifest), ctx.taskId);
                    storedRefs = plan.manifest.references.length;
                }
            });
        let nextCheckpoint = 0;
        let terminal: TaskCompletion | undefined;
        const stream = this.#deps.streams.streamChat(
            ctx.userId,
            plan.request,
            ctx.signal,
            plan.target,
            {
                prepared: plan,
                task: ctx,
                live: this.#live.has(ctx.taskId),
                step: async (step) => {
                    progress.step = step;
                    await checkpoint();
                },
                finish: (completion) => {
                    terminal = completion;
                },
            },
        );
        for await (const event of stream) {
            if (event.event === "done" || ctx.signal.aborted) continue;
            if (plan.resultRejected) {
                // Live stream checks run even between throttled checkpoints.
                if (progress.text || progress.step || progress.parts) await checkpoint();
                continue;
            }
            if (event.event === "meta") {
                progress.meta = event.data as ChatProgress["meta"];
                await checkpoint();
            } else if (event.event === "token") {
                progress.text += String(event.data);
                if (Date.now() >= nextCheckpoint) {
                    await checkpoint();
                    nextCheckpoint = Date.now() + 350;
                }
            } else if (event.event === "tool-call") {
                const d = event.data as {
                    callId: string;
                    toolName: string;
                    args: Record<string, unknown>;
                };
                (progress.parts ??= []).push({
                    type: "tool-call",
                    callId: d.callId,
                    toolName: d.toolName,
                    args: d.args,
                });
                await checkpoint();
            } else if (event.event === "tool-result") {
                const d = event.data as {
                    callId: string;
                    toolName: string;
                    result?: unknown;
                    error?: string;
                    durationMs?: number;
                };
                (progress.parts ??= []).push({
                    type: "tool-result",
                    callId: d.callId,
                    toolName: d.toolName,
                    result: d.toolName === "documents" ? undefined : d.result,
                    error: d.error,
                    durationMs: d.durationMs,
                });
                await checkpoint();
            } else if (event.event === "sources") {
                (progress.parts ??= []).push(event.part);
                await checkpoint();
            } else if (event.event === "error") {
                progress.step = String(event.data);
                await checkpoint();
                continue;
            } else if (storedRefs !== plan.manifest.references.length) {
                await checkpoint();
            }
            if (!ctx.signal.aborted && !plan.resultRejected)
                this.#live.get(ctx.taskId)?.(event);
        }
        if (!terminal)
            throw new AiServiceError("对话没有返回终态，请核对任务状态。", 409);
        return terminal;
    }

    async immediate(userId: string, request: ChatStreamRequest) {
        const { tasks, streams } = this.#deps;
        const encoder = new TextEncoder();
        let attached = false,
            closed = false;
        const allowDetach = !request.entry && request.historyEnabled !== false &&
            rollout(userId).chat === "send";
        let sink!: ReadableStreamDefaultController<Uint8Array>;
        const readable = new ReadableStream<Uint8Array>({
            start(controller) {
                sink = controller;
                // Flush HTTP headers before claim/meta even on adapters waiting for a first byte.
                controller.enqueue(encoder.encode("\n"));
            },
            cancel: async (reason) => {
                closed = true;
                // A request-key replay is only an observer, never the original stream.
                if (!attached) return;
                const { taskId } = task;
                this.#live.delete(taskId);
                if (reason !== SESSION_REVOKED && allowDetach && rollout(userId).chat === "send" &&
                    (!request.conversationId || await streams.historyEnabled(userId, request.conversationId)))
                    return;
                await tasks.cancel(userId, taskId);
            },
        });
        const send = ({ event, data }: ChatStreamEvent) => {
            if (!closed)
                sink.enqueue(
                    encoder.encode(
                        "event: " +
                            event +
                            "\ndata: " +
                            JSON.stringify(data) +
                            "\n\n",
                    ),
                );
        };
        const task = await tasks.submit(
            userId,
            {
                kind: "chat",
                requestKey: request.requestKey ?? crypto.randomUUID(),
                payload: request,
            },
            (id) => {
                attached = true;
                this.#live.set(id, send);
            },
        );
        const observe = async () => {
            try {
                const result = isTaskActive(task.status)
                    ? await tasks.wait(userId, task.taskId)
                    : task;
                if (closed) return;
                if (
                    result.status !== "succeeded" ||
                    !result.resultId ||
                    !result.conversationId
                ) {
                    send({
                        event: "error",
                        data:
                            result.reason ?? "未取得完整回答，请在对话中核实结果。",
                    });
                    return;
                }
                const done = await streams.committedResult(
                    userId,
                    result.conversationId,
                    result.resultId,
                    task.taskId,
                );
                if (!attached) {
                    send({ event: "meta", data: done.meta });
                    send({ event: "token", data: done.text });
                }
                send({ event: "done", data: done.payload });
            } catch (error) {
                send({
                    event: "error",
                    data:
                        error instanceof AiServiceError
                            ? error.message
                            : "回答中断，请在对话中核实结果。",
                });
            } finally {
                if (attached) this.#live.delete(task.taskId);
                if (!closed) sink.close();
            }
        };
        void observe();
        return Object.assign(readable, { taskId: task.taskId });
    }
}
