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
const logoutLease = 5 * 60_000;
const unpublished = new Map<string, { base: string | null; token: string }>();
const pendingPrefix = (id: string) => ownerPrefix(id) + "logout:";
export function draftGeneration(epoch: string | null) {
    return (epoch ?? "initial") + ".";
}

interface Departure {
    key: string;
    epoch: string | null;
    token: string;
    adopted: boolean;
    expires: number;
}
const pendingLogouts = new Set<Departure>();

// A fixed-size lease can be handed to the successor in-place even if there
// is no room for another key. The key remembers the last disk generation.
function storeDeparture(storage: Storage, lease: Departure) {
    const { key, epoch, token, adopted, expires } = lease;
    storage.setItem(key, [adopted ? "1" : "0", (epoch ?? "").padEnd(36), token, expires].join(":"));
}
function readDeparture(storage: Storage, key: string): Departure | undefined {
    const raw = storage.getItem(key);
    if (!raw) return;
    const [state, from, token, expires] = raw.split(":");
    if ((state !== "0" && state !== "1") || !from || !token || !Number.isFinite(Number(expires))) return;
    return { key, epoch: from.trim() || null, token, adopted: state === "1", expires: Number(expires) };
}
function departures(storage: Storage, id: string) {
    const result: Departure[] = [];
    for (const key of draftKeys(storage, pendingPrefix(id))) {
        const lease = readDeparture(storage, key);
        if (lease) result.push(lease);
        else storage.removeItem(key);
    }
    return result;
}
function localDeparture(id: string, epoch: string | null) {
    for (const lease of pendingLogouts)
        if (lease.epoch === epoch && lease.key.startsWith(pendingPrefix(id))) return lease;
}

// A failed publication leaves the epoch in memory until space is available.
function publishEpoch(storage: Storage, id: string, base: string | null, token: string) {
    try {
        storage.setItem(epochKey(id), token);
        unpublished.delete(id);
    } catch {
        unpublished.set(id, { base, token });
    }
    return token;
}

export function draftEpoch(storage: Storage, id: string) {
    // No scan on normal edits. A quota retry must first check for a handoff.
    return unpublished.has(id) ? resumeDraftEpoch(storage, id) : storage.getItem(epochKey(id));
}

// Follow the shared chain from disk, not a tab's cached token: the same
// fixed-size slot may have changed hands several times while this tab slept.
export function resumeDraftEpoch(storage: Storage, id: string) {
    const disk = storage.getItem(epochKey(id));
    const pending = unpublished.get(id);
    const leases = departures(storage, id);
    let next = disk;
    for (let i = 0; i < leases.length; i++) {
        const origin = pendingPrefix(id) + draftGeneration(next);
        const lease = leases.find((l) => l.key.startsWith(origin) && l.epoch !== next) ??
            leases.find((l) => l.epoch === next && l.adopted);
        if (!lease) break;
        next = lease.adopted ? lease.token : lease.epoch;
    }
    if (next === disk && pending?.base === disk) next = pending.token;
    if (next && next !== disk) return publishEpoch(storage, id, disk, next);
    if (pending) unpublished.delete(id);
    return disk;
}

// Normal logins recover saved drafts. Only a login racing a logout must
// cross a fence, even if its predecessor's page has frozen or disappeared.
export function renewDraftSession(accountId: string) {
    try {
        const storage = window.localStorage;
        const epoch = resumeDraftEpoch(storage, accountId);
        const leases = departures(storage, accountId).filter((l) => l.epoch === epoch);
        const token = (leases[0] ?? localDeparture(accountId, epoch))?.token;
        if (!token) return;
        publishEpoch(storage, accountId, storage.getItem(epochKey(accountId)), token);
        if (unpublished.has(accountId)) {
            for (const lease of leases) storeDeparture(storage, { ...lease, adopted: true });
        }
        for (const store of draftSessions)
            if (store.accountId === accountId && store.epoch === epoch) store.invalidate();
    } catch {
        // Private browsing may disallow storage.
    }
}

export function hasDepartingGeneration(storage: Storage, accountId: string, epoch: string | null) {
    const prefix = pendingPrefix(accountId);
    for (const lease of pendingLogouts)
        if (lease.key.startsWith(prefix) && lease.epoch !== epoch) return true;
    const now = Date.now();
    let isolated = false;
    for (const lease of departures(storage, accountId)) {
        if (lease.epoch === epoch && lease.key.startsWith(prefix + draftGeneration(epoch))) continue;
        const remaining = lease.expires - now;
        if (remaining > 0 && remaining <= logoutLease) isolated = true;
        else if (!unpublished.has(accountId)) storage.removeItem(lease.key);
    }
    return isolated;
}

export function captureDraftCleanup(accountId: string) {
    const data = ownerPrefix(accountId) + "data:";
    let epoch: string | null = null;
    let marker: Departure | undefined;
    let previous: Departure | undefined;
    let original: string[] = [];
    try {
        const storage = window.localStorage;
        epoch = resumeDraftEpoch(storage, accountId);
        original = draftKeys(storage, data);
        const leases = departures(storage, accountId);
        const shared = leases.find((l) => l.epoch === epoch) ?? localDeparture(accountId, epoch);
        marker = {
            key: pendingPrefix(accountId) + draftGeneration(epoch) + createRandomId(),
            epoch, token: shared?.token ?? createRandomId(), adopted: false,
            expires: Date.now() + logoutLease,
        };
        pendingLogouts.add(marker);
        try {
            storeDeparture(storage, marker);
        } catch {
            // A delayed callback retains its generation, not ownership of a
            // slot now carrying the next logout. Never erase that newer lease.
            const donor = leases.find((l) => l.token === epoch);
            if (donor) {
                storeDeparture(storage, { ...marker, key: donor.key });
                previous = donor;
                marker.key = donor.key;
            }
        }
    } catch {
        // Cleanup still runs when storage is blocked.
    }
    return (success: boolean) => {
        if (marker) pendingLogouts.delete(marker);
        try {
            const storage = window.localStorage;
            const held = marker && readDeparture(storage, marker.key);
            const owned = held && held.epoch === epoch && held.token === marker?.token;
            if (!success) {
                if (!owned) return;
                const disk = storage.getItem(epochKey(accountId));
                // An adopted lease is the new login's only shared fence while
                // storage is full. Its predecessor can no longer roll it back.
                if (held.adopted && disk !== held.token) return;
                if (!held.adopted && previous && disk !== epoch) storeDeparture(storage, previous);
                else storage.removeItem(held.key);
                return;
            }
            if (resumeDraftEpoch(storage, accountId) === epoch) {
                publishEpoch(storage, accountId, storage.getItem(epochKey(accountId)),
                    marker?.token ?? createRandomId());
            }
            for (const store of draftSessions)
                if (store.accountId === accountId && store.epoch === epoch) store.invalidate();
            for (const key of original) storage.removeItem(key);
            const generation = draftGeneration(epoch);
            for (const key of draftKeys(storage, data)) {
                if (key.slice(key.lastIndexOf(":") + 1).startsWith(generation))
                    storage.removeItem(key);
            }
            // The sweep can free the space needed to publish. Keep the epoch
            // resolved above: removing its slot leaves only older sibling leases.
            const retry = unpublished.get(accountId);
            if (owned) storage.removeItem(held.key);
            if (retry && storage.getItem(epochKey(accountId)) === retry.base)
                publishEpoch(storage, accountId, retry.base, retry.token);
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
