import { claimAiFile, stageAiFile } from "../../db/ai-asset-cleanup.ts";
import type { DatabaseSync } from "node:sqlite";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { aiAssetHolds as holds } from "../../db/ai-asset-schema.ts";
import {
    aiBlobs as assets,
    aiConversations as conversations,
} from "../../db/ai-schema.ts";
import { SOURCE_LIMITS } from "../../shared/ai/sources.ts";
import { users } from "../../db/schema.ts";
import type { DatabaseStore } from "../../db/database.ts";
import {
    type AiBlobStore,
    computeSha256Hex,
    decodeBase64ToBytes,
} from "../../internal/storage/binary-asset-store.ts";
import { AiServiceError } from "./errors.ts";
import { assertStorageCapacity } from "./usage-ledger.ts";

export interface AssetHolder {
    kind: "conversation" | "image" | "source" | "saved";
    id: string;
    conversationId?: string;
}

export interface StagedAsset {
    id: string;
    storageRef: string;
    sha256: string;
    mimeType: string;
    size: number;
}

const unavailable = () => new AiServiceError("文件不存在或已失效", 404);

// Lock order is identical to backup/restore: files first, then the short DB commit.
// The callback must return the commit itself; never perform fallible work after it.
export async function withStagedAsset<T>(
    store: DatabaseStore,
    blobs: AiBlobStore,
    bytes: Uint8Array,
    mimeType: string,
    commit: (asset: StagedAsset) => Promise<T>,
): Promise<T> {
    if (!bytes.byteLength || !mimeType || /[\r\n]/.test(mimeType))
        throw new AiServiceError("文件内容或类型无效");
    if (bytes.byteLength > SOURCE_LIMITS.file)
        throw new AiServiceError("原件大小超过单文件上限", 413);
    const id = crypto.randomUUID();
    const sha256 = await computeSha256Hex(bytes);
    return await blobs.withLock(async () => {
        const { ref: storageRef, release } = await stageAiFile(store, blobs, id, bytes);
        try {
            const stored = await blobs.readBytes(storageRef);
            if (
                !stored ||
                stored.byteLength !== bytes.byteLength ||
                (await computeSha256Hex(stored)) !== sha256
            ) {
                throw new AiServiceError("文件写入校验失败", 500);
            }
            return await commit({
                id,
                sha256,
                storageRef,
                size: bytes.byteLength,
                mimeType,
            });
        } catch (error) {
            // A callback can throw after its transaction has committed.
            const unclaimed = await store.nativeTransaction((db) =>
                db.prepare("SELECT 1 FROM ai_asset_deletions WHERE storage_ref=?")
                    .get(`stage:${storageRef}`),
            );
            if (unclaimed) await blobs.remove(storageRef).catch(() => {});
            throw error;
        } finally {
            release();
        }
    });
}

function conversationOf(holder: AssetHolder) {
    if (holder.kind === "conversation") return holder.id;
    if (holder.kind !== "image") return null;
    if (!holder.conversationId) throw unavailable();
    return holder.conversationId;
}

function retain(
    db: DatabaseSync,
    userId: string,
    assetId: string,
    holder: AssetHolder,
) {
    if (
        !db
            .prepare(
                "SELECT 1 FROM users WHERE id=? AND disabled=0 AND soft_deleted_at IS NULL",
            )
            .get(userId)
    )
        throw unavailable();
    const conversationId = conversationOf(holder);
    if (
        conversationId !== null &&
        !db
            .prepare(
                `SELECT 1 FROM ai_conversations WHERE id=? AND user_id=? AND deleted_at IS NULL AND temporary_delete_pending=0`,
            )
            .get(conversationId, userId)
    )
        throw unavailable();
    db.prepare(
        `INSERT INTO ai_asset_holds(asset_id,kind,holder_id,conversation_id) VALUES(?,?,?,?) ON CONFLICT DO NOTHING`,
    ).run(assetId, holder.kind, holder.id, conversationId);
}

export function insertAsset(
    db: DatabaseSync,
    userId: string,
    asset: StagedAsset,
    holder: AssetHolder,
) {
    assertStorageCapacity(db, userId, asset.size);
    claimAiFile(db, asset.storageRef);
    db.prepare(
        `INSERT INTO ai_blobs(id,user_id,conversation_id,mime_type,storage_ref,sha256,size,created_at,state) VALUES(?,?,?,?,?,?,?,?,'ready')`,
    ).run(
        asset.id,
        userId,
        conversationOf(holder),
        asset.mimeType,
        asset.storageRef,
        asset.sha256,
        asset.size,
        Date.now(),
    );
    retain(db, userId, asset.id, holder);
}

