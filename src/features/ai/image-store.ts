import type { MessageContentPart } from "./types.ts";
import { freezeSources } from "./source-read.ts";
import type { DatabaseSync } from "node:sqlite";
import type {
    ImageRequest,
    ImagePendingPart,
    ImageFailedPart,
    ImageResultPart,
} from "../../shared/ai/image-studio.ts";
import { projectMessage, questionTitle } from "../../shared/ai/projection.ts";
import type { DatabaseStore } from "../../db/database.ts";
import type { AiBlobStore } from "../../internal/storage/binary-asset-store.ts";
import { saveImageSource } from "./source-service.ts";
import { insertAsset, readAiAsset, type StagedAsset } from "./asset-service.ts";
import { AiServiceError } from "./errors.ts";
import { assertVisible } from "./task-state.ts";
import { requireBranch, advanceBranch } from "./branch.ts";
import { requireSpaceNative } from "./space-service.ts";
import { requireSharedApproval } from "./task-access.ts";
import { guardDispatchModel } from "./dispatch-model.ts";
import { TEMP_LEASE_TTL_MS } from "./temporary-lease-service.ts";
import type { TaskIdentity } from "./task-executor.ts";

export function missing(): never {
    throw new AiServiceError("图片不存在或已失效", 404);
}
export function requireImage(
    db: DatabaseSync,
    userId: string,
    id: string,
    now: number,
) {
    const row = db
        .prepare(
            "SELECT conversation_id,asset_id,message_id FROM ai_images WHERE id=? AND user_id=?",
        )
        .get(id, userId);
    if (!row) return missing();
    const conversationId = String(row.conversation_id);
    assertVisible(db, userId, conversationId, now);
    return {
        assetId: String(row.asset_id),
        messageId: String(row.message_id),
        holder: { kind: "image" as const, id, conversationId },
    };
}
export async function saveVerifiedImageSource(
    store: DatabaseStore,
    blobs: AiBlobStore,
    userId: string,
    input: { id: string; spaceId: string; title: string },
    now: () => number,
) {
    return blobs.withLock(async () => {
        const source = await store.nativeTransaction((db) =>
            requireImage(db, userId, input.id, now()),
        );
        const original = await readAiAsset(
            store,
            blobs,
            userId,
            source.assetId,
            source.holder,
        );
        if (!original) return missing();
        return store.nativeTransaction((db) => {
            const current = requireImage(db, userId, input.id, now());
            if (
                current.assetId !== source.assetId ||
                current.holder.conversationId !== source.holder.conversationId ||
                !db
                    .prepare(
                        "SELECT 1 FROM ai_blobs WHERE id=? AND sha256=? AND size=?",
                    )
                    .get(
                        current.assetId,
                        original.sha256,
                        original.bytes.byteLength,
                    )
            )
                return missing();
            return saveImageSource(
                db,
                userId,
                input.spaceId,
                input.title,
                current.assetId,
                current.holder,
                now(),
            );
        });
    });
}
export function sourceOf(
    db: DatabaseSync,
    userId: string,
    p: Pick<ImageRequest, "sourceId" | "spaceId" | "conversationId">,
    now: number,
) {
    if (!p.sourceId) return;
    if (p.sourceId.startsWith("source:")) {
        const [, spaceId, sourceId, versionId, revision] =
            p.sourceId.split(":");
        if (!spaceId || (p.spaceId && p.spaceId !== spaceId)) return missing();
        const version = freezeSources(db, userId, spaceId, [
            { sourceId, versionId, revision: Number(revision) },
        ]).versions[0];
        if (!version?.assetId || version.kind !== "image" || !version.available)
            return missing();
        return {
            assetId: version.assetId,
            holder: {
                kind: "source" as const,
                id: versionId,
                conversationId: undefined,
            },
            messageId: null,
        };
    }
    if (p.sourceId.startsWith("attachment:")) {
        const assetId = p.sourceId.slice(11);
        if (
            !p.conversationId ||
            !db
                .prepare(
                    `SELECT 1 FROM ai_asset_holds h JOIN ai_blobs b ON b.id=h.asset_id WHERE b.id=? AND b.user_id=? AND h.kind='conversation' AND h.holder_id=? AND b.mime_type IN ('image/png','image/jpeg','image/webp')`,
                )
                .get(assetId, userId, p.conversationId)
        )
            return missing();
        assertVisible(db, userId, p.conversationId, now);
        return {
            assetId,
            holder: {
                kind: "conversation" as const,
                id: p.conversationId,
                conversationId: p.conversationId,
            },
            messageId: null,
        };
    }
    const source = requireImage(db, userId, p.sourceId, now);
    if (
        source.holder.conversationId !== p.conversationId &&
        !requireBranch(db, userId, source.holder.conversationId).historyEnabled
    )
        return missing();
    return source;
}
function conflict(): never {
    throw new AiServiceError("对话或分支已变化，请刷新后重新确认", 409);
}
export function guardReferenceUpload(
    db: DatabaseSync,
    userId: string,
    conversationId: string,
    p: ImageRequest,
    now: number,
) {
    guardDispatchModel(db, userId, p.modelPk, p.configurationId, "imageEditing");
    const model = db
        .prepare("SELECT provider_id FROM ai_models WHERE id=?")
        .get(p.modelPk) as { provider_id: string } | undefined;
    if (!model) throw new AiServiceError("模型不存在", 404);
    requireSharedApproval(db, model.provider_id);
    guardImage(
        db,
        { taskId: conversationId, userId, payload: p },
        { ...p, edit: false, sourceId: null },
        now,
    );
}
export function guardImage(
    db: DatabaseSync,
    input: TaskIdentity,
    p: ImageRequest,
    now: number,
) {
    const { userId, taskId } = input;
    if (p.spaceId) requireSpaceNative(db, userId, p.spaceId);
    const source = sourceOf(db, userId, p, now);
    const id = p.conversationId ?? taskId;
    if (
        !p.conversationId &&
        !db.prepare("SELECT 1 FROM ai_conversations WHERE id=?").get(id)
    )
        return source;
    assertVisible(db, userId, id, now);
    const branch = requireBranch(db, userId, id);
    if (
        branch.revision !== p.expectedRevision ||
        branch.historyEnabled !== p.historyEnabled ||
        branch.spaceId !== p.spaceId ||
        branch.branchRevision !== p.expectedBranchRevision ||
        branch.activeLeafMessageId !== p.expectedActiveLeafMessageId
    )
        conflict();
    return source;
}
function finishImageBranch(
    db: DatabaseSync,
    userId: string,
    taskId: string,
    p: ImageRequest,
    now: number,
) {
    // The task's result guard checked the expected leaf in this transaction.
    const branch = requireBranch(db, userId, p.conversationId ?? taskId);
    if (!advanceBranch(db, userId, branch, taskId, now)) conflict();
}
export function bindImageConversation(
    db: DatabaseSync,
    userId: string,
    taskId: string,
    p: ImageRequest,
    now: number,
) {
    createImageConversation(db, userId, taskId, p, now);
    db.prepare(
        "UPDATE ai_tasks SET conversation_id=? WHERE id=? AND user_id=?",
    ).run(taskId, taskId, userId);
}
export function createImageConversation(
    db: DatabaseSync,
    userId: string,
    id: string,
    p: ImageRequest,
    now: number,
) {
    db.prepare(
        "INSERT INTO ai_conversations(id,user_id,title,history_enabled,space_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?)",
    ).run(
        id,
        userId,
        questionTitle(projectMessage("user", p.prompt)),
        Number(p.historyEnabled),
        p.spaceId,
        now,
        now,
    );
    if (!p.historyEnabled)
        db.prepare(
            "INSERT INTO ai_temporary_leases(id,conversation_id,user_id,expires_at) VALUES(?,?,?,?)",
        ).run(crypto.randomUUID(), id, userId, now + TEMP_LEASE_TTL_MS);
}
export function stageImageTurn(
    db: DatabaseSync,
    input: TaskIdentity,
    p: ImageRequest,
    pending: ImagePendingPart[],
    modelId: string,
    providerId: string,
    now: number,
) {
    const { userId, taskId } = input;
    const id = p.conversationId ?? taskId;
    const source = guardImage(db, input, p, now);
    // Previously queued history requests may predate submit-time binding.
    if (!p.conversationId && !db.prepare("SELECT 1 FROM ai_conversations WHERE id=?").get(id))
        bindImageConversation(db, userId, taskId, p, now);
    const parent = source?.holder.conversationId === id && source.messageId
        ? source.messageId : p.expectedActiveLeafMessageId;
    const question = crypto.randomUUID();
    const text = (p.edit ? "编辑图片：" : "生成图片：") + p.prompt;
    db.prepare(
        `INSERT INTO ai_messages(id,conversation_id,parent_message_id,role,content,projection,created_at)
         VALUES(?,?,?,'user',?,?,?)`,
    ).run(question, id, parent, text, projectMessage("user", text), now);
    db.prepare(
        `INSERT INTO ai_messages(id,conversation_id,parent_message_id,role,content,projection,parts_json,model_id,provider_id,created_at,task_id,status)
         VALUES(?,?,?,'assistant','','',?,?,?,?,?,'streaming')`,
    ).run(taskId, id, question, JSON.stringify(pending), modelId, providerId, now + 1, taskId);
}

