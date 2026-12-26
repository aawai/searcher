import type { DocumentAssetDto, DocumentDto } from "@shared/documents.ts";

export const DOCUMENT_LRU_MAX_ENTRIES = 20;

export interface CachedDocumentEntry {
    document?: DocumentDto;
    attachments?: DocumentAssetDto[];
}

/**
 * Bounded per-user LRU memory cache for recently opened documents and their
 * attachment metadata. Switching to a different user immediately drops all
 * cached entries from the previous user.
 */
export class DocumentLruCache {
    private readonly maxEntries: number;
    private readonly buckets = new Map<string, Map<string, CachedDocumentEntry>>();

    constructor(maxEntries = DOCUMENT_LRU_MAX_ENTRIES) {
        this.maxEntries = Math.max(1, maxEntries);
    }

    private getBucket(userId: string, create: boolean): Map<string, CachedDocumentEntry> | undefined {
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
        bucket: Map<string, CachedDocumentEntry>,
        documentId: string,
        entry: CachedDocumentEntry,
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
        if (!bucket || !entry?.document) return undefined;
        this.touch(bucket, documentId, entry);
        return entry.document;
    }

    setDocument(userId: string, doc: DocumentDto): void {
        if (!userId || !doc.id) return;
        // Never cache locked documents in memory to prevent plaintext flashes after relock.
        if (doc.isLocked) {
            this.deleteDocument(userId, doc.id);
            return;
        }
        const bucket = this.getBucket(userId, true);
        if (!bucket) return;
        const existing = bucket.get(doc.id);
        this.touch(bucket, doc.id, {
            ...existing,
            document: doc,
        });
    }

    getAttachments(
        userId: string,
        documentId: string,
    ): DocumentAssetDto[] | undefined {
        if (!documentId) return undefined;
        const bucket = this.getBucket(userId, false);
        const entry = bucket?.get(documentId);
        if (!bucket || !entry?.attachments) return undefined;
        this.touch(bucket, documentId, entry);
        return entry.attachments;
    }

    setAttachments(
        userId: string,
        documentId: string,
        items: DocumentAssetDto[],
    ): void {
        if (!userId || !documentId) return;
        const bucket = this.getBucket(userId, true);
        if (!bucket) return;
        const existing = bucket.get(documentId);
        this.touch(bucket, documentId, {
            ...existing,
            attachments: [...items],
        });
    }

    upsertAttachment(
        userId: string,
        documentId: string,
        asset: DocumentAssetDto,
    ): void {
        if (!userId || !documentId) return;
        const bucket = this.getBucket(userId, true);
        if (!bucket) return;
        const existing = bucket.get(documentId);
        const prev = existing?.attachments ?? [];
        const next = [asset, ...prev.filter((item) => item.assetId !== asset.assetId)];
        this.touch(bucket, documentId, {
            ...existing,
            attachments: next,
        });
    }

    removeAttachment(
        userId: string,
        documentId: string,
        assetId: string,
    ): void {
        if (!userId || !documentId || !assetId) return;
        const bucket = this.getBucket(userId, false);
        const existing = bucket?.get(documentId);
        if (!bucket || !existing?.attachments) return;
        this.touch(bucket, documentId, {
            ...existing,
            attachments: existing.attachments.filter((item) =>
                item.assetId !== assetId
            ),
        });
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
