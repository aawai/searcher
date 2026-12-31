import { AsyncLocalStorage } from "node:async_hooks";
import type { DatabaseSync } from "node:sqlite";
import { bufferToHex } from "@internal/tool/encoding.ts";
import { CryptoVault } from "@internal/crypto/vault.ts";
import { avatarDisplayUrl } from "@shared/avatar.ts";
import {
    DEFAULT_BOTANICAL_SCENE,
    type RegistrationInitialPreferences,
    type UserDto,
} from "@shared/contracts.ts";
import { and, eq, isNull, ne } from "drizzle-orm";
import type { DatabaseStore } from "../../db/database.ts";
import { preferences, sessions, userAvatars, users } from "../../db/schema.ts";
import type { SystemSettingsDto } from "../system/types.ts";

export const SESSION_COOKIE_NAME = "searcher_session";
export const SECURE_SESSION_COOKIE_NAME = "__Host-searcher_session";
export const SESSION_NORMAL_MAX_AGE_SECONDS = 7 * 24 * 60 * 60; // 7 days
export const SESSION_REMEMBER_MAX_AGE_SECONDS = 30 * 24 * 60 * 60; // 30 days
export const SESSION_MAX_AGE_SECONDS = SESSION_NORMAL_MAX_AGE_SECONDS;
export const SESSION_ACTIVITY_THROTTLE_MS = 60_000;
export const SESSION_CACHE_TTL_MS = 10_000;
export const SESSION_CACHE_MAX_ENTRIES = 2_048;
export const SESSION_REVOKED = Symbol("session-revoked");

// Only request admission inherits a session. Background workers may serve many users.
const requestSession = new AsyncLocalStorage<{ tokenHash: string; now: () => number }>();

export function requestSessionValid(db: DatabaseSync, userId: string) {
    const session = requestSession.getStore();
    return !session || !!db.prepare(
        `select 1 from sessions s join users u on u.id=s.user_id
         where s.token_hash=? and s.user_id=? and s.expires_at>?
         and s.auth_version=u.auth_version and u.disabled=0 and u.soft_deleted_at is null`,
    ).get(session.tokenHash, userId, session.now());
}

export function outsideRequestSession<T>(run: () => T) {
    return requestSession.exit(run);
}

