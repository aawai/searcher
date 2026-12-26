// src/features/search/search.route.ts
import { STATUS_CODE } from "@std/http/status";
import {
    jsonFields,
    queryFields,
    validator,
} from "@internal/validator/hono.ts";
import type { Routes } from "@internal/hono/routes.ts";
import * as v from "valibot";
import type { AppDeps, AppEnv } from "../../serve/env.ts";
import { SearchService } from "./service.ts";
import type { EngineId } from "@shared/engines.ts";
import {
    PERSONAL_SEARCH_DEFAULT_LIMIT,
    PERSONAL_SEARCH_MAX_LIMIT,
    PERSONAL_SEARCH_QUERY_MAX_LENGTH,
} from "@shared/personal-search.ts";
import { resolveOptionalSessionUser } from "../auth/middleware.ts";
import { BookmarksService } from "../bookmarks/service.ts";
import { DocumentsService } from "../documents/service.ts";
import { PersonalSearchService } from "./personal.ts";

const EngineSchema = v.picklist(
    ["google", "bing", "baidu", "duckduckgo"],
    "不支持的搜索引擎",
);

const SuggestionQuerySchema = v.pipe(
    v.string("查询关键词必须为字符串"),
    v.trim(),
    v.minLength(1, "查询关键词不能为空"),
    v.maxLength(200, "查询关键词最多 200 个字符"),
);

const SuggestionLanguageSchema = v.pipe(
    v.string("联想语言必须为字符串"),
    v.minLength(1, "联想语言不能为空"),
    v.maxLength(64, "联想语言最多 64 个字符"),
    v.check((language) => {
        try {
            return Intl.getCanonicalLocales(language).length === 1;
        } catch {
            return false;
        }
    }, "语言设置格式无效"),
    v.transform((language) => Intl.getCanonicalLocales(language)[0]),
);

const PersonalQuerySchema = v.pipe(
    v.string("查询关键词必须为字符串"),
    v.trim(),
    v.maxLength(
        PERSONAL_SEARCH_QUERY_MAX_LENGTH,
        `查询关键词最多 ${PERSONAL_SEARCH_QUERY_MAX_LENGTH} 个字符`,
    ),
);

const PersonalLimitSchema = v.optional(
    v.pipe(
        v.string("返回条数必须为整数"),
        v.regex(/^[1-9]\d*$/, "返回条数必须为正整数"),
        v.transform(Number),
        v.maxValue(
            PERSONAL_SEARCH_MAX_LIMIT,
            `返回条数不能超过 ${PERSONAL_SEARCH_MAX_LIMIT}`,
        ),
    ),
);

const RecordHistoryFields = {
    query: v.pipe(
        v.string("搜索关键词必须为字符串"),
        v.trim(),
        v.minLength(1, "搜索关键词不能为空"),
        v.maxLength(200, "搜索关键词最多 200 个字符"),
    ),
    engineId: EngineSchema,
};

export function registerSearchRoutes(
    routes: Routes<AppEnv>,
    deps: AppDeps,
): void {
    const service = new SearchService(deps.store, {
        now: deps.now,
    });

    const personal = new PersonalSearchService(
        new DocumentsService(deps.store, deps.now, undefined, {
            lockGrants: deps.documentLockGrants,
            events: deps.documentEvents,
        }),
        new BookmarksService(deps.store, deps.now),
    );

    // 1. PUBLIC GET /api/search/suggestions?q=...&engine=...
    routes.public.get(
        "/api/search/suggestions",
        validator(queryFields({
            q: SuggestionQuerySchema,
            engine: v.optional(EngineSchema),
            language: v.optional(SuggestionLanguageSchema, "zh-CN"),
        })),
        async (c, data) => {
            const user = await resolveOptionalSessionUser(c, deps.auth);
            const defaultEngine = deps.settings
                ? (await deps.settings.get()).defaultEngine
                : "bing";
            const engine = data.engine ?? defaultEngine;
            const suggestions = await service.getSuggestions(
                data.q,
                engine as EngineId,
                user?.id,
                c.req.raw.signal,
                data.language,
            );
            return c.success(suggestions);
        },
    );
    // AUTH GET /api/search/personal?q=...&limit=... - the user's documents and apps for the search box
    routes.get(
        "/api/search/personal",
        validator(queryFields({
            q: PersonalQuerySchema,
            limit: PersonalLimitSchema,
        })),
        async (c, data) => {
            const user = c.get("user");
            return c.success(
                await personal.search(
                    user.id,
                    data.q,
                    data.limit ?? PERSONAL_SEARCH_DEFAULT_LIMIT,
                    c.get("sessionToken"),
                ),
            );
        },
    );

    // 2. AUTH GET /api/search/history - list user search history
    routes.get("/api/search/history", async (c) => {
        const user = c.get("user");
        const list = await service.listHistory(user.id);
        return c.success(list);
    });

    // 3. AUTH POST /api/search/history - record user search history if opted-in
    routes.post(
        "/api/search/history",
        validator(jsonFields(RecordHistoryFields)),
        async (c, data) => {
            const user = c.get("user");
            const item = await service.recordHistory(
                user.id,
                data.query,
                data.engineId,
            );
            return c.success(item);
        },
    );

    // 4. AUTH DELETE /api/search/history/:id - delete single history item
    routes.delete(
        "/api/search/history/:id",
        async (c) => {
            const user = c.get("user");
            const id = c.req.param("id");
            if (!id) return c.fail(STATUS_CODE.BadRequest, "缺少 ID");
            const deleted = await service.deleteHistoryItem(user.id, id);
            if (!deleted) return c.fail(STATUS_CODE.NotFound, "搜索历史不存在");
            return c.success({ deleted });
        },
    );

    // 5. AUTH DELETE /api/search/history - clear all user search history
    routes.delete("/api/search/history", async (c) => {
        const user = c.get("user");
        await service.clearHistory(user.id);
        return c.success({ cleared: true });
    });
}
