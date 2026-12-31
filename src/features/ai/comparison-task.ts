import { requireStage } from "./rollout.ts";
import {
    isStrictReasoningModel,
    modelCapacity,
    outputTokenLimit,
    parseModelMetadata,
} from "@shared/ai/model-capabilities.ts";
import { estimateTokens, sharedTokenReservation } from "./chat-plan.ts";
import type { DatabaseSync } from "node:sqlite";
import * as v from "valibot";
import type {
    ComparisonProgress,
    ComparisonRequest,
} from "../../shared/ai/comparison.ts";
import { projectMessage } from "../../shared/ai/projection.ts";
import type { DatabaseStore } from "../../db/database.ts";
import type { AiService } from "./service.ts";
import type { AttemptUsage, TaskExecutor, TaskTarget } from "./task-executor.ts";
import { AiServiceError } from "./errors.ts";
import { assertVisible, digest, taskRow } from "./task-state.ts";
import { requireBranch } from "./branch.ts";
import {
    checkComparison,
    comparisonConflict,
    comparisonInput,
} from "./comparison-store.ts";
import {
    configurationId,
    type ProviderRow,
    type ModelRow,
} from "./capability-policy.ts";
import { readProviderKey } from "./crypto.ts";
import {
    streamUsage,
    isProviderRejection,
    outputIncomplete,
} from "./client.ts";
import { streamProviderChat } from "./provider-chat.ts";