interface CachedSessionEntry {
    user: UserDto;
    expiresAt: number;
    lastActiveAt: number | null;
    cachedUntil: number;
}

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
    readonly #sessionCache = new Map<string, CachedSessionEntry>();
    readonly #userSessionHashes = new Map<string, Set<string>>();
    readonly #pendingActivityUpdates = new Set<Promise<void>>();
    #cacheEpoch = 0;
    readonly #streams = new Set<{
        userId: string;
        tokenHash: string;
        close: () => void;
        recheck: () => void;
    }>();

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

    // Stream lifetime is independent of the bounded, short-lived login cache.
    async sessionStream(
        userId: string,
        token: string,
        signal: AbortSignal,
        body: ReadableStream<Uint8Array>,
    ): Promise<ReadableStream<Uint8Array>> {
        const tokenHash = await this.hashToken(token);
        const reader = body.getReader();
        let sink: ReadableStreamDefaultController<Uint8Array>;
        let timer: ReturnType<typeof setTimeout>;
        let scheduledExpiry: number | undefined;
        let closed = false;
        const cleanup = () => {
            closed = true;
            clearTimeout(timer);
            signal.removeEventListener("abort", disconnect);
            this.#streams.delete(watch);
        };
        const close = (reason?: typeof SESSION_REVOKED) => {
            if (closed) return;
            cleanup();
            sink.close();
            void reader.cancel(reason).catch(() => {});
        };
        const disconnect = () => close();
        const revoke = () => close(SESSION_REVOKED);
        const valid = async () => {
            const [row] = await this.#store.read((db) =>
                db.select({ expiresAt: sessions.expiresAt })
                    .from(sessions)
                    .innerJoin(users, eq(users.id, sessions.userId))
                    .where(and(
                        eq(sessions.tokenHash, tokenHash),
                        eq(sessions.userId, userId),
                        eq(sessions.authVersion, users.authVersion),
                        eq(users.disabled, false),
                        isNull(users.softDeletedAt),
                    )).limit(1).all(),
            );
            if (closed) return false;
            const now = this.#now();
            if (!row || row.expiresAt <= now) {
                revoke();
                return false;
            }
            if (scheduledExpiry === row.expiresAt) return true;
            scheduledExpiry = row.expiresAt;
            clearTimeout(timer);
            timer = setTimeout(() => {
                scheduledExpiry = undefined;
                recheck();
            }, Math.min(row.expiresAt - now, 2147483647));
            timer.unref();
            return true;
        };
        const recheck = () => { void valid().catch(revoke); };
        const watch = { userId, tokenHash, close: revoke, recheck };
        return new ReadableStream<Uint8Array>({
            start: (controller) => {
                sink = controller;
                if (signal.aborted) return close();
                this.#streams.add(watch);
                signal.addEventListener("abort", disconnect, { once: true });
                recheck();
            },
            async pull() {
                try {
                    const item = await reader.read();
                    if (closed) return;
                    if (item.done) close();
                    else if (await valid() && !closed) sink.enqueue(item.value);
                } catch {
                    revoke();
                }
            },
            cancel(reason) {
                cleanup();
                return reader.cancel(reason);
            },
            // Never buffer an authorized frame across credential revocation.
        }, { highWaterMark: 0 });
    }

    invalidateSessionCache(tokenHash: string): void {
        for (const stream of this.#streams)
            if (stream.tokenHash === tokenHash) stream.close();
        this.#cacheEpoch += 1;
        this.#deleteCachedSession(tokenHash);
    }

    invalidateUserSessionsCache(userId: string): void {
        for (const stream of this.#streams)
            if (stream.userId === userId) stream.recheck();
        this.#cacheEpoch += 1;
        const hashes = this.#userSessionHashes.get(userId);
        if (!hashes) return;
        for (const tokenHash of hashes) {
            this.#sessionCache.delete(tokenHash);
        }
        this.#userSessionHashes.delete(userId);
    }

    clearSessionCache(): void {
        for (const stream of this.#streams) stream.recheck();
        this.#cacheEpoch += 1;
        this.#sessionCache.clear();
        this.#userSessionHashes.clear();
    }

    async flushPendingActivity(): Promise<void> {
        while (this.#pendingActivityUpdates.size > 0) {
            await Promise.allSettled([...this.#pendingActivityUpdates]);
        }
    }

    #deleteCachedSession(tokenHash: string): void {
        const entry = this.#sessionCache.get(tokenHash);
        if (!entry) return;
        this.#sessionCache.delete(tokenHash);
        this.#removeUserHashIndex(entry.user.id, tokenHash);
    }

    #removeUserHashIndex(userId: string, tokenHash: string): void {
        const hashes = this.#userSessionHashes.get(userId);
        if (!hashes) return;
        hashes.delete(tokenHash);
        if (hashes.size === 0) {
            this.#userSessionHashes.delete(userId);
        }
    }

    #evictOtherUserSessions(userId: string, keepTokenHash: string): void {
        for (const stream of this.#streams)
            if (stream.userId === userId && stream.tokenHash !== keepTokenHash)
                stream.close();
        this.#cacheEpoch += 1;
        const hashes = this.#userSessionHashes.get(userId);
        if (!hashes) return;
        for (const tokenHash of hashes) {
            if (tokenHash === keepTokenHash) continue;
            this.#sessionCache.delete(tokenHash);
            hashes.delete(tokenHash);
        }
        if (hashes.size === 0) {
            this.#userSessionHashes.delete(userId);
        }
    }

    #getCachedSession(
        tokenHash: string,
        currentTime: number,
    ): CachedSessionEntry | null {
        const entry = this.#sessionCache.get(tokenHash);
        if (!entry) return null;
        if (
            entry.cachedUntil <= currentTime || entry.expiresAt <= currentTime
        ) {
            this.#deleteCachedSession(tokenHash);
            return null;
        }
        // Promote entry to most-recently-used tail.
        this.#sessionCache.delete(tokenHash);
        this.#sessionCache.set(tokenHash, entry);
        return entry;
    }

    #setCachedSession(tokenHash: string, entry: CachedSessionEntry): void {
        const existing = this.#sessionCache.get(tokenHash);
        if (existing) {
            this.#removeUserHashIndex(existing.user.id, tokenHash);
            this.#sessionCache.delete(tokenHash);
        } else {
            while (this.#sessionCache.size >= SESSION_CACHE_MAX_ENTRIES) {
                const oldestHash = this.#sessionCache.keys().next().value;
                if (oldestHash === undefined) break;
                this.#deleteCachedSession(oldestHash);
            }
        }
        this.#sessionCache.set(tokenHash, entry);
        let hashes = this.#userSessionHashes.get(entry.user.id);
        if (!hashes) {
            hashes = new Set<string>();
            this.#userSessionHashes.set(entry.user.id, hashes);
        }
        hashes.add(tokenHash);
    }

    #scheduleActivityUpdate(
        tokenHash: string,
        entry: CachedSessionEntry,
        newLastActiveAt: number,
        previousLastActiveAt: number | null,
    ): void {
        entry.lastActiveAt = newLastActiveAt;
        const task: Promise<void> = this.#store.run(async (db) => {
            await db.update(sessions).set({
                lastActiveAt: newLastActiveAt,
            }).where(eq(sessions.tokenHash, tokenHash));
        }).catch(() => {
            if (
                this.#sessionCache.get(tokenHash) === entry &&
                entry.lastActiveAt === newLastActiveAt
            ) {
                entry.lastActiveAt = previousLastActiveAt;
            }
        }).finally(() => {
            this.#pendingActivityUpdates.delete(task);
        });
        this.#pendingActivityUpdates.add(task);
    }

    async authenticateRequest(token: string) {
        const tokenHash = await this.hashToken(token);
        const user = await this.#authenticateHash(tokenHash, { updateActivity: true });
        if (!user) return null;
        return {
            user,
            run: (next: () => Promise<void>) =>
                requestSession.run({ tokenHash, now: this.#now }, next),
        };
    }

    async authenticateSessionToken(
        token: string,
        options: { updateActivity?: boolean } = {},
    ): Promise<UserDto | null> {
        return this.#authenticateHash(await this.hashToken(token), options);
    }

    async #authenticateHash(
        tokenHash: string,
        options: { updateActivity?: boolean },
    ) {
        const currentTime = this.#now();
        const cached = this.#getCachedSession(tokenHash, currentTime);
        if (cached) {
            if (
                options.updateActivity &&
                (cached.lastActiveAt === null ||
                    currentTime - cached.lastActiveAt >=
                        SESSION_ACTIVITY_THROTTLE_MS)
            ) {
                this.#scheduleActivityUpdate(
                    tokenHash,
                    cached,
                    currentTime,
                    cached.lastActiveAt,
                );
            }
            return { ...cached.user };
        }

        const startEpoch = this.#cacheEpoch;
        const row = await this.#store.read(async (db) => {
            const rows = await db
                .select({
                    userId: users.id,
                    username: users.username,
                    email: users.email,
                    displayName: users.displayName,
                    role: users.role,
                    mustChangePassword: users.mustChangePassword,
                    userAuthVersion: users.authVersion,
                    disabled: users.disabled,
                    softDeletedAt: users.softDeletedAt,
                    expiresAt: sessions.expiresAt,
                    sessionAuthVersion: sessions.authVersion,
                    lastActiveAt: sessions.lastActiveAt,
                    avatarId: userAvatars.avatarId,
                })
                .from(sessions)
                .innerJoin(users, eq(sessions.userId, users.id))
                .leftJoin(userAvatars, eq(users.id, userAvatars.userId))
                .where(eq(sessions.tokenHash, tokenHash))
                .limit(1)
                .all();
            return rows[0] ?? null;
        });

        if (!row) {
            this.#deleteCachedSession(tokenHash);
            return null;
        }

        if (
            row.expiresAt <= currentTime ||
            row.sessionAuthVersion !== row.userAuthVersion
        ) {
            this.invalidateSessionCache(tokenHash);
            await this.#store.run(async (db) => {
                await db.delete(sessions).where(
                    eq(sessions.tokenHash, tokenHash),
                );
            });
            return null;
        }

        if (row.disabled || row.softDeletedAt !== null) {
            this.invalidateSessionCache(tokenHash);
            return null;
        }

        const needsActivityUpdate = Boolean(
            options.updateActivity &&
                (row.lastActiveAt === null ||
                    currentTime - row.lastActiveAt >=
                        SESSION_ACTIVITY_THROTTLE_MS),
        );
        if (needsActivityUpdate) {
            await this.#store.run(async (db) => {
                await db.update(sessions).set({
                    lastActiveAt: currentTime,
                }).where(eq(sessions.tokenHash, tokenHash));
            });
        }

        const user: UserDto = {
            id: row.userId,
            username: row.username,
            email: row.email ?? undefined,
            displayName: row.displayName,
            role: row.role,
            avatarUrl: row.avatarId ? avatarDisplayUrl(row.avatarId) : null,
            mustChangePassword: Boolean(row.mustChangePassword),
        };

        if (this.#cacheEpoch === startEpoch) {
            this.#setCachedSession(tokenHash, {
                user,
                expiresAt: row.expiresAt,
                lastActiveAt: needsActivityUpdate
                    ? currentTime
                    : row.lastActiveAt,
                cachedUntil: Math.min(
                    currentTime + SESSION_CACHE_TTL_MS,
                    row.expiresAt,
                ),
            });
        }

        return { ...user };
    }

    async revokeSession(token: string): Promise<void> {
        const tokenHash = await this.hashToken(token);
        this.invalidateSessionCache(tokenHash);
        try {
            await this.#store.run(async (db) => {
                await db.delete(sessions).where(
                    eq(sessions.tokenHash, tokenHash),
                );
            });
        } finally {
            this.invalidateSessionCache(tokenHash);
        }
    }

    async revokeAllUserSessions(userId: string): Promise<void> {
        this.invalidateUserSessionsCache(userId);
        try {
            await this.#store.run(async (db) => {
                await db.delete(sessions).where(eq(sessions.userId, userId));
            });
        } finally {
            this.invalidateUserSessionsCache(userId);
        }
    }

    async revokeOtherUserSessions(
        userId: string,
        currentToken: string,
    ): Promise<void> {
        const currentTokenHash = await this.hashToken(currentToken);
        this.#evictOtherUserSessions(userId, currentTokenHash);
        try {
            await this.#store.run(async (db) => {
                await db.delete(sessions).where(
                    and(
                        eq(sessions.userId, userId),
                        ne(sessions.tokenHash, currentTokenHash),
                    ),
                );
            });
        } finally {
            this.#evictOtherUserSessions(userId, currentTokenHash);
        }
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
            this.invalidateSessionCache(target.tokenHash);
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
                    ...(initialPrefs?.visualStyle !== undefined
                        ? { visualStyle: initialPrefs.visualStyle }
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
