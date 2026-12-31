import { isDeepStrictEqual } from "node:util";
import type {
    TaskSnapshot,
    TaskEvent,
    TaskDelta,
} from "../../shared/ai/tasks.ts";
import { sseResponse } from "@internal/hono/middleware/response.ts";
import type { Routes } from "@internal/hono/routes.ts";
import { validator, param, jsonFields } from "@internal/validator/hono.ts";
import * as v from "valibot";
import type { AppDeps, AppEnv } from "../../serve/env.ts";
import type { AiService } from "./service.ts";
import { aiResponse } from "./ai-response.ts";
import { withAdmin } from "../auth/middleware.ts";
import { AiServiceError } from "./errors.ts";

const id = v.pipe(v.string(), v.nonEmpty(), v.maxLength(256));
const count = v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(1e12));
const nullableCount = v.nullable(count);
const overrideCount = v.union([v.literal("inherit"), v.null(), count]);
const periodSchema = v.picklist(["day", "month", "total"]);
const accessModeSchema = v.picklist(["inherit", "allowed", "disabled"]);
const budget = v.strictObject({
    maxCalls: count,
    maxImages: count,
    maxDurationMs: count,
    maxCostMicros: v.nullable(count),
    currency: v.string(),
});
const limits = v.strictObject({
    ...budget.entries,
    maxConcurrent: count,
    maxStorageBytes: count,
});
const sharedPolicySchema = v.strictObject({
    period: v.optional(periodSchema),
    timeZone: v.optional(v.pipe(v.string(), v.nonEmpty(), v.maxLength(100))),
    maxCalls: v.optional(nullableCount),
    maxImages: v.optional(nullableCount),
    maxTokens: v.optional(nullableCount),
    maxCostMicros: v.optional(nullableCount),
    maxDurationMs: v.optional(nullableCount),
    currency: v.optional(v.string()),
    maxConcurrent: v.optional(count),
    maxStorageBytes: v.optional(count),
    sharedAccess: v.optional(v.picklist(["allowed", "disabled"])),
});
const sharedUserOverrideSchema = v.strictObject({
    sharedAccess: v.optional(accessModeSchema),
    period: v.optional(v.union([v.literal("inherit"), periodSchema])),
    timeZone: v.optional(v.pipe(v.string(), v.nonEmpty(), v.maxLength(100))),
    maxCalls: v.optional(overrideCount),
    maxImages: v.optional(overrideCount),
    maxTokens: v.optional(overrideCount),
    maxCostMicros: v.optional(overrideCount),
    currency: v.optional(v.pipe(v.string(), v.nonEmpty(), v.maxLength(16))),
    maxConcurrent: v.optional(overrideCount),
});
const byId = validator({ id: param(id) });
const adminScope = v.pipe(
    v.string(),
    v.regex(/^(system|shared:default_user|shared:user:[^/]{1,256}|provider:[^/]{1,256})$/),
);

