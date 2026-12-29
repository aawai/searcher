/**
 * Account-isolated offline snapshot store (SWR fallback).
 *
 * Security invariants:
 * - Stored in a dedicated IndexedDB (`searcher-offline-snapshots`), completely
 *   separate from the Service Worker Cache and `searcher-client`.
 * - Every record key is prefixed with `${userId}:` and verified against the
 *   stored envelope's `userId` on read, preventing cross-account leakage.
 * - Clearing a user or all snapshots immediately advances an in-memory epoch
 *   so any in-flight write started before logout/401/account-switch cannot
 *   commit after the clear.
 * - All operations degrade silently when IndexedDB is unavailable, blocked, or
 *   over quota — never throwing uncaught errors into the main UI flow.
 */

import type { HomeContinueDto } from "@shared/contracts.ts";
import { createDeferred } from "./deferred.ts";

export const OFFLINE_SNAPSHOT_DB_NAME = "searcher-offline-snapshots";
export const OFFLINE_SNAPSHOT_STORE_NAME = "snapshots";
export const RECENT_DOC_KEY_PREFIX = "recent-doc:";
export const RECENT_DOC_MAX_ENTRIES = 20;

export const OFFLINE_SNAPSHOT_KEYS = {
    HOME_NOTES: "home-notes",
    HOME_CONTINUE: "home-continue",
    WEBAPPS: "webapps",
    recentDoc: (docId: string): string => `${RECENT_DOC_KEY_PREFIX}${docId}`,
} as const;

interface SnapshotEnvelope<T> {
    userId: string;
    key: string;
    data: T;
    updatedAt: number;
    accessedAt: number;
    accessSeq: number;
}

interface SnapshotRuntime {
    factory: IDBFactory | null;
    dbPromise: Promise<IDBDatabase> | null;
    queueTail: Promise<void>;
    accessSeq: number;
    globalClearEpoch: number;
    userClearEpochs: Map<string, number>;
}

const runtime: SnapshotRuntime = {
    factory: null,
    dbPromise: null,
    queueTail: Promise.resolve(),
    accessSeq: 0,
    globalClearEpoch: 0,
    userClearEpochs: new Map<string, number>(),
};

function isNonEmptySegment(value: string): boolean {
    return typeof value === "string" && value.trim().length > 0;
}

function storageKey(userId: string, key: string): string {
    return `${userId}:${key}`;
}

function getUserClearEpoch(userId: string): number {
    return runtime.userClearEpochs.get(userId) ?? 0;
}

function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const run = runtime.queueTail.then(operation, operation);
    runtime.queueTail = run.then(() => undefined, () => undefined);
    return run;
}

function openSnapshotDb(): Promise<IDBDatabase | null> {
    const idb = typeof globalThis.indexedDB !== "undefined"
        ? globalThis.indexedDB
        : null;
    if (!idb) {
        runtime.factory = null;
        runtime.dbPromise = null;
        return Promise.resolve(null);
    }
    if (runtime.factory !== idb) {
        runtime.factory = idb;
        runtime.dbPromise = null;
    }
    if (!runtime.dbPromise) {
        const { promise, resolve, reject } = createDeferred<
            IDBDatabase
        >();
        try {
            const request = idb.open(OFFLINE_SNAPSHOT_DB_NAME, 1);
            request.onupgradeneeded = () => {
                const db = request.result;
                if (
                    !db.objectStoreNames ||
                    !db.objectStoreNames.contains(OFFLINE_SNAPSHOT_STORE_NAME)
                ) {
                    db.createObjectStore(OFFLINE_SNAPSHOT_STORE_NAME);
                }
            };
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => {
                runtime.dbPromise = null;
                reject(
                    request.error ??
                        new Error("Failed to open offline snapshot DB"),
                );
            };
        } catch (error) {
            runtime.dbPromise = null;
            reject(error);
        }
        runtime.dbPromise = promise;
    }
    return runtime.dbPromise.catch(() => {
        runtime.dbPromise = null;
        return null;
    });
}

function idbGet<T>(db: IDBDatabase, key: string): Promise<T | undefined> {
    const { promise, resolve, reject } = createDeferred<T | undefined>();
    const request = db
        .transaction(OFFLINE_SNAPSHOT_STORE_NAME, "readonly")
        .objectStore(OFFLINE_SNAPSHOT_STORE_NAME)
        .get(key);
    request.onsuccess = () => resolve(request.result as T | undefined);
    request.onerror = () => reject(request.error);
    return promise;
}

