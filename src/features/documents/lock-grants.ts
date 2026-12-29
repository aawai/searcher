import { createHash } from "node:crypto";
import type { DocumentAutoLockPolicy } from "../../shared/documents.ts";

export interface DocumentLockGrant {
    readonly userId: string;
    readonly mode: DocumentAutoLockPolicy;
    readonly unlockedDocumentId: string | null;
    readonly unlockedAt: number;
    expiresAt: number;
}

const POLICY_TTL_MS: Record<DocumentAutoLockPolicy, number> = {
    on_leave: 10 * 60_000,
    idle_5m: 5 * 60_000,
    idle_10m: 10 * 60_000,
    idle_30m: 30 * 60_000,
};

export function hashLockSessionToken(token: string): string {
    return createHash("sha256").update(token).digest("hex");
}

export class DocumentLockGrantStore {
    readonly #grants = new Map<string, DocumentLockGrant & { epoch: string }>();
    readonly #now: () => number;
    readonly #maxEntries: number;

    constructor(
        now: () => number = () => Date.now(),
        maxEntries = 10_000,
    ) {
        this.#now = now;
        this.#maxEntries = Math.max(1, maxEntries);
    }

    #cleanup(currentTime: number): void {
        for (const [key, grant] of this.#grants.entries()) {
            if (grant.expiresAt <= currentTime) {
                this.#grants.delete(key);
            }
        }
    }

    #getValidGrant(sessionToken: string | undefined) {
        if (!sessionToken) return null;
        const key = hashLockSessionToken(sessionToken);
        const grant = this.#grants.get(key);
        if (!grant) return null;
        if (grant.expiresAt <= this.#now()) {
            this.#grants.delete(key);
            return null;
        }
        return grant;
    }

    grant(
        userId: string,
        sessionToken: string,
        mode: DocumentAutoLockPolicy,
        documentId?: string | null,
    ): DocumentLockGrant {
        const now = this.#now();
        const key = hashLockSessionToken(sessionToken);
        this.#grants.delete(key);
        if (this.#grants.size >= this.#maxEntries) {
            this.#cleanup(now);
        }
        while (this.#grants.size >= this.#maxEntries) {
            const oldestKey = this.#grants.keys().next().value;
            if (oldestKey === undefined) break;
            this.#grants.delete(oldestKey);
        }
        const entry: DocumentLockGrant = {
            userId,
            mode,
            unlockedDocumentId: mode === "on_leave"
                ? (documentId ?? null)
                : null,
            unlockedAt: now,
            expiresAt: now + POLICY_TTL_MS[mode],
        };
        this.#grants.set(key, { ...entry, epoch: crypto.randomUUID() });
        return { ...entry };
    }

    sessionEpoch(sessionToken: string | undefined): string | null {
        return this.#getValidGrant(sessionToken)?.epoch ?? null;
    }

    isUnlocked(
        userId: string,
        sessionToken: string | undefined,
        documentId?: string,
        options?: { touch?: boolean },
    ): boolean {
        const grant = this.#getValidGrant(sessionToken);
        if (!grant || grant.userId !== userId) return false;
        if (grant.mode === "on_leave") {
            if (!documentId || grant.unlockedDocumentId !== documentId) {
                return false;
            }
            return true;
        }
        if (options?.touch) {
            grant.expiresAt = this.#now() + POLICY_TTL_MS[grant.mode];
        }
        return true;
    }

    getStatus(
        userId: string,
        sessionToken: string | undefined,
    ): {
        unlocked: boolean;
        expiresAt: number | null;
        unlockedDocumentId: string | null;
    } {
        const grant = this.#getValidGrant(sessionToken);
        if (!grant || grant.userId !== userId) {
            return {
                unlocked: false,
                expiresAt: null,
                unlockedDocumentId: null,
            };
        }
        return {
            unlocked: true,
            expiresAt: grant.expiresAt,
            unlockedDocumentId: grant.unlockedDocumentId,
        };
    }

    revokeSession(sessionToken: string | undefined): void {
        if (!sessionToken) return;
        this.#grants.delete(hashLockSessionToken(sessionToken));
    }

    revokeUser(userId: string): void {
        for (const [key, grant] of this.#grants.entries()) {
            if (grant.userId === userId) {
                this.#grants.delete(key);
            }
        }
    }

    clearAll(): void {
        this.#grants.clear();
    }
}
