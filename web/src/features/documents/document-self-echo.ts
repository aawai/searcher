export const SELF_ECHO_TTL_MS = 30_000;
export const SELF_ECHO_MAX_ENTRIES = 500;

export interface DocumentSelfEchoRegistryOptions {
    readonly maxEntries?: number;
    readonly ttlMs?: number;
    readonly now?: () => number;
}

const echoKey = (userId: string, documentId: string, version: number): string =>
    `${userId}\0${documentId}\0${version}`;

/**
 * Bounded TTL registry tracking `(userId, documentId, version)` commits
 * originated by this tab so matching SSE notifications can be skipped.
 */
export class DocumentSelfEchoRegistry {
    private readonly maxEntries: number;
    private readonly ttlMs: number;
    private readonly now: () => number;
    private readonly entries = new Map<string, number>();

    constructor(options: DocumentSelfEchoRegistryOptions = {}) {
        this.maxEntries = Math.max(1, options.maxEntries ?? SELF_ECHO_MAX_ENTRIES);
        this.ttlMs = Math.max(1, options.ttlMs ?? SELF_ECHO_TTL_MS);
        this.now = options.now ?? (() => Date.now());
    }

    private pruneExpired(currentTime: number): void {
        for (const [key, recordedAt] of this.entries) {
            if (currentTime - recordedAt > this.ttlMs) {
                this.entries.delete(key);
            } else {
                // Insertion-ordered map: once we hit a fresh entry, later entries are fresher.
                break;
            }
        }
    }

    record(userId: string, documentId: string, version: number): void {
        if (!userId || !documentId || !Number.isInteger(version) || version < 1) {
            return;
        }
        const currentTime = this.now();
        this.pruneExpired(currentTime);
        const key = echoKey(userId, documentId, version);
        this.entries.delete(key);
        this.entries.set(key, currentTime);
        while (this.entries.size > this.maxEntries) {
            const oldest = this.entries.keys().next().value;
            if (oldest === undefined) break;
            this.entries.delete(oldest);
        }
    }

    has(userId: string, documentId: string, version: number): boolean {
        if (!userId || !documentId || !Number.isInteger(version) || version < 1) {
            return false;
        }
        const key = echoKey(userId, documentId, version);
        const recordedAt = this.entries.get(key);
        if (recordedAt === undefined) return false;
        if (this.now() - recordedAt > this.ttlMs) {
            this.entries.delete(key);
            return false;
        }
        return true;
    }

    clearUser(userId: string): void {
        const prefix = `${userId}\0`;
        for (const key of this.entries.keys()) {
            if (key.startsWith(prefix)) this.entries.delete(key);
        }
    }

    clear(): void {
        this.entries.clear();
    }

    get size(): number {
        return this.entries.size;
    }
}

export const documentSelfEchoRegistry = new DocumentSelfEchoRegistry();
