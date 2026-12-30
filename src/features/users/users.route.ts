import * as v from "valibot";
import {
    json,
    jsonFields,
    param,
    query,
    queryFields,
    validator,
} from "@internal/validator/hono.ts";
import type { Routes } from "@internal/hono/routes.ts";
import { failResponse } from "@internal/hono/middleware/response.ts";
import { and, count, desc, eq, isNull, or, type SQL, sql } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import { avatarDisplayUrl } from "@shared/avatar.ts";
import type { AdminUserDto } from "@shared/contracts.ts";
import type { AppDeps, AppEnv } from "../../serve/env.ts";
import { DatabaseStore } from "../../db/database.ts";
import { sessions, userAvatars, users } from "../../db/schema.ts";
import { purgeAccountTasks } from "../ai/task-state.ts";
import { AuditService } from "../audit/service.ts";
import { SystemSettingsStore } from "../system/settings-store.ts";
import { withAdmin } from "../auth/middleware.ts";
import {
    displayNameSchema,
    emailSchema,
    passwordSchema,
    usernameSchema,
} from "../auth/auth.route.ts";

const pageSchema = v.pipe(
    v.optional(v.string(), "1"),
    v.regex(/^[1-9]\d*$/, "页码必须为正整数"),
    v.transform((val) => parseInt(val, 10)),
);

const limitSchema = v.pipe(
    v.optional(v.string(), "20"),
    v.regex(/^[1-9]\d*$/, "条数必须为正整数"),
    v.transform((value) => Math.min(50, Number(value))),
);

const filterSchema = v.optional(
    v.picklist(["all", "admin", "disabled"], "不支持的用户筛选条件"),
    "all",
);

const searchSchema = v.optional(
    v.pipe(
        v.string("搜索关键词必须是字符串"),
        v.trim(),
        v.maxLength(64, "搜索关键词不能超过 64 个字符"),
    ),
    "",
);

const disabledSchema = v.boolean("禁用状态格式无效");
const idParamSchema = v.pipe(
    v.string("用户 ID 必须是字符串"),
    v.minLength(1, "用户 ID 不能为空"),
);

// SQLite LIKE has no default escape character: declare one so `%`, `_` and `\` match literally.
function likeLiteral(column: SQLiteColumn, term: string): SQL {
    const escaped = `%${term.replace(/[%_\\]/g, "\\$&")}%`;
    return sql`${column} LIKE ${escaped} ESCAPE '\\'`;
}

