import type { Context } from "hono";
import * as v from "valibot";
import { jsonFields, param, validator } from "@internal/validator/hono.ts";
import type { Routes } from "@internal/hono/routes.ts";
import { failResponse } from "@internal/hono/middleware/response.ts";
import { eq } from "drizzle-orm";
import type { AppDeps, AppEnv } from "../../serve/env.ts";
import { sessions, userAvatars, users } from "../../db/schema.ts";
import { getClientIp, InMemoryRateLimiter } from "./security.ts";
import { resolveOptionalSessionUser } from "./middleware.ts";
import { SystemSettingsStore } from "../system/settings-store.ts";
import { avatarDisplayUrl } from "@shared/avatar.ts";
import {
    ACCENT_PREFERENCES,
    AUTH_CREDENTIAL_RULES,
    AUTH_USERNAME_PATTERN,
    BOTANICAL_SPECIES,
    DARK_WALLPAPER_MODES,
    GLASS_INTENSITIES,
    TAB_ICONS,
    THEME_IDS,
    VISUAL_STYLE_IDS,
} from "@shared/contracts.ts";

const usernameRules = AUTH_CREDENTIAL_RULES.username;
const passwordRules = AUTH_CREDENTIAL_RULES.password;
const usernamePattern = new RegExp(AUTH_USERNAME_PATTERN);
const usernameLengthMessage =
    `用户名须为 ${usernameRules.minLength}–${usernameRules.maxLength} 位字母、数字或下划线`;
const passwordLengthMessage =
    `密码长度须为 ${passwordRules.minLength}–${passwordRules.maxLength} 个字符`;

export const usernameSchema = v.pipe(
    v.string("用户名必须是字符串"),
    v.trim(),
    v.toLowerCase(),
    v.regex(usernamePattern, usernameLengthMessage),
);

export const emailSchema = v.optional(
    v.pipe(
        v.string("邮箱必须是字符串"),
        v.trim(),
        v.toLowerCase(),
        v.email("邮箱格式不正确"),
    ),
);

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

export const displayNameSchema = v.pipe(
    v.string("显示名称必须是字符串"),
    v.trim(),
    v.minLength(1, "显示名称长度为 1–40 个字符"),
    v.maxLength(40, "显示名称长度为 1–40 个字符"),
);

export const passwordSchema = v.pipe(
    v.string("密码必须是字符串"),
    v.minLength(passwordRules.minLength, passwordLengthMessage),
    v.maxLength(passwordRules.maxLength, passwordLengthMessage),
);

const loginIdentifierSchema = v.pipe(
    v.string("用户名或邮箱必须是字符串"),
    v.trim(),
    v.toLowerCase(),
);
const loginPasswordSchema = v.string("密码必须是字符串");
const rememberMeSchema = v.optional(
    v.boolean("保持登录选项格式无效"),
    false,
);
const initialPreferencesSchema = v.optional(
    v.object({
        defaultEngine: v.optional(
            v.picklist(["google", "bing", "baidu", "duckduckgo"]),
        ),
        theme: v.optional(v.picklist(THEME_IDS)),
        accent: v.optional(v.picklist(ACCENT_PREFERENCES)),
        searchShape: v.optional(v.picklist(["rounded", "pill"])),
        glassIntensity: v.optional(v.picklist(GLASS_INTENSITIES)),
        visualStyle: v.optional(v.picklist(VISUAL_STYLE_IDS)),
        tabIcon: v.optional(v.picklist(TAB_ICONS)),
        darkWallpaperMode: v.optional(v.picklist(DARK_WALLPAPER_MODES)),
        botanicalScene: v.optional(v.nullable(v.picklist(BOTANICAL_SPECIES))),
        searchTarget: v.optional(v.picklist(["same", "new"])),
        showHomeDate: v.optional(v.boolean()),
        showHomeTime: v.optional(v.boolean()),
        homeMastheadCollapsed: v.optional(v.boolean()),
    }),
);

function checkRateLimit(
    c: Context<AppEnv>,
    limiter: InMemoryRateLimiter,
    key: string,
): Response | null {
    const result = limiter.consume(key);
    if (!result.ok) {
        c.header("Retry-After", String(result.retryAfter));
        return failResponse(c, 429, "请求过于频繁，请稍后重试");
    }
    return null;
}

