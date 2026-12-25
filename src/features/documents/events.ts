import type { DocumentUpdatedEvent } from "../../shared/documents.ts";

export const MAX_SSE_PER_USER = 10;

type Listener = (event: DocumentUpdatedEvent) => void;
type EvictCallback = () => void;

export class DocumentsEvents {
    private readonly listeners = new Map<
        string,
        Map<Listener, EvictCallback | undefined>
    >();

    private readonly maxPerUser: number;

    constructor(maxPerUser = MAX_SSE_PER_USER) {
        this.maxPerUser = maxPerUser;
    }

    on(
        userId: string,
        listener: Listener,
        onEvict?: EvictCallback,
    ): () => void {
        let listeners = this.listeners.get(userId);
        if (!listeners) {
            listeners = new Map();
            this.listeners.set(userId, listeners);
        }
        listeners.delete(listener);
        while (listeners.size >= this.maxPerUser) {
            const oldest = listeners.entries().next().value;
            if (!oldest) break;
            const [oldestListener, oldestEvict] = oldest;
            listeners.delete(oldestListener);
            try {
                oldestEvict?.();
            } catch {
                // Evicting a stale subscriber must not block a new connection.
            }
        }
        listeners.set(listener, onEvict);
        return () => {
            listeners.delete(listener);
            if (
                listeners.size === 0 && this.listeners.get(userId) === listeners
            ) {
                this.listeners.delete(userId);
            }
        };
    }

    emit(userId: string, event: DocumentUpdatedEvent): void {
        const listeners = this.listeners.get(userId);
        if (!listeners) return;
        for (const [listener, onEvict] of Array.from(listeners.entries())) {
            try {
                listener(event);
            } catch {
                // A disconnected subscriber must not fail an already committed save.
                listeners.delete(listener);
                if (
                    listeners.size === 0 &&
                    this.listeners.get(userId) === listeners
                ) {
                    this.listeners.delete(userId);
                }
                try {
                    onEvict?.();
                } catch {
                    // Ignore cleanup failure for a disconnected subscriber.
                }
            }
        }
    }
}