export function registerUserRoutes(
    routes: Routes<AppEnv>,
    deps: AppDeps,
    auditService?: AuditService,
): void {
    const { store, auth } = deps;
    const now = deps.now ?? (() => Date.now());
    const audit = auditService ?? new AuditService({ store, now });
    const settingsStore = deps.settings ?? new SystemSettingsStore();

    const findActiveUser = (targetId: string) =>
        store.run(async (db) => {
            const [row] = await db
                .select()
                .from(users)
                .where(eq(users.id, targetId))
                .limit(1)
                .all();
            return row && row.softDeletedAt === null ? row : null;
        });

    // GET /api/admin/users?page=1&q=
    routes.get(
        "/api/admin/users",
        validator(queryFields({
            page: pageSchema,
            q: searchSchema,
            limit: limitSchema,
            filter: filterSchema,
        })),
        (c, data) =>
            withAdmin(c, async () => {
                const page = data.page ?? 1;
                const pageSize = data.limit;
                const searchTerm = data.q ?? "";

                const result = await store.run(async (db) => {
                    const whereClause = and(
                        isNull(users.softDeletedAt),
                        searchTerm.length > 0
                            ? or(
                                likeLiteral(users.username, searchTerm),
                                likeLiteral(users.displayName, searchTerm),
                                likeLiteral(users.email, searchTerm),
                            )
                            : undefined,
                        data.filter === "admin"
                            ? eq(users.role, "admin")
                            : undefined,
                        data.filter === "disabled"
                            ? eq(users.disabled, true)
                            : undefined,
                    );

                    const [countRow] = await db
                        .select({ total: count() })
                        .from(users)
                        .where(whereClause)
                        .all();
                    const total = countRow?.total ?? 0;

                    const rows = await db
                        .select({
                            id: users.id,
                            username: users.username,
                            email: users.email,
                            displayName: users.displayName,
                            role: users.role,
                            disabled: users.disabled,
                            mustChangePassword: users.mustChangePassword,
                            createdAt: users.createdAt,
                            avatarId: userAvatars.avatarId,
                        })
                        .from(users)
                        .leftJoin(userAvatars, eq(users.id, userAvatars.userId))
                        .where(whereClause)
                        .orderBy(desc(users.createdAt), desc(users.id))
                        .limit(pageSize)
                        .offset((page - 1) * pageSize)
                        .all();

                    const items: (AdminUserDto & {
                        email?: string;
                        mustChangePassword?: boolean;
                    })[] = rows.map((r) => ({
                        id: r.id,
                        username: r.username,
                        email: r.email ?? undefined,
                        displayName: r.displayName,
                        role: r.role,
                        avatarUrl: r.avatarId
                            ? avatarDisplayUrl(r.avatarId)
                            : null,
                        disabled: r.disabled,
                        mustChangePassword: Boolean(r.mustChangePassword),
                        createdAt: r.createdAt,
                    }));

                    return { items, page, total };
                });

                return c.success(result);
            }),
    );

    // POST /api/admin/users
    routes.post(
        "/api/admin/users",
        validator(jsonFields({
            username: usernameSchema,
            email: emailSchema,
            displayName: displayNameSchema,
            password: passwordSchema,
        })),
        (c, data) =>
            withAdmin(c, async () => {
                const settings = await settingsStore.get();
                const createResult = await auth.createUserAccount({
                    ...data,
                    settings,
                    now: now(),
                });
                if (createResult.conflict) {
                    return failResponse(c, 409, createResult.reason);
                }

                const { user } = createResult;
                await audit.log({
                    actorUserId: c.get("user").id,
                    action: "admin.user.create",
                    targetType: "user",
                    targetId: user.id,
                    metadata: {
                        username: data.username,
                        displayName: data.displayName,
                    },
                });

                const userDto: AdminUserDto & { email?: string } = {
                    id: user.id,
                    username: user.username,
                    email: user.email,
                    displayName: user.displayName,
                    role: user.role,
                    disabled: user.disabled,
                    createdAt: user.createdAt,
                };
                return c.success({ user: userDto });
            }),
    );

    // PATCH /api/admin/users/:id
    routes.patch(
        "/api/admin/users/:id",
        validator({
            id: param(idParamSchema),
            disabled: json(disabledSchema),
        }),
        (c, data) =>
            withAdmin(c, async () => {
                const currentUser = c.get("user");
                const targetId = data.id;
                if (currentUser.id === targetId) {
                    return failResponse(c, 403, "不能禁用当前登录的管理员账户");
                }

                const currentTime = now();
                const updateResult = await store.run(async (db) => {
                    return await db.transaction(async (tx) => {
                        const [targetUser] = await tx
                            .select()
                            .from(users)
                            .where(eq(users.id, targetId))
                            .limit(1)
                            .all();

                        if (!targetUser || targetUser.softDeletedAt !== null) {
                            return {
                                status: 404,
                                message: "用户不存在",
                            } as const;
                        }
                        if (targetUser.role === "admin") {
                            return {
                                status: 403,
                                message: "不能禁用管理员账户",
                            } as const;
                        }

                        await tx
                            .update(users)
                            .set({
                                disabled: data.disabled,
                                updatedAt: currentTime,
                            })
                            .where(eq(users.id, targetId));

                        if (data.disabled) {
                            await tx.delete(sessions).where(
                                eq(sessions.userId, targetId),
                            );
                        }
                        return { status: 200, targetUser } as const;
                    });
                });

                if (updateResult.status !== 200) {
                    return failResponse(
                        c,
                        updateResult.status,
                        updateResult.message,
                    );
                }

                auth.invalidateUserSessionsCache(targetId);
                if (data.disabled) {
                    deps.documentLockGrants?.revokeUser(targetId);
                    await deps.ai?.tasks.revokeUser(targetId);
                }
                await audit.log({
                    actorUserId: currentUser.id,
                    action: data.disabled
                        ? "admin.user.disable"
                        : "admin.user.enable",
                    targetType: "user",
                    targetId,
                    metadata: {
                        username: updateResult.targetUser.username,
                        disabled: data.disabled,
                    },
                });
                return c.success(undefined);
            }),
    );

    // PUT /api/admin/users/:id/password
    routes.put(
        "/api/admin/users/:id/password",
        validator({
            id: param(idParamSchema),
            password: json(passwordSchema),
        }),
        (c, data) =>
            withAdmin(c, async () => {
                const targetId = data.id;
                const targetUser = await findActiveUser(targetId);
                if (!targetUser) return failResponse(c, 404, "用户不存在");
                if (targetUser.role === "admin") {
                    return failResponse(
                        c,
                        403,
                        "不能重置管理员密码，管理员请在账户设置中修改密码",
                    );
                }

                const newPasswordHash = await auth.hashPassword(data.password);
                const currentTime = now();

                const updateResult = await store.run(async (db) => {
                    return await db.transaction(async (tx) => {
                        const [current] = await tx
                            .select({
                                authVersion: users.authVersion,
                                role: users.role,
                                softDeletedAt: users.softDeletedAt,
                            })
                            .from(users)
                            .where(eq(users.id, targetId))
                            .limit(1)
                            .all();

                        if (!current || current.softDeletedAt !== null) {
                            return {
                                status: 404,
                                message: "用户不存在",
                            } as const;
                        }
                        if (current.role === "admin") {
                            return {
                                status: 403,
                                message:
                                    "不能重置管理员密码，管理员请在账户设置中修改密码",
                            } as const;
                        }
                        if (current.authVersion !== targetUser.authVersion) {
                            return {
                                status: 409,
                                message: "用户凭据已被其他操作更新，请刷新重试",
                            } as const;
                        }

                        // Spec §15: Reset Password forces password change after login + invalidates all sessions
                        await tx
                            .update(users)
                            .set({
                                passwordHash: newPasswordHash,
                                mustChangePassword: true,
                                authVersion: current.authVersion + 1,
                                updatedAt: currentTime,
                            })
                            .where(eq(users.id, targetId));
                        await tx.delete(sessions).where(
                            eq(sessions.userId, targetId),
                        );
                        return { status: 200 } as const;
                    });
                });

                if (updateResult.status !== 200) {
                    return failResponse(
                        c,
                        updateResult.status,
                        updateResult.message,
                    );
                }

                auth.invalidateUserSessionsCache(targetId);
                deps.documentLockGrants?.revokeUser(targetId);
                await deps.ai?.tasks.revokeUser(targetId);
                await audit.log({
                    actorUserId: c.get("user").id,
                    action: "admin.user.reset_password",
                    targetType: "user",
                    targetId,
                    metadata: {
                        username: targetUser.username,
                        forcedChange: true,
                    },
                });
                return c.success(undefined);
            }),
    );

    // DELETE /api/admin/users/:id (Spec §15: Two-stage delete / soft-delete)
    routes.delete(
        "/api/admin/users/:id",
        validator({
            id: param(idParamSchema),
            confirm: query(v.optional(v.string())),
            confirmation: json(v.optional(v.string())),
        }),
        (c, data) =>
            withAdmin(c, async () => {
                const currentUser = c.get("user");
                const targetId = data.id;
                if (currentUser.id === targetId) {
                    return failResponse(c, 403, "不能删除当前登录的管理员账户");
                }

                const targetUser = await findActiveUser(targetId);
                if (!targetUser) return failResponse(c, 404, "用户不存在");
                if (targetUser.role === "admin") {
                    return failResponse(c, 403, "不能删除管理员账户");
                }

                const isConfirmed = data.confirm === "true" ||
                    data.confirm === "yes" ||
                    data.confirmation === "CONFIRM" ||
                    data.confirmation === targetUser.username;

                if (!isConfirmed) {
                    return c.fail(
                        400,
                        "请确认删除该用户，删除后该用户将无法登录并在所有设备退出",
                        {
                            requiresConfirmation: true,
                            userId: targetId,
                            username: targetUser.username,
                        },
                    );
                }

                const currentTime = now();
                const purged = await store.run((db) =>
                    db.transaction(async (tx) => {
                        const [removed] = await tx
                            .update(users)
                            .set({
                                softDeletedAt: currentTime,
                                disabled: true,
                                updatedAt: currentTime,
                            })
                            .where(and(eq(users.id, targetId), eq(users.role, targetUser.role), isNull(users.softDeletedAt)))
                            .returning({ id: users.id })
                            .all();
                        if (!removed) return;
                        await tx.delete(sessions).where(eq(sessions.userId, targetId));
                        return purgeAccountTasks(DatabaseStore.activeConnection(db), targetId, currentTime);
                    }),
                );
                if (!purged) return failResponse(c, 404, "用户不存在");

                auth.invalidateUserSessionsCache(targetId);
                deps.documentLockGrants?.revokeUser(targetId);
                await deps.ai?.tasks.revokeUser(targetId, purged);
                await audit.log({
                    actorUserId: currentUser.id,
                    action: "admin.user.delete",
                    targetType: "user",
                    targetId,
                    metadata: {
                        username: targetUser.username,
                        softDelete: true,
                    },
                });
                return c.success(undefined);
            }),
    );
}
