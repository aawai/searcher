import { createRandomId } from "../lib/random-id.ts";

// Logout must see stored drafts even when the composer has never mounted.
const prefix = "searcher:ai-draft:1:";
export const ownerPrefix = (id: string) =>
    prefix + encodeURIComponent(id) + ":";
export const epochKey = (id: string) => ownerPrefix(id) + "epoch";
export const deviceKey = prefix + "device";
export const draftSessions = new Set<{
    readonly accountId: string;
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
// Immutable revision keys let a late logout clean up without fencing a new login.
export function captureDraftCleanup(accountId: string) {
    try {
        const storage = window.localStorage;
        const keys = draftKeys(storage, ownerPrefix(accountId) + "data:");
        return () => {
            try {
                for (const key of keys) {
                    storage.removeItem(key);
                    for (const store of draftSessions)
                        if (store.accountId === accountId) store.dropStoredKey(key);
                }
            } catch {
                // Storage access may have been revoked during sign-out.
            }
        };
    } catch {
        return undefined;
    }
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
