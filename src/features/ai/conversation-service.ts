import { and, desc, eq, isNull } from "drizzle-orm";
import type { DatabaseStore, SearchDatabase } from "../../db/database.ts";
import {
    aiConversations,
    aiMessages,
    aiTemporaryLeases,
} from "../../db/ai-schema.ts";
import type { AiBlobStore } from "../../internal/storage/binary-asset-store.ts";
import type {
    AiConversationDto,
    AiMessageDto,
    MessageContentPart,
} from "./types.ts";
import { AiServiceError } from "./errors.ts";

export interface AiConversationServiceDeps {
    store: DatabaseStore;
    now: () => number;
    getAiBlobs?: () => AiBlobStore;
}

export class AiConversationService {
    readonly #store: DatabaseStore;
    readonly #now: () => number;
    // Retained for parity across AI domain services; deleteConversation is soft-delete
    // so restored conversations keep their blobs intact.
    readonly #getAiBlobs?: () => AiBlobStore;

    constructor(deps: AiConversationServiceDeps) {
        this.#store = deps.store;
        this.#now = deps.now;
        this.#getAiBlobs = deps.getAiBlobs;
        void this.#getAiBlobs;
    }

    #toConversationDto(
        r: typeof aiConversations.$inferSelect,
    ): AiConversationDto {
        return {
            id: r.id,
            userId: r.userId,
            title: r.title,
            historyEnabled: r.historyEnabled,
            activeLeafMessageId: r.activeLeafMessageId,
            systemInstruction: r.systemInstruction,
            deletedAt: r.deletedAt,
            createdAt: r.createdAt,
            updatedAt: r.updatedAt,
        };
    }

    async requireConversation(
        db: SearchDatabase,
        userId: string,
        conversationId: string,
        options?: { includeDeleted?: boolean; notFoundMessage?: string },
    ): Promise<typeof aiConversations.$inferSelect> {
        const conditions = [
            eq(aiConversations.id, conversationId),
            eq(aiConversations.userId, userId),
        ];
        if (!options?.includeDeleted) {
            conditions.push(isNull(aiConversations.deletedAt));
        }
        const [conv] = await db.select().from(aiConversations)
            .where(and(...conditions)).limit(1).all();
        if (!conv) {
            throw new AiServiceError(
                options?.notFoundMessage ?? "对话不存在",
                404,
            );
        }
        return conv;
    }

    async listConversations(userId: string): Promise<AiConversationDto[]> {
        return await this.#store.run(async (db: SearchDatabase) => {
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
                .orderBy(desc(aiConversations.updatedAt))
                .all();

            return rows.map((r) => this.#toConversationDto(r));
        });
    }

    async getConversation(
        userId: string,
        conversationId: string,
    ): Promise<{
        conversation: AiConversationDto;
        messages: AiMessageDto[];
    }> {
        return await this.#store.run(async (db: SearchDatabase) => {
            const conv = await this.requireConversation(
                db,
                userId,
                conversationId,
                { notFoundMessage: "对话不存在或已删除" },
            );

            const msgs = await db
                .select()
                .from(aiMessages)
                .where(eq(aiMessages.conversationId, conversationId))
                .orderBy(aiMessages.createdAt)
                .all();

            return {
                conversation: this.#toConversationDto(conv),
                messages: msgs.map((m) => {
                    let parts: MessageContentPart[] | undefined;
                    if (m.partsJson) {
                        try {
                            const parsed = JSON.parse(m.partsJson);
                            if (Array.isArray(parsed)) {
                                parts = parsed.map((p: unknown) => {
                                    if (
                                        p &&
                                        typeof p === "object" &&
                                        "type" in p &&
                                        p.type === "attachment" &&
                                        "mimeType" in p &&
                                        typeof p.mimeType === "string" &&
                                        p.mimeType.toLowerCase().startsWith(
                                            "image/",
                                        )
                                    ) {
                                        const copy = {
                                            ...(p as Record<string, unknown>),
                                        };
                                        delete copy.data;
                                        return copy as unknown as MessageContentPart;
                                    }
                                    return p as MessageContentPart;
                                });
                            }
                        } catch {
                            // ignore parse error
                        }
                    }
                    return {
                        id: m.id,
                        conversationId: m.conversationId,
                        parentMessageId: m.parentMessageId,
                        role: m.role as AiMessageDto["role"],
                        content: m.content,
                        parts,
                        providerId: m.providerId,
                        modelId: m.modelId,
                        status: m.status as AiMessageDto["status"],
                        variantGroupId: m.variantGroupId,
                        inputTokens: m.inputTokens,
                        outputTokens: m.outputTokens,
                        createdAt: m.createdAt,
                    };
                }),
            };
        });
    }

    async renameConversation(
        userId: string,
        conversationId: string,
        title: string,
    ): Promise<AiConversationDto> {
        if (!title.trim()) {
            throw new AiServiceError("标题不能为空", 400);
        }
        return await this.updateConversation(userId, conversationId, { title });
    }

    async updateConversation(
        userId: string,
        conversationId: string,
        input: {
            title?: string;
            historyEnabled?: boolean;
            activeLeafMessageId?: string | null;
            systemInstruction?: string | null;
        },
    ): Promise<AiConversationDto> {
        return await this.#store.run(async (db: SearchDatabase) => {
            const conv = await this.requireConversation(
                db,
                userId,
                conversationId,
            );

            const now = this.#now();
            const setObj: Record<string, unknown> = { updatedAt: now };
            if (input.title !== undefined) {
                const trimmed = input.title.trim();
                if (!trimmed) throw new AiServiceError("标题不能为空", 400);
                setObj.title = trimmed;
            }
            const historyChanged = input.historyEnabled !== undefined &&
                input.historyEnabled !== conv.historyEnabled;
            if (input.historyEnabled !== undefined) {
                setObj.historyEnabled = input.historyEnabled;
                if (historyChanged) setObj.temporaryDeletePending = false;
            }
            if (input.activeLeafMessageId !== undefined) {
                setObj.activeLeafMessageId = input.activeLeafMessageId;
            }
            if (input.systemInstruction !== undefined) {
                setObj.systemInstruction = input.systemInstruction;
            }

            await db.update(aiConversations)
                .set(setObj)
                .where(eq(aiConversations.id, conversationId))
                .run();
            if (historyChanged) {
                await db.delete(aiTemporaryLeases).where(
                    eq(aiTemporaryLeases.conversationId, conversationId),
                ).run();
            }

            const [updated] = await db
                .select()
                .from(aiConversations)
                .where(eq(aiConversations.id, conversationId))
                .limit(1)
                .all();

            return this.#toConversationDto(updated);
        });
    }

    async searchConversationMessages(
        userId: string,
        conversationId: string,
        query: string,
    ): Promise<
        Array<{
            messageId: string;
            role: string;
            content: string;
            createdAt: number;
            matchSnippet: string;
        }>
    > {
        const trimmed = query.trim().toLowerCase();
        if (!trimmed) return [];

        return await this.#store.run(async (db: SearchDatabase) => {
            await this.requireConversation(db, userId, conversationId);

            const msgs = await db
                .select()
                .from(aiMessages)
                .where(eq(aiMessages.conversationId, conversationId))
                .orderBy(aiMessages.createdAt)
                .all();

            const results: Array<{
                messageId: string;
                role: string;
                content: string;
                createdAt: number;
                matchSnippet: string;
            }> = [];

            for (const m of msgs) {
                const idx = m.content.toLowerCase().indexOf(trimmed);
                if (idx >= 0) {
                    const start = Math.max(0, idx - 40);
                    const end = Math.min(
                        m.content.length,
                        idx + trimmed.length + 40,
                    );
                    const snippet = (start > 0 ? "..." : "") +
                        m.content.slice(start, end) +
                        (end < m.content.length ? "..." : "");
                    results.push({
                        messageId: m.id,
                        role: m.role,
                        content: m.content,
                        createdAt: m.createdAt,
                        matchSnippet: snippet,
                    });
                }
            }

            return results;
        });
    }

    async exportConversation(
        userId: string,
        conversationId: string,
        format: "markdown" | "json",
    ): Promise<{ filename: string; mimeType: string; content: string }> {
        const { conversation, messages } = await this.getConversation(
            userId,
            conversationId,
        );

        const safeTitle =
            conversation.title.replace(/[^\w\u4e00-\u9fa5-_]/g, "_") ||
            "conversation";

        if (format === "json") {
            return {
                filename: `${safeTitle}.json`,
                mimeType: "application/json; charset=utf-8",
                content: JSON.stringify({ conversation, messages }, null, 2),
            };
        }

        const msgMap = new Map(messages.map((m) => [m.id, m]));
        const path: AiMessageDto[] = [];
        let currId = conversation.activeLeafMessageId ??
            (messages.length > 0 ? messages[messages.length - 1].id : null);
        while (currId) {
            const m = msgMap.get(currId);
            if (!m) break;
            path.unshift(m);
            currId = m.parentMessageId;
        }

        const msgsToExport = path.length > 0 ? path : messages;

        let md = `# ${conversation.title}\n\n`;
        for (const m of msgsToExport) {
            const roleName = m.role === "user"
                ? "User"
                : m.role === "assistant"
                ? "Assistant"
                : "System";
            md += `### ${roleName}\n\n${m.content}\n\n`;
        }

        return {
            filename: `${safeTitle}.md`,
            mimeType: "text/markdown; charset=utf-8",
            content: md,
        };
    }

    async deleteConversation(
        userId: string,
        conversationId: string,
    ): Promise<void> {
        await this.#store.run(async (db: SearchDatabase) => {
            await this.requireConversation(db, userId, conversationId, {
                includeDeleted: true,
            });
            const now = this.#now();
            await db.update(aiConversations)
                .set({ deletedAt: now, updatedAt: now })
                .where(eq(aiConversations.id, conversationId))
                .run();
        });
    }

    async restoreConversation(
        userId: string,
        conversationId: string,
    ): Promise<AiConversationDto> {
        return await this.#store.run(async (db: SearchDatabase) => {
            const conv = await this.requireConversation(
                db,
                userId,
                conversationId,
                { includeDeleted: true },
            );
            const now = this.#now();
            await db.update(aiConversations)
                .set({ deletedAt: null, updatedAt: now })
                .where(eq(aiConversations.id, conversationId))
                .run();

            return this.#toConversationDto({
                ...conv,
                deletedAt: null,
                updatedAt: now,
            });
        });
    }
}
