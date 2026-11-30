import * as v from "@valibot/valibot";
import { json, param, validator } from "@internal/validator/hono.ts";
import type { Routes } from "@internal/hono/routes.ts";
import { failResponse } from "@internal/hono/middleware/response.ts";
import { eq } from "drizzle-orm";
import type { AppDeps, AppEnv } from "../../serve/env.ts";
import { preferences, sessions, userAvatars, users } from "../../db/schema.ts";
import { getClientIp, InMemoryRateLimiter } from "./security.ts";
import { parseCookie } from "./middleware.ts";
import { SystemSettingsStore } from "../system/settings-store.ts";
import {
    AUTH_CREDENTIAL_RULES,
    AUTH_USERNAME_PATTERN,
    avatarDisplayUrl,
} from "@shared/contracts.ts";

const usernameRules = AUTH_CREDENTIAL_RULES.username;
const passwordRules = AUTH_CREDENTIAL_RULES.password;
const usernamePattern = new RegExp(AUTH_USERNAME_PATTERN);
const usernameLengthMessage =
    `用户名须为 ${usernameRules.minLength}–${usernameRules.maxLength} 位字母、数字或下划线`;
const passwordLengthMessage =
    `密码长度须为 ${passwordRules.minLength}–${passwordRules.maxLength} 个字符`;
const usernameSchema = v.pipe(
    v.string("用户名必须是字符串"),
    v.trim(),
    v.toLowerCase(),
    v.regex(usernamePattern, usernameLengthMessage),
);

const validEmailSchema = v.pipe(
    v.string("邮箱必须是字符串"),
    v.trim(),
    v.toLowerCase(),
    v.email("邮箱格式不正确"),
);

const emailSchema = v.optional(validEmailSchema);

const accountEmailSchema = v.optional(
    v.nullable(
        v.pipe(
            v.string("邮箱必须是字符串"),
            v.trim(),
            v.toLowerCase(),
            v.union(
                [v.literal(""), v.pipe(v.string(), v.email("邮箱格式不正确"))],
                "邮箱格式不正确",
            ),
        ),
    ),
);

const displayNameSchema = v.pipe(
    v.string("显示名称必须是字符串"),
    v.trim(),
    v.minLength(1, "显示名称长度为 1–40 个字符"),
    v.maxLength(40, "显示名称长度为 1–40 个字符"),
);

const passwordSchema = v.pipe(
    v.string("密码必须是字符串"),
    v.minLength(passwordRules.minLength, passwordLengthMessage),
    v.maxLength(passwordRules.maxLength, passwordLengthMessage),
);

const loginIdentifierSchema = v.pipe(
    v.string("用户名或邮箱必须是字符串"),
    v.trim(),
    v.toLowerCase(),
);

const loginPasswordSchema = v.pipe(
    v.string("密码必须是字符串"),
);