function idbPut(
    db: IDBDatabase,
    key: string,
    value: unknown,
): Promise<void> {
    const { promise, resolve, reject } = createDeferred<void>();
    const tx = db.transaction(OFFLINE_SNAPSHOT_STORE_NAME, "readwrite");
    const request = tx.objectStore(OFFLINE_SNAPSHOT_STORE_NAME).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? request.error);
    tx.onabort = () =>
        reject(
            tx.error ??
                request.error ??
                new DOMException("IndexedDB transaction aborted", "AbortError"),
        );
    request.onerror = () => reject(request.error);
    return promise;
}

function idbDelete(db: IDBDatabase, key: string): Promise<void> {
    const { promise, resolve, reject } = createDeferred<void>();
    const tx = db.transaction(OFFLINE_SNAPSHOT_STORE_NAME, "readwrite");
    const request = tx.objectStore(OFFLINE_SNAPSHOT_STORE_NAME).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? request.error);
    tx.onabort = () =>
        reject(
            tx.error ??
                request.error ??
                new DOMException("IndexedDB transaction aborted", "AbortError"),
        );
    request.onerror = () => reject(request.error);
    return promise;
}

function idbGetAllKeys(db: IDBDatabase): Promise<string[]> {
    const { promise, resolve, reject } = createDeferred<string[]>();
    const request = db
        .transaction(OFFLINE_SNAPSHOT_STORE_NAME, "readonly")
        .objectStore(OFFLINE_SNAPSHOT_STORE_NAME)
        .getAllKeys();
    request.onsuccess = () => {
        const raw = request.result as unknown[];
        resolve(Array.isArray(raw) ? raw.map(String) : []);
    };
    request.onerror = () => reject(request.error);
    return promise;
}

function isSnapshotEnvelope<T>(
    raw: unknown,
    expectedUserId: string,
    expectedKey: string,
): raw is SnapshotEnvelope<T> {
    if (!raw || typeof raw !== "object") return false;
    const candidate = raw as Record<string, unknown>;
    return (
        candidate.userId === expectedUserId &&
        candidate.key === expectedKey &&
        "data" in candidate &&
        typeof candidate.updatedAt === "number"
    );
}

async function pruneRecentDocsLru(
    db: IDBDatabase,
    userId: string,
): Promise<void> {
    const prefix = `${userId}:${RECENT_DOC_KEY_PREFIX}`;
    const allKeys = await idbGetAllKeys(db);
    const recentKeys = allKeys.filter((k) => k.startsWith(prefix));
    if (recentKeys.length <= RECENT_DOC_MAX_ENTRIES) return;

    const entries: Array<
        { fullKey: string; accessSeq: number; accessedAt: number }
    > = [];
    for (const fullKey of recentKeys) {
        try {
            const raw = await idbGet<unknown>(db, fullKey);
            const record = raw && typeof raw === "object"
                ? raw as Record<string, unknown>
                : null;
            const accessSeq = typeof record?.accessSeq === "number"
                ? record.accessSeq
                : 0;
            const accessedAt = typeof record?.accessedAt === "number"
                ? record.accessedAt
                : typeof record?.updatedAt === "number"
                ? record.updatedAt
                : 0;
            entries.push({ fullKey, accessSeq, accessedAt });
        } catch {
            entries.push({ fullKey, accessSeq: 0, accessedAt: 0 });
        }
    }

    entries.sort((a, b) =>
        a.accessSeq !== b.accessSeq
            ? a.accessSeq - b.accessSeq
            : a.accessedAt - b.accessedAt
    );

    const overflow = entries.length - RECENT_DOC_MAX_ENTRIES;
    for (let i = 0; i < overflow; i++) {
        try {
            await idbDelete(db, entries[i].fullKey);
        } catch {
            // Silent degradation on individual eviction failure.
        }
    }
}

/**
 * Reads an account-isolated snapshot. Returns `null` if missing, cleared, or
 * if IndexedDB is unavailable. For `recent-doc:*` keys, refreshes LRU recency.
 */
export function readSnapshot<T>(
    userId: string,
    key: string,
): Promise<T | null> {
    if (!isNonEmptySegment(userId) || !isNonEmptySegment(key)) {
        return Promise.resolve(null);
    }
    const startGlobalEpoch = runtime.globalClearEpoch;
    const startUserEpoch = getUserClearEpoch(userId);

    return enqueue(async () => {
        try {
            if (
                runtime.globalClearEpoch !== startGlobalEpoch ||
                getUserClearEpoch(userId) !== startUserEpoch
            ) {
                return null;
            }
            const db = await openSnapshotDb();
            if (!db) return null;
            const fullKey = storageKey(userId, key);
            const raw = await idbGet<unknown>(db, fullKey);
            if (
                runtime.globalClearEpoch !== startGlobalEpoch ||
                getUserClearEpoch(userId) !== startUserEpoch
            ) {
                return null;
            }
            if (!isSnapshotEnvelope<T>(raw, userId, key)) {
                return null;
            }
            if (key.startsWith(RECENT_DOC_KEY_PREFIX)) {
                const touched: SnapshotEnvelope<T> = {
                    ...raw,
                    accessedAt: Date.now(),
                    accessSeq: ++runtime.accessSeq,
                };
                try {
                    await idbPut(db, fullKey, touched);
                } catch {
                    // Touching recency must never fail a successful read.
                }
            }
            return raw.data;
        } catch {
            return null;
        }
    });
}

