import { and, asc, desc, eq, getTableColumns, inArray, isNull, sql } from "drizzle-orm";
import { DatabaseStore, type SearchDatabase } from "../../db/database.ts";
import {
    aiConversations,
    aiMessages,
    aiTemporaryLeases,
} from "../../db/ai-schema.ts";
import { aiSpaces, aiMemories } from "../../db/ai-space-schema.ts";
import {
    aiConversationContexts,
    aiDocumentSnapshots,
} from "../../db/ai-context-schema.ts";
import {
    assertBranchIdle,
    freezeUnresolvedTasks,
    hasActiveConversationTask,
    purgeConversationTasks,
    purgeUnleasedTasks,
} from "./task-state.ts";
import type {
    AiConversationDto,
    AiMessageDto,
    MessageContentPart,
    ConversationPatch,
} from "./types.ts";
import { projectMessage, projectTitle, visibleMessageText } from "@shared/ai/projection.ts";
import { readBackground } from "./context-references.ts";
import { AiServiceError } from "./errors.ts";
import { decodeInteraction, encodeInteraction } from "./chat-request.ts";
import { TEMP_LEASE_TTL_MS } from "./temporary-lease-service.ts";
import { publishAiChange } from "./ai-events.ts";
import { collectAiAssets } from "./asset-service.ts";
import type { AiBlobStore } from "../../internal/storage/binary-asset-store.ts";

export interface AiConversationServiceDeps {
    store: DatabaseStore;
    now: () => number;
    getAiBlobs: () => AiBlobStore;
}
type ConversationRow = typeof aiConversations.$inferSelect;
type MessageRow = typeof aiMessages.$inferSelect;
type Handle = Pick<SearchDatabase, "select">;
export interface ReadingWindow {
    anchor?: string;
    limit: number;
}
const visible = (userId: string, id: string) =>
    and(
        eq(aiConversations.id, id),
        eq(aiConversations.userId, userId),
        isNull(aiConversations.deletedAt),
    );

export function mainLeaf(
    active: string | null | undefined,
    messages: readonly Pick<AiMessageDto, "id" | "sideThreadId" | "status" | "role">[],
) {
    const eligible = (m: (typeof messages)[number]) =>
        !m.sideThreadId && m.status !== "streaming" && m.role !== "system";
    if (active && messages.some((m) => m.id === active && eligible(m)))
        return active;
    return messages.findLast(eligible)?.id;
}

async function conversationDto(
    db: Handle,
    r: ConversationRow,
): Promise<AiConversationDto> {
    const { temporaryDeletePending: _, interactionJson, ...fields } = r;
    const dto: AiConversationDto = fields;
    if (r.historyEnabled && interactionJson)
        dto.interaction = decodeInteraction(interactionJson);
    if (!r.titleManual && r.title.startsWith("<referenced_notes>")) {
        const [first] = await db
            .select({
                content: aiMessages.content,
                projection: aiMessages.projection,
            })
            .from(aiMessages)
            .where(
                and(
                    eq(aiMessages.conversationId, r.id),
                    eq(aiMessages.role, "user"),
                ),
            )
            .orderBy(aiMessages.createdAt, sql`rowid ASC`)
            .limit(1)
            .all();
        dto.title = projectTitle(
            r.title,
            false,
            first?.projection ?? projectMessage("user", first?.content ?? ""),
        );
    }
    return dto;
}

function includeRoutingContext(db: SearchDatabase, conversation: AiConversationDto, now: number) {
    const native = DatabaseStore.activeConnection(db);
    if (!native.prepare("SELECT 1 FROM ai_conversation_contexts WHERE conversation_id=?").get(conversation.id)) return;
    const { summary, references } = readBackground(native, conversation.userId, conversation.id, now);
    if (references.length)
        conversation.pinnedReferences = references.map(({ type, id, start }) => ({ type, id, start }));
    if (summary?.valid && !references.some(r => r.type === "message" && r.start !== undefined))
        conversation.summaryThroughId = summary.throughId;
}

