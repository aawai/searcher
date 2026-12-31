import { guardTaskStage, requireStage } from "./rollout.ts";
import { checkConnectionConditions } from "./cost-consent.ts";
import type { TaskBudget } from "@shared/ai/tasks.ts";
import type { TaskTarget } from "./task-executor.ts";
import type { Routes } from "@internal/hono/routes.ts";
import { validator, param, jsonFields, queryFields } from "@internal/validator/hono.ts";
import * as v from "valibot";
import type { AppDeps, AppEnv } from "../../serve/env.ts";
import type { AiService } from "./service.ts";
import { publishAiChange } from "./ai-events.ts";
import { aiResponse } from "./ai-response.ts";
import { digest, retentionMs, taskRow } from "./task-state.ts";
import { AiServiceError } from "./errors.ts";
import { channel, researchExecutor } from "./research-executor.ts";
import {
    readRecord,
    scopeFields,
    scopeOf,
    narrow,
    report,
    persist,
    id,
    revision,
    saveReport,
} from "./research-state.ts";
import type { DatabaseSync } from "node:sqlite";
import type { ResearchScope, ResearchProgressSnapshot } from "@shared/ai/research.ts";

export function controlResearch(
    db: DatabaseSync,
    userId: string,
    taskId: string,
    expected: number,
    paused: boolean,
    scope?: ResearchScope,
    now = Date.now(),
) {
    const { state, revision: current } = readRecord(db, userId, taskId, now);
    scopeOf(db, userId, state.request);
    if (
        current !== expected ||
        state.finished ||
        !db
            .prepare(
                "select 1 from ai_tasks where user_id=? and id=? and status in ('queued','running')",
            )
            .get(userId, taskId)
    )
        throw new AiServiceError("研究状态已变更，请刷新", 409);
    if (scope) {
        const previous = state.request;
        narrow(state, scope);
        const next = state.request;
        const task = taskRow(db, taskId, userId);
        const target: TaskTarget = JSON.parse(task.target_json);
        const sent = db.prepare(
            `SELECT count(*) AS calls, count(*) FILTER (WHERE provider_id=? AND model_id=?) AS syntheses
             FROM ai_task_attempts WHERE task_id=? AND user_id=? AND dispatched_at IS NOT NULL`,
        ).get(target.providerId, target.modelId, taskId, userId)!;
        // Validate authorization, connection fingerprint and remaining task call bound without cost popups.
        if (next.plan !== previous.plan || (sent.syntheses && digest(previous) !== digest(next))) {
            guardTaskStage(db, userId, "research", next, target);
            checkConnectionConditions(db, target, "research");
            const budget: TaskBudget = JSON.parse(task.budget_json);
            if (budget.maxCalls - Number(sent.calls) <= 0)
                throw new AiServiceError("任务调用已达上限，无法继续修改研究计划", 409);
        }
    }
    state.paused = paused;
    persist(db, userId, taskId, state, true);
    return { revision: current + 1 };
}
export function registerResearchRoutes(
    routes: Routes<AppEnv>,
    deps: AppDeps,
    service: AiService,
) {
    const { store } = deps;
    const now = deps.now ?? Date.now;
    service.tasks.register("research", researchExecutor(store, service, now));
    const base = "/api/ai/research";
    const taskId = param(id);
    routes.get(`${base}/channel`, (c) =>
        aiResponse(c, async () => ({
            search: channel(
                await service.webSearch.resolveActiveExternalConfig(),
            ),
        })),
    );
    routes.get(
        `${base}/history/:conversationId`,
        validator({ conversationId: param(id) }),
        (c, d) => {
            c.header("Cache-Control", "private, no-store");
            return aiResponse(c, () =>
                store.nativeTransaction((db) => {
                    const userId = c.get("user").id;
                    const rows = db
                        .prepare(
                            `select r.task_id taskId,r.created_at createdAt,
                                    json_extract(r.state,'$.request') request,
                                    substr(json_extract(r.state,'$.request.plan'),1,60) plan from ai_research r
                             join ai_conversations c on c.id=r.conversation_id and c.user_id=r.user_id
                             join ai_tasks t on t.id=r.task_id and t.user_id=r.user_id and t.conversation_id=c.id
                             where r.user_id=? and r.conversation_id=? and c.deleted_at is null and c.history_enabled=1
                             and t.payload_json is not null and (t.terminal_at is null or t.terminal_at>?)
                             order by r.created_at desc,r.rowid desc`,
                        )
                        .iterate(userId, d.conversationId, now() - retentionMs);
                    const history = [];
                    for (const { taskId, createdAt, plan, request } of rows) {
                        try {
                            scopeOf(db, userId, JSON.parse(String(request)), false);
                        } catch (error) {
                            if (error instanceof AiServiceError &&
                                [403, 404, 409, 423].includes(error.statusCode)) continue;
                            throw error;
                        }
                        history.push({ taskId, createdAt, plan });
                    }
                    return history;
                }),
            );
        },
    );
    routes.get(`${base}/:taskId`, validator({ taskId, ...queryFields({ view: v.optional(v.literal("progress")) }) }), (c, d) =>
        aiResponse(c, async () => {
            c.header("Cache-Control", "private, no-store");
            const userId = c.get("user").id;
            const task = await service.tasks.get(userId, d.taskId);
            return store.nativeTransaction((db) => {
                const { state, revision, messageId } = readRecord(
                    db,
                    userId,
                    d.taskId,
                    now(),
                );
                scopeOf(db, userId, state.request, false);
                if (d.view === "progress") return {
                    revision,
                    paused: state.paused,
                    status: task.status,
                    step: (task.progress as { step?: string } | null)?.step,
                    evidenceCount: state.evidence.length,
                    hasSources: !!state.request.sources.length,
                    inSpace: !!state.request.spaceId,
                } satisfies ResearchProgressSnapshot;
                return {
                    ...state,
                    taskId: d.taskId,
                    revision,
                    messageId,
                    task,
                    report: report(state),
                };
            });
        }),
    );
    routes.post(
        `${base}/:taskId/control`,
        validator({
            taskId,
            ...jsonFields({
                revision,
                paused: v.boolean(),
                requestKey: v.optional(id),
                scope: v.optional(v.strictObject(scopeFields)),
            }),
        }),
        (c, d) =>
            aiResponse(c, () =>
                store.nativeTransaction((db) => {
                    if (!d.paused)
                        requireStage(c.get("user").id, "research", "send");
                    return controlResearch(
                        db,
                        c.get("user").id,
                        d.taskId,
                        d.revision,
                        d.paused,
                        d.scope,
                        now(),
                    );
                }),
            ),
    );
    routes.post(`${base}/:taskId/save`, validator({ taskId }), (c, d) =>
        aiResponse(c, async () => {
            const userId = c.get("user").id;
            const result = await store.nativeTransaction((db) => {
                const messageId = saveReport(db, userId, d.taskId, now());
                const row = db
                    .prepare(
                        "select conversation_id from ai_research where user_id=? and task_id=?",
                    )
                    .get(userId, d.taskId)!;
                return {
                    messageId,
                    conversationId: String(row.conversation_id),
                };
            });
            publishAiChange(userId, "conversation", result.conversationId);
            return result;
        }),
    );
}
