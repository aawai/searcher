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
const byId = validator({ id: param(id) });
const account = validator(jsonFields({ revision: count, limits }));
const adminScope = v.pipe(
    v.string(),
    v.regex(/^(system|provider:[^/]{1,256})$/),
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
                confirmUnknownCost: v.optional(v.boolean()),
                budget: v.optional(v.partial(budget)),
            }),
        ),
        (c, data) => aiResponse(c, () => tasks.submit(c.get("user").id, data)),
    );
    routes.get("/api/ai/tasks", (c) =>
        aiResponse(c, () => tasks.recent(c.get("user").id)),
    );
    routes.get("/api/ai/tasks/:id", byId, (c, data) =>
        aiResponse(c, () => tasks.get(c.get("user").id, data.id)),
    );
    routes.get("/api/ai/tasks/:id/question", byId, (c, data) =>
        aiResponse(c, () => tasks.originalQuestion(c.get("user").id, data.id)),
    );
    routes.post("/api/ai/tasks/:id/cancel", byId, (c, data) =>
        aiResponse(c, () => tasks.cancel(c.get("user").id, data.id)),
    );
    routes.post(
        "/api/ai/tasks/:id/reconcile",
        validator({
            id: param(id),
            ...jsonFields({
                attemptId: id,
                costMicros: count,
                evidence: v.pipe(
                    v.string(),
                    v.trim(),
                    v.nonEmpty(),
                    v.maxLength(500),
                ),
            }),
        }),
        (c, data) =>
            aiResponse(c, () =>
                tasks.reconcile(
                    c.get("user").id,
                    data.id,
                    data.attemptId,
                    data.costMicros,
                    data.evidence,
                ),
            ),
    );
    routes.get("/api/ai/tasks/:id/events", byId, (c, data) =>
        aiResponse(c, async () => {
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
        aiResponse(c, () => tasks.usage(c.get("user").id)),
    );
    routes.put("/api/ai/usage", account, (c, data) =>
        aiResponse(c, async () => {
            const userId = c.get("user").id;
            await tasks.setLimits(`user:${userId}`, data.limits, data.revision, userId);
            return tasks.usage(userId);
        }),
    );
    routes.get(
        "/api/ai/usage/:scope",
        validator({ scope: param(adminScope) }),
        (c, data) =>
            withAdmin(c, () => aiResponse(c, () => tasks.limits(data.scope))),
    );
    routes.put(
        "/api/ai/usage/:scope",
        validator({
            scope: param(adminScope),
            ...jsonFields({ revision: count, limits }),
        }),
        (c, data) =>
            withAdmin(c, () =>
                aiResponse(c, () =>
                    tasks.setLimits(data.scope, data.limits, data.revision, c.get("user").id),
                ),
            ),
    );
}
