import { bufferToHex } from "@internal/tool/encoding.ts";
import { CryptoVault } from "@internal/crypto/vault.ts";
import {
    avatarDisplayUrl,
    DEFAULT_BOTANICAL_SCENE,
    type RegistrationInitialPreferences,
    type UserDto,
} from "@shared/contracts.ts";
import { and, eq, ne } from "drizzle-orm";
import type { DatabaseStore } from "../../db/database.ts";
import { preferences, sessions, userAvatars, users } from "../../db/schema.ts";
import type { SystemSettingsDto } from "../system/types.ts";

export const SESSION_COOKIE_NAME = "searcher_session";
export const SECURE_SESSION_COOKIE_NAME = "__Host-searcher_session";
export const SESSION_NORMAL_MAX_AGE_SECONDS = 7 * 24 * 60 * 60; // 7 days
export const SESSION_REMEMBER_MAX_AGE_SECONDS = 30 * 24 * 60 * 60; // 30 days
export const SESSION_MAX_AGE_SECONDS = SESSION_NORMAL_MAX_AGE_SECONDS;
export const SESSION_ACTIVITY_THROTTLE_MS = 60_000;
export interface AuthServiceOptions {
    store: DatabaseStore;
    origin: string;
    now?: () => number;
    vault?: CryptoVault;
}

export class AuthService {
    readonly #store: DatabaseStore;
    readonly #origins: URL[];
    readonly #now: () => number;
    readonly #vault: CryptoVault;
    #dummyHashPromise: Promise<string>;

    constructor(options: AuthServiceOptions) {
        this.#store = options.store;
        this.#origins = options.origin.split(",").map((value) =>
            new URL(value.trim())
        );
        this.#now = options.now ?? (() => Date.now());
        this.#vault = options.vault ??
            new CryptoVault({ passwordIterations: 600_000 });