// The caller checks source and destination domain permissions in this transaction.
export function holdAsset(
    db: DatabaseSync,
    userId: string,
    assetId: string,
    holder: AssetHolder,
    from: AssetHolder,
) {
    const source = db
        .prepare(`SELECT 1 FROM ai_blobs b JOIN ai_asset_holds h ON h.asset_id=b.id
        LEFT JOIN ai_conversations c ON c.id=h.conversation_id
        WHERE b.id=? AND b.user_id=? AND b.state='ready' AND h.kind=? AND h.holder_id=? AND h.conversation_id IS ?
        AND (h.conversation_id IS NULL OR (c.user_id=b.user_id AND c.deleted_at IS NULL AND c.temporary_delete_pending=0
        AND (c.history_enabled=1 OR EXISTS(SELECT 1 FROM ai_temporary_leases l WHERE l.conversation_id=c.id AND l.user_id=b.user_id AND l.released=0 AND l.expires_at>?))))`)
        .get(
            assetId,
            userId,
            from.kind,
            from.id,
            conversationOf(from),
            Date.now(),
        );
    if (!source) throw unavailable();
    retain(db, userId, assetId, holder);
}

// A domain may undo its own unlink while it still owns the reference revision.
export function restoreAssetHold(
    db: DatabaseSync,
    userId: string,
    assetId: string,
    version: number,
    holder: AssetHolder,
) {
    if (
        !db
            .prepare(
                `SELECT 1 FROM ai_blobs WHERE id=? AND user_id=? AND version=? AND state='pending' AND storage_ref IS NOT NULL AND sha256 IS NOT NULL`,
            )
            .get(assetId, userId, version)
    )
        throw unavailable();
    retain(db, userId, assetId, holder);
}

export function releaseAsset(
    db: DatabaseSync,
    userId: string,
    holder: AssetHolder,
    assetId?: string,
) {
    db.prepare(`DELETE FROM ai_asset_holds WHERE kind=? AND holder_id=? AND (? IS NULL OR asset_id=?)
        AND EXISTS(SELECT 1 FROM ai_blobs WHERE id=asset_id AND user_id=?)`).run(
        holder.kind,
        holder.id,
        assetId ?? null,
        assetId ?? null,
        userId,
    );
}

export async function readAiAssetMeta(
    store: DatabaseStore,
    userId: string,
    id: string,
    holder?: AssetHolder,
) {
    const [row] = await store.read((db) =>
        db
            .select({
                id: assets.id,
                mimeType: assets.mimeType,
                sha256: assets.sha256,
                storageRef: assets.storageRef,
                data: assets.data,
                size: assets.size,
            })
            .from(assets)
            .innerJoin(users, eq(users.id, assets.userId))
            .innerJoin(holds, eq(assets.id, holds.assetId))
            .leftJoin(conversations, eq(conversations.id, holds.conversationId))
            .where(
                and(
                    eq(assets.id, id),
                    eq(assets.userId, userId),
                    eq(users.disabled, false),
                    isNull(users.softDeletedAt),
                    inArray(assets.state, ["legacy", "ready"]),
                    holder
                        ? and(
                              eq(holds.kind, holder.kind),
                              eq(holds.holderId, holder.id),
                              holder.conversationId
                                  ? eq(
                                        holds.conversationId,
                                        holder.conversationId,
                                    )
                                  : undefined,
                          )
                        : inArray(holds.kind, [
                              "conversation",
                              "image",
                              "legacy",
                          ]),
                    or(
                        isNull(holds.conversationId),
                        and(
                            eq(conversations.userId, userId),
                            isNull(conversations.deletedAt),
                            eq(conversations.temporaryDeletePending, false),
                            or(
                                eq(conversations.historyEnabled, true),
                                sql`exists(select 1 from ai_temporary_leases l where l.conversation_id=${conversations.id} and l.user_id=${userId} and l.released=0 and l.expires_at>${Date.now()})`,
                            ),
                        ),
                    ),
                ),
            )
            .limit(1)
            .all(),
    );
    return row ?? null;
}

export async function readAiAsset(
    store: DatabaseStore,
    blobs: AiBlobStore,
    userId: string,
    id: string,
    holder?: AssetHolder,
) {
    return await blobs.withLock(async () => {
        const meta = await readAiAssetMeta(store, userId, id, holder);
        if (!meta) return null;
        const bytes = meta.storageRef
            ? await blobs.readBytes(meta.storageRef)
            : meta.data
              ? decodeBase64ToBytes(meta.data)
              : null;
        if (!bytes || bytes.byteLength !== meta.size) return null;
        const sha256 = await computeSha256Hex(bytes);
        if (meta.sha256 && meta.sha256 !== sha256) return null;
        return { bytes, mimeType: meta.mimeType, sha256 };
    });
}

export { collectAiAssets } from "../../db/ai-asset-cleanup.ts";
