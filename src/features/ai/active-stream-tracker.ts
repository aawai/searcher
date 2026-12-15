/**
 * Shared in-memory reference counter tracking active chat streams per conversation.
 *
 * Must be shared between `AiChatStreamOrchestrator` and `AiTemporaryLeaseService`
 * so background expiration sweeps and explicit temporary purges never delete a
 * conversation while a response stream is still running.
 */
export class ActiveStreamTracker {
    readonly #counts = new Map<string, number>();

    register(conversationId: string): void {
        this.#counts.set(
            conversationId,
            (this.#counts.get(conversationId) ?? 0) + 1,
        );
    }

    has(conversationId: string): boolean {
        return this.#counts.has(conversationId);
    }

    /**
     * Decrements the active stream count for `conversationId`.
     * Returns `true` when the last active stream for this conversation has finished.
     */
    release(conversationId: string): boolean {
        const count = this.#counts.get(conversationId) ?? 0;
        if (count > 1) {
            this.#counts.set(conversationId, count - 1);
            return false;
        }
        this.#counts.delete(conversationId);
        return true;
    }
}
