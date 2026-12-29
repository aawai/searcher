import type { DocumentDto } from "@shared/documents.ts";

export const DOCUMENT_LRU_MAX_ENTRIES = 20;

/**
 * Bounded per-user LRU memory cache for recently opened documents. Switching to a different user immediately drops all
 * cached entries from the previous user.
 */
export class DocumentLruCache {
    private readonly maxEntries: number;
    private readonly buckets = new Map<string, Map<string, DocumentDto>>();

    constructor(maxEntries = DOCUMENT_LRU_MAX_ENTRIES) {
        this.maxEntries = Math.max(1, maxEntries);
    }

    private getBucket(
        userId: string,
        create: boolean,
    ): Map<string, DocumentDto> | undefined {
        if (!userId) return undefined;
        // Enforce strict account isolation: never keep another user's entries resident.
        if (this.buckets.size > 0 && !this.buckets.has(userId)) {
            this.buckets.clear();
        }
        let bucket = this.buckets.get(userId);
        if (!bucket && create) {
            bucket = new Map();
            this.buckets.set(userId, bucket);
        }
        return bucket;
    }

    private touch(
        bucket: Map<string, DocumentDto>,
        documentId: string,
        entry: DocumentDto,
    ): void {
        bucket.delete(documentId);
        bucket.set(documentId, entry);
        while (bucket.size > this.maxEntries) {
            const oldest = bucket.keys().next().value;
            if (oldest === undefined) break;
            bucket.delete(oldest);
        }
    }

    getDocument(userId: string, documentId: string): DocumentDto | undefined {
        if (!documentId) return undefined;
        const bucket = this.getBucket(userId, false);
        const entry = bucket?.get(documentId);
        if (!bucket || !entry) return undefined;
        this.touch(bucket, documentId, entry);
        return entry;
    }

    setDocument(userId: string, doc: DocumentDto): void {
        if (!userId || !doc.id) return;
        // Never cache locked documents in memory to prevent plaintext flashes after relock.
        if (doc.isLocked || doc.locked) {
            this.deleteDocument(userId, doc.id);
            return;
        }
        const bucket = this.getBucket(userId, true);
        if (!bucket) return;
        this.touch(bucket, doc.id, doc);
    }

    deleteDocument(userId: string, documentId: string): void {
        if (!userId || !documentId) return;
        this.getBucket(userId, false)?.delete(documentId);
    }

    clearUser(userId: string): void {
        if (!userId) return;
        this.buckets.delete(userId);
    }

    clear(): void {
        this.buckets.clear();
    }

    size(userId?: string): number {
        if (userId !== undefined) {
            return this.buckets.get(userId)?.size ?? 0;
        }
        let total = 0;
        for (const bucket of this.buckets.values()) total += bucket.size;
        return total;
    }
}

export const documentLruCache = new DocumentLruCache(DOCUMENT_LRU_MAX_ENTRIES);
