import { and, eq, isNull } from "drizzle-orm";
import type { DatabaseStore, SearchDatabase } from "../../db/database.ts";
import { aiConversations, aiTemporaryLeases } from "../../db/ai-schema.ts";
import type { AiBlobStore } from "../../internal/storage/binary-asset-store.ts";
import type { ActiveStreamTracker } from "./active-stream-tracker.ts";
import { defaultAiBlobStore } from "./attachments.ts";
import { collectAiAssets } from "./asset-service.ts";
import { purgeConversationTasks, purgeUnleasedTasks } from "./task-state.ts";
import { AiServiceError } from "./errors.ts";

export const TEMP_LEASE_TTL_MS = 30 * 60 * 1000;

export interface AiTemporaryLeaseServiceDeps {
    store: DatabaseStore;
    now: () => number;
    activeStreams: ActiveStreamTracker;
    getAiBlobs?: () => AiBlobStore;
}

export class AiTemporaryLeaseService {
    readonly #store: DatabaseStore;
    readonly #now: () => number;
    readonly #activeStreams: ActiveStreamTracker;
    readonly #getAiBlobs: () => AiBlobStore;
    #cleanupTimer?: ReturnType<typeof setInterval>;
    #cleanupInFlight?: Promise<void>;

    constructor(deps: AiTemporaryLeaseServiceDeps) {
        this.#store = deps.store;
        this.#now = deps.now;
        this.#activeStreams = deps.activeStreams;
        const fallbackStore = deps.getAiBlobs
            ? undefined
            : defaultAiBlobStore(deps.store);
        this.#getAiBlobs = deps.getAiBlobs ?? (() => fallbackStore!);
    }

    startTemporaryCleanup(): void {
        if (this.#cleanupTimer) return;
        this.#cleanupTimer = setInterval(
            () => {
                if (this.#cleanupInFlight) return;
                this.#cleanupInFlight =
                    this.purgeExpiredTemporaryConversations()
                        .then(() => {})
                        .catch((error) =>
                            console.error("AI temporary cleanup failed", error),
                        )
                        .finally(() => {
                            this.#cleanupInFlight = undefined;
                        });
            },
            5 * 60 * 1000,
        );
    }

    async stopTemporaryCleanup(): Promise<void> {
        if (this.#cleanupTimer) clearInterval(this.#cleanupTimer);
        this.#cleanupTimer = undefined;
        await this.#cleanupInFlight;
    }

    /**
     * Releases a stream reference on `conversationId` inside the DB FIFO queue
     * and deletes the conversation if it was marked pending deletion with no
     * remaining active streams or valid temporary leases.
     */
    async finishStream(conversationId: string): Promise<void> {
        const deleted = await this.#store.nativeTransaction((db) => {
            if (!this.#activeStreams.release(conversationId)) return false;
            if (
                !db
                    .prepare(`SELECT 1 FROM ai_conversations c WHERE c.id=? AND history_enabled=0 AND temporary_delete_pending=1
                AND NOT EXISTS(SELECT 1 FROM ai_temporary_leases l WHERE l.conversation_id=c.id AND l.released=0 AND l.expires_at>?)`)
                    .get(conversationId, this.#now())
            )
                return false;
            purgeConversationTasks(db, conversationId);
            db.prepare("DELETE FROM ai_conversations WHERE id=?").run(
                conversationId,
            );
            return true;
        });
        if (deleted) await collectAiAssets(this.#store, this.#getAiBlobs());
    }

    async #temporaryConversation(
        db: SearchDatabase,
        userId: string,
        id: string,
    ) {
        const [conversation] = await db
            .select()
            .from(aiConversations)
            .where(
                and(
                    eq(aiConversations.id, id),
                    eq(aiConversations.userId, userId),
                    eq(aiConversations.historyEnabled, false),
                    isNull(aiConversations.deletedAt),
                ),
            )
            .limit(1)
            .all();
        if (!conversation) throw new AiServiceError("临时对话不存在", 404);
        return conversation;
    }

    async acquireTemporaryLease(userId: string, conversationId: string) {
        return await this.#store.nativeTransaction((db) => {
            const conversation = db
                .prepare(`select id from ai_conversations
                where id = ? and user_id = ? and history_enabled = 0 and deleted_at is null limit 1`)
                .all(conversationId, userId);
            if (!conversation.length) {
                throw new AiServiceError("临时对话不存在", 404);
            }
            const now = this.#now();
            // Opening a new tab cannot reinstate a previous task's lease.
            purgeUnleasedTasks(db, conversationId, now);
            const lease = {
                id: crypto.randomUUID(),
                expiresAt: now + TEMP_LEASE_TTL_MS,
            };
            db.prepare(`insert into ai_temporary_leases
                (id, conversation_id, user_id, expires_at, claimed, released)
                values (?, ?, ?, ?, 1, 0)`).run(
                lease.id,
                conversationId,
                userId,
                lease.expiresAt,
            );
            db.prepare(
                "update ai_conversations set temporary_delete_pending = 0 where id = ?",
            ).run(conversationId);
            return lease;
        });
    }

