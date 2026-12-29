import { queryFields, validator } from "@internal/validator/hono.ts";
import { AUDIT_ACTIONS, AUDIT_CATEGORIES } from "@shared/contracts.ts";
import * as v from "valibot";
import type { Routes } from "@internal/hono/routes.ts";
import type { AppDeps, AppEnv } from "../../serve/env.ts";
import { withAdmin } from "../auth/middleware.ts";
import { AuditService } from "./service.ts";

const auditQueryFields = {
    page: v.pipe(
        v.optional(v.string(), "1"),
        v.regex(/^[1-9]\d*$/, "页码必须为正整数"),
        v.transform((val) => parseInt(val, 10)),
    ),
    limit: v.pipe(
        v.optional(v.string(), "50"),
        v.regex(/^[1-9]\d*$/, "条数必须为正整数"),
        v.transform((val) => Math.min(100, parseInt(val, 10))),
    ),
    action: v.optional(
        v.union([v.literal(""), v.picklist(AUDIT_ACTIONS, "不支持的审计操作")]),
    ),
    category: v.optional(
        v.union([
            v.literal(""),
            v.picklist(AUDIT_CATEGORIES, "不支持的审计分类"),
        ]),
    ),
    q: v.optional(
        v.pipe(
            v.string("搜索关键词必须是字符串"),
            v.trim(),
            v.maxLength(64, "搜索关键词不能超过 64 个字符"),
        ),
        "",
    ),
};

export function registerAuditRoutes(
    routes: Routes<AppEnv>,
    deps: AppDeps,
    auditService?: AuditService,
): void {
    const service = auditService ??
        new AuditService({ store: deps.store, now: deps.now });

    routes.get(
        "/api/admin/audit-logs",
        validator(queryFields(auditQueryFields)),
        (c, data) =>
            withAdmin(c, async () => {
                const page = data.page ?? 1;
                const limit = data.limit ?? 50;
                const result = await service.list({
                    limit,
                    offset: (page - 1) * limit,
                    action: data.action || undefined,
                    category: data.category || undefined,
                    q: data.q || undefined,
                });
                return c.success({
                    items: result.items,
                    page,
                    limit,
                    total: result.total,
                });
            }),
    );
}
