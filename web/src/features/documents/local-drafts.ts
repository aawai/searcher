import { createDeferred } from "../../lib/deferred.ts";
import {
    deleteLocal,
    getLocal,
    listLocalKeys,
    mutateLocal,
} from "../../lib/local.ts";
import type { DocumentLocalDraft } from "./document-session-types.ts";
import {
    DOCUMENT_BODY_MAX_LENGTH,
    DOCUMENT_TITLE_MAX_LENGTH,
} from "@shared/documents.ts";

type TemporaryKey = () => string | undefined;
const sessions = new Map<string, Map<() => void, TemporaryKey | undefined>>();
export function watchDraftAccount(
    userId: string,
    revoke: () => void,
    temporaryKey?: TemporaryKey,
) {
    let listeners = sessions.get(userId);
    if (!listeners) sessions.set(userId, (listeners = new Map()));
    listeners.set(revoke, temporaryKey);
    return () => {
        listeners.delete(revoke);
        if (!listeners.size && sessions.get(userId) === listeners)
            sessions.delete(userId);
    };
}
export function revokeDraftAccount(userId: string) {
    const listeners = sessions.get(userId);
    sessions.delete(userId);
    epochs.delete(userId);
    if (listeners) for (const revoke of listeners.keys()) revoke();
}

export function revokeNewDraft(userId: string, draftId: string) {
    const key = newDraftKey(userId, draftId);
    for (const [revoke, currentKey] of sessions.get(userId) ?? []) {
        if (currentKey?.() === key) revoke();
    }
}

export async function clearRestrictedDraft(
    userId: string,
    draftId: string,
    requestId: string,
) {
    revokeNewDraft(userId, draftId);
    let removed = false;
    await mutateLocal<DocumentLocalDraft>(newDraftKey(userId, draftId), (row) => {
        removed = row?.operation?.input.requestId === requestId;
        return { value: removed ? undefined : row };
    });
    if (removed) broadcastDraftChange({ userId, draftId, requestId });
}

const active = new Map<object, { userId: string; documentId: string; release?: () => void }>();

// Mark the interval before a dirty edit reaches IndexedDB, including a failed
// draft write. Locks are shared between editors but exclusive for removal.
function holdDraft(userId: string, id: string) {
    if (!globalThis.navigator?.locks || id.startsWith("text:document:draft:")) return;
    const held = createDeferred<void>();
    void navigator.locks.request(`document-edit:${userId}:${id}`, { mode: "shared" }, () => held.promise)
        .catch(() => { /* IndexedDB still guards persisted drafts. */ });
    return () => held.resolve();
}

// A clean editor may become dirty after an undo has already passed its
// draft check. Protect its entire visit, from before GET to the final flush.
// Removal takes the exclusive side; a concurrent opener reads after DELETE.
const visitKey = (userId: string, id: string) => "document-visit:" + userId + ":" + id;

export function holdDocumentVisit(userId: string, id: string) {
    if (!id || !globalThis.navigator?.locks) return;
    const ready = createDeferred<void>();
    const closed = createDeferred<void>();
    void navigator.locks.request(visitKey(userId, id), { mode: "shared" }, () => {
        ready.resolve();
        return closed.promise;
    }).catch(ready.reject);
    return { ready: ready.promise, release: () => closed.resolve() };
}

export async function withDraftGuard<T>(
    userId: string,
    id: string,
    write: () => Promise<T>,
    deleting: boolean,
) {
    if (!globalThis.navigator?.locks) return write();
    return navigator.locks.request(`document-edit:${userId}:${id}`, { ifAvailable: true }, (lock) => {
        if (!lock) throw new Error("请先保存目标文档的本机修改");
        if (!deleting) return write();
        return navigator.locks.request(visitKey(userId, id), { ifAvailable: true }, (visit) => {
            if (!visit) throw new Error("请先保存并关闭正在编辑的文档，再撤销创建");
            return write();
        });
    });
}
const epochs = new Map<string, Map<string, number>>();
export function documentDraftEpoch(userId: string, documentId: string) {
    return epochs.get(userId)?.get(documentId) ?? 0;
}
export function markDraft(
    owner: object,
    userId: string,
    documentId: string,
    dirty: boolean,
) {
    const previous = active.get(owner);
    if (!dirty || previous?.userId !== userId || previous.documentId !== documentId) {
        previous?.release?.();
        if (dirty) active.set(owner, { userId, documentId, release: holdDraft(userId, documentId) });
        else active.delete(owner);
    }
    if (dirty) {
        if (documentId.startsWith("text:document:draft:")) return;
        let user = epochs.get(userId);
        if (!user) epochs.set(userId, (user = new Map()));
        user.set(documentId, (user.get(documentId) ?? 0) + 1);
    }
}
export function isDocumentDirty(userId: string, documentId: string) {
    for (const entry of active.values()) {
        if (entry.userId === userId && entry.documentId === documentId)
            return true;
    }
    return false;
}
export const newDraftKey = (userId: string, draftId: string) =>
    `text:document:draft:${userId}:new:${draftId}`;

