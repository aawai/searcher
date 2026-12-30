import type {
    DocumentLockUpdatedEvent,
    DocumentUpdatedEvent,
} from "@shared/documents.ts";

export interface DocumentEventSource {
    addEventListener(type: string, listener: EventListener): void;
    close(): void;
}
export type DocumentUpdatedNotification = DocumentUpdatedEvent & {
    /** Local DELETE receipt only; ordinary saves and SSE echoes do not change visibility. */
    permanentlyUnlocked?: true;
};
export type DocumentLockChangedNotification = DocumentLockUpdatedEvent;
interface LockParticipant {
    prepare(): Promise<() => number>;
    unlocked(version: number): void;
}
export interface DocumentEventSubscriptions {
    registerPrivateLeave?(id: string, leave: () => Promise<boolean>): () => void;
    registerLockParticipant?(documentId: string, participant: LockParticipant): () => void;
    subscribe(
        documentId: string,
        handler: (version: number, restricted?: boolean) => void,
    ): () => void;
    subscribeAll(
        handler: (event: DocumentUpdatedNotification) => void,
    ): () => void;
    subscribeLock(
        handler: (event: DocumentLockChangedNotification) => void,
    ): () => void;
    dispose(): void;
}
export interface DocumentEventSubscriptionOptions {
    /**
     * Defers opening the EventSource (e.g. until idle or after initial critical
     * page requests settle). Returns a cancel function.
     */
    scheduleConnect?: (connect: () => void) => () => void;
}

type IdleCallbackGlobal = typeof globalThis & {
    requestIdleCallback?: (
        callback: () => void,
        options?: { timeout?: number },
    ) => number;
    cancelIdleCallback?: (handle: number) => void;
};

/** Schedules EventSource connection on an idle slice so initial HTTP/1.1 slots stay free. */
export function scheduleIdleConnect(connect: () => void): () => void {
    const host = globalThis as IdleCallbackGlobal;
    if (
        typeof host.requestIdleCallback === "function" &&
        typeof host.cancelIdleCallback === "function"
    ) {
        const handle = host.requestIdleCallback(connect, { timeout: 1000 });
        return () => host.cancelIdleCallback?.(handle);
    }
    const timer = globalThis.setTimeout(connect, 100);
    return () => globalThis.clearTimeout(timer);
}