function stagedParts(db: DatabaseSync, taskId: string, conversationId: string) {
    const row = db.prepare(
        `SELECT parts_json FROM ai_messages WHERE id=? AND task_id=? AND conversation_id=? AND status='streaming'`,
    ).get(taskId, taskId, conversationId);
    return row ? JSON.parse(String(row.parts_json)) as MessageContentPart[] : undefined;
}

function failedPart(p: ImageRequest, slot: ImagePendingPart, reason: string, uncertain = false): ImageFailedPart {
    return {
        ...slot, type: "image-failed", modelPk: p.modelPk, sourceId: p.sourceId, edit: p.edit,
        reason, ...(uncertain && { uncertain }),
    };
}

export function replaceImageSlot(
    db: DatabaseSync, p: ImageRequest, part: ImageResultPart | ImagePendingPart,
) {
    const { taskId, position } = part;
    const parts = stagedParts(db, taskId, p.conversationId ?? taskId);
    const slot = parts?.[position - 1];
    if (!parts || slot?.type !== "image-pending" || slot.position !== position) conflict();
    parts[position - 1] = part.type === "image-result" ? part : failedPart(p, slot, "未返回有效图片");
    db.prepare("UPDATE ai_messages SET parts_json=? WHERE id=?").run(JSON.stringify(parts), taskId);
}

