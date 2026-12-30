import type { Routes } from "@internal/hono/routes.ts";
import * as v from "valibot";
import type { AppDeps, AppEnv } from "../../serve/env.ts";
import { aiResponse } from "./ai-response.ts";
import { AiServiceError } from "./errors.ts";
import { historyFacets, searchHistory } from "./search-service.ts";
import type { AiService } from "./service.ts";

const id = v.optional(
    v.pipe(v.string(), v.trim(), v.minLength(1), v.maxLength(512)),
);
const flag = v.optional(
    v.pipe(
        v.picklist(["true", "false"]),
        v.transform((value) => value === "true"),
    ),
);
const time = v.optional(
    v.pipe(v.string(), v.regex(/^\d{1,15}$/), v.toNumber()),
);
const historySchema = v.strictObject({
    query: v.optional(
        v.pipe(
            v.string(),
            v.maxLength(512),
            v.check((text) => !text.includes("\0")),
        ),
    ),
    role: v.optional(v.picklist(["assistant", "user"])),
    spaceId: id,
    modelId: id,
    providerId: v.optional(v.pipe(v.string(), v.maxLength(512), v.transform((value) => value || null))),
    documentId: id,
    cursor: id,
    hasDocument: flag,
    hasAttachment: flag,
    from: time,
    to: time,
    view: v.optional(
        v.picklist(["recent", "archived", "pinned", "closed", "favorite"]),
    ),
    scope: v.optional(v.picklist(["message", "title"])),
    limit: v.optional(
        v.pipe(
            v.string(),
            v.regex(/^\d+$/),
            v.toNumber(),
            v.minValue(1),
            v.maxValue(100),
        ),
    ),
});

export function registerAiSearchRoutes(
    routes: Routes<AppEnv>,
    deps: AppDeps,
    _service: AiService,
) {
    routes.get("/api/ai/search/facets", (c) =>
        aiResponse(c, () => {
            const result = v.safeParse(v.strictObject({ spaceId: id }), c.req.query());
            if (!result.success) throw new AiServiceError("筛选范围无效", 400);
            return historyFacets(deps.store, c.get("user").id, result.output.spaceId);
        }),
    );
    routes.get("/api/ai/search", (c) =>
        aiResponse(c, () => {
            const result = v.safeParse(historySchema, c.req.query());
            if (!result.success) throw new AiServiceError("搜索条件无效", 400);
            const q = result.output;
            if (
                (q.from !== undefined &&
                    q.to !== undefined &&
                    q.from >= q.to) ||
                (q.providerId !== undefined && !q.modelId) ||
                (q.documentId && q.hasDocument === false)
            )
                throw new AiServiceError("搜索条件冲突", 400);
            return searchHistory(deps.store, c.get("user").id, q);
        }),
    );
}