function eventSince(
    previous: TaskSnapshot | undefined,
    value: TaskSnapshot,
): TaskEvent {
    const { taskId, generation, seq } = value;
    if (
        !previous ||
        previous.generation !== generation ||
        seq !== previous.seq + 1
    )
        return value;
    const changes: TaskDelta["changes"] = { updatedAt: value.updatedAt };
    for (const key of [
        "status",
        "reason",
        "resultId",
        "expiresAt",
        "conversationId",
        "attempts",
    ] as const) {
        if (!isDeepStrictEqual(previous[key], value[key]))
            Object.assign(changes, { [key]: value[key] });
    }
    const old = previous.progress;
    const progress = value.progress;
    if (
        old &&
        progress &&
        typeof old === "object" &&
        typeof progress === "object" &&
        "text" in old &&
        "text" in progress &&
        typeof old.text === "string" &&
        typeof progress.text === "string" &&
        progress.text.startsWith(old.text)
    ) {
        const { text, ...meta } = progress;
        const { text: before, ...original } = old;
        if (!isDeepStrictEqual(meta, original)) changes.progress = meta;
        return {
            taskId,
            generation,
            seq,
            changes,
            textDelta: text.slice(before.length),
        };
    }
    if (!isDeepStrictEqual(old, progress)) changes.progress = progress;
    return { taskId, generation, seq, changes };
}
export function registerTaskRoutes(
    routes: Routes<AppEnv>,
    _deps: AppDeps,
    service: AiService,
) {
    const tasks = service.tasks;
    routes.post(
        "/api/ai/tasks",
        validator(
            jsonFields({
                requestKey: id,
                kind: id,
                payload: v.unknown(),
                predecessorId: v.optional(id),
                budget: v.optional(v.partial(budget)),
            }),
        ),
        (c, data) => aiResponse(c, () => {
            if (data.kind === "logo") throw new AiServiceError("请从图标生成入口确认候选参数", 400);
            return tasks.submit(c.get("user").id, data);
        }),
    );
    routes.get("/api/ai/tasks", (c) => {
        c.header("Cache-Control", "no-store");
        return aiResponse(c, () => tasks.recent(c.get("user").id));
    });
    routes.get("/api/ai/tasks/:id", byId, (c, data) => {
        c.header("Cache-Control", "no-store");
        return aiResponse(c, () => tasks.get(c.get("user").id, data.id));
    });
    routes.get("/api/ai/tasks/:id/control", byId, (c, data) => {
        c.header("Cache-Control", "no-store");
        return aiResponse(c, () => tasks.control(c.get("user").id, data.id));
    });
    routes.get("/api/ai/tasks/:id/question", byId, (c, data) => {
        c.header("Cache-Control", "no-store");
        return aiResponse(c, () => tasks.originalQuestion(c.get("user").id, data.id));
    });
    routes.post("/api/ai/tasks/:id/image-draft", validator({
        id: param(id),
        ...jsonFields({
            conversationId: v.nullable(id),
            spaceId: v.nullable(id),
            historyEnabled: v.boolean(),
            expectedRevision: count,
            expectedBranchRevision: count,
            expectedActiveLeafMessageId: v.nullable(id),
        }),
    }), (c, data) => {
        c.header("Cache-Control", "no-store");
        return aiResponse(c, () => tasks.originalImage(c.get("user").id, data.id, data));
    });
    routes.post("/api/ai/tasks/:id/cancel", byId, (c, data) =>
        aiResponse(c, () => tasks.cancel(c.get("user").id, data.id)),
    );
    routes.get("/api/ai/tasks/:id/events", byId, (c, data) =>
        aiResponse(c, async () => {
            c.header("Cache-Control", "no-store");
            const controller = new AbortController();
            const signal = AbortSignal.any([
                controller.signal,
                c.req.raw.signal,
            ]);
            const stream = tasks.observe(c.get("user").id, data.id, signal);
            const first = await stream.next();
            if (first.done) throw new AiServiceError("任务不存在", 404);
            const encoder = new TextEncoder();
            let sent = false;
            const delta = c.req.query("delta") === "1";
            let previous: TaskSnapshot | undefined;
            return sseResponse(
                new ReadableStream<Uint8Array>({
                    async pull(sink) {
                        try {
                            const item = sent ? await stream.next() : first;
                            sent = true;
                            if (item.done || signal.aborted) {
                                if (!item.done) await stream.return(undefined);
                                sink.close();
                                return;
                            }
                            const event = delta
                                ? eventSince(previous, item.value)
                                : item.value;
                            previous = item.value;
                            sink.enqueue(
                                encoder.encode(
                                    `id: ${item.value.seq}\ndata: ${JSON.stringify(event)}\n\n`,
                                ),
                            );
                        } catch {
                            if (!signal.aborted) {
                                sink.enqueue(
                                    encoder.encode(
                                        `event: error\ndata: ${JSON.stringify({ taskId: data.id, reason: "任务已不可访问" })}\n\n`,
                                    ),
                                );
                                sink.close();
                            }
                        }
                    },
                    async cancel() {
                        controller.abort();
                        await stream.return(undefined);
                    },
                }),
            );
        }),
    );
    routes.get("/api/ai/usage", (c) =>
        aiResponse(c, () => tasks.usage(c.get("user").id, c.req.query("period"), c.req.query("timeZone"))),
    );
    routes.put("/api/ai/usage", (c) =>
        aiResponse(c, () => {
            throw new AiServiceError(
                "个人 API Key 费用由服务商控制台管理，平台不再设置个人消费限额",
                403,
            );
        }),
    );
    routes.get(
        "/api/ai/usage/:scope",
        validator({ scope: param(adminScope) }),
        (c, data) =>
            withAdmin(c, () => aiResponse(c, () => tasks.adminUsage(data.scope, c.get("user").id))),
    );
    routes.put(
        "/api/ai/usage/:scope",
        validator({
            scope: param(adminScope),
            ...jsonFields({
                revision: count,
                limits: v.optional(v.union([limits, sharedPolicySchema])),
                policy: v.optional(sharedPolicySchema),
            }),
        }),
        (c, data) =>
            withAdmin(c, () =>
                aiResponse(c, () => {
                    if (data.scope.startsWith("shared:user:")) {
                        throw new AiServiceError("请使用单用户共享额度覆盖接口 PUT /api/admin/ai/quotas/users/:userId", 400);
                    }
                    if (data.policy) {
                        return tasks.setSharedPolicy(data.scope, data.policy, data.revision, c.get("user").id);
                    }
                    if (!data.limits) {
                        throw new AiServiceError("请提供限额配置", 400);
                    }
                    if (data.scope === "shared:default_user" || "period" in data.limits || "maxTokens" in data.limits) {
                        return tasks.setSharedPolicy(data.scope, data.limits, data.revision, c.get("user").id);
                    }
                    return tasks.setLimits(data.scope, data.limits as Parameters<typeof tasks.setLimits>[1], data.revision, c.get("user").id);
                }),
            ),
    );
    routes.get("/api/admin/ai/quotas", (c) =>
        withAdmin(c, () =>
            aiResponse(c, () =>
                tasks.adminQuotas(c.get("user").id, {
                    q: c.req.query("q"),
                    page: Number(c.req.query("page") ?? 1),
                    pageSize: Number(c.req.query("pageSize") ?? 20),
                }),
            ),
        ),
    );
    routes.get(
        "/api/admin/ai/quotas/users/:userId",
        validator({ userId: param(id) }),
        (c, data) =>
            withAdmin(c, () =>
                aiResponse(c, () => tasks.adminUserQuota(c.get("user").id, data.userId)),
            ),
    );
    routes.put(
        "/api/admin/ai/quotas/users/:userId",
        validator({
            userId: param(id),
            ...jsonFields({ revision: count, override: sharedUserOverrideSchema }),
        }),
        (c, data) =>
            withAdmin(c, () =>
                aiResponse(c, () =>
                    tasks.setSharedUserOverride(
                        c.get("user").id,
                        data.userId,
                        data.override,
                        data.revision,
                    ),
                ),
            ),
    );
}
