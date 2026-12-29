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
// Other documents cannot observe a request's completion if its page dies.
const logoutLease = 5 * 60_000;
const unpublished = new Map<string, { base: string | null; token: string }>();

// Keep the fence in this document even when quota prevents publishing it.
// Retry while the disk still belongs to the same generation; never overwrite
// a newer fence installed by another tab.
export function draftEpoch(storage: Storage, id: string) {
    const key = epochKey(id);
    const stored = storage.getItem(key);
    const pending = unpublished.get(id);
    if (pending?.base === stored) {
        try {
            storage.setItem(key, pending.token);
        } catch {
            return pending.token;
        }
        unpublished.delete(id);
        return pending.token;
    }
    if (pending) unpublished.delete(id);
    return stored;
}

// Concurrent logouts have distinct leases but share the successor encoded
// in the first marker. Even a tab unable to write the epoch can adopt it.
function successor(storage: Storage, prefix: string) {
    const marker = draftKeys(storage, prefix)[0] ??
        Array.from(pendingLogouts).find(key => key.startsWith(prefix));
    return marker?.slice(prefix.length).split(".", 1)[0];
}
const pendingPrefix = (id: string) => ownerPrefix(id) + "logout:";
export function draftGeneration(epoch: string | null) {
    return (epoch ?? "initial") + ".";
}

// An explicit login can consume a logout's successor before there is room
// for the epoch key. The shorter, in-place marker lets a newly opened tab
// attach to that login instead of issuing a second logout for its predecessor.
export function resumeDraftEpoch(storage: Storage, id: string) {
    const epoch = draftEpoch(storage, id);
    const prefix = pendingPrefix(id);
    const markers = draftKeys(storage, prefix);
    let next = epoch;
    for (let i = 0; i < markers.length; i++) {
        const from = prefix + draftGeneration(next);
        const adopted = markers.find((key) => key.startsWith(from) &&
            storage.getItem(key)?.startsWith("used:"));
        if (!adopted) break;
        next = adopted.slice(from.length).split(".", 1)[0];
    }
    if (!next || next === epoch) return epoch;
    unpublished.set(id, { base: storage.getItem(epochKey(id)), token: next });
    return draftEpoch(storage, id);
}

// A login racing a logout must not join the departing writers. A normal
// login (including after an expired cookie) keeps the recoverable drafts.
export function renewDraftSession(accountId: string) {
    try {
        const storage = window.localStorage;
        const epoch = resumeDraftEpoch(storage, accountId);
        const pending = pendingPrefix(accountId) + draftGeneration(epoch);
        // An expired lease may still complete after its page unfreezes.
        // Establish the boundary before allowing its marker to be reclaimed.
        const token = successor(storage, pending);
        if (!token) return;
        unpublished.set(accountId, {
            base: storage.getItem(epochKey(accountId)),
            token,
        });
        draftEpoch(storage, accountId);
        if (unpublished.has(accountId)) {
            for (const key of draftKeys(storage, pending + token)) {
                const value = storage.getItem(key);
                if (value?.startsWith("waiting:"))
                    storage.setItem(key, "used:" + value.slice("waiting:".length));
            }
        }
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
    const now = Date.now();
    let isolated = false;
    for (const key of draftKeys(storage, prefix)) {
        if (key.startsWith(current)) continue;
        const remaining = Number(storage.getItem(key)?.split(":").at(-1)) - now;
        if (remaining > 0 && remaining <= logoutLease) isolated = true;
        else if (!unpublished.has(accountId)) storage.removeItem(key);
    }
    return isolated;
}

export function captureDraftCleanup(accountId: string) {
    const data = ownerPrefix(accountId) + "data:";
    let epoch: string | null = null;
    let marker: string | undefined;
    let token: string | undefined;
    let original: string[] = [];
    try {
        const storage = window.localStorage;
        epoch = resumeDraftEpoch(storage, accountId);
        original = draftKeys(storage, data);
        const prefix = pendingPrefix(accountId) + draftGeneration(epoch);
        const shared = successor(storage, prefix);
        token = shared || createRandomId();
        marker = prefix + token + (shared ? "." + createRandomId() : "");
        pendingLogouts.add(marker);
        storage.setItem(marker, "waiting:" + (Date.now() + logoutLease));
    } catch {
        // Cleanup still runs when the quota is full.
    }
    return (success: boolean) => {
        if (marker) pendingLogouts.delete(marker);
        try {
            const storage = window.localStorage;
            if (!success) {
                if (marker) storage.removeItem(marker);
                return;
            }
            if (draftEpoch(storage, accountId) === epoch) {
                unpublished.set(accountId, {
                    base: storage.getItem(epochKey(accountId)),
                    token: token ?? createRandomId(),
                });
                draftEpoch(storage, accountId);
            }
            for (const store of draftSessions)
                if (store.accountId === accountId && store.epoch === epoch) store.invalidate();
            // Immutable keys cover legacy drafts. Generation tags also cover
            // revisions saved after the request, up to the new login fence.
            for (const key of original) storage.removeItem(key);
            const generation = draftGeneration(epoch);
            for (const key of draftKeys(storage, data)) {
                if (key.slice(key.lastIndexOf(":") + 1).startsWith(generation))
                    storage.removeItem(key);
            }
            if (marker) storage.removeItem(marker);
            // Removing departing records may have freed space for the fence.
            if (unpublished.has(accountId)) draftEpoch(storage, accountId);
        } catch {
            if (success) {
                for (const store of draftSessions)
                    if (store.accountId === accountId && store.epoch === epoch) store.invalidate();
            }
        }
    };
}
export function clearAccountDrafts(accountId: string) {
    unpublished.delete(accountId);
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