    async renewTemporaryLease(
        userId: string,
        conversationId: string,
        leaseId: string,
    ) {
        return await this.#store.run(async (db) => {
            await this.#temporaryConversation(db, userId, conversationId);
            const [lease] = await db
                .select()
                .from(aiTemporaryLeases)
                .where(
                    and(
                        eq(aiTemporaryLeases.id, leaseId),
                        eq(aiTemporaryLeases.conversationId, conversationId),
                        eq(aiTemporaryLeases.userId, userId),
                        eq(aiTemporaryLeases.released, false),
                    ),
                )
                .limit(1)
                .all();
            if (!lease || lease.expiresAt <= this.#now()) {
                throw new AiServiceError(
                    "临时对话状态已过期，请刷新或新建对话",
                    404,
                );
            }
            const expiresAt = this.#now() + TEMP_LEASE_TTL_MS;
            await db
                .update(aiTemporaryLeases)
                .set({ claimed: true, expiresAt })
                .where(eq(aiTemporaryLeases.id, leaseId))
                .run();
            return { id: leaseId, expiresAt };
        });
    }

    async purgeTemporaryConversation(
        userId: string,
        conversationId: string,
        leaseId?: string,
    ): Promise<void> {
        const deleted = await this.#store.nativeTransaction((db) => {
            const conv = db
                .prepare(`select id from ai_conversations
                where id = ? and user_id = ? and history_enabled = 0 limit 1`)
                .all(conversationId, userId);
            if (!conv.length) {
                if (leaseId) throw new AiServiceError("临时对话不存在", 404);
                return false;
            }
            if (leaseId) {
                const lease = db
                    .prepare(`select id from ai_temporary_leases
                    where id = ? and conversation_id = ? and user_id = ? limit 1`)
                    .all(leaseId, conversationId, userId);
                if (!lease.length) {
                    throw new AiServiceError(
                        "临时对话状态已过期，请刷新或新建对话",
                        404,
                    );
                }
                db.prepare(
                    "update ai_temporary_leases set released = 1 where id = ?",
                ).run(leaseId);
            } else {
                db.prepare(`update ai_temporary_leases set released = 1
                    where conversation_id = ? and claimed = 0`).run(
                    conversationId,
                );
            }
            const protectedLease = db
                .prepare(
                    `select id from ai_temporary_leases
                where conversation_id = ? and released = 0 and expires_at > ? limit 1`,
                )
                .all(conversationId, this.#now());
            if (!protectedLease.length) {
                purgeConversationTasks(db, conversationId);
                if (this.#activeStreams.has(conversationId)) {
                    db.prepare(
                        "update ai_conversations set temporary_delete_pending = 1 where id = ?",
                    ).run(conversationId);
                } else {
                    db.prepare("delete from ai_conversations where id = ?").run(
                        conversationId,
                    );
                    return true;
                }
            }
            return false;
        });
        if (deleted) await collectAiAssets(this.#store, this.#getAiBlobs());
    }

    async purgeExpiredTemporaryConversations(
        ttlMs = TEMP_LEASE_TTL_MS,
    ): Promise<number> {
        const count = await this.#store.nativeTransaction((db) => {
            const now = this.#now();
            const expired = db
                .prepare(`SELECT id FROM ai_conversations c WHERE history_enabled=0
                AND (temporary_delete_pending=1 OR updated_at<=?)
                AND NOT EXISTS(SELECT 1 FROM ai_temporary_leases l WHERE l.conversation_id=c.id AND l.released=0 AND l.expires_at>?)`)
                .all(now - ttlMs, now);
            const remove = db.prepare(
                "DELETE FROM ai_conversations WHERE id=?",
            );
            let count = 0;
            for (const row of expired) {
                const id = String(row.id);
                purgeConversationTasks(db, id);
                if (this.#activeStreams.has(id)) continue;
                remove.run(id);
                count++;
            }
            return count;
        });
        await collectAiAssets(this.#store, this.#getAiBlobs());
        return count;
    }
}
