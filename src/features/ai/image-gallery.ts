import type { DatabaseSync } from "node:sqlite";
import type { DatabaseStore } from "../../db/database.ts";
import type {
    GalleryItem,
    GalleryPage,
} from "../../shared/ai/image-studio.ts";
import type { MessageContentPart } from "./types.ts";
import { releaseAsset } from "./asset-service.ts";
import { projectMessage } from "../../shared/ai/projection.ts";
import { requireImage, missing } from "./image-store.ts";
import { AiServiceError } from "./errors.ts";
import { aiImages as i } from "../../db/ai-image-schema.ts";
import { aiConversations as c } from "../../db/ai-schema.ts";
import { and, desc, eq, gte, isNull, lt, or, sql } from "drizzle-orm";

interface GalleryQuery {
    q?: string;
    from?: number;
    to?: number;
    model?: string;
    conversation?: string;
    spaceId?: string;
    cursor?: string;
}
export async function readGallery(
    store: DatabaseStore,
    userId: string,
    q: GalleryQuery,
): Promise<GalleryPage> {
    const where = and(
        eq(i.userId, userId),
        eq(c.userId, userId),
        eq(c.historyEnabled, true),
        isNull(c.deletedAt),
        eq(c.temporaryDeletePending, false),
        q.from !== undefined ? gte(i.createdAt, q.from) : undefined,
        q.to !== undefined ? lt(i.createdAt, q.to) : undefined,
        q.q
            ? or(
                  sql`instr(lower(${i.prompt}),lower(${q.q}))>0`,
                  sql`instr(lower(${c.title}),lower(${q.q}))>0`,
              )
            : undefined,
        q.model
            ? sql`instr(lower(${i.modelId}),lower(${q.model}))>0`
            : undefined,
        q.conversation
            ? or(
                  eq(c.id, q.conversation),
                  sql`instr(lower(${c.title}),lower(${q.conversation}))>0`,
              )
            : undefined,
        q.spaceId ? eq(c.spaceId, q.spaceId) : undefined,
    );
    const [stamp, id] = q.cursor?.split(":") ?? [];
    if (q.cursor && (!Number.isSafeInteger(Number(stamp)) || !id))
        throw new AiServiceError("分页位置无效");
    const after = q.cursor
        ? or(
              lt(i.createdAt, Number(stamp)),
              and(eq(i.createdAt, Number(stamp)), lt(i.id, id)),
          )
        : undefined;
    return store.read(async (db) => {
        const [stats] = await db
            .select({
                total: sql<number>`count(*)`,
                bytes: sql<number>`coalesce(sum(${i.bytes}),0)`,
            })
            .from(i)
            .innerJoin(c, eq(i.conversationId, c.id))
            .where(where)
            .all();
        const rows = await db
            .select({
                imageId: i.id,
                assetId: i.assetId,
                sourceId: i.sourceId,
                prompt: i.prompt,
                modelPk: i.modelPk,
                modelId: i.modelId,
                providerName: i.providerName,
                size: i.size,
                mimeType: i.mimeType,
                position: i.position,
                taskId: i.taskId,
                bytes: i.bytes,
                conversationId: c.id,
                messageId: i.messageId,
                createdAt: i.createdAt,
                title: c.title,
            })
            .from(i)
            .innerJoin(c, eq(i.conversationId, c.id))
            .where(and(where, after))
            .orderBy(desc(i.createdAt), desc(i.id))
            .limit(25)
            .all();
        const last = rows[23];
        const items: GalleryItem[] = rows
            .slice(0, 24)
            .map((row) => ({ ...row, type: "image-result" }));
        return {
            ...stats,
            items,
            next: rows.length > 24 ? last.createdAt + ":" + last.imageId : null,
        };
    });
}
export function versions(
    db: DatabaseSync,
    userId: string,
    id: string,
    now: number,
) {
    const { holder } = requireImage(db, userId, id, now);
    return db
        .prepare(
            `WITH RECURSIVE visible AS (SELECT i.id,i.source_id,i.created_at,i.message_id,i.conversation_id FROM ai_images i JOIN ai_conversations c ON c.id=i.conversation_id WHERE i.user_id=? AND c.user_id=? AND c.deleted_at IS NULL AND c.temporary_delete_pending=0 AND (c.history_enabled=1 OR c.id=?)), lineage(id,source_id) AS (SELECT id,source_id FROM visible WHERE id=? UNION SELECT v.id,v.source_id FROM visible v JOIN lineage l ON v.id=l.source_id OR v.source_id=l.id) SELECT v.id,v.created_at AS createdAt,v.source_id AS sourceId,v.message_id AS messageId,v.conversation_id AS conversationId FROM visible v JOIN lineage l ON l.id=v.id ORDER BY v.created_at,v.id`,
        )
        .all(userId, userId, holder.conversationId, id);
}
export function imageImpact(
    db: DatabaseSync,
    userId: string,
    id: string,
    now: number,
) {
    const { assetId, holder } = requireImage(db, userId, id, now);
    const holds = db
        .prepare("SELECT count(*) n FROM ai_asset_holds WHERE asset_id=?")
        .get(assetId);
    const children = db
        .prepare(
            "SELECT count(*) n FROM ai_images i JOIN ai_conversations c ON c.id=i.conversation_id WHERE i.user_id=? AND i.source_id=? AND c.deleted_at IS NULL AND (c.history_enabled=1 OR c.id=?)",
        )
        .get(userId, id, holder.conversationId);
    return { copies: Number(holds?.n) - 1, children: Number(children?.n) };
}
export function deleteImage(
    db: DatabaseSync,
    userId: string,
    id: string,
    now: number,
    impact: { children: number; copies: number },
) {
    const { assetId, messageId, holder } = requireImage(db, userId, id, now);
    const current = imageImpact(db, userId, id, now);
    if (
        current.children !== impact.children ||
        current.copies !== impact.copies
    )
        throw new AiServiceError("引用已变化，请重新确认", 409);
    const message = db
        .prepare(
            "SELECT parts_json FROM ai_messages WHERE id=? AND conversation_id=?",
        )
        .get(messageId, holder.conversationId);
    if (!message) return missing();
    const parts = JSON.parse(String(message.parts_json)) as MessageContentPart[];
    let remaining = 0;
    for (const [index, part] of parts.entries()) {
        if (part.type !== "image-result") continue;
        if (part.imageId === id)
            parts[index] = { type: "image-deleted", position: part.position };
        else remaining++;
    }
    const content = remaining
        ? "已生成 " + remaining + " 张图片"
        : "图片已删除";
    db.prepare(
        "UPDATE ai_messages SET parts_json=?,content=?,projection=? WHERE id=?",
    ).run(
        JSON.stringify(parts),
        content,
        projectMessage("assistant", content),
        messageId,
    );
    db.prepare("DELETE FROM ai_images WHERE id=? AND user_id=?").run(
        id,
        userId,
    );
    releaseAsset(db, userId, holder, assetId);
    return holder.conversationId;
}
