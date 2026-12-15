import { and, eq, isNull, or, sql } from "drizzle-orm";
import type { DatabaseStore, SearchDatabase } from "../../db/database.ts";
import { aiConversations, aiTemporaryLeases } from "../../db/ai-schema.ts";
import type { ActiveStreamTracker } from "./active-stream-tracker.ts";
import { AiServiceError } from "./errors.ts";

export const TEMP_LEASE_TTL_MS = 30 * 60 * 1000;

export interface AiTemporaryLeaseServiceDeps {
    store: DatabaseStore;
    now: () => number;
    activeStreams: ActiveStreamTracker;
}

export class AiTemporaryLeaseService {
    readonly #store: DatabaseStore;
    readonly #now: () => number;
    readonly #activeStreams: ActiveStreamTracker;
    #cleanupTimer?: ReturnType<typeof setInterval>;
    #cleanupInFlight?: Promise<void>;

    constructor(deps: AiTemporaryLeaseServiceDeps) {
        this.#store = deps.store;
        this.#now = deps.now;
        this.#activeStreams = deps.activeStreams;
    }

    startTemporaryCleanup(): void {
        if (this.#cleanupTimer) return;
        this.#cleanupTimer = setInterval(() => {
            if (this.#cleanupInFlight) return;
            this.#cleanupInFlight = this.purgeExpiredTemporaryConversations()
                .then(() => {})
                .catch((error) =>
                    console.error("AI temporary cleanup failed", error)
                )
                .finally(() => {
                    this.#cleanupInFlight = undefined;
                });
        }, 5 * 60 * 1000);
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
        await this.#store.run(async (db) => {
            if (!this.#activeStreams.release(conversationId)) {
                return;
            }
            await db.delete(aiConversations).where(and(
                eq(aiConversations.id, conversationId),
                eq(aiConversations.historyEnabled, false),
                eq(aiConversations.temporaryDeletePending, true),
                sql`not exists (select 1 from ai_temporary_leases l where l.conversation_id = ${aiConversations.id} and l.released = 0 and l.expires_at > ${this.#now()})`,
            )).run();
        });
    }

    async #temporaryConversation(
        db: SearchDatabase,
        userId: string,
        id: string,
    ) {
        const [conversation] = await db.select().from(aiConversations).where(
            and(
                eq(aiConversations.id, id),
                eq(aiConversations.userId, userId),
                eq(aiConversations.historyEnabled, false),
                isNull(aiConversations.deletedAt),
            ),
        ).limit(1).all();
        if (!conversation) throw new AiServiceError("临时对话不存在", 404);
        return conversation;
    }

    async acquireTemporaryLease(userId: string, conversationId: string) {
        return await this.#store.nativeTransaction((db) => {
            const conversation = db.prepare(`select id from ai_conversations
                where id = ? and user_id = ? and history_enabled = 0 and deleted_at is null limit 1`)
                .all(conversationId, userId);
            if (!conversation.length) {
                throw new AiServiceError("临时对话不存在", 404);
            }
            const lease = {
                id: crypto.randomUUID(),
                expiresAt: this.#now() + TEMP_LEASE_TTL_MS,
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
            )
                .run(conversationId);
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
            const [lease] = await db.select().from(aiTemporaryLeases).where(and(
                eq(aiTemporaryLeases.id, leaseId),
                eq(aiTemporaryLeases.conversationId, conversationId),
                eq(aiTemporaryLeases.userId, userId),
                eq(aiTemporaryLeases.released, false),
            )).limit(1).all();
            if (!lease || lease.expiresAt <= this.#now()) {
                throw new AiServiceError(
                    "临时对话状态已过期，请刷新或新建对话",
                    404,
                );
            }
            const expiresAt = this.#now() + TEMP_LEASE_TTL_MS;
            await db.update(aiTemporaryLeases).set({ claimed: true, expiresAt })
                .where(eq(aiTemporaryLeases.id, leaseId)).run();
            return { id: leaseId, expiresAt };
        });
    }

    async purgeTemporaryConversation(
        userId: string,
        conversationId: string,
        leaseId?: string,
    ): Promise<void> {
        await this.#store.nativeTransaction((db) => {
            const conv = db.prepare(`select id from ai_conversations
                where id = ? and user_id = ? and history_enabled = 0 limit 1`)
                .all(conversationId, userId);
            if (!conv.length) {
                if (leaseId) throw new AiServiceError("临时对话不存在", 404);
                return;
            }
            if (leaseId) {
                const lease = db.prepare(`select id from ai_temporary_leases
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
            const protectedLease = db.prepare(
                `select id from ai_temporary_leases
                where conversation_id = ? and released = 0 and expires_at > ? limit 1`,
            )
                .all(conversationId, this.#now());
            if (!protectedLease.length) {
                if (this.#activeStreams.has(conversationId)) {
                    db.prepare(
                        "update ai_conversations set temporary_delete_pending = 1 where id = ?",
                    )
                        .run(conversationId);
                } else {
                    db.prepare("delete from ai_conversations where id = ?").run(
                        conversationId,
                    );
                }
            }
        });
    }

    async purgeExpiredTemporaryConversations(
        ttlMs = TEMP_LEASE_TTL_MS,
    ): Promise<number> {
        return await this.#store.run(async (db) => {
            const now = this.#now();
            const expired = await db.select({ id: aiConversations.id }).from(
                aiConversations,
            )
                .where(and(
                    eq(aiConversations.historyEnabled, false),
                    or(
                        eq(aiConversations.temporaryDeletePending, true),
                        sql`${aiConversations.updatedAt} + ${ttlMs} <= ${now}`,
                    ),
                    sql`not exists (select 1 from ai_temporary_leases l where l.conversation_id = ${aiConversations.id} and l.released = 0 and l.expires_at > ${now})`,
                )).all();
            let count = 0;
            for (const { id } of expired) {
                if (this.#activeStreams.has(id)) continue;
                await db.delete(aiConversations).where(
                    eq(aiConversations.id, id),
                ).run();
                count++;
            }
            return count;
        });
    }
}
