import { and, desc, eq, isNull, ne, or, sql } from "drizzle-orm";
import type { HomeContinueDto } from "@shared/contracts.ts";
import type { DatabaseStore } from "../../db/database.ts";
import { documents } from "../../db/schema.ts";
import { aiConversations, aiMessages } from "../../db/ai-schema.ts";
import { LOCKED_DOCUMENT_FALLBACK_TITLE } from "@shared/documents.ts";
import { documentDisplayTitle } from "../documents/markdown.ts";

export class HomeService {
    private readonly store: DatabaseStore;

    constructor(store: DatabaseStore) {
        this.store = store;
    }

    async getContinue(userId: string): Promise<HomeContinueDto> {
        const { document, conversation } = await this.store.read(
            async (db) => {
                const [document] = await db.select({
                    id: documents.id,
                    title: documents.title,
                    displayTitle: documents.displayTitle,
                    metaSynced: documents.metaSynced,
                    isLocked: documents.isLocked,
                    body: sql<
                        string
                    >`CASE WHEN ${documents.isLocked} = 0 AND ${documents.metaSynced} = 0 AND (${documents.title} IS NULL OR trim(${documents.title}) = '') THEN substr(${documents.currentBody}, 1, 4096) ELSE '' END`,
                    updatedAt: documents.updatedAt,
                }).from(documents).where(
                    and(
                        eq(documents.userId, userId),
                        isNull(documents.deletedAt),
                        ne(documents.kind, "inbox"),
                    ),
                )
                    .orderBy(desc(documents.updatedAt)).limit(1).all();
                const [conversation] = await db.select({
                    id: aiConversations.id,
                    title: aiConversations.title,
                    updatedAt: aiConversations.updatedAt,
                }).from(aiConversations).innerJoin(
                    aiMessages,
                    and(
                        eq(aiMessages.id, aiConversations.activeLeafMessageId),
                        eq(aiMessages.conversationId, aiConversations.id),
                    ),
                ).where(and(
                    eq(aiConversations.userId, userId),
                    eq(aiConversations.historyEnabled, true),
                    isNull(aiConversations.deletedAt),
                    or(
                        ne(aiMessages.role, "assistant"),
                        ne(aiMessages.status, "complete"),
                    ),
                )).orderBy(desc(aiConversations.updatedAt)).limit(1).all();
                return { document, conversation };
            },
        );
        return {
            document: document
                ? {
                    id: document.id,
                    displayTitle: document.isLocked
                        ? (document.title?.trim() ||
                            LOCKED_DOCUMENT_FALLBACK_TITLE)
                        : document.metaSynced === 1
                        ? document.displayTitle
                        : documentDisplayTitle(document.title, document.body),
                    updatedAt: document.updatedAt,
                }
                : null,
            conversation: conversation ?? null,
        };
    }
}