export function draftBranches(
    row: DocumentLocalDraft | undefined,
): DocumentLocalDraft[] {
    if (!row) return [];
    const { branches, ...first } = row;
    return [first, ...(Array.isArray(branches) ? branches : [])];
}
export function combineBranches(
    rows: DocumentLocalDraft[],
    operation?: DocumentLocalDraft["operation"],
) {
    if (!rows.length) return undefined;
    // New-draft branches share a single creation. Formal-document branches
    // instead own independent save-as-copy operations.
    return {
        ...rows[0],
        operation: rows[0].documentId ? rows[0].operation : operation,
        branches: rows.slice(1),
    };
}
export function sameRevision(a: DocumentLocalDraft, b: DocumentLocalDraft) {
    return (
        a.writer === b.writer &&
        a.revision === b.revision &&
        a.updatedAt === b.updatedAt
    );
}
export function draftChanged() {
    if (typeof window === "undefined") return;
    window.dispatchEvent(new Event("document-draft-change"));
    broadcastDraftChange(null);
}

function broadcastDraftChange(
    restriction: { userId: string; draftId: string; requestId: string } | null,
) {
    if (typeof window === "undefined" || !window.BroadcastChannel) return;
    const channel = new window.BroadcastChannel("document-draft-change");
    channel.postMessage(restriction);
    channel.close();
}
export async function listNewDrafts(userId: string) {
    const drafts: DocumentLocalDraft[] = [];
    for (const key of await listLocalKeys(newDraftKey(userId, ""))) {
        if (isDocumentDirty(userId, key)) continue;
        const row = await getLocal<DocumentLocalDraft>(key);
        if (!row || !Array.isArray(row.branches ?? [])) continue;
        for (const draft of draftBranches(row)) {
            if (
                draft?.userId !== userId ||
                draft.documentId !== "" ||
                !draft.draftId ||
                key !== newDraftKey(userId, draft.draftId) ||
                !draft.target ||
                typeof draft.title !== "string" ||
                draft.title.length > DOCUMENT_TITLE_MAX_LENGTH ||
                typeof draft.body !== "string" ||
                draft.body.length > DOCUMENT_BODY_MAX_LENGTH ||
                !Number.isSafeInteger(draft.revision) ||
                !Number.isFinite(draft.updatedAt)
            )
                continue;
            drafts.push({ ...draft, operation: row.operation });
        }
    }
    return drafts.sort((a, b) => b.updatedAt - a.updatedAt);
}
export async function discardNewDraft(draft: DocumentLocalDraft) {
    if (!draft.draftId) return;
    await mutateLocal<DocumentLocalDraft>(
        newDraftKey(draft.userId, draft.draftId),
        (row) => {
            const remaining = draftBranches(row).filter(
                (item) => !sameRevision(item, draft),
            );
            return { value: combineBranches(remaining, row?.operation) };
        },
    );
    draftChanged();
}
export const LOGOUT_DRAFT_WARNING =
    "退出将永久清除当前账户在此浏览器中的文档修改草稿、新建草稿和快记记录。未同步的内容无法找回，已保存到云端的文档不受影响。";

function draftPrefixes(userId: string) {
    return [`text:document:draft:${userId}:`, `capture:${userId}:`];
}
export type DraftCleanup = ReadonlyMap<string, Uint8Array>;

async function revisionDigest(serialized: string) {
    return new Uint8Array(await crypto.subtle.digest(
        "SHA-256", new TextEncoder().encode(serialized),
    ));
}

// Some legacy records have neither a writer nor a revision. Fingerprint the
// entire record (including sibling branches), never retain text after logout.
export async function prepareDraftCleanup(userId: string): Promise<DraftCleanup> {
    const plan = new Map<string, Uint8Array>();
    for (const prefix of draftPrefixes(userId)) {
        for (const key of await listLocalKeys(prefix)) {
            const row = await getLocal(key);
            if (row !== undefined) plan.set(key, await revisionDigest(JSON.stringify(row)));
        }
    }
    return plan;
}

export async function clearDocumentDrafts(plan: DraftCleanup) {
    for (const [key, expected] of plan) {
        const row = await getLocal(key);
        if (row === undefined) continue;
        const serialized = JSON.stringify(row);
        const digest = await revisionDigest(serialized);
        if (!expected.every((byte, index) => byte === digest[index])) continue;
        // Web Crypto awaits outside the IDB transaction. Recheck atomically
        // so a write during hashing cannot be removed by a stale consent.
        await mutateLocal(key, (current) => ({
            value: JSON.stringify(current) === serialized ? undefined : current,
        }));
    }
    draftChanged();
}

/** Upgrade cleanup deliberately never reads or recovers deleted sticky-note data. */
export async function cleanupLegacyNoteDrafts(): Promise<void> {
    const keys = await listLocalKeys("note:draft:");
    await Promise.all(keys.map((key) => deleteLocal(key)));
    if (typeof localStorage !== "undefined") {
        const legacyKeys: string[] = [];
        for (let index = 0; index < localStorage.length; index++) {
            const key = localStorage.key(index);
            if (key?.startsWith("note:draft:")) legacyKeys.push(key);
        }
        for (const key of legacyKeys) localStorage.removeItem(key);
    }
}

export async function hasUnsyncedDocumentDrafts(
    userId: string,
    isCurrent: () => boolean,
): Promise<boolean> {
    if (!isCurrent()) return false;
    for (const item of active.values()) if (item.userId === userId) return true;
    for (const prefix of draftPrefixes(userId)) {
        if ((await listLocalKeys(prefix)).length) return isCurrent();
        if (!isCurrent()) return false;
    }
    return false;
}