export function registerAuthRoutes(
    routes: Routes<AppEnv>,
    deps: AppDeps,
): void {
    const { store, auth } = deps;
    const now = deps.now ?? (() => Date.now());
    const settingsStore = deps.settings ?? new SystemSettingsStore();

    const clearSessionCookie = (c: Context<AppEnv>) => {
        c.header(
            "Set-Cookie",
            auth.buildClearSessionCookieHeader(
                c.req.header("origin"),
                c.req.header("host"),
            ),
        );
    };

    const setSessionCookie = (
        c: Context<AppEnv>,
        token: string,
        maxAgeSeconds: number,
    ) => {
        c.header(
            "Set-Cookie",
            auth.buildSessionCookieHeader(
                token,
                maxAgeSeconds,
                c.req.header("origin"),
                c.req.header("host"),
            ),
        );
    };

    // 0. PUBLIC GET /api/auth/register (Query registration availability)
    routes.public.get("/api/auth/register", async (c) => {
        const settings = await settingsStore.get();
        return c.success({ allowRegistration: settings.allowRegistration });
    });

    // Rate limiters: IP (30 / 15m) and normalized login identifier (10 / 15m)
    const ipLimiter = new InMemoryRateLimiter({
        windowMs: 15 * 60 * 1000,
        maxRequests: 30,
        now,
    });
    const loginUserLimiter = new InMemoryRateLimiter({
        windowMs: 15 * 60 * 1000,
        maxRequests: 10,
        now,
    });

    // 1. PUBLIC POST /api/auth/register
    routes.public.post(
        "/api/auth/register",
        validator(jsonFields({
            username: usernameSchema,
            email: emailSchema,
            displayName: displayNameSchema,
            password: passwordSchema,
            initialPreferences: initialPreferencesSchema,
        })),
        async (c, data) => {
            const ip = getClientIp(c);
            const limited = checkRateLimit(c, ipLimiter, `ip:${ip}`);
            if (limited) return limited;

            const settings = await settingsStore.get();
            if (!settings.allowRegistration) {
                return failResponse(c, 403, "开放注册已关闭");
            }

            const result = await auth.createUserAccount({
                ...data,
                settings,
                now: now(),
            });
            if (result.conflict) {
                return failResponse(c, 409, result.reason);
            }

            const { user } = result;
            const session = await auth.createSession(user.id, 1, {
                rememberMe: false,
                userAgent: c.req.header("user-agent") ?? undefined,
                ip,
            });
            setSessionCookie(c, session.token, session.maxAgeSeconds);

            return c.success({
                user: {
                    id: user.id,
                    username: user.username,
                    email: user.email,
                    displayName: user.displayName,
                    role: user.role,
                    avatarUrl: user.avatarUrl,
                    mustChangePassword: user.mustChangePassword,
                },
            });
        },
    );

    // 2. PUBLIC POST /api/auth/login
    routes.public.post(
        "/api/auth/login",
        validator(jsonFields({
            username: v.optional(loginIdentifierSchema),
            account: v.optional(loginIdentifierSchema),
            email: v.optional(loginIdentifierSchema),
            password: loginPasswordSchema,
            rememberMe: rememberMeSchema,
        })),
        async (c, data) => {
            const ip = getClientIp(c);
            const ipLimited = checkRateLimit(c, ipLimiter, `ip:${ip}`);
            if (ipLimited) return ipLimited;

            const identifier = data.account || data.username || data.email;
            if (!identifier) {
                return failResponse(c, 400, "请输入用户名或邮箱");
            }

            const userLimited = checkRateLimit(
                c,
                loginUserLimiter,
                `user:${identifier}`,
            );
            if (userLimited) return userLimited;

            const foundRow = await store.run(async (db) => {
                const condition = identifier.includes("@")
                    ? eq(users.email, identifier)
                    : eq(users.username, identifier);
                const rows = await db
                    .select({ user: users, avatarId: userAvatars.avatarId })
                    .from(users)
                    .leftJoin(userAvatars, eq(users.id, userAvatars.userId))
                    .where(condition)
                    .limit(1)
                    .all();
                return rows[0] ?? null;
            });
            const foundUser = foundRow?.user ?? null;

            // Timing protection: always run PBKDF2 verify even for unknown accounts
            const hashToVerify = foundUser
                ? foundUser.passwordHash
                : await auth.getDummyHash();
            const isValidPassword = await auth.verifyPassword(
                data.password,
                hashToVerify,
            );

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

            const session = await auth.createSessionIfUserActive(
                foundUser.id,
                foundUser.authVersion,
                {
                    rememberMe: data.rememberMe ?? false,
                    userAgent: c.req.header("user-agent") ?? undefined,
                    ip,
                },
            );
            if (!session) {
                return failResponse(
                    c,
                    400,
                    "用户名、邮箱或密码错误。忘记密码请联系管理员重置。",
                );
            }
            setSessionCookie(c, session.token, session.maxAgeSeconds);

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
        const user = await resolveOptionalSessionUser(c, auth);
        return c.success({ user });
    });

    // 4. PROTECTED GET /api/auth/me
    routes.get("/api/auth/me", (c) => c.success({ user: c.get("user") }));

    // 5. PROTECTED POST /api/auth/logout
    routes.post("/api/auth/logout", async (c) => {
        const token = c.get("sessionToken");
        deps.documentLockGrants?.revokeSession(token);
        if (token) await auth.revokeSession(token);
        await deps.ai?.tasks.revokeUser(c.get("user").id);
        clearSessionCookie(c);
        // Omit "storage" so offline document drafts (IndexedDB) and guest appearance preferences (localStorage) survive logout.
        c.header("Clear-Site-Data", '"cookies", "cache"');
        return c.success(undefined);
    });

    // 6. PROTECTED GET /api/auth/devices
    routes.get("/api/auth/devices", async (c) => {
        const devices = await auth.listUserSessions(
            c.get("user").id,
            c.get("sessionToken"),
        );
        return c.success({ devices });
    });

    // 7. PROTECTED POST /api/auth/devices/revoke-others
    routes.post("/api/auth/devices/revoke-others", async (c) => {
        const currentToken = c.get("sessionToken");
        deps.documentLockGrants?.revokeUser(c.get("user").id);
        if (currentToken) {
            await auth.revokeOtherUserSessions(c.get("user").id, currentToken);
        }
        return c.success(undefined);
    });

    // 8. PROTECTED DELETE /api/auth/devices/:id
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
            const revoked = await auth.revokeUserSessionById(
                c.get("user").id,
                data.id,
            );
            if (!revoked) return failResponse(c, 404, "登录设备不存在");

            const currentToken = c.get("sessionToken");
            deps.documentLockGrants?.revokeUser(c.get("user").id);
            if (
                currentToken &&
                (await auth.hashToken(currentToken)).startsWith(data.id)
            ) {
                clearSessionCookie(c);
            }
            return c.success(undefined);
        },
    );

    // 9. PROTECTED PATCH /api/account
    routes.patch(
        "/api/account",
        validator(jsonFields({
            displayName: v.optional(displayNameSchema),
            email: accountEmailSchema,
        })),
        async (c, data) => {
            const user = c.get("user");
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
                        updatedAt: now(),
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

                    const [row] = await tx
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

                    return { conflict: false, user: row };
                });
            });

            if (updateResult.conflict || !updateResult.user) {
                return failResponse(c, 409, "邮箱已被使用");
            }

            auth.invalidateUserSessionsCache(user.id);
            const u = updateResult.user;
            return c.success({
                user: {
                    id: u.id,
                    username: u.username,
                    email: u.email ?? undefined,
                    displayName: u.displayName,
                    role: u.role,
                    avatarUrl: u.avatarId ? avatarDisplayUrl(u.avatarId) : null,
                },
            });
        },
    );

    // 10. PROTECTED PUT /api/account/password
    routes.put(
        "/api/account/password",
        validator(jsonFields({
            currentPassword: loginPasswordSchema,
            newPassword: passwordSchema,
        })),
        async (c, data) => {
            const user = c.get("user");
            const currentRecord = await store.run(async (db) => {
                const [row] = await db
                    .select({
                        passwordHash: users.passwordHash,
                        authVersion: users.authVersion,
                    })
                    .from(users)
                    .where(eq(users.id, user.id))
                    .limit(1)
                    .all();
                return row ?? null;
            });

            if (!currentRecord) {
                return failResponse(c, 401, "未登录或登录已失效");
            }
            if (
                !await auth.verifyPassword(
                    data.currentPassword,
                    currentRecord.passwordHash,
                )
            ) {
                return failResponse(c, 400, "原密码不正确");
            }

            // Hash new password outside queue
            const newPasswordHash = await auth.hashPassword(data.newPassword);
            const currentTime = now();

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
                return updateSuccess.reason === "conflict"
                    ? failResponse(
                        c,
                        409,
                        "账户密码已在其他设备更新，请重新登录",
                    )
                    : failResponse(c, 401, "未登录或登录已失效");
            }

            auth.invalidateUserSessionsCache(user.id);
            deps.documentLockGrants?.revokeUser(user.id);
            clearSessionCookie(c);
            return c.success(undefined);
        },
    );
}