export function createDocumentEventSubscriptions(
    createEventSource: (url: string) => DocumentEventSource = (url) =>
        new EventSource(url),
    options?: DocumentEventSubscriptionOptions,
): DocumentEventSubscriptions & {
    publishRestriction(doc: { id: string; version: number; updatedAt: number }): void;
    publishUnlock(doc: { id: string; version: number; updatedAt: number }): void;
    prepareLock(documentId: string): Promise<() => number | undefined>;
    leaveBeforePassword(documentId: string): Promise<boolean>;
} {
    const subscribers = new Map<string, Set<(version: number, restricted?: boolean) => void>>();
    const allSubscribers = new Set<
        (event: DocumentUpdatedNotification) => void
    >();
    const lockSubscribers = new Set<
        (event: DocumentLockChangedNotification) => void
    >();
    const editors = new Map<string, Set<LockParticipant>>();
    const privateLeaves = new Map<() => Promise<boolean>, string>();
    let source: DocumentEventSource | null = null;
    let cancelScheduledConnect: (() => void) | null = null;
    let disposed = false;
    function hasSubscribers(): boolean {
        return subscribers.size > 0 || allSubscribers.size > 0 ||
            lockSubscribers.size > 0;
    }
    function receive(event: Event): void {
        if (disposed || !("data" in event) || typeof event.data !== "string") {
            return;
        }
        let value: unknown;
        try {
            value = JSON.parse(event.data);
        } catch {
            return;
        }
        if (
            !value || typeof value !== "object" ||
            !("documentId" in value) || typeof value.documentId !== "string" ||
            !value.documentId ||
            !("version" in value) || typeof value.version !== "number" ||
            !Number.isSafeInteger(value.version) || value.version < 1 ||
            !("updatedAt" in value) || typeof value.updatedAt !== "number" ||
            !Number.isFinite(value.updatedAt)
        ) return;
        const notification: DocumentUpdatedNotification = {
            documentId: value.documentId,
            version: value.version,
            updatedAt: value.updatedAt,
        };
        if ("restricted" in value && value.restricted === true)
            notification.restricted = true;
        if (
            "positionRevision" in value &&
            typeof value.positionRevision === "number" &&
            Number.isSafeInteger(value.positionRevision) &&
            value.positionRevision > 0
        )
            notification.positionRevision = value.positionRevision;
        publish(notification);
    }
    function publish(notification: DocumentUpdatedNotification) {
        for (const handler of subscribers.get(notification.documentId) ?? []) {
            handler(notification.version, notification.restricted);
        }
        for (const handler of allSubscribers) handler(notification);
    }
    function receiveLock(event: Event): void {
        if (disposed || !("data" in event) || typeof event.data !== "string") {
            return;
        }
        let value: unknown;
        try {
            value = JSON.parse(event.data);
        } catch {
            return;
        }
        if (
            !value || typeof value !== "object" ||
            !("type" in value) ||
            (value.type !== "relocked" && value.type !== "policy_changed") ||
            !("updatedAt" in value) || typeof value.updatedAt !== "number" ||
            !Number.isFinite(value.updatedAt)
        ) return;
        const notification: DocumentLockChangedNotification = {
            type: value.type,
            ...("documentId" in value && typeof value.documentId === "string"
                ? { documentId: value.documentId }
                : {}),
            updatedAt: value.updatedAt,
        };
        for (const handler of lockSubscribers) handler(notification);
    }
    function cancelPendingConnect(): void {
        cancelScheduledConnect?.();
        cancelScheduledConnect = null;
    }
    function close(): void {
        cancelPendingConnect();
        source?.close();
        source = null;
    }
    function connect(): void {
        if (disposed || source || !hasSubscribers()) return;
        const next = createEventSource("/api/documents/events");
        try {
            next.addEventListener("document.updated", receive);
            next.addEventListener("document.lock.updated", receiveLock);
        } catch (error) {
            next.close();
            throw error;
        }
        source = next;
    }
    function ensureConnected(): void {
        if (disposed || source || cancelScheduledConnect) return;
        if (options?.scheduleConnect) {
            cancelScheduledConnect = options.scheduleConnect(() => {
                cancelScheduledConnect = null;
                connect();
            });
            return;
        }
        connect();
    }
    function closeWhenUnused(): void {
        if (!hasSubscribers()) close();
    }
    return {
        registerPrivateLeave(id, leave) {
            if (!disposed) privateLeaves.set(leave, id);
            return () => { privateLeaves.delete(leave); };
        },
        async leaveBeforePassword(documentId) {
            // A password for B can revoke A even if B is only a sidebar row.
            // Snapshot once: leave() may register a new guard while awaiting a save.
            const pending = Array.from(privateLeaves);
            for (const [leave, id] of pending) {
                if (id !== documentId && !(await leave())) return false;
            }
            return !disposed;
        },
        registerLockParticipant(documentId, participant) {
            if (disposed) return () => {};
            const group = editors.get(documentId) ?? new Set();
            group.add(participant);
            editors.set(documentId, group);
            return () => {
                group.delete(participant);
                if (!group.size) editors.delete(documentId);
            };
        },
        async prepareLock(documentId) {
            const group = editors.get(documentId);
            const checks = await Promise.all(Array.from(group ?? [], async (editor) => ({
                editor, verify: await editor.prepare(),
            })));
            // Check again synchronously at dispatch, after password setup or session confirmation.
            return () => {
                const current = editors.get(documentId);
                const changed = "文档已变化，请重新确认锁定";
                if (disposed || (current?.size ?? 0) !== checks.length) throw new Error(changed);
                let version: number | undefined;
                for (const { editor, verify } of checks) {
                    if (!current?.has(editor)) throw new Error(changed);
                    const saved = verify();
                    if (version !== undefined && version !== saved) throw new Error(changed);
                    version = saved;
                }
                return version;
            };
        },
        publishUnlock({ id, version, updatedAt }) {
            if (disposed) return;
            for (const editor of editors.get(id) ?? []) editor.unlocked(version);
            publish({ documentId: id, version, updatedAt, permanentlyUnlocked: true });
        },
        publishRestriction({ id, version, updatedAt }) {
            if (!disposed) publish({ documentId: id, version, updatedAt, restricted: true });
        },
        subscribe(documentId, handler) {
            if (disposed) return () => {};
            const matching = subscribers.get(documentId) ?? new Set();
            // Each registration has its own identity, even for the same callback.
            const subscription: typeof handler = (version, restricted) =>
                handler(version, restricted);
            matching.add(subscription);
            subscribers.set(documentId, matching);
            ensureConnected();
            return () => {
                matching.delete(subscription);
                if (matching.size === 0) subscribers.delete(documentId);
                closeWhenUnused();
            };
        },
        subscribeAll(handler) {
            if (disposed) return () => {};
            const subscription = (event: DocumentUpdatedNotification) =>
                handler(event);
            allSubscribers.add(subscription);
            ensureConnected();
            return () => {
                allSubscribers.delete(subscription);
                closeWhenUnused();
            };
        },
        subscribeLock(handler) {
            if (disposed) return () => {};
            const subscription = (event: DocumentLockChangedNotification) =>
                handler(event);
            lockSubscribers.add(subscription);
            ensureConnected();
            return () => {
                lockSubscribers.delete(subscription);
                closeWhenUnused();
            };
        },
        dispose() {
            disposed = true;
            subscribers.clear();
            editors.clear();
            privateLeaves.clear();
            allSubscribers.clear();
            lockSubscribers.clear();
            close();
        },
    };
}