export function finishImageTurn(
    db: DatabaseSync,
    input: Pick<TaskIdentity, "taskId" | "userId">,
    p: ImageRequest,
    now: number,
    mode: "commit" | "interrupt" | "backup" = "commit",
) {
    const { taskId, userId } = input;
    const id = p.conversationId ?? taskId;
    const parts = stagedParts(db, taskId, id);
    if (!parts) return;
    // The original instance could still dispatch after the private snapshot was taken.
    const interrupted = mode !== "commit";
    const uncertain = mode === "backup" || !!db.prepare(
        interrupted
            ? "SELECT 1 FROM ai_task_attempts WHERE task_id=? AND (status IN ('unknown','dispatching') OR receipt_conflict=1)"
            : "SELECT 1 FROM ai_task_attempts WHERE task_id=? AND (status='unknown' OR receipt_conflict=1)",
    ).get(taskId);
    let saved = 0, remaining = 0;
    for (const [index, part] of parts.entries()) {
        if (part.type === "image-result") remaining++;
        if (part.type === "image-result" || part.type === "image-deleted") saved++;
        if (part.type === "image-pending")
            parts[index] = failedPart(p, part, uncertain ? "结果未知，请先核实用量，勿重复提交" : "生成未完成", uncertain);
        else if (uncertain && part.type === "image-failed") part.uncertain = true;
    }
    const status = saved ? "complete" : interrupted ? "interrupted" : "failed";
    const content = remaining ? "已生成 " + remaining + " 张图片" : saved ? "图片已删除" : "图片生成未完成";
    db.prepare("UPDATE ai_messages SET parts_json=?,content=?,projection=?,status=? WHERE id=?")
        .run(JSON.stringify(parts), content, projectMessage("assistant", content), status, taskId);
    // Interrupts can run after a concurrent branch change. Never overwrite a newer leaf.
    if (saved && db.prepare(`SELECT 1 FROM ai_conversations WHERE id=? AND user_id=? AND deleted_at IS NULL
        AND temporary_delete_pending=0 AND revision=? AND branch_revision=? AND active_leaf_message_id IS ?`)
        .get(id, userId, p.expectedRevision, p.expectedBranchRevision, p.expectedActiveLeafMessageId))
        finishImageBranch(db, userId, taskId, p, now);
}

export function storeImage(
    db: DatabaseSync,
    userId: string,
    p: ImageRequest,
    part: ImageResultPart,
    asset: StagedAsset,
    now: number,
) {
    const { taskId, imageId } = part;
    const id = p.conversationId ?? taskId;
    replaceImageSlot(db, p, part);
    insertAsset(db, userId, asset, {
        kind: "image",
        id: imageId,
        conversationId: id,
    });
    db.prepare(
        `INSERT INTO ai_images(id,user_id,conversation_id,message_id,task_id,position,asset_id,source_id,model_pk,model_id,provider_name,size,prompt,bytes,mime_type,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
        imageId,
        userId,
        id,
        taskId,
        taskId,
        part.position,
        asset.id,
        p.sourceId,
        p.modelPk,
        part.modelId,
        part.providerName,
        part.size,
        part.prompt,
        asset.size,
        asset.mimeType,
        now,
    );
}
