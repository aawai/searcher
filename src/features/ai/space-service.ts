import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { and, desc, eq, isNull, isNotNull, ne, or, sql } from "drizzle-orm";
import { DatabaseStore, type SearchDatabase } from "../../db/database.ts";
import { ReplayAccess } from "./replay-access.ts";
import { aiSearchEntries as entries } from "../../db/ai-search-schema.ts";
import {
    aiSpaces as spaces,
    aiMemories as memories,
} from "../../db/ai-space-schema.ts";
import {
    aiConversations as conversations,
    aiMessages as messages,
} from "../../db/ai-schema.ts";
import type {
    AiMemory,
    AiSpace,
    MemoryChange,
    MemoryDraft,
    SpaceChange,
    SpaceContext,
    SpaceSummary,
    SpaceRemovalImpact,
    SpaceHistoryHit,
} from "../../shared/ai/spaces.ts";
import { memoryTopicKey } from "@shared/ai/spaces.ts";
import type { MessageContext } from "@shared/ai/context.ts";
import { projectTitle } from "@shared/ai/projection.ts";
import { AiServiceError } from "./errors.ts";
import { freezeUnresolvedTasks } from "./task-state.ts";
import { releaseSpaceSources } from "./source-service.ts";
import { publishAiChange } from "./ai-events.ts";

function missing(): never {
    throw new AiServiceError("内容不存在", 404);
}
function checkRevision(actual: number, expected?: number) {
    if (expected !== undefined && expected !== actual)
        throw new AiServiceError("内容已变更，请刷新后重试", 409);
}
function digest(value: string) {
    return createHash("sha256").update(value).digest("hex");
}
const spaceFields = {
    id: spaces.id,
    name: spaces.name,
    instruction: spaces.instruction,
    historySearch: spaces.historySearch,
    toolPreference: spaces.toolPreference,
    revision: spaces.revision,
    createdAt: spaces.createdAt,
    updatedAt: spaces.updatedAt,
};
export async function requireSpace(
    db: SearchDatabase,
    userId: string,
    id: string,
    expectedRevision?: number,
): Promise<AiSpace> {
    const [row] = await db
        .select(spaceFields)
        .from(spaces)
        .where(
            and(
                eq(spaces.userId, userId),
                eq(spaces.id, id),
                isNull(spaces.deletedAt),
            ),
        )
        .all();
    if (!row) missing();
    checkRevision(row.revision, expectedRevision);
    return row;
}
export function requireSpaceNative(
    db: DatabaseSync,
    userId: string,
    id: string,
    expectedRevision?: number,
): AiSpace {
    const row = db
        .prepare(
            "SELECT id,name,instruction,history_search as historySearch,tool_preference as toolPreference,revision,created_at as createdAt,updated_at as updatedAt FROM ai_spaces WHERE id=? AND user_id=? AND deleted_at IS NULL",
        )
        .get(id, userId);
    if (!row) missing();
    checkRevision(Number(row.revision), expectedRevision);
    return { ...row, historySearch: Boolean(row.historySearch) } as AiSpace;
}
function ownedHistory(userId: string) {
    return and(
        eq(conversations.userId, userId),
        eq(conversations.historyEnabled, true),
        isNull(conversations.deletedAt),
    );
}
// Only candidates reach ReplayAccess; the SQL projection alone never grants reuse.
const authorizedProjection = `(ai_messages.status='complete' AND ai_messages.excluded=0
    AND ai_messages.side_thread_id IS NULL AND ai_messages.role IN ('user','assistant')
    AND (ai_messages.context_json IS NULL OR json_valid(ai_messages.context_json)))`;