const id = v.pipe(v.string(), v.nonEmpty(), v.maxLength(256));
const revision = v.pipe(v.number(), v.integer(), v.minValue(0));
const ref = v.strictObject({ id, digest: id });
const schema = v.strictObject({
    conversationId: id,
    expectedRevision: revision,
    expectedBranchRevision: revision,
    question: ref,
    mode: v.picklist(["parallel", "review", "synthesis"]),
    allowForwarding: v.boolean(),
    answers: v.pipe(v.array(ref), v.maxLength(12)),
    sources: v.pipe(
        v.array(v.strictObject({ sourceId: id, versionId: id, revision })),
        v.maxLength(20),
    ),
    targets: v.pipe(
        v.array(v.strictObject({ modelPk: id, configurationId: id })),
        v.minLength(1),
        v.maxLength(4),
    ),
});
function request(payload: unknown): ComparisonRequest {
    const parsed = v.safeParse(schema, payload);
    if (!parsed.success) throw new AiServiceError("比较参数不完整");
    const p = parsed.output;
    for (const list of [
        p.targets.map((t) => t.modelPk),
        p.answers.map((a) => a.id),
        p.sources.map((s) => s.sourceId),
    ])
        if (new Set(list).size !== list.length)
            throw new AiServiceError("请勿重复选择");
    if (p.mode === "parallel") {
        if (p.answers.length || p.targets.length < 2)
            throw new AiServiceError(
                "并行回答仅接收问题和所选资料，请选择至少两个模型",
            );
    } else {
        if (!p.allowForwarding)
            throw new AiServiceError("请明确授权转发所选回答", 403);
        if (
            !p.answers.length ||
            (p.mode === "synthesis" && p.targets.length !== 1)
        )
            throw new AiServiceError("请勾选回答，并为综合选择一个接收模型");
    }
    return p;
}
interface Model {
    provider: ProviderRow;
    model: ModelRow;
}
function guardModel(
    db: DatabaseSync,
    userId: string,
    { provider, model }: Model,
) {
    const current = db
        .prepare(`SELECT c.configuration_id,c.reason FROM ai_models m JOIN ai_providers p ON p.id=m.provider_id JOIN users u ON u.id=? LEFT JOIN ai_capability_checks c ON c.model_pk=m.id AND c.purpose='chat'
 WHERE m.id=? AND p.id=? AND u.disabled=0 AND (p.scope='system' OR p.owner_user_id=u.id) AND p.enabled=1 AND m.enabled=1 AND m.visible_to_users=1 AND m.supports_text=1 AND m.supports_streaming=1 AND p.encrypted_api_key=? AND p.base_url=? AND p.protocol=? AND p.auth_mode=? AND m.model_id=? AND m.metadata_json IS ? AND p.updated_at=? AND m.updated_at=?`)
        .get(
            userId,
            model.id,
            provider.id,
            provider.encryptedApiKey,
            provider.baseUrl,
            provider.protocol,
            provider.authMode,
            model.modelId,
            model.metadataJson,
            provider.updatedAt,
            model.updatedAt,
        );
    if (
        !current ||
        (current.reason &&
            current.configuration_id ===
                configurationId(provider, model, "chat"))
    )
        comparisonConflict();
}
const recipient = ({ provider, model }: Model) => ({
    providerId: provider.id,
    modelId: model.modelId,
});
export function comparisonExecutor(
    store: DatabaseStore,
    service: AiService,
    now: () => number,
): TaskExecutor {
    const plans = new WeakMap<
        object,
        {
            p: ComparisonRequest;
            spaceId: string | null;
            recipients: ReturnType<typeof recipient>[];
            models: Model[];
        }
    >();
    async function resolve(
        userId: string,
        spaceId: string | null,
        target: ComparisonRequest["targets"][number],
    ) {
        const resolved = await service.providers.resolvePurposeModel(
            userId, "chat", { modelPk: target.modelPk, spaceId },
        );
        if (resolved.configurationId !== target.configurationId)
            comparisonConflict();
        return resolved;
    }
    function plan(payload: unknown) {
        const value = plans.get(payload as object);
        if (!value) comparisonConflict();
        return value;
    }
    return {
        async authorize(input, phase) {
            const { userId, payload } = input;
            if (phase === "read")
                return {
                    providerId: "",
                    modelId: "",
                    authorizationVersion: "",
                };
            if (!plans.has(payload as object)) {
                const p = request(payload);
                const { spaceId, stored } = await store.nativeTransaction((db) => {
                    assertVisible(db, userId, p.conversationId, now());
                    const saved: TaskTarget | null = phase === "submit" ? null :
                        JSON.parse(taskRow(db, input.taskId, userId).target_json);
                    return {
                        spaceId: requireBranch(db, userId, p.conversationId).spaceId,
                        stored: saved?.recipients,
                    };
                });
                // Submission approves the whole set. A queued child may lose access
                // later, so resolve its credentials independently when it runs.
                let models: Model[] = [];
                let recipients = stored;
                if (phase === "submit") {
                    models = await Promise.all(
                        p.targets.map((target) => resolve(userId, spaceId, target)),
                    );
                    recipients = models.map(recipient);
                }
                if (!recipients || recipients.length !== p.targets.length)
                    comparisonConflict();
                plans.set(payload as object, { p, spaceId, recipients, models });
            }
            const { p, recipients } = plan(payload);
            return {
                ...recipients[0],
                recipients,
                conversationId: p.conversationId,
                authorizationVersion: digest(p),
                budget: {
                    maxCalls: recipients.length,
                    maxImages: 0,
                    maxDurationMs: 120000 * recipients.length,
                },
            };
        },
        guard(db, input, phase, quote) {
            const { p, models } = plan(input.payload);
            const { scope } = checkComparison(db, input, p, now(), phase);
            if (phase !== "result" && scope.spaceId)
                requireStage(input.userId, "spaces", "send");
            if (phase === "submit") {
                for (const model of models) guardModel(db, input.userId, model);
            } else if (phase === "dispatch") {
                const current = models.find((item) =>
                    item && item.provider.id === quote?.providerId &&
                    item.model.modelId === quote.modelId,
                );
                if (!current) comparisonConflict();
                guardModel(db, input.userId, current);
            }
        },
        async execute(ctx) {
            const { p, models, recipients, spaceId } = plan(ctx.payload);
            const { messages, manifest } = await store.nativeTransaction((db) =>
                comparisonInput(db, ctx, p, now()),
            );
            const estimatedTokens = messages.reduce(
                (n, m) => n + estimateTokens(m.content),
                16,
            );
            const progress: ComparisonProgress = {
                mode: p.mode,
                children: recipients.map((item) => ({
                    ...item,
                    providerName: item.providerId,
                })),
            };
            await ctx.checkpoint(progress);
            async function run(index: number) {
                const child = progress.children[index];
                const usage: AttemptUsage = {};
                let settleId: string | undefined;
                try {
                    const target = await resolve(ctx.userId, spaceId, p.targets[index]);
                    const { model, provider } = target;
                    if (provider.id !== child.providerId || model.modelId !== child.modelId)
                        comparisonConflict();
                    models[index] = target;
                    child.providerName = provider.name;
                    const capacity = modelCapacity(model.metadataJson);
                    const reservedTokens = Math.min(
                        2048,
                        Math.floor((capacity ?? 8192) / 4),
                    );
                    if (
                        capacity !== null &&
                        estimatedTokens + reservedTokens > capacity
                    )
                        throw new AiServiceError(
                            "模型容量不足，请减少所选回答或资料",
                        );
                    const attempt = await ctx.reserve({
                        ...recipient(target),
                        billingScope: provider.scope === "user" ? "personal" : "shared",
                        ...(provider.scope === "system"
                            ? { reservedTokens: sharedTokenReservation(provider, model.modelId, messages, reservedTokens) }
                            : {}),
                        durationMs: Math.floor(
                            ctx.budget.maxDurationMs / recipients.length,
                        ),
                    });
                    const key = await readProviderKey(provider, service.encryptionKey);
                    await ctx.dispatch(attempt);
                    ctx.signal.throwIfAborted();
                    let text = "";
                    for await (const event of streamProviderChat(
                        provider,
                        key,
                        {
                            model: model.modelId,
                            messages,
                            ...outputTokenLimit(
                                model.modelId,
                                reservedTokens,
                                isStrictReasoningModel(
                                    model.modelId,
                                    parseModelMetadata(model.metadataJson),
                                ),
                            ),
                        },
                        service.fetchFn,
                        ctx.signal,
                    )) {
                        if (event.type === "error") {
                            if (event.upstreamId) await ctx.accepted(attempt, event.upstreamId);
                            if (isProviderRejection(event)) settleId = attempt;
                            throw new AiServiceError(
                                event.error ?? "服务商未返回结果",
                            );
                        }
                        if (event.type === "token") text += event.token ?? "";
                        if (text.length > 200000)
                            throw new AiServiceError("回答过长，已停止读取");
                        if (
                            event.type === "done" ||
                            event.type === "tool_calls"
                        ) {
                            settleId = attempt;
                            Object.assign(usage, streamUsage(event));
                            if (outputIncomplete(event))
                                throw new AiServiceError(
                                    "输出已截断，请缩小范围后重试",
                                );
                            if (event.type === "tool_calls")
                                throw new AiServiceError("比较不执行工具调用");
                        }
                    }
                    text = projectMessage("assistant", text);
                    if (!text || !settleId)
                        throw new AiServiceError("模型未返回可用文字");
                    const context = JSON.stringify({
                        ...manifest,
                        estimatedTokens,
                        capacity,
                        reservedTokens,
                        model: model.modelId,
                        recipient: provider.name,
                    });
                    await ctx.settle(attempt, usage, (db) => {
                        guardModel(db, ctx.userId, target);
                        const group = db
                            .prepare(
                                `SELECT coalesce(variant_group_id,id) group_id FROM ai_messages WHERE conversation_id=? AND parent_message_id=? AND role='assistant' AND side_thread_id IS NULL ORDER BY created_at,id LIMIT 1`,
                            )
                            .get(p.conversationId, p.question.id);
                        db.prepare(
                            `INSERT INTO ai_messages(id,conversation_id,parent_message_id,role,content,projection,provider_id,model_id,variant_group_id,input_tokens,output_tokens,context_json,task_id,created_at) VALUES(?,?,?,'assistant',?,?,?,?,?,?,?,?,?,?)`,
                        ).run(
                            attempt,
                            p.conversationId,
                            p.question.id,
                            text,
                            text,
                            provider.id,
                            model.modelId,
                            group?.group_id ?? attempt,
                            usage.inputTokens ?? null,
                            usage.outputTokens ?? null,
                            context,
                            ctx.taskId,
                            now(),
                        );
                    });
                    child.messageId = attempt;
                } catch (error) {
                    child.error =
                        error instanceof AiServiceError
                            ? error.message
                            : "调用未完成，请核对用量";
                    if (settleId) await ctx.settle(settleId, usage);
                }
                await ctx.checkpoint(progress);
            }
            // Keep reservation order stable on recovery and respect the default two-call concurrency limit.
            for (let i = 0; i < recipients.length; i += 2) {
                ctx.signal.throwIfAborted();
                const results = await Promise.allSettled(
                    recipients.slice(i, i + 2).map((_, j) => run(i + j)),
                );
                for (const result of results)
                    if (result.status === "rejected") throw result.reason;
            }
            const successful = progress.children.filter(
                (child) => child.messageId,
            );
            return {
                status:
                    successful.length === recipients.length
                        ? "succeeded"
                        : successful.length
                          ? "partial"
                          : "failed",
                reason:
                    successful.length === recipients.length
                        ? undefined
                        : `${recipients.length - successful.length} 个模型未返回可用回答`,
                resultId: successful[0]?.messageId,
            };
        },
    };
}