// Return the decision without exposing task identifiers or payloads.
export function uncertainChatOutcome(userId: string) {
    return sql<boolean>`ai_messages.role = 'assistant' AND EXISTS (
        SELECT 1 FROM ai_tasks t
        WHERE t.id = ai_messages.task_id AND t.user_id = ${userId}
          AND t.conversation_id = ai_messages.conversation_id AND t.kind = 'chat'
          AND (t.status = 'unknown' OR EXISTS (
              SELECT 1 FROM ai_task_attempts a
              WHERE a.task_id = t.id AND a.user_id = t.user_id
                AND (a.status = 'unknown' OR a.receipt_conflict = 1)
          ))
    )`.mapWith(Boolean);
}

function messageDto(row: MessageRow & { uncertainOutcome?: boolean }): AiMessageDto {
    const {
        partsJson,
        contextJson,
        projection,
        taskId: _taskId,
        uncertainOutcome,
        ...message
    } = row;
    const dto: AiMessageDto = message;
    if (uncertainOutcome) dto.uncertainOutcome = true;
    if (projection != null && projection !== message.content)
        dto.projection = projection;
    if (partsJson) {
        let parsed: unknown;
        try {
            parsed = JSON.parse(partsJson);
        } catch {
            /* legacy messages retain their original text */
        }
        if (Array.isArray(parsed)) {
            dto.parts = parsed as MessageContentPart[];
            for (const part of dto.parts)
                if (
                    part?.type === "attachment" &&
                    part.mimeType?.toLowerCase().startsWith("image/")
                )
                    delete part.data;
        }
    }
    if (contextJson) dto.context = JSON.parse(contextJson);
    return dto;
}

function requireRevision(actual: number, expected: number | undefined) {
    if (expected !== actual)
        throw new AiServiceError(
            "对话已更新，请刷新后重试。未修改本次选择。",
            409,
        );
}

export class AiConversationService {
    readonly #store: DatabaseStore;
    readonly #now: () => number;
    readonly #getAiBlobs: () => AiBlobStore;
    constructor(deps: AiConversationServiceDeps) {
        this.#store = deps.store;
        this.#now = deps.now;
        this.#getAiBlobs = deps.getAiBlobs;
    }

    async requireConversation(
        db: Handle,
        userId: string,
        conversationId: string,
        options?: { includeDeleted?: boolean; notFoundMessage?: string },
    ): Promise<ConversationRow> {
        const [row] = await db
            .select()
            .from(aiConversations)
            .where(
                and(
                    eq(aiConversations.id, conversationId),
                    eq(aiConversations.userId, userId),
                    options?.includeDeleted
                        ? undefined
                        : isNull(aiConversations.deletedAt),
                ),
            )
            .limit(1)
            .all();
        if (!row)
            throw new AiServiceError(
                options?.notFoundMessage ?? "对话不存在",
                404,
            );
        return row;
    }