function validProjection() {
    return sql.raw(authorizedProjection);
}
function visibleEntry() {
    return and(
        eq(entries.userId, conversations.userId),
        eq(entries.conversationId, conversations.id),
        eq(entries.messageId, messages.id),
        isNotNull(entries.body),
        ne(entries.body, ""),
    );
}
function invalidateSummaries(
    db: DatabaseSync,
    userId: string,
    spaceId?: string | null,
    conversationId?: string | null,
) {
    db.prepare(
        "UPDATE ai_conversation_contexts SET summary_json=NULL WHERE summary_json IS NOT NULL AND conversation_id IN (SELECT id FROM ai_conversations WHERE user_id=? AND (? IS NULL OR space_id=?) AND (? IS NULL OR id=?))",
    ).run(
        userId,
        spaceId ?? null,
        spaceId ?? null,
        conversationId ?? null,
        conversationId ?? null,
    );
}
function requireConversationNative(
    db: DatabaseSync,
    userId: string,
    id: string,
) {
    const row = db
        .prepare(
            "SELECT space_id FROM ai_conversations WHERE id=? AND user_id=? AND deleted_at IS NULL AND history_enabled=1",
        )
        .get(id, userId);
    if (!row) missing();
    return row.space_id as string | null;
}
function sourceNative(
    db: DatabaseSync,
    userId: string,
    messageId: string,
    access = new ReplayAccess(db, userId, undefined, { sameSpace: true }),
) {
    const source = db
        .prepare(`SELECT e.body AS projection,ai_conversations.id,ai_conversations.space_id,ai_messages.context_json,ai_messages.role FROM ai_messages JOIN ai_conversations ON ai_conversations.id=ai_messages.conversation_id JOIN ai_search_entries e ON e.user_id=ai_conversations.user_id AND e.conversation_id=ai_conversations.id AND e.message_id=ai_messages.id
       WHERE ai_messages.id=? AND ai_conversations.user_id=? AND ai_conversations.deleted_at IS NULL AND ai_conversations.history_enabled=1
       AND ${authorizedProjection} AND e.body IS NOT NULL AND e.body!=''`)
        .get(messageId, userId);
    if (!source || !access.permits(messageId)) missing();
    return {
        conversationId: String(source.id),
        spaceId: source.space_id as string | null,
        digest: digest(String(source.projection)),
        context:
            source.role === "assistant" && source.context_json
                ? (JSON.parse(String(source.context_json)) as MessageContext)
                : null,
    };
}
/** Replaying a previous answer cannot outlive its original history grants. */
export function checkHistoryAnchors(
    db: DatabaseSync,
    userId: string,
    spaceId: string | null,
    context: Pick<MessageContext, "historyIds" | "historyAnchors" | "memories">,
) {
    if (!context.historyIds?.length) return;
    if (!spaceId || !requireSpaceNative(db, userId, spaceId).historySearch)
        missing();
    const access = new ReplayAccess(db, userId, undefined, {
        memories: context.memories,
        sameSpace: true,
    });
    for (const id of context.historyIds) {
        const anchor = context.historyAnchors?.find((a) => a.messageId === id);
        if (!anchor) missing();
        const source = sourceNative(db, userId, id, access);
        if (
            source.conversationId !== anchor.conversationId ||
            source.digest !== anchor.digest ||
            source.spaceId !== spaceId ||
            source.context?.historyIds?.length ||
            source.context?.memories?.some(
                (m) =>
                    !context.memories?.some(
                        (v) => v.id === m.id && v.revision === m.revision,
                    ),
            )
        )
            missing();
    }
}
export function validateMemoryScope({ scope, spaceId, conversationId }: Pick<
    MemoryDraft, "scope" | "spaceId" | "conversationId"
>) {
    if (
        (scope === "space") !== !!spaceId ||
        (scope === "conversation") !== !!conversationId
    )
        throw new AiServiceError("请选择记忆范围");
}
function topicConflict(
    db: DatabaseSync,
    userId: string,
    spaceId: string | null,
    conversationId: string | null,
    topic: string,
    now: number,
    exceptId?: string,
) {
    const key = memoryTopicKey(topic);
    return db
        .prepare(
            "SELECT id,topic,revision FROM ai_memories WHERE user_id=? AND space_id IS ? AND conversation_id IS ? AND enabled=1 AND (expires_at IS NULL OR expires_at>?)",
        )
        .iterate(userId, spaceId, conversationId, now)
        .find((row) => row.id !== exceptId && memoryTopicKey(String(row.topic)) === key);
}
export function activeMemoryVersions(
    db: DatabaseSync,
    userId: string,
    spaceId: string | null,
    conversationId: string | null,
    now: number,
): { id: string; revision: number }[] {
    if (spaceId) requireSpaceNative(db, userId, spaceId);
    if (conversationId) {
        const branch = db
            .prepare(
                "SELECT space_id,history_enabled FROM ai_conversations WHERE user_id=? AND id=? AND deleted_at IS NULL",
            )
            .get(userId, conversationId);
        if (!branch || branch.space_id !== spaceId) missing();
        if (!branch.history_enabled) return [];
    }
    const rows = db
        .prepare(`SELECT a.id,a.revision,a.source_message_id,a.source_digest,e.body FROM ai_memories a
        LEFT JOIN ai_conversations ON ai_conversations.id=a.source_conversation_id AND ai_conversations.user_id=a.user_id
        AND ai_conversations.history_enabled=1 AND ai_conversations.deleted_at IS NULL AND (a.space_id IS NULL OR ai_conversations.space_id=a.space_id)
        LEFT JOIN ai_messages ON ai_messages.id=a.source_message_id AND ai_messages.conversation_id=ai_conversations.id AND ${authorizedProjection}
        LEFT JOIN ai_search_entries e ON e.user_id=a.user_id AND e.conversation_id=ai_conversations.id AND e.message_id=ai_messages.id
        WHERE a.user_id=? AND a.enabled=1 AND (a.expires_at IS NULL OR a.expires_at>?)
        AND (a.scope='global' OR a.space_id=? OR a.conversation_id=?) ORDER BY a.id`)
        .all(userId, now, spaceId, conversationId);
    const access = new ReplayAccess(db, userId, undefined, {
        now: () => now,
        sameSpace: true,
    });
    return rows.flatMap((row) =>
        !row.source_message_id ||
        (row.body &&
            digest(String(row.body)) === row.source_digest &&
            access.permits(String(row.source_message_id)))
            ? [{ id: String(row.id), revision: Number(row.revision) }]
            : [],
    );
}
function checkExpiry(expiresAt: number | null | undefined, now: number) {
    if (expiresAt != null && expiresAt <= now)
        throw new AiServiceError("有效期必须晚于当前时间");
}