/**
 * Writes an account-isolated snapshot. Enforces the 20-entry per-user LRU cap
 * for `recent-doc:<docId>` keys. Silently degrades on quota/IDB errors.
 */
export function writeSnapshot<T>(
    userId: string,
    key: string,
    data: T,
): Promise<void> {
    if (!isNonEmptySegment(userId) || !isNonEmptySegment(key)) {
        return Promise.resolve();
    }
    const startGlobalEpoch = runtime.globalClearEpoch;
    const startUserEpoch = getUserClearEpoch(userId);

    return enqueue(async () => {
        try {
            if (
                runtime.globalClearEpoch !== startGlobalEpoch ||
                getUserClearEpoch(userId) !== startUserEpoch
            ) {
                return;
            }
            const db = await openSnapshotDb();
            if (!db) return;
            if (
                runtime.globalClearEpoch !== startGlobalEpoch ||
                getUserClearEpoch(userId) !== startUserEpoch
            ) {
                return;
            }
            const now = Date.now();
            const envelope: SnapshotEnvelope<T> = {
                userId,
                key,
                data,
                updatedAt: now,
                accessedAt: now,
                accessSeq: ++runtime.accessSeq,
            };
            await idbPut(db, storageKey(userId, key), envelope);
            if (key.startsWith(RECENT_DOC_KEY_PREFIX)) {
                await pruneRecentDocsLru(db, userId);
            }
        } catch {
            // Silent degradation on quota exceeded, abort, or unavailable IDB.
        }
    });
}

/** Keep the read and rewrite in one queue entry so concurrent revocations
 * cannot restore each other's cards or overwrite a newer snapshot. */
export function removeHomeNoteSnapshot(
    userId: string,
    id: string,
    version: number,
): Promise<void> {
    return redactSnapshot<{ id: string; version: number }[]>(
        userId,
        OFFLINE_SNAPSHOT_KEYS.HOME_NOTES,
        (items) => {
            const visible = items.filter((item) =>
                item.id !== id || item.version > version
            );
            return visible.length === items.length ? items : visible;
        },
    );
}

export function removeHomeContinueSnapshot(userId: string, id: string) {
    return redactSnapshot<HomeContinueDto>(
        userId,
        OFFLINE_SNAPSHOT_KEYS.HOME_CONTINUE,
        (data) => data.document?.id === id ? { ...data, document: null } : data,
    );
}

function redactSnapshot<T>(
    userId: string,
    key: string,
    redact: (data: T) => T,
): Promise<void> {
    return enqueue(async () => {
        const fullKey = storageKey(userId, key);
        const db = await openSnapshotDb().catch(() => null);
        if (!db) return;
        try {
            const raw = await idbGet<unknown>(db, fullKey);
            if (!isSnapshotEnvelope<T>(raw, userId, key)) return;
            const data = redact(raw.data);
            if (data !== raw.data) {
                await idbPut(db, fullKey, { ...raw, data });
            }
        } catch {
            // Never keep an unredacted snapshot if rewriting it fails.
            await idbDelete(db, fullKey).catch(() => {});
        }
    });
}

/**
 * Immediately invalidates and removes all offline snapshots belonging to `userId`.
 */
export function clearUserSnapshots(userId: string): Promise<void> {
    if (!isNonEmptySegment(userId)) {
        return Promise.resolve();
    }
    runtime.userClearEpochs.set(userId, getUserClearEpoch(userId) + 1);

    return enqueue(async () => {
        try {
            const db = await openSnapshotDb();
            if (!db) return;
            const prefix = `${userId}:`;
            const keys = (await idbGetAllKeys(db)).filter((k) =>
                k.startsWith(prefix)
            );
            for (const key of keys) {
                try {
                    await idbDelete(db, key);
                } catch {
                    // Continue deleting remaining keys.
                }
            }
        } catch {
            // Silent degradation.
        }
    });
}

/**
 * Immediately invalidates and removes all offline snapshots across all accounts.
 */
export function clearAllSnapshots(): Promise<void> {
    runtime.globalClearEpoch++;

    return enqueue(async () => {
        try {
            const db = await openSnapshotDb();
            if (!db) return;
            const keys = await idbGetAllKeys(db);
            for (const key of keys) {
                try {
                    await idbDelete(db, key);
                } catch {
                    // Continue deleting remaining keys.
                }
            }
        } catch {
            // Silent degradation.
        }
    });
}