        // Generate dummy PBKDF2 hash asynchronously at initialization
        this.#dummyHashPromise = this.#vault.passwords.hash(
            "dummy_searcher_password_timing_protection",
        );
    }

    async getDummyHash(): Promise<string> {
        return await this.#dummyHashPromise;
    }

    isSecureCookie(requestOrigin?: string, requestHost?: string): boolean {
        let hostMatched = false;
        let secureConfigured = false;
        for (const origin of this.#origins) {
            if (origin.origin === requestOrigin) {
                return origin.protocol === "https:";
            }
            if (origin.protocol === "https:") secureConfigured = true;
            if (requestHost && origin.host === requestHost) {
                hostMatched = true;
                if (origin.protocol === "https:") return true;
            }
        }
        return hostMatched ? false : secureConfigured;
    }

    async hashToken(token: string): Promise<string> {
        const encoder = new TextEncoder();
        const data = encoder.encode(token);
        const digest = await crypto.subtle.digest("SHA-256", data);
        return bufferToHex(digest);
    }

    generateSessionToken(): string {
        const bytes = crypto.getRandomValues(new Uint8Array(32));
        // base64url encoding
        let binary = "";
        for (let i = 0; i < bytes.length; i++) {
            binary += String.fromCharCode(bytes[i]);
        }
        return btoa(binary)
            .replace(/\+/g, "-")
            .replace(/\//g, "_")
            .replace(/=+$/, "");
    }

    async createSession(
        userId: string,
        authVersion: number,
        options: {
            rememberMe?: boolean;
            userAgent?: string;
            ip?: string;
        } = {},
    ): Promise<{
        token: string;
        tokenHash: string;
        expiresAt: number;
        maxAgeSeconds: number;
    }> {
        const token = this.generateSessionToken();
        const tokenHash = await this.hashToken(token);
        const createdAt = this.#now();
        const maxAgeSeconds = options.rememberMe
            ? SESSION_REMEMBER_MAX_AGE_SECONDS
            : SESSION_NORMAL_MAX_AGE_SECONDS;
        const expiresAt = createdAt + maxAgeSeconds * 1000;

        await this.#store.run(async (db) => {
            await db.insert(sessions).values({
                tokenHash,
                userId,
                authVersion,
                lastActiveAt: createdAt,
                userAgent: options.userAgent ?? null,
                ip: options.ip ?? null,
                expiresAt,
                createdAt,
            });
        });

        return { token, tokenHash, expiresAt, maxAgeSeconds };
    }

    async createSessionIfUserActive(
        userId: string,
        expectedAuthVersion: number,
        options: {
            rememberMe?: boolean;
            userAgent?: string;
            ip?: string;
        } = {},
    ): Promise<
        {
            token: string;
            tokenHash: string;
            expiresAt: number;
            maxAgeSeconds: number;
        } | null
    > {
        const token = this.generateSessionToken();
        const tokenHash = await this.hashToken(token);
        const createdAt = this.#now();
        const maxAgeSeconds = options.rememberMe
            ? SESSION_REMEMBER_MAX_AGE_SECONDS
            : SESSION_NORMAL_MAX_AGE_SECONDS;
        const expiresAt = createdAt + maxAgeSeconds * 1000;

        const inserted = await this.#store.run((db) =>
            db.transaction(async (tx) => {
                const [current] = await tx
                    .select({
                        authVersion: users.authVersion,
                        disabled: users.disabled,
                        softDeletedAt: users.softDeletedAt,
                    })
                    .from(users)
                    .where(eq(users.id, userId))
                    .limit(1)
                    .all();
                if (
                    !current ||
                    current.disabled ||
                    current.softDeletedAt !== null ||
                    current.authVersion !== expectedAuthVersion
                ) {
                    return false;
                }
                await tx.insert(sessions).values({
                    tokenHash,
                    userId,
                    authVersion: expectedAuthVersion,
                    lastActiveAt: createdAt,
                    userAgent: options.userAgent ?? null,
                    ip: options.ip ?? null,
                    expiresAt,
                    createdAt,
                });
                return true;
            })
        );

        return inserted ? { token, tokenHash, expiresAt, maxAgeSeconds } : null;
    }

    async authenticateSessionToken(
        token: string,
        options: { updateActivity?: boolean } = {},
    ): Promise<UserDto | null> {
        const tokenHash = await this.hashToken(token);
        const currentTime = this.#now();

        return await this.#store.run(async (db) => {
            const rows = await db
                .select({
                    user: users,
                    session: sessions,
                    avatarId: userAvatars.avatarId,
                })
                .from(sessions)
                .innerJoin(users, eq(sessions.userId, users.id))
                .leftJoin(userAvatars, eq(users.id, userAvatars.userId))
                .where(eq(sessions.tokenHash, tokenHash))
                .limit(1)
                .all();

            if (rows.length === 0) {
                return null;
            }

            const { user, session, avatarId } = rows[0];

            if (session.expiresAt <= currentTime) {
                // Expired session: clean up
                await db.delete(sessions).where(
                    eq(sessions.tokenHash, tokenHash),
                );
                return null;
            }

            if (user.disabled || user.softDeletedAt !== null) {
                return null;
            }

            if (session.authVersion !== user.authVersion) {
                // Outdated session: clean up
                await db.delete(sessions).where(
                    eq(sessions.tokenHash, tokenHash),
                );
                return null;
            }

            if (
                options.updateActivity &&
                (!session.lastActiveAt ||
                    currentTime - session.lastActiveAt >=
                        SESSION_ACTIVITY_THROTTLE_MS)
            ) {
                await db.update(sessions).set({
                    lastActiveAt: currentTime,
                }).where(eq(sessions.tokenHash, tokenHash));
            }

            return {
                id: user.id,
                username: user.username,
                email: user.email ?? undefined,
                displayName: user.displayName,
                role: user.role,
                avatarUrl: avatarId ? avatarDisplayUrl(avatarId) : null,
                mustChangePassword: Boolean(user.mustChangePassword),
            };
        });
    }

    async revokeSession(token: string): Promise<void> {
        const tokenHash = await this.hashToken(token);
        await this.#store.run(async (db) => {
            await db.delete(sessions).where(eq(sessions.tokenHash, tokenHash));
        });
    }

    async revokeAllUserSessions(userId: string): Promise<void> {
        await this.#store.run(async (db) => {
            await db.delete(sessions).where(eq(sessions.userId, userId));
        });
    }

    async revokeOtherUserSessions(
        userId: string,
        currentToken: string,
    ): Promise<void> {
        const currentTokenHash = await this.hashToken(currentToken);
        await this.#store.run(async (db) => {
            await db.delete(sessions).where(
                and(
                    eq(sessions.userId, userId),
                    ne(sessions.tokenHash, currentTokenHash),
                ),
            );
        });
    }

    async listUserSessions(
        userId: string,
        currentToken?: string,
    ): Promise<
        Array<{
            id: string;
            isCurrent: boolean;
            userAgent: string | null;
            ip: string | null;
            createdAt: number;
            lastActiveAt: number | null;
            expiresAt: number;
        }>
    > {
        const currentTokenHash = currentToken
            ? await this.hashToken(currentToken)
            : null;
        const currentTime = this.#now();

        return await this.#store.run(async (db) => {
            const [user] = await db
                .select({
                    authVersion: users.authVersion,
                    disabled: users.disabled,
                    softDeletedAt: users.softDeletedAt,
                })
                .from(users)
                .where(eq(users.id, userId))
                .limit(1)
                .all();
            if (!user || user.disabled || user.softDeletedAt !== null) {
                return [];
            }

            const rows = await db
                .select()
                .from(sessions)
                .where(eq(sessions.userId, userId))
                .all();

            return rows
                .filter((s) =>
                    s.expiresAt > currentTime &&
                    s.authVersion === user.authVersion
                )
                .map((s) => ({
                    id: s.tokenHash.slice(0, 16),
                    isCurrent: currentTokenHash !== null &&
                        s.tokenHash === currentTokenHash,
                    userAgent: s.userAgent,
                    ip: s.ip,
                    createdAt: s.createdAt,
                    lastActiveAt: s.lastActiveAt,
                    expiresAt: s.expiresAt,
                }));
        });
    }

    async revokeUserSessionById(
        userId: string,
        sessionPrefix: string,
    ): Promise<boolean> {
        return await this.#store.run(async (db) => {
            const userSessions = await db
                .select({ tokenHash: sessions.tokenHash })
                .from(sessions)
                .where(eq(sessions.userId, userId))
                .all();

            const target = userSessions.find((s) =>
                s.tokenHash.startsWith(sessionPrefix)
            );
            if (!target) return false;

            await db.delete(sessions).where(
                eq(sessions.tokenHash, target.tokenHash),
            );
            return true;
        });
    }

    async hashPassword(password: string): Promise<string> {
        return await this.#vault.passwords.hash(password);
    }

    async verifyPassword(candidate: string, hash: string): Promise<boolean> {
        return await this.#vault.passwords.verify(candidate, hash);
    }

    getSessionCookieName(requestOrigin?: string, requestHost?: string): string {
        return this.isSecureCookie(requestOrigin, requestHost)
            ? SECURE_SESSION_COOKIE_NAME
            : SESSION_COOKIE_NAME;
    }

    buildSessionCookieHeader(
        token: string,
        maxAgeSeconds: number = SESSION_NORMAL_MAX_AGE_SECONDS,
        requestOrigin?: string,
        requestHost?: string,
    ): string {
        const isSecure = this.isSecureCookie(requestOrigin, requestHost);
        const cookieName = isSecure
            ? SECURE_SESSION_COOKIE_NAME
            : SESSION_COOKIE_NAME;
        let cookie =
            `${cookieName}=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}`;
        if (isSecure) {
            cookie += "; Secure";
        }
        return cookie;
    }

    async createUserAccount(input: {
        username: string;
        email?: string;
        displayName: string;
        password: string;
        settings: Pick<
            SystemSettingsDto,
            "defaultEngine" | "defaultTheme" | "defaultSearchTarget"
        >;
        initialPreferences?: RegistrationInitialPreferences;
        now?: number;
    }): Promise<
        | { conflict: true; reason: "用户名已存在" | "邮箱已被注册" }
        | {
            conflict: false;
            user: {
                id: string;
                username: string;
                email?: string;
                displayName: string;
                role: "user";
                disabled: false;
                avatarUrl: null;
                mustChangePassword: false;
                createdAt: number;
            };
        }
    > {
        const currentTime = input.now ?? this.#now();
        // Hash outside DatabaseStore.run to avoid blocking the FIFO queue.
        const passwordHash = await this.hashPassword(input.password);
        const userId = crypto.randomUUID();
        const normalizedEmail = input.email && input.email.length > 0
            ? input.email
            : null;

        return await this.#store.run(async (db) => {
            return await db.transaction(async (tx) => {
                const existingUser = await tx
                    .select({ id: users.id })
                    .from(users)
                    .where(eq(users.username, input.username))
                    .limit(1)
                    .all();
                if (existingUser.length > 0) {
                    return { conflict: true, reason: "用户名已存在" as const };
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
                        };
                    }
                }

                await tx.insert(users).values({
                    id: userId,
                    username: input.username,
                    email: normalizedEmail,
                    displayName: input.displayName,
                    passwordHash,
                    role: "user",
                    disabled: false,
                    mustChangePassword: false,
                    authVersion: 1,
                    createdAt: currentTime,
                    updatedAt: currentTime,
                });

                const initialPrefs = input.initialPreferences;
                await tx.insert(preferences).values({
                    userId,
                    defaultEngine: initialPrefs?.defaultEngine ??
                        input.settings.defaultEngine,
                    theme: initialPrefs?.theme ?? input.settings.defaultTheme,
                    searchTarget: initialPrefs?.searchTarget ??
                        input.settings.defaultSearchTarget,
                    ...(initialPrefs?.accent !== undefined
                        ? { accent: initialPrefs.accent }
                        : {}),
                    ...(initialPrefs?.searchShape !== undefined
                        ? { searchShape: initialPrefs.searchShape }
                        : {}),
                    ...(initialPrefs?.glassIntensity !== undefined
                        ? { glassIntensity: initialPrefs.glassIntensity }
                        : {}),
                    ...(initialPrefs?.tabIcon !== undefined
                        ? { tabIcon: initialPrefs.tabIcon }
                        : {}),
                    ...(initialPrefs?.darkWallpaperMode !== undefined
                        ? { darkWallpaperMode: initialPrefs.darkWallpaperMode }
                        : {}),
                    botanicalScene: initialPrefs?.botanicalScene === undefined
                        ? DEFAULT_BOTANICAL_SCENE
                        : initialPrefs.botanicalScene,
                    ...(initialPrefs?.showHomeDate !== undefined
                        ? { showHomeDate: initialPrefs.showHomeDate }
                        : {}),
                    ...(initialPrefs?.showHomeTime !== undefined
                        ? { showHomeTime: initialPrefs.showHomeTime }
                        : {}),
                    ...(initialPrefs?.homeMastheadCollapsed !== undefined
                        ? {
                            homeMastheadCollapsed:
                                initialPrefs.homeMastheadCollapsed,
                        }
                        : {}),
                });

                return {
                    conflict: false as const,
                    user: {
                        id: userId,
                        username: input.username,
                        email: normalizedEmail ?? undefined,
                        displayName: input.displayName,
                        role: "user" as const,
                        disabled: false as const,
                        avatarUrl: null,
                        mustChangePassword: false as const,
                        createdAt: currentTime,
                    },
                };
            });
        });
    }

    buildClearSessionCookieHeader(
        requestOrigin?: string,
        requestHost?: string,
    ): string {
        return this.buildSessionCookieHeader(
            "",
            0,
            requestOrigin,
            requestHost,
        );
    }
}
