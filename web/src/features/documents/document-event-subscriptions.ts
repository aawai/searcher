export interface DocumentEventSource {
    addEventListener(type: string, listener: EventListener): void;
    close(): void;
}
export interface DocumentUpdatedNotification {
    documentId: string;
    version: number;
    updatedAt: number;
}
export interface DocumentLockChangedNotification {
    type: "relocked" | "policy_changed";
    updatedAt: number;
}
export interface DocumentEventSubscriptions {
    subscribe(
        documentId: string,
        handler: (version: number) => void,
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
): DocumentEventSubscriptions {
    const subscribers = new Map<string, Set<(version: number) => void>>();
    const allSubscribers = new Set<
        (event: DocumentUpdatedNotification) => void
    >();
    const lockSubscribers = new Set<
        (event: DocumentLockChangedNotification) => void
    >();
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
        const notification = {
            documentId: value.documentId,
            version: value.version,
            updatedAt: value.updatedAt,
        };
        for (const handler of subscribers.get(notification.documentId) ?? []) {
            handler(notification.version);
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
        subscribe(documentId, handler) {
            if (disposed) return () => {};
            const matching = subscribers.get(documentId) ?? new Set();
            // Each registration has its own identity, even for the same callback.
            const subscription = (version: number) => handler(version);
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
            allSubscribers.clear();
            lockSubscribers.clear();
            close();
        },
    };
}