    async listConversations(userId: string): Promise<AiConversationDto[]> {
        return this.#store.read(async (db) => {
            const rows = await db
                .select()
                .from(aiConversations)
                .where(
                    and(
                        eq(aiConversations.userId, userId),
                        eq(aiConversations.historyEnabled, true),
                        isNull(aiConversations.deletedAt),
                    ),
                )
                .orderBy(
                    desc(aiConversations.pinnedAt),
                    desc(aiConversations.updatedAt),
                    desc(aiConversations.id),
                )
                .all();
            return Promise.all(rows.map((row) => conversationDto(db, row)));
        });
    }

    async getConversation(
        userId: string,
        conversationId: string,
        window?: ReadingWindow,
    ): Promise<{ conversation: AiConversationDto; messages: AiMessageDto[] }> {
        return this.#store.read(async (db) => {
            const row = await this.requireConversation(
                db,
                userId,
                conversationId,
                { notFoundMessage: "对话不存在或已删除" },
            );
            const conversation = await conversationDto(db, row);
            includeRoutingContext(db, conversation, this.#now());
            const scope = eq(aiMessages.conversationId, conversationId);
            const sort = [asc(aiMessages.createdAt), sql`rowid ASC`];
            const uncertainOutcome = uncertainChatOutcome(userId);
            if (!window) {
                const rows = await db
                    .select({ ...getTableColumns(aiMessages), uncertainOutcome })
                    .from(aiMessages)
                    .where(scope)
                    .orderBy(...sort)
                    .all();
                return { conversation, messages: rows.map(messageDto) };
            }
            const {
                id,
                parentMessageId,
                role,
                status,
                modelId,
                providerId,
                variantGroupId,
                createdAt,
                favoriteAt,
                excluded,
                sideThreadId,
            } = aiMessages;
            const topology = await db
                .select({
                    id,
                    parentMessageId,
                    role,
                    status,
                    modelId,
                    providerId,
                    variantGroupId,
                    createdAt,
                    favoriteAt,
                    excluded,
                    sideThreadId,
                    uncertainOutcome,
                    imageFailure: sql<boolean>`CASE WHEN ${status} IN ('failed','interrupted') AND ${aiMessages.taskId}=${id} THEN 1 ELSE 0 END`.mapWith(Boolean),
                    hasImageInput: sql<boolean>`CASE WHEN ${role}='user' AND json_valid(${aiMessages.partsJson}) THEN
                        EXISTS (SELECT 1 FROM json_each(${aiMessages.partsJson}) part
                            WHERE part.type='object' AND part.value->>'type'='attachment'
                                AND part.value->>'mimeType' GLOB 'image/*') ELSE 0 END`.mapWith(Boolean),
                })
                .from(aiMessages)
                .where(scope)
                .orderBy(...sort)
                .all();
            const map = new Map(topology.map((m) => [m.id, m]));
            if (window.anchor && !map.has(window.anchor))
                throw new AiServiceError("消息不存在", 404);
            const ids = new Set<string>();
            const activeBranchIds = new Set<string>();
            let branchCursor = mainLeaf(row.activeLeafMessageId, topology);
            while (
                branchCursor &&
                !activeBranchIds.has(branchCursor) &&
                map.has(branchCursor)
            ) {
                activeBranchIds.add(branchCursor);
                branchCursor = map.get(branchCursor)?.parentMessageId ?? undefined;
            }
            let cursor =
                window.anchor ?? mainLeaf(row.activeLeafMessageId, topology);
            while (
                cursor &&
                ids.size < window.limit &&
                !ids.has(cursor) &&
                map.has(cursor)
            ) {
                ids.add(cursor);
                cursor = map.get(cursor)?.parentMessageId ?? undefined;
            }
            if (topology.length <= window.limit)
                for (const m of topology) ids.add(m.id);
            if (window.anchor) {
                const i = topology.findIndex((m) => m.id === window.anchor);
                for (const m of topology.slice(
                    i,
                    i + Math.min(20, window.limit),
                ))
                    ids.add(m.id);
            }
            // Pending turns are not committed leaves. Always hydrate both halves,
            // including edits attached to an older image rather than the current leaf.
            let recentFailure = false;
            let afterLeaf = true;
            for (let i = topology.length - 1; i >= 0; i--) {
                const m = topology[i];
                if (m.id === row.activeLeafMessageId) afterLeaf = false;
                if (m.role !== "assistant") continue;
                const parentUser = m.parentMessageId
                    ? map.get(m.parentMessageId)
                    : undefined;
                if (m.status !== "streaming") {
                    if (!afterLeaf || recentFailure || m.sideThreadId ||
                        !(m.imageFailure || (m.uncertainOutcome && m.status !== "complete"))) continue;
                    const onBranch = !row.activeLeafMessageId
                        ? parentUser?.parentMessageId === null
                        : !!parentUser &&
                          (activeBranchIds.has(parentUser.id) ||
                              (parentUser.parentMessageId !== null &&
                                  activeBranchIds.has(parentUser.parentMessageId)));
                    if (!onBranch) continue;
                    recentFailure = true;
                }
                ids.add(m.id);
                if (parentUser) ids.add(parentUser.id);
            }
            const loaded = ids.size
                ? await db
                      .select()
                      .from(aiMessages)
                      .where(and(scope, inArray(aiMessages.id, [...ids])))
                      .all()
                : [];
            const byId = new Map(loaded.map((r) => [r.id, messageDto(r)]));
            return {
                conversation,
                messages: topology.map((row) => {
                    const message = byId.get(row.id);
                    if (message) {
                        if (row.uncertainOutcome) message.uncertainOutcome = true;
                        return message;
                    }
                    const { imageFailure: _imageFailure, ...placeholder } = row;
                    return {
                        ...placeholder,
                        conversationId,
                        content: "",
                        unloaded: true,
                        inputTokens: null,
                        outputTokens: null,
                    };
                }),
            };
        });
    }

    async renameConversation(
        userId: string,
        conversationId: string,
        title: string,
    ) {
        return this.updateConversation(userId, conversationId, { title });
    }

    async updateConversation(
        userId: string,
        id: string,
        input: ConversationPatch,
    ): Promise<AiConversationDto> {
        const result = await this.#store.run((db) =>
            db.transaction(async (tx) => {
                const row = await this.requireConversation(tx, userId, id);
                const now = this.#now();
                const changes: Partial<ConversationRow> = {};
                const history = input.historyEnabled ?? row.historyEnabled;
                const historyChanged = history !== row.historyEnabled;
                const moving =
                    input.spaceId !== undefined &&
                    input.spaceId !== row.spaceId;
                const changingScope = historyChanged || moving;
                if (input.spaceId && (!row.historyEnabled || !history))
                    throw new AiServiceError(
                        "请先将临时对话保存为独立对话，再移入空间。",
                        409,
                    );
                if (input.title !== undefined) {
                    if (!input.title.trim())
                        throw new AiServiceError("标题不能为空", 400);
                    changes.title = input.title.trim();
                    changes.titleManual = true;
                    changes.updatedAt = now;
                }
                if (input.activeLeafMessageId !== undefined) {
                    requireRevision(
                        row.branchRevision,
                        input.expectedBranchRevision,
                    );
                    if (input.expectedRevision !== undefined) {
                        requireRevision(row.revision, input.expectedRevision);
                        // A task can start after the preview without advancing either revision.
                        assertBranchIdle(DatabaseStore.activeConnection(db), userId, id);
                    }
                    if (input.activeLeafMessageId !== null) {
                        const [target] = await tx
                            .select({
                                id: aiMessages.id,
                                status: aiMessages.status,
                                side: aiMessages.sideThreadId,
                            })
                            .from(aiMessages)
                            .where(
                                and(
                                    eq(
                                        aiMessages.id,
                                        input.activeLeafMessageId,
                                    ),
                                    eq(aiMessages.conversationId, id),
                                ),
                            )
                            .limit(1)
                            .all();
                        if (!target)
                            throw new AiServiceError("消息不存在", 404);
                        if (target.status === "streaming" || target.side)
                            throw new AiServiceError(
                                "请等待生成结束，或先将旁支结论带回。",
                                409,
                            );
                    }
                    changes.activeLeafMessageId = input.activeLeafMessageId;
                    changes.branchRevision = row.branchRevision + 1;
                    changes.updatedAt = now;
                    await tx
                        .update(aiConversationContexts)
                        .set({ summaryJson: null })
                        .where(eq(aiConversationContexts.conversationId, id))
                        .run();
                }
                if (changingScope || input.systemInstruction !== undefined || input.interaction !== undefined) {
                    requireRevision(row.revision, input.expectedRevision);
                    changes.revision = row.revision + 1;
                    changes.updatedAt = now;
                    if (input.systemInstruction !== undefined)
                        changes.systemInstruction = input.systemInstruction;
                }
                if (input.interaction !== undefined) {
                    if (!history || !row.historyEnabled)
                        throw new AiServiceError("临时对话不保存模型和工具偏好。", 409);
                    changes.interactionJson = encodeInteraction(input.interaction);
                    const pk = input.interaction.modelPk;
                    if (pk && !DatabaseStore.activeConnection(db).prepare(
                        `SELECT 1 FROM ai_models m JOIN ai_providers p ON p.id=m.provider_id
                         WHERE m.id=? AND p.enabled=1 AND m.enabled=1 AND m.visible_to_users=1
                         AND m.supports_text=1 AND m.supports_streaming=1
                         AND (p.scope='system' OR (p.scope='user' AND p.owner_user_id=?))`,
                    ).get(pk, userId))
                        throw new AiServiceError("对话模型不可用，请重新选择。", 409);
                }
                if (changingScope) {
                    const native = DatabaseStore.activeConnection(db);
                    freezeUnresolvedTasks(native, userId, { conversationId: id });
                    if (input.spaceId) {
                        const [space] = await tx
                            .select({ revision: aiSpaces.revision })
                            .from(aiSpaces)
                            .where(
                                and(
                                    eq(aiSpaces.userId, userId),
                                    eq(aiSpaces.id, input.spaceId),
                                    isNull(aiSpaces.deletedAt),
                                ),
                            )
                            .limit(1)
                            .all();
                        if (!space) throw new AiServiceError("空间不存在", 404);
                        requireRevision(
                            space.revision,
                            input.expectedSpaceRevision,
                        );
                    }
                    if (!row.historyEnabled) purgeUnleasedTasks(native, id, now);
                    changes.spaceId = history ? (input.spaceId ?? null) : null;
                    await tx
                        .delete(aiConversationContexts)
                        .where(eq(aiConversationContexts.conversationId, id))
                        .run();
                    await tx
                        .delete(aiDocumentSnapshots)
                        .where(eq(aiDocumentSnapshots.conversationId, id))
                        .run();
                }
                let lease: AiConversationDto["temporaryLease"];
                if (historyChanged) {
                    changes.historyEnabled = history;
                    changes.interactionJson = null;
                    changes.temporaryDeletePending = false;
                    await tx
                        .delete(aiTemporaryLeases)
                        .where(eq(aiTemporaryLeases.conversationId, id))
                        .run();
                    if (!history) {
                        if (!input.confirmTemporary)
                            throw new AiServiceError(
                                "转为临时对话会移除历史、收藏、空间关联和本机草稿，请确认。",
                                409,
                            );
                        // Settled first-turn tasks otherwise keep a second copy until retention expires.
                        DatabaseStore.activeConnection(db).prepare(
                            `UPDATE ai_tasks SET payload_json=json_remove(payload_json,'$.interaction')
                             WHERE conversation_id=? AND user_id=? AND kind='chat'
                             AND json_type(payload_json,'$.interaction') IS NOT NULL`,
                        ).run(id, userId);
                        changes.closedAt =
                            changes.favoriteAt =
                            changes.archivedAt =
                            changes.pinnedAt =
                                null;
                        await tx
                            .update(aiMessages)
                            .set({ favoriteAt: null })
                            .where(eq(aiMessages.conversationId, id))
                            .run();
                        await tx
                            .delete(aiMemories)
                            .where(
                                and(
                                    eq(aiMemories.userId, userId),
                                    sql`(${aiMemories.sourceConversationId}=${id} OR ${aiMemories.conversationId}=${id})`,
                                ),
                            )
                            .run();
                        lease = {
                            id: crypto.randomUUID(),
                            expiresAt: now + TEMP_LEASE_TTL_MS,
                        };
                        await tx
                            .insert(aiTemporaryLeases)
                            .values({ ...lease, userId, conversationId: id })
                            .run();
                    }
                }
                for (const key of [
                    "pinned",
                    "archived",
                    "favorite",
                    "closed",
                ] as const) {
                    if (input[key] === undefined) continue;
                    if (!history)
                        throw new AiServiceError(
                            "临时对话不会保留历史标记。",
                            409,
                        );
                    // Navigation may race the first task event. Recheck in this write transaction.
                    if (key === "closed" && input.closed &&
                        hasActiveConversationTask(DatabaseStore.activeConnection(db), userId, id)) continue;
                    changes[`${key}At`] = input[key] ? now : null;
                }
                if (!Object.keys(changes).length)
                    return conversationDto(tx, row);
                const [updated] = await tx
                    .update(aiConversations)
                    .set(changes)
                    .where(
                        and(
                            visible(userId, id),
                            eq(aiConversations.revision, row.revision),
                            eq(
                                aiConversations.branchRevision,
                                row.branchRevision,
                            ),
                        ),
                    )
                    .returning()
                    .all();
                if (!updated)
                    throw new AiServiceError("对话已变化，请刷新后重试。", 409);
                const dto = await conversationDto(tx, updated);
                if (input.activeLeafMessageId !== undefined) includeRoutingContext(db, dto, now);
                if (lease) dto.temporaryLease = lease;
                return dto;
            }),
        );
        publishAiChange(userId, "conversation", id, result.revision);
        return result;
    }

    async updateMessage(
        userId: string,
        id: string,
        messageId: string,
        input: {
            favorite?: boolean;
            excluded?: boolean;
            expectedRevision?: number;
        },
    ) {
        const result = await this.#store.run((db) =>
            db.transaction(async (tx) => {
                const conv = await this.requireConversation(tx, userId, id);
                if (input.favorite !== undefined && !conv.historyEnabled)
                    throw new AiServiceError("请先保存为普通对话再收藏。", 409);
                if (input.excluded !== undefined)
                    requireRevision(conv.revision, input.expectedRevision);
                if (
                    input.favorite === undefined &&
                    input.excluded === undefined
                )
                    throw new AiServiceError("请选择操作");
                const [message] = await tx
                    .update(aiMessages)
                    .set({
                        favoriteAt:
                            input.favorite === undefined
                                ? undefined
                                : input.favorite
                                  ? this.#now()
                                  : null,
                        excluded: input.excluded,
                    })
                    .where(
                        and(
                            eq(aiMessages.conversationId, id),
                            eq(aiMessages.id, messageId),
                        ),
                    )
                    .returning()
                    .all();
                if (!message) throw new AiServiceError("消息不存在", 404);
                if (input.excluded !== undefined)
                    await tx
                        .update(aiConversations)
                        .set({ revision: conv.revision + 1 })
                        .where(visible(userId, id))
                        .run();
                const dto = messageDto(message);
                if (message.role === "assistant" && message.taskId) {
                    const [outcome] = await tx.select({ uncertain: uncertainChatOutcome(userId) })
                        .from(aiMessages).where(eq(aiMessages.id, message.id)).all();
                    if (outcome?.uncertain) dto.uncertainOutcome = true;
                }
                return dto;
            }),
        );
        publishAiChange(userId, "conversation", id);
        return result;
    }

    async discardSideThread(userId: string, id: string, thread: string) {
        await this.#store.run((db) =>
            db.transaction(async (tx) => {
                await this.requireConversation(tx, userId, id);
                const scope = and(
                    eq(aiMessages.conversationId, id),
                    eq(aiMessages.sideThreadId, thread),
                );
                const rows = await tx
                    .select({ id: aiMessages.id, status: aiMessages.status })
                    .from(aiMessages)
                    .where(scope)
                    .all();
                if (!rows.length) throw new AiServiceError("旁支不存在", 404);
                if (rows.some((r) => r.status === "streaming"))
                    throw new AiServiceError("请先停止旁支生成。", 409);
                await tx.delete(aiMessages).where(scope).run();
                await tx
                    .update(aiConversations)
                    .set({ revision: sql`${aiConversations.revision}+1` })
                    .where(visible(userId, id))
                    .run();
            }),
        );
        await collectAiAssets(this.#store, this.#getAiBlobs());
        publishAiChange(userId, "conversation", id);
    }

    async searchConversationMessages(
        userId: string,
        conversationId: string,
        query: string,
    ) {
        const term = query.trim().toLowerCase();
        return this.#store.read(async (db) => {
            await this.requireConversation(db, userId, conversationId);
            if (!term) return [];
            const { id, role, content, projection, createdAt } = aiMessages;
            const rows = await db
                .select({ id, role, content, projection, createdAt })
                .from(aiMessages)
                .where(eq(aiMessages.conversationId, conversationId))
                .orderBy(createdAt)
                .all();
            return rows.flatMap((m) => {
                const text = visibleMessageText(m);
                const i = text.toLowerCase().indexOf(term);
                if (i < 0) return [];
                const start = Math.max(0, i - 40),
                    end = Math.min(text.length, i + term.length + 40);
                return [
                    {
                        messageId: m.id,
                        role: m.role,
                        content: text,
                        createdAt: m.createdAt,
                        matchSnippet:
                            (start ? "..." : "") +
                            text.slice(start, end) +
                            (end < text.length ? "..." : ""),
                    },
                ];
            });
        });
    }

    async exportConversation(
        userId: string,
        conversationId: string,
        format: "markdown" | "json",
    ) {
        const { conversation, messages } = await this.getConversation(
            userId,
            conversationId,
        );
        const safeTitle =
            conversation.title.replace(/[^\w\u4e00-\u9fa5-_]/g, "_") ||
            "conversation";
        // Never export raw tool responses, inline attachments or revoked reference snapshots.
        for (const m of messages) {
            m.content = visibleMessageText(m);
            delete m.projection;
            if (m.parts)
                m.parts = m.parts.filter(
                    (p) =>
                        p.type === "metrics" ||
                        p.type === "image-result" ||
                        p.type === "image-deleted" ||
                        p.type === "image-proposal" ||
                        p.type === "research-report",
                );
            delete m.context;
        }
        if (format === "json")
            return {
                filename: `${safeTitle}.json`,
                mimeType: "application/json; charset=utf-8",
                content: JSON.stringify({ conversation, messages }, null, 2),
            };
        const byId = new Map(messages.map((m) => [m.id, m]));
        const path: AiMessageDto[] = [];
        let cursor = mainLeaf(conversation.activeLeafMessageId, messages);
        while (cursor && byId.has(cursor)) {
            const m = byId.get(cursor)!;
            path.push(m);
            byId.delete(cursor);
            cursor = m.parentMessageId ?? undefined;
        }
        const md = path
            .reverse()
            .map(
                (m) =>
                    `### ${m.role === "user" ? "User" : m.role === "assistant" ? "Assistant" : "System"}\n\n${m.content}\n\n`,
            )
            .join("");
        return {
            filename: `${safeTitle}.md`,
            mimeType: "text/markdown; charset=utf-8",
            content: `# ${conversation.title}\n\n${md}`,
        };
    }

    async #setDeleted(userId: string, id: string, deleted: boolean) {
        const now = this.#now();
        const dto = await this.#store.run((db) =>
            db.transaction(async (tx) => {
                const [row] = await tx
                    .update(aiConversations)
                    .set({
                        deletedAt: deleted ? now : null,
                        updatedAt: now,
                        revision: sql`${aiConversations.revision}+1`,
                        closedAt: null,
                    })
                    .where(
                        and(
                            eq(aiConversations.id, id),
                            eq(aiConversations.userId, userId),
                        ),
                    )
                    .returning()
                    .all();
                if (!row) throw new AiServiceError("对话不存在", 404);
                if (deleted) purgeConversationTasks(DatabaseStore.activeConnection(db), id);
                return conversationDto(tx, row);
            }),
        );
        publishAiChange(userId, "conversation", id, dto.revision);
        return dto;
    }
    async deleteConversation(userId: string, id: string) {
        await this.#setDeleted(userId, id, true);
    }
    restoreConversation(userId: string, id: string) {
        return this.#setDeleted(userId, id, false);
    }
}
