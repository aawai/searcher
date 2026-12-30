import type { Routes } from "../../internal/hono/routes.ts";
import { validator, param } from "../../internal/validator/hono.ts";
import * as v from "valibot";
import type { AppDeps, AppEnv } from "../../serve/env.ts";
import type { AiService } from "./service.ts";
import { aiResponse } from "./ai-response.ts";
import { comparisonView } from "./comparison-store.ts";
import { comparisonExecutor } from "./comparison-task.ts";

export function registerComparisonRoutes(
    routes: Routes<AppEnv>,
    deps: AppDeps,
    service: AiService,
) {
    const now = deps.now ?? Date.now;
    service.tasks.register(
        "comparison",
        comparisonExecutor(deps.store, service, now),
    );
    const id = v.pipe(v.string(), v.nonEmpty(), v.maxLength(256));
    routes.get<{ conversationId: string; questionId: string }>(
        "/api/ai/comparisons/:conversationId/:questionId",
        validator({ conversationId: param(id), questionId: param(id) }),
        (c, data) => {
            c.header("Cache-Control", "private, no-store");
            return aiResponse(c, () =>
                deps.store.nativeTransaction((db) =>
                    comparisonView(
                        db,
                        c.get("user").id,
                        data.conversationId,
                        data.questionId,
                        now(),
                    ),
                ),
            );
        },
    );
}