function removalImpact(
    db: DatabaseSync,
    userId: string,
    id: string,
    expectedRevision?: number,
): SpaceRemovalImpact {
    const space = requireSpaceNative(db, userId, id, expectedRevision);
    const hash = createHash("sha256").update(
        JSON.stringify([id, space.revision]),
    );
    function capture(sql: string) {
        hash.update("|");
        let count = 0;
        for (const row of db.prepare(sql).iterate(userId, id)) {
            hash.update(JSON.stringify(row));
            count++;
        }
        return count;
    }
    const conversationCount = capture(
        "SELECT id,revision FROM ai_conversations WHERE user_id=? AND space_id=? AND deleted_at IS NULL AND history_enabled=1 ORDER BY id",
    );
    const memoryCount = capture(
        "SELECT id,revision FROM ai_memories WHERE user_id=? AND space_id=? ORDER BY id",
    );
    const sourceCount = capture(
        "SELECT id,revision,current_id,pending_id FROM ai_sources WHERE user_id=? AND space_id=? ORDER BY id",
    );
    return {
        name: space.name,
        revision: space.revision,
        conversationCount,
        memoryCount,
        sourceCount,
        token: hash.digest("hex"),
    };
}
export class AiSpaceService {
    readonly store: DatabaseStore;
    readonly now: () => number;
    constructor(store: DatabaseStore, now: () => number = Date.now) {
        this.store = store;
        this.now = now;
    }
    list(userId: string): Promise<SpaceSummary[]> {
        return this.store.read((db) =>
            db
                .select({
                    ...spaceFields,
                    conversationCount: sql<number>`(SELECT count(*) FROM ai_conversations c WHERE c.user_id=${userId} AND c.space_id=ai_spaces.id AND c.deleted_at IS NULL AND c.history_enabled=1)`,
                    sourceCount: sql<number>`(SELECT count(*) FROM ai_sources s WHERE s.user_id=${userId} AND s.space_id=ai_spaces.id)`,
                    memoryCount: sql<number>`(SELECT count(*) FROM ai_memories m WHERE m.user_id=${userId} AND m.space_id=ai_spaces.id)`,
                })
                .from(spaces)
                .where(and(eq(spaces.userId, userId), isNull(spaces.deletedAt)))
                .orderBy(desc(spaces.updatedAt), spaces.id)
                .all(),
        );
    }
    async create(
        userId: string,
        input: { name: string; instruction?: string },
    ) {
        const id = randomUUID(),
            now = this.now();
        const result = await this.store.nativeTransaction((db) => {
            db.prepare(
                "INSERT INTO ai_spaces(id,user_id,name,instruction,created_at,updated_at) VALUES(?,?,?,?,?,?)",
            ).run(id, userId, input.name, input.instruction ?? "", now, now);
            return requireSpaceNative(db, userId, id);
        });
        publishAiChange(userId, "space", id, result.revision);
        return result;
    }
    async update(
        userId: string,
        id: string,
        expectedRevision: number,
        change: SpaceChange,
    ) {
        const result = await this.store.nativeTransaction((db) => {
            const previous = requireSpaceNative(
                db,
                userId,
                id,
                expectedRevision,
            );
            invalidateSummaries(db, userId, id);
            db.prepare(
                "UPDATE ai_spaces SET name=?,instruction=?,history_search=?,tool_preference=?,revision=revision+1,updated_at=? WHERE id=? AND user_id=?",
            ).run(
                change.name ?? previous.name,
                change.instruction ?? previous.instruction,
                Number(change.historySearch ?? previous.historySearch),
                change.toolPreference ?? previous.toolPreference,
                this.now(),
                id,
                userId,
            );
            return requireSpaceNative(db, userId, id);
        });
        publishAiChange(userId, "space", id, result.revision);
        return result;
    }
    impact(userId: string, id: string) {
        return this.store.nativeTransaction((db) =>
            removalImpact(db, userId, id),
        );
    }
    async remove(
        userId: string,
        id: string,
        expectedRevision: number,
        token: string,
    ) {
        const { detached, sourceCount } = await this.store.nativeTransaction(
            (db) => {
                const impact = removalImpact(db, userId, id, expectedRevision);
                if (impact.token !== token)
                    throw new AiServiceError(
                        "空间内容已变更，请重新查看删除影响",
                        409,
                    );
                freezeUnresolvedTasks(db, userId, { spaceId: id });
                db.prepare(
                    "DELETE FROM ai_purpose_defaults WHERE user_id=? AND space_id=?",
                ).run(userId, id);
                if (impact.sourceCount) releaseSpaceSources(db, userId, id);
                db.prepare(
                    "DELETE FROM ai_memories WHERE user_id=? AND space_id=?",
                ).run(userId, id);

                const now = this.now();
                db.prepare(
                    "UPDATE ai_spaces SET deleted_at=?,updated_at=?,revision=revision+1,instruction='',history_search=0 WHERE id=? AND user_id=?",
                ).run(now, now, id, userId);
                const detached = db
                    .prepare(
                        "UPDATE ai_conversations SET space_id=NULL,revision=revision+1 WHERE user_id=? AND space_id=? AND deleted_at IS NULL RETURNING id,revision",
                    )
                    .all(userId, id);
                db.prepare(
                    "UPDATE ai_conversations SET space_id=NULL,revision=revision+1 WHERE user_id=? AND space_id=? AND deleted_at IS NOT NULL",
                ).run(userId, id);
                return { detached, sourceCount: impact.sourceCount };
            },
        );
        publishAiChange(userId, "space", id, expectedRevision + 1);
        for (const row of detached)
            publishAiChange(
                userId,
                "conversation",
                String(row.id),
                Number(row.revision),
            );
        return { detached: detached.length, sourceCount };
    }
    conversations(userId: string, id: string) {
        return this.store.read(async (db) => {
            await requireSpace(db, userId, id);
            return db
                .select({
                    id: conversations.id,
                    title: conversations.title,
                    titleManual: conversations.titleManual,
                    updatedAt: conversations.updatedAt,
                })
                .from(conversations)
                .where(and(ownedHistory(userId), eq(conversations.spaceId, id)))
                .orderBy(desc(conversations.updatedAt), conversations.id)
                .all()
                .then((rows) =>
                    rows.map(({ titleManual, ...item }) => ({
                        ...item,
                        title: projectTitle(item.title, titleManual),
                    })),
                );
        });
    }
    listMemories(userId: string, spaceId?: string, conversationId?: string) {
        return this.store.read(async (db) => {
            await checkScope(db, userId, spaceId, conversationId);
            return readMemories(
                db,
                userId,
                spaceId,
                conversationId,
                this.now(),
                false,
            );
        });
    }
    decisions(userId: string, spaceId: string) {
        return this.store.read(async (db) => {
            await requireSpace(db, userId, spaceId);
            const access = new ReplayAccess(
                DatabaseStore.activeConnection(db),
                userId,
                undefined,
                { now: this.now, sameSpace: true },
            );
            return db
                .select({
                    id: memories.id,
                    topic: memories.topic,
                    content: memories.content,
                    conversationId: conversations.id,
                    title: conversations.title,
                    titleManual: conversations.titleManual,
                    sourceMessageId: memories.sourceMessageId,
                    digest: memories.sourceDigest,
                    projection: entries.body,
                })
                .from(memories)
                .innerJoin(
                    conversations,
                    and(
                        eq(conversations.id, memories.conversationId),
                        ownedHistory(userId),
                        eq(conversations.spaceId, spaceId),
                    ),
                )
                .leftJoin(
                    messages,
                    and(
                        eq(messages.id, memories.sourceMessageId),
                        eq(messages.conversationId, conversations.id),
                        validProjection(),
                    ),
                )
                .leftJoin(entries, visibleEntry())
                .where(
                    and(
                        eq(memories.userId, userId),
                        eq(memories.scope, "conversation"),
                        eq(memories.enabled, true),
                        or(
                            isNull(memories.expiresAt),
                            sql`${memories.expiresAt}>${this.now()}`,
                        ),
                    ),
                )
                .orderBy(desc(memories.confirmedAt), memories.id)
                .all()
                .then((rows) =>
                    rows.flatMap(
                        ({ digest: hash, projection, titleManual, ...item }) =>
                            !item.sourceMessageId ||
                            (projection &&
                                digest(projection) === hash &&
                                access.permits(item.sourceMessageId))
                                ? [
                                      {
                                          ...item,
                                          title: projectTitle(
                                              item.title,
                                              titleManual,
                                          ),
                                      },
                                  ]
                                : [],
                    ),
                );
        });
    }
    async memoryConflict(
        userId: string,
        topic: string,
        spaceId: string | null,
        conversationId: string | null,
    ) {
        return this.store.nativeTransaction((db) => {
            if (spaceId) requireSpaceNative(db, userId, spaceId);
            if (conversationId) requireConversationNative(db, userId, conversationId);
            const row = topicConflict(
                db, userId, spaceId, conversationId, topic, this.now(),
            );
            // Never return the original topic or any source-derived fields.
            return {
                conflict: row ? { id: String(row.id), revision: Number(row.revision) } : null,
            };
        });
    }
    async remember(userId: string, input: MemoryDraft) {
        const id = randomUUID(),
            now = this.now();
        await this.store.nativeTransaction((db) => {
            const {
                scope,
                spaceId = null,
                conversationId = null,
                sourceMessageId = null,
            } = input;
            validateMemoryScope(input);
            if (spaceId) requireSpaceNative(db, userId, spaceId);
            if (conversationId)
                requireConversationNative(db, userId, conversationId);
            const source = sourceMessageId
                ? sourceNative(db, userId, sourceMessageId)
                : null;
            if (
                source &&
                ((spaceId && spaceId !== source.spaceId) ||
                    (conversationId &&
                        conversationId !== source.conversationId))
            )
                missing();
            checkExpiry(input.expiresAt, now);
            invalidateSummaries(db, userId, spaceId, conversationId);
            const topic = input.topic.normalize("NFKC").trim();
            const conflict = topicConflict(
                db, userId, spaceId, conversationId, topic, now,
            );
            if (input.replace) {
                if (!conflict || conflict.id !== input.replace.id)
                    throw new AiServiceError("原记忆已变更，请重新比较", 409);
                const result = db
                    .prepare(
                        "DELETE FROM ai_memories WHERE id=? AND user_id=? AND revision=?",
                    )
                    .run(input.replace.id, userId, input.replace.revision);
                if (!result.changes)
                    throw new AiServiceError("原记忆已变更，请重新比较", 409);
                if (
                    sourceMessageId &&
                    !new ReplayAccess(db, userId, undefined, {
                        sameSpace: true,
                        now: () => now,
                    }).permits(sourceMessageId)
                )
                    throw new AiServiceError(
                        "来源回答依赖原记忆，请手动纠正原记忆或改用独立来源。",
                        409,
                    );
            } else if (conflict)
                throw new AiServiceError(
                    "此范围已有同主题记忆，请比较后替换或改用其他范围",
                    409,
                );
            db.prepare(
                "INSERT INTO ai_memories(id,user_id,scope,space_id,conversation_id,topic,content,source_conversation_id,source_message_id,source_digest,confirmed_at,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            ).run(
                id,
                userId,
                scope,
                spaceId,
                conversationId,
                topic,
                input.content,
                source?.conversationId ?? null,
                sourceMessageId,
                source?.digest ?? null,
                now,
                input.expiresAt ?? null,
            );
        });
        publishAiChange(userId, "memory", id, 1);
        return { id };
    }
    async changeMemory(
        userId: string,
        id: string,
        change: MemoryChange | null,
        expectedRevision: number,
        spaceId?: string,
    ) {
        await this.store.nativeTransaction((db) => {
            const row = db
                .prepare("SELECT * FROM ai_memories WHERE id=? AND user_id=?")
                .get(id, userId);
            if (!row || (spaceId && row.space_id !== spaceId)) missing();
            if (row.space_id)
                requireSpaceNative(db, userId, String(row.space_id));
            if (row.conversation_id)
                requireConversationNative(
                    db,
                    userId,
                    String(row.conversation_id),
                );
            checkRevision(Number(row.revision), expectedRevision);
            invalidateSummaries(
                db,
                userId,
                row.space_id as string | null,
                row.conversation_id as string | null,
            );
            if (!change) {
                db.prepare(
                    "DELETE FROM ai_memories WHERE user_id=? AND id=?",
                ).run(userId, id);
                return;
            }
            const now = this.now();
            const expires =
                change.expiresAt === undefined
                    ? row.expires_at
                    : change.expiresAt;
            const enabled = change.enabled ?? Boolean(row.enabled);
            if (enabled) {
                checkExpiry(expires === null ? null : Number(expires), now);
                if (row.source_message_id) {
                    const source = sourceNative(
                        db,
                        userId,
                        String(row.source_message_id),
                    );
                    if (
                        source.digest !== row.source_digest ||
                        (row.space_id && row.space_id !== source.spaceId)
                    )
                        missing();
                }
                if (
                    topicConflict(
                        db,
                        userId,
                        row.space_id as string | null,
                        row.conversation_id as string | null,
                        String(row.topic),
                        now,
                        id,
                    )
                )
                    throw new AiServiceError(
                        "此范围已有同主题记忆，请先停用旧记忆",
                        409,
                    );
            }
            db.prepare(
                "UPDATE ai_memories SET content=?,expires_at=?,enabled=?,confirmed_at=?,revision=revision+1 WHERE id=? AND user_id=?",
            ).run(
                change.content ?? row.content,
                expires,
                Number(enabled),
                now,
                id,
                userId,
            );
        });
        publishAiChange(userId, "memory", id, expectedRevision + 1);
        return { id };
    }
}

