import { useSyncExternalStore } from "react";

export const READ_ONLY_MESSAGE = "文档为只读，请退出只读后再试";

// Deliberately window-local: neither persisted nor broadcast to other tabs.
interface Gate {
    lastExit?: number;
    readOnly: boolean;
    preparing: boolean;
    pending: Set<Promise<unknown>>;
    onBlock?: Set<() => void>;
}
let exitSequence = 0;
const accounts = new Map<string, Map<string, Gate>>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
        listeners.delete(listener);
    };
}

function notify() {
    for (const listener of listeners) listener();
}

function gateFor(userId: string, id: string) {
    let documents = accounts.get(userId);
    if (!documents) accounts.set(userId, (documents = new Map()));
    let gate = documents.get(id);
    if (!gate) {
        gate = { readOnly: false, preparing: false, pending: new Set() };
        documents.set(id, gate);
    }
    return gate;
}

/** Cancel optimistic work as soon as the target becomes read-only. */
export function onDocumentReadOnly(
    userId: string,
    id: string,
    cancel: () => void,
) {
    const gate = gateFor(userId, id);
    const callbacks = (gate.onBlock ??= new Set());
    callbacks.add(cancel);
    return () => {
        callbacks.delete(cancel);
    };
}

export function isDocumentReadOnly(
    userId: string,
    documentId: string,
): boolean {
    return accounts.get(userId)?.get(documentId)?.readOnly ?? false;
}

export function useDocumentReadOnly(userId: string, documentId: string) {
    const snapshot = () => isDocumentReadOnly(userId, documentId);
    return useSyncExternalStore(subscribe, snapshot, snapshot);
}

// A write belongs to the writable interval in which it was initiated. Replacing
// the gate on exit makes old promises stale even after the user resumes editing.
export function captureDocumentWrite(userId: string, id: string) {
    const gate = gateFor(userId, id);
    const accepted = !gate.preparing && !gate.readOnly;
    return () =>
        accepted &&
        !gate.preparing &&
        !gate.readOnly &&
        accounts.get(userId)?.get(id) === gate;
}

// A queued write may learn its target only after a lookup. Compare the
// resolved document's last exit, not changes to unrelated documents.
export function captureUnresolvedWrite(userId: string) {
    const queuedAt = exitSequence;
    return (id: string) =>
        (accounts.get(userId)?.get(id)?.lastExit ?? 0) <= queuedAt;
}

export function hasPendingDocumentWrite(userId: string, id: string) {
    return !!accounts.get(userId)?.get(id)?.pending.size;
}

/** Non-session writes (task/asset requests) must settle before entering. */
export function runDocumentWrite<T>(
    userId: string,
    id: string,
    send: () => Promise<T>,
): Promise<T> {
    const gate = gateFor(userId, id);
    if (gate.readOnly || gate.preparing) throw new Error(READ_ONLY_MESSAGE);
    const request = send();
    gate.pending.add(request);
    const settled = () => gate.pending.delete(request);
    void request.then(settled, settled);
    return request;
}

export async function enterDocumentReadOnly(
    userId: string,
    id: string,
    prepare: () => Promise<boolean>,
) {
    const gate = gateFor(userId, id);
    if (gate.preparing || gate.readOnly) return gate.readOnly;
    gate.preparing = true;
    try {
        if (gate.pending.size) await Promise.allSettled(gate.pending);
        if (!(await prepare())) return false;
        gate.readOnly = true;
        if (gate.onBlock) for (const cancel of gate.onBlock) cancel();
        notify();
        return true;
    } finally {
        gate.preparing = false;
    }
}

export function exitDocumentReadOnly(userId: string, id: string) {
    if (!isDocumentReadOnly(userId, id)) return;
    accounts.get(userId)?.delete(id);
    gateFor(userId, id).lastExit = ++exitSequence;
    notify();
}
