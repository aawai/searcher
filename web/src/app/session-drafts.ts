import { createRandomId } from "../lib/random-id.ts";

// Logout must see stored drafts even when the composer has never mounted.
const prefix = "searcher:ai-draft:1:";
export const ownerPrefix = (id: string) =>
    prefix + encodeURIComponent(id) + ":";
export const epochKey = (id: string) => ownerPrefix(id) + "epoch";
export const deviceKey = prefix + "device";
export const draftSessions = new Set<{
    readonly accountId: string;
    readonly epoch: string | null;
    hasDrafts(): boolean;
    dropStoredKey(key: string): void;
    invalidate(): void;
}>();

export function draftKeys(storage: Storage, keyPrefix: string) {
    const keys: string[] = [];
    for (let i = 0; i < storage.length; i++) {
        const key = storage.key(i);
        if (key?.startsWith(keyPrefix)) keys.push(key);
    }
    return keys;
}
export function hasAccountDrafts(accountId: string) {
    for (const store of draftSessions)
        if (store.accountId === accountId && store.hasDrafts()) return true;
    try {
        return (
            draftKeys(window.localStorage, ownerPrefix(accountId) + "data:")
                .length > 0
        );
    } catch {
        return true;
    } // If blocked, warn rather than preventing sign-out.
}
const pendingLogouts = new Set<string>();
const pendingPrefix = (id: string) => ownerPrefix(id) + "logout:";
export function draftGeneration(epoch: string | null) {
    return (epoch ?? "initial") + ".";
}

// A login racing a logout must not join the departing writers. A normal
// login (including after an expired cookie) keeps the recoverable drafts.
export function renewDraftSession(accountId: string) {
    try {
        const storage = window.localStorage;
        const key = epochKey(accountId);
        const epoch = storage.getItem(key);
        const pending = pendingPrefix(accountId) + draftGeneration(epoch);
        if (!draftKeys(storage, pending).length &&
            !Array.from(pendingLogouts).some(key => key.startsWith(pending))) return;
        storage.setItem(key, createRandomId());
        for (const store of draftSessions)
            if (store.accountId === accountId && store.epoch === epoch) store.invalidate();
    } catch {
        // Private browsing may disallow storage.
    }
}

export function hasDepartingGeneration(storage: Storage, accountId: string, epoch: string | null) {
    const prefix = pendingPrefix(accountId);
    const current = prefix + draftGeneration(epoch);
    for (const key of pendingLogouts)
        if (key.startsWith(prefix) && !key.startsWith(current)) return true;
    return draftKeys(storage, prefix).some(key => !key.startsWith(current));
}

export function captureDraftCleanup(accountId: string) {
    const data = ownerPrefix(accountId) + "data:";
    let epoch: string | null = null;
    let marker: string | undefined;
    let original: string[] = [];
    try {
        const storage = window.localStorage;
        epoch = storage.getItem(epochKey(accountId));
        original = draftKeys(storage, data);
        marker = pendingPrefix(accountId) + draftGeneration(epoch) + createRandomId();
        pendingLogouts.add(marker);
        storage.setItem(marker, "1");
    } catch {
        // Cleanup still runs when the quota is full.
    }
    return (success: boolean) => {
        if (marker) pendingLogouts.delete(marker);
        try {
            const storage = window.localStorage;
            if (marker) storage.removeItem(marker);
            if (!success) return;
            if (storage.getItem(epochKey(accountId)) === epoch) {
                clearAccountDrafts(accountId);
                return;
            }
            // Immutable keys cover legacy drafts. Generation tags also cover
            // revisions saved after the request, up to the new login fence.
            for (const key of original) storage.removeItem(key);
            const generation = draftGeneration(epoch);
            for (const key of draftKeys(storage, data)) {
                if (key.slice(key.lastIndexOf(":") + 1).startsWith(generation))
                    storage.removeItem(key);
            }
        } catch {
            if (success) {
                for (const store of draftSessions)
                    if (store.accountId === accountId && store.epoch === epoch) store.invalidate();
            }
        }
    };
}
export function clearAccountDrafts(accountId: string) {
    for (const store of draftSessions)
        if (store.accountId === accountId) store.invalidate();
    try {
        const storage = window.localStorage;
        // Fence other tabs before enumerating. In-flight writes check the
        // epoch again after saving and remove their own stale revisions.
        const epoch = epochKey(accountId);
        const token = createRandomId();
        const data = ownerPrefix(accountId) + "data:";
        try {
            storage.setItem(epoch, token);
        } catch {
            // A full origin may need space for its first epoch marker.
            for (const key of draftKeys(storage, data)) storage.removeItem(key);
            storage.setItem(epoch, token);
        }
        for (const key of draftKeys(storage, data)) storage.removeItem(key);
    } catch {
        /* Storage may be unavailable in private browsing. */
    }
}