async function checkScope(
    db: SearchDatabase,
    userId: string,
    spaceId?: string | null,
    conversationId?: string | null,
    expectedRevision?: number,
) {
    if (conversationId) {
        const [row] = await db
            .select({ spaceId: conversations.spaceId })
            .from(conversations)
            .where(
                and(ownedHistory(userId), eq(conversations.id, conversationId)),
            )
            .all();
        if (!row || row.spaceId !== (spaceId ?? null)) missing();
    }
    return spaceId ? requireSpace(db, userId, spaceId, expectedRevision) : null;
}
async function readMemories(
    db: SearchDatabase,
    userId: string,
    spaceId: string | null | undefined,
    conversationId: string | null | undefined,
    now: number,
    activeOnly: boolean,
    excludeMemoryIds?: readonly string[],
): Promise<AiMemory[]> {
    const rows = await db
        .select({
            memory: memories,
            projection: entries.body,
            sourceSpace: conversations.spaceId,
            sourceId: conversations.id,
        })
        .from(memories)
        .leftJoin(
            conversations,
            and(
                eq(conversations.id, memories.sourceConversationId),
                ownedHistory(userId),
            ),
        )
        .leftJoin(
            messages,
            and(
                eq(messages.id, memories.sourceMessageId),
                eq(messages.conversationId, conversations.id),
                validProjection(),
            ),
        )
        .leftJoin(entries, visibleEntry())
        .where(
            and(
                eq(memories.userId, userId),
                or(
                    eq(memories.scope, "global"),
                    spaceId ? eq(memories.spaceId, spaceId) : undefined,
                    conversationId
                        ? eq(memories.conversationId, conversationId)
                        : undefined,
                ),
                activeOnly
                    ? and(
                          eq(memories.enabled, true),
                          or(
                              isNull(memories.expiresAt),
                              sql`${memories.expiresAt} > ${now}`,
                          ),
                      )
                    : undefined,
            ),
        )
        .orderBy(desc(memories.confirmedAt), memories.id)
        .all();
    const access = new ReplayAccess(
        DatabaseStore.activeConnection(db),
        userId,
        undefined,
        {
            now: () => now,
            excludeMemoryIds,
            sameSpace: true,
        },
    );
    const result: AiMemory[] = [];
    for (const { memory, projection, sourceId, sourceSpace } of rows) {
        const { userId: _owner, sourceDigest, ...item } = memory;
        const invalid =
            memory.sourceMessageId &&
            (!sourceId ||
                !projection ||
                digest(projection) !== sourceDigest ||
                !access.permits(memory.sourceMessageId) ||
                (memory.spaceId && sourceSpace !== memory.spaceId));
        if (invalid) {
            if (!activeOnly)
                result.push({
                    ...item,
                    topic: "来源失效",
                    content: "",
                    sourceMessageId: null,
                    sourceConversationId: null,
                    status: "unavailable",
                });
            continue;
        }
        result.push({
            ...item,
            status: !item.enabled
                ? "disabled"
                : item.expiresAt !== null && item.expiresAt <= now
                  ? "expired"
                  : "active",
        });
    }
    return result;
}
const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
async function searchHistory(
    db: SearchDatabase,
    userId: string,
    spaceId: string,
    conversationId: string | null | undefined,
    query: string,
    selected: AiMemory[],
    now: number,
    omittedIds?: readonly string[],
    excerpts?: ReadonlySet<string>,
): Promise<SpaceHistoryHit[]> {
    const words = new Set<string>();
    for (const token of segmenter.segment(query.slice(0, 2048).toLowerCase())) {
        if (token.isWordLike && token.segment.length > 1)
            words.add(token.segment);
        if (words.size === 8) break;
    }
    const terms = words.size ? [...words] : query.trim() ? [query.trim()] : [];
    if (!terms.length) return [];
    const allowed = JSON.stringify(
        selected.map((item) => [item.id, item.revision]),
    );
    // Do not reintroduce omitted or corrected facts through an earlier reply.
    // Replies synthesizing other history would require a transitive authorization.
    const reusable = sql`(${messages.role}='user' OR ${messages.contextJson} IS NULL OR CASE WHEN json_valid(${messages.contextJson}) THEN
        coalesce(json_array_length(${messages.contextJson},'$.historyIds'),0)=0
        AND NOT EXISTS (SELECT 1 FROM json_each(${messages.contextJson},'$.memories') used
          WHERE NOT EXISTS(SELECT 1 FROM json_each(${allowed}) allowed
          WHERE allowed.value->>0=used.value->>'id' AND allowed.value->>1=used.value->>'revision'))
        ELSE 0 END)`;
    const positions = terms.map(
        (term) => sql`instr(lower(${entries.body}),${term.slice(0, 100)})`,
    );
    const score = sql`(${sql.join(
        positions.map((p) => sql`(${p}>0)`),
        sql` + `,
    )})`;
    const pos = sql`coalesce(${sql.join(
        positions.map((p) => sql`nullif(${p},0)`),
        sql`,`,
    )},1)`;
    const access = new ReplayAccess(
        DatabaseStore.activeConnection(db),
        userId,
        undefined,
        {
            memories: selected,
            omittedIds,
            now: () => now,
            sameSpace: true,
        },
    );
    const allowedConversation = omittedIds?.length
        ? sql`${conversations.id} NOT IN (SELECT value FROM json_each(${JSON.stringify(omittedIds)}))`
        : undefined;
    const allowedMessage = excerpts?.size
        ? sql`${messages.id} NOT IN (SELECT value FROM json_each(${JSON.stringify([...excerpts])}))`
        : undefined;
    const page = (offset: number) =>
        db
            .select({
                conversationId: conversations.id,
                messageId: messages.id,
                body: entries.body,
                text: sql<string>`substr(${entries.body},max(1,${pos}-80),480)`,
            })
            .from(conversations)
            .innerJoin(messages, eq(messages.conversationId, conversations.id))
            .innerJoin(entries, visibleEntry())
            .innerJoin(
                spaces,
                and(
                    eq(spaces.id, conversations.spaceId),
                    eq(spaces.userId, userId),
                    isNull(spaces.deletedAt),
                    eq(spaces.historySearch, true),
                ),
            )
            .where(
                and(
                    ownedHistory(userId),
                    eq(conversations.spaceId, spaceId),
                    conversationId
                        ? ne(conversations.id, conversationId)
                        : undefined,
                    allowedConversation,
                    allowedMessage,
                    validProjection(),
                    reusable,
                    sql`${score}>0`,
                ),
            )
            .orderBy(desc(score), desc(messages.createdAt), messages.id)
            .limit(20)
            .offset(offset)
            .all();
    const hits: SpaceHistoryHit[] = [];
    for (let offset = 0; ; offset += 20) {
        const rows = await page(offset);
        for (const { body, ...hit } of rows) {
            if (access.permits(hit.messageId))
                hits.push({ ...hit, digest: digest(body!) });
            if (hits.length === 5) return hits;
        }
        if (rows.length < 20) return hits;
    }
}
export async function resolveSpaceContext(
    db: SearchDatabase,
    userId: string,
    options: {
        spaceId?: string | null;
        conversationId?: string | null;
        omitConversationId?: string;
        omittedIds?: readonly string[];
        excerpts?: ReadonlySet<string>;
        expectedSpaceRevision?: number;
        query?: string;
        excludeMemoryIds?: string[];
        strict?: boolean;
        now?: number;
    },
): Promise<SpaceContext> {
    const { spaceId, conversationId, expectedSpaceRevision, query, strict } =
        options;
    const space = await checkScope(
        db,
        userId,
        spaceId,
        conversationId,
        expectedSpaceRevision,
    );
    const excluded = new Set(options.excludeMemoryIds);
    const selected = strict
        ? []
        : (
              await readMemories(
                  db,
                  userId,
                  spaceId,
                  conversationId,
                  options.now ?? Date.now(),
                  true,
                  options.excludeMemoryIds,
              )
          ).filter((m) =>
              !excluded.has(m.id) &&
              (!m.sourceMessageId || !options.excerpts?.has(m.sourceMessageId)),
          );
    const history =
        !strict && space?.historySearch && query
            ? await searchHistory(
                  db,
                  userId,
                  space.id,
                  options.omitConversationId ?? conversationId,
                  query,
                  selected,
                  options.now ?? Date.now(),
                  options.omittedIds,
                  options.excerpts,
              )
            : [];
    const fingerprint = digest(
        JSON.stringify([
            userId,
            space?.id,
            space?.revision,
            conversationId,
            strict ?? false,
            selected.map((m) => [m.id, m.revision]),
            history,
        ]),
    );
    return {
        space: strict ? null : space,
        memories: selected,
        history,
        fingerprint,
    };
}
export async function markMemoriesUsed(
    store: DatabaseStore,
    userId: string,
    items: AiMemory[],
) {
    if (!items.length) return;
    await store.nativeTransaction((db) => {
        const statement = db.prepare(
            "UPDATE ai_memories SET last_used_at=? WHERE user_id=? AND id=? AND revision=? AND enabled=1 AND (expires_at IS NULL OR expires_at>?)",
        );
        const now = Date.now();
        for (const item of items)
            statement.run(now, userId, item.id, item.revision, now);
    });
}