const rememberMeSchema = v.optional(
    v.boolean("保持登录选项格式无效"),
    false,
);
export function registerAuthRoutes(
    routes: Routes<AppEnv>,
    deps: AppDeps,
): void {
    const { store, auth } = deps;
    const now = deps.now ?? (() => Date.now());
    const settingsStore = deps.settings ?? new SystemSettingsStore();

    // 0. PUBLIC GET /api/auth/register (Query registration availability)
    routes.public.get("/api/auth/register", async (c) => {
        const settings = await settingsStore.get();
        return c.success({ allowRegistration: settings.allowRegistration });
    });
    // Rate limiters:
    // Auth endpoints by socket IP: 30 per 15 minutes
    const ipLimiter = new InMemoryRateLimiter({
        windowMs: 15 * 60 * 1000,
        maxRequests: 30,
        now,
    });
    // Login by normalized username: 10 per 15 minutes
    const loginUserLimiter = new InMemoryRateLimiter({
        windowMs: 15 * 60 * 1000,
        maxRequests: 10,
        now,
    });

    // 1. PUBLIC POST /api/auth/register
    routes.public.post(
        "/api/auth/register",
        validator({
            username: json(usernameSchema),
            email: json(emailSchema),
            displayName: json(displayNameSchema),
            password: json(passwordSchema),
        }),
        async (c, data) => {
            const ip = getClientIp(c);
            const ipCheck = ipLimiter.consume(`ip:${ip}`);
            if (!ipCheck.ok) {
                c.header("Retry-After", String(ipCheck.retryAfter));
                return failResponse(c, 429, "请求过于频繁，请稍后重试");
            }

            const settings = await settingsStore.get();
            if (!settings.allowRegistration) {
                return failResponse(c, 403, "开放注册已关闭");
            }
            const currentTime = now();
            const passwordHash = await auth.hashPassword(data.password);
            const userId = crypto.randomUUID();
            const normalizedEmail = data.email && data.email.length > 0
                ? data.email
                : null;

            const registerResult = await store.run(async (db) => {
                return await db.transaction(async (tx) => {
                    const existingUser = await tx
                        .select({
                            id: users.id,
                            username: users.username,
                            email: users.email,
                        })
                        .from(users)
                        .where(eq(users.username, data.username))
                        .limit(1)
                        .all();

                    if (existingUser.length > 0) {
                        return {
                            conflict: true,
                            reason: "用户名已存在" as const,
                            user: null,
                        };
                    }

                    if (normalizedEmail) {
                        const existingEmail = await tx
                            .select({ id: users.id })
                            .from(users)
                            .where(eq(users.email, normalizedEmail))
                            .limit(1)
                            .all();
                        if (existingEmail.length > 0) {
                            return {
                                conflict: true,
                                reason: "邮箱已被注册" as const,
                                user: null,
                            };
                        }
                    }

                    await tx.insert(users).values({
                        id: userId,
                        username: data.username,
                        email: normalizedEmail,
                        displayName: data.displayName,
                        passwordHash,
                        role: "user",
                        disabled: false,
                        mustChangePassword: false,
                        authVersion: 1,
                        createdAt: currentTime,
                        updatedAt: currentTime,
                    });

                    await tx.insert(preferences).values({
                        userId,
                        defaultEngine: settings.defaultEngine,
                        theme: settings.defaultTheme,
                        searchTarget: settings.defaultSearchTarget,
                    });

                    return {
                        conflict: false,
                        user: {
                            id: userId,
                            username: data.username,
                            email: normalizedEmail ?? undefined,
                            displayName: data.displayName,
                            role: "user" as const,
                            avatarUrl: null,
                            mustChangePassword: false,
                        },
                    };
                });
            });

            if (registerResult.conflict || !registerResult.user) {
                return failResponse(
                    c,
                    409,
                    registerResult.reason ?? "用户名已存在",
                );
            }

            const userAgent = c.req.header("user-agent") ?? undefined;
            const session = await auth.createSession(userId, 1, {
                rememberMe: false,
                userAgent,
                ip,
            });
            c.header(
                "Set-Cookie",
                auth.buildSessionCookieHeader(
                    session.token,
                    session.maxAgeSeconds,
                    c.req.header("origin"),
                    c.req.header("host"),
                ),
            );

            return c.success({ user: registerResult.user });
        },
    );

    // 2. PUBLIC POST /api/auth/login
    routes.public.post(
        "/api/auth/login",
        validator({
            username: json(v.optional(loginIdentifierSchema)),
            account: json(v.optional(loginIdentifierSchema)),
            email: json(v.optional(loginIdentifierSchema)),
            password: json(loginPasswordSchema),
            rememberMe: json(rememberMeSchema),
        }),
        async (c, data) => {
            const ip = getClientIp(c);
            const ipCheck = ipLimiter.consume(`ip:${ip}`);
            if (!ipCheck.ok) {
                c.header("Retry-After", String(ipCheck.retryAfter));
                return failResponse(c, 429, "请求过于频繁，请稍后重试");
            }

            const identifier = data.account || data.username || data.email;
            if (!identifier) {
                return failResponse(c, 400, "请输入用户名或邮箱");
            }

            const userCheck = loginUserLimiter.consume(`user:${identifier}`);
            if (!userCheck.ok) {
                c.header("Retry-After", String(userCheck.retryAfter));
                return failResponse(c, 429, "请求过于频繁，请稍后重试");
            }

            const foundRow = await store.run(async (db) => {
                const isEmail = identifier.includes("@");
                const condition = isEmail
                    ? eq(users.email, identifier)
                    : eq(users.username, identifier);

                const rows = await db
                    .select({
                        user: users,
                        avatarId: userAvatars.avatarId,
                    })
                    .from(users)
                    .leftJoin(userAvatars, eq(users.id, userAvatars.userId))
                    .where(condition)
                    .limit(1)
                    .all();
                return rows[0] ?? null;
            });
            const foundUser = foundRow?.user ?? null;

            let isValidPassword = false;
            if (foundUser) {
                isValidPassword = await auth.verifyPassword(
                    data.password,
                    foundUser.passwordHash,
                );
            } else {
                // Timing protection: verify against dummy hash
                const dummyHash = await auth.getDummyHash();
                await auth.verifyPassword(data.password, dummyHash);
            }

            if (
                !foundUser || !isValidPassword || foundUser.disabled ||
                foundUser.softDeletedAt !== null
            ) {
                return failResponse(
                    c,
                    400,
                    "用户名、邮箱或密码错误。忘记密码请联系管理员重置。",
                );
            }

            const rememberMe = data.rememberMe ?? false;
            const userAgent = c.req.header("user-agent") ?? undefined;
            const session = await auth.createSession(
                foundUser.id,
                foundUser.authVersion,
                {
                    rememberMe,
                    userAgent,
                    ip,
                },
            );
            c.header(
                "Set-Cookie",
                auth.buildSessionCookieHeader(
                    session.token,
                    session.maxAgeSeconds,
                    c.req.header("origin"),
                    c.req.header("host"),
                ),
            );

            return c.success({
                user: {
                    id: foundUser.id,
                    username: foundUser.username,
                    email: foundUser.email ?? undefined,
                    displayName: foundUser.displayName,
                    role: foundUser.role,
                    avatarUrl: foundRow?.avatarId
                        ? avatarDisplayUrl(foundRow.avatarId)
                        : null,
                    mustChangePassword: Boolean(foundUser.mustChangePassword),
                },
            });
        },
    );

    // 3. PUBLIC GET /api/auth/session (probe without 401 noise for guests)
    routes.public.get("/api/auth/session", async (c) => {
        const cookieName = auth.getSessionCookieName(
            c.req.header("origin"),
            c.req.header("host"),
        );
        const token = parseCookie(c.req.header("cookie"), cookieName);
        if (!token) {
            return c.success({ user: null });
        }
        const sessionUser = await auth.authenticateSessionToken(token, {
            updateActivity: false,
        });
        if (!sessionUser) {
            return c.success({ user: null });
        }
        const userRecord = await store.run(async (db) => {
            const rows = await db
                .select({
                    id: users.id,
                    username: users.username,
                    email: users.email,
                    displayName: users.displayName,
                    role: users.role,
                    mustChangePassword: users.mustChangePassword,
                    avatarId: userAvatars.avatarId,
                })
                .from(users)
                .leftJoin(userAvatars, eq(users.id, userAvatars.userId))
                .where(eq(users.id, sessionUser.id))
                .limit(1)
                .all();
            return rows[0] ?? null;
        });

        if (!userRecord) {
            return c.success({ user: null });
        }

        return c.success({
            user: {
                id: userRecord.id,
                username: userRecord.username,
                email: userRecord.email ?? undefined,
                displayName: userRecord.displayName,
                role: userRecord.role,
                avatarUrl: userRecord.avatarId
                    ? avatarDisplayUrl(userRecord.avatarId)
                    : null,
                mustChangePassword: Boolean(userRecord.mustChangePassword),
            },
        });
    });

    // 4. PROTECTED GET /api/auth/me
    routes.get("/api/auth/me", async (c) => {
        const sessionUser = c.get("user");
        const userRecord = await store.run(async (db) => {
            const rows = await db
                .select({
                    id: users.id,
                    username: users.username,
                    email: users.email,
                    displayName: users.displayName,
                    role: users.role,
                    mustChangePassword: users.mustChangePassword,
                    avatarId: userAvatars.avatarId,
                })
                .from(users)
                .leftJoin(userAvatars, eq(users.id, userAvatars.userId))
                .where(eq(users.id, sessionUser.id))
                .limit(1)
                .all();
            return rows[0] ?? null;
        });

        if (!userRecord) {
            return failResponse(c, 401, "未登录或登录已失效");
        }

        return c.success({
            user: {
                id: userRecord.id,
                username: userRecord.username,
                email: userRecord.email ?? undefined,
                displayName: userRecord.displayName,
                role: userRecord.role,
                avatarUrl: userRecord.avatarId
                    ? avatarDisplayUrl(userRecord.avatarId)
                    : null,
                mustChangePassword: Boolean(userRecord.mustChangePassword),
            },
        });
    });

    // 4. PROTECTED POST /api/auth/logout
    routes.post("/api/auth/logout", async (c) => {
        const token = c.get("sessionToken");
        if (token) {
            await auth.revokeSession(token);
        }
        c.header(
            "Set-Cookie",
            auth.buildClearSessionCookieHeader(
                c.req.header("origin"),
                c.req.header("host"),
            ),
        );
        // Omit "storage" so offline document drafts (IndexedDB) and guest appearance preferences (localStorage) survive logout.
        c.header("Clear-Site-Data", '"cookies", "cache"');
        return c.success(undefined);
    });

    // 5. PROTECTED GET /api/auth/devices (Spec §14: device list)
    routes.get("/api/auth/devices", async (c) => {
        const user = c.get("user");
        const currentToken = c.get("sessionToken");
        const devices = await auth.listUserSessions(user.id, currentToken);
        return c.success({ devices });
    });

    // 6. PROTECTED POST /api/auth/devices/revoke-others (Spec §14: logout other devices)
    routes.post("/api/auth/devices/revoke-others", async (c) => {
        const user = c.get("user");
        const currentToken = c.get("sessionToken");
        if (currentToken) {
            await auth.revokeOtherUserSessions(user.id, currentToken);
        }
        return c.success(undefined);
    });

    // 7. PROTECTED DELETE /api/auth/devices/:id (Spec §14: logout specific device)
    routes.delete(
        "/api/auth/devices/:id",
        validator({
            id: param(
                v.pipe(
                    v.string("设备 ID 格式无效"),
                    v.regex(/^[0-9a-f]{16}$/, "设备 ID 格式无效"),
                ),
            ),
        }),
        async (c, data) => {
            const user = c.get("user");
            const targetSessionId = data.id;
            const currentToken = c.get("sessionToken");

            const revoked = await auth.revokeUserSessionById(
                user.id,
                targetSessionId,
            );
            if (!revoked) {
                return failResponse(c, 404, "登录设备不存在");
            }

            // If revoked the current session, also clear cookie
            if (
                currentToken &&
                (await auth.hashToken(currentToken)).startsWith(targetSessionId)
            ) {
                c.header(
                    "Set-Cookie",
                    auth.buildClearSessionCookieHeader(
                        c.req.header("origin"),
                        c.req.header("host"),
                    ),
                );
            }
            return c.success(undefined);
        },
    );

    // 8. PROTECTED PATCH /api/account
    routes.patch(
        "/api/account",
        validator({
            displayName: json(v.optional(displayNameSchema)),
            email: json(accountEmailSchema),
        }),
        async (c, data) => {
            const user = c.get("user");
            const currentTime = now();
            const normalizedEmail = data.email === undefined
                ? undefined
                : (data.email === null || data.email === ""
                    ? null
                    : data.email);

            const updateResult = await store.run(async (db) => {
                return await db.transaction(async (tx) => {
                    if (
                        normalizedEmail !== undefined &&
                        normalizedEmail !== null
                    ) {
                        const existing = await tx
                            .select({ id: users.id })
                            .from(users)
                            .where(eq(users.email, normalizedEmail))
                            .limit(1)
                            .all();
                        if (existing.length > 0 && existing[0].id !== user.id) {
                            return { conflict: true, user: null };
                        }
                    }

                    const updatePayload: Record<string, unknown> = {
                        updatedAt: currentTime,
                    };
                    if (data.displayName !== undefined) {
                        updatePayload.displayName = data.displayName;
                    }
                    if (normalizedEmail !== undefined) {
                        updatePayload.email = normalizedEmail;
                    }

                    await tx
                        .update(users)
                        .set(updatePayload)
                        .where(eq(users.id, user.id));

                    const rows = await tx
                        .select({
                            id: users.id,
                            username: users.username,
                            email: users.email,
                            displayName: users.displayName,
                            role: users.role,
                            avatarId: userAvatars.avatarId,
                        })
                        .from(users)
                        .leftJoin(userAvatars, eq(users.id, userAvatars.userId))
                        .where(eq(users.id, user.id))
                        .limit(1)
                        .all();

                    return { conflict: false, user: rows[0] };
                });
            });

            if (updateResult.conflict || !updateResult.user) {
                return failResponse(c, 409, "邮箱已被使用");
            }

            return c.success({
                user: {
                    id: updateResult.user.id,
                    username: updateResult.user.username,
                    email: updateResult.user.email ?? undefined,
                    displayName: updateResult.user.displayName,
                    role: updateResult.user.role,
                    avatarUrl: updateResult.user.avatarId
                        ? avatarDisplayUrl(updateResult.user.avatarId)
                        : null,
                },
            });
        },
    );

    // 6. PROTECTED PUT /api/account/password
    routes.put(
        "/api/account/password",
        validator({
            currentPassword: json(loginPasswordSchema),
            newPassword: json(passwordSchema),
        }),
        async (c, data) => {
            const user = c.get("user");
            const currentTime = now();

            const currentRecord = await store.run(async (db) => {
                const rows = await db
                    .select({
                        passwordHash: users.passwordHash,
                        authVersion: users.authVersion,
                    })
                    .from(users)
                    .where(eq(users.id, user.id))
                    .limit(1)
                    .all();
                return rows[0] ?? null;
            });

            if (!currentRecord) {
                return failResponse(c, 401, "未登录或登录已失效");
            }

            const isMatch = await auth.verifyPassword(
                data.currentPassword,
                currentRecord.passwordHash,
            );
            if (!isMatch) {
                return failResponse(c, 400, "原密码不正确");
            }

            // Hash new password outside queue
            const newPasswordHash = await auth.hashPassword(data.newPassword);

            // In transaction, re-check auth version, update password, increment authVersion and delete sessions
            const updateSuccess = await store.run(async (db) => {
                return await db.transaction(async (tx) => {
                    const [current] = await tx
                        .select({
                            authVersion: users.authVersion,
                            disabled: users.disabled,
                        })
                        .from(users)
                        .where(eq(users.id, user.id))
                        .limit(1)
                        .all();

                    if (!current || current.disabled) {
                        return { ok: false, reason: "invalid" as const };
                    }

                    // Optimistic concurrency check: ensure authVersion hasn't changed during password hashing
                    if (current.authVersion !== currentRecord.authVersion) {
                        return { ok: false, reason: "conflict" as const };
                    }

                    await tx
                        .update(users)
                        .set({
                            passwordHash: newPasswordHash,
                            authVersion: current.authVersion + 1,
                            mustChangePassword: false,
                            updatedAt: currentTime,
                        })
                        .where(eq(users.id, user.id));

                    await tx.delete(sessions).where(
                        eq(sessions.userId, user.id),
                    );

                    return { ok: true } as const;
                });
            });

            if (!updateSuccess.ok) {
                if (updateSuccess.reason === "conflict") {
                    return failResponse(
                        c,
                        409,
                        "账户密码已在其他设备更新，请重新登录",
                    );
                }
                return failResponse(c, 401, "未登录或登录已失效");
            }

            c.header(
                "Set-Cookie",
                auth.buildClearSessionCookieHeader(
                    c.req.header("origin"),
                    c.req.header("host"),
                ),
            );
            return c.success(undefined);
        },
    );
}
