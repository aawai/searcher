import type { DatabaseSync } from "node:sqlite";
import type { ChatStreamRequest } from "./types.ts";
import type { MessageContext } from "@shared/ai/context.ts";
import { ReplayAccess } from "./replay-access.ts";
import { AiServiceError } from "./errors.ts";

export interface BranchState {
    id: string;
    revision: number;
    branchRevision: number;
    activeLeafMessageId: string | null;
    historyEnabled: boolean;
    spaceId: string | null;
    systemInstruction: string | null;
}

export function requireBranch(
    db: DatabaseSync,
    userId: string,
    id: string,
): BranchState {
    const row = db
        .prepare(`SELECT id,revision,branch_revision AS branchRevision,active_leaf_message_id AS activeLeafMessageId,
        history_enabled AS historyEnabled,space_id AS spaceId,system_instruction AS systemInstruction
        FROM ai_conversations WHERE user_id=? AND id=? AND deleted_at IS NULL`)
        .get(userId, id) as
        | (Omit<BranchState, "historyEnabled"> & { historyEnabled: number })
        | undefined;
    if (!row) throw new AiServiceError("对话不存在", 404);
    return { ...row, historyEnabled: Boolean(row.historyEnabled) };
}

export function checkExpectedBranch(
    branch: BranchState,
    request: ChatStreamRequest,
) {
    if (
        (request.expectedRevision !== undefined &&
            request.expectedRevision !== branch.revision) ||
        (request.expectedBranchRevision !== undefined &&
            request.expectedBranchRevision !== branch.branchRevision) ||
        (request.expectedActiveLeafMessageId !== undefined &&
            request.expectedActiveLeafMessageId !==
                branch.activeLeafMessageId) ||
        (request.spaceId !== undefined && request.spaceId !== branch.spaceId) ||
        (request.historyEnabled !== undefined &&
            request.historyEnabled !== branch.historyEnabled)
    ) {
        throw new AiServiceError(
            "对话范围或续写分支已变化。草稿仍保留，请刷新后选择。",
            409,
        );
    }
}

export function advanceBranch(
    db: DatabaseSync,
    userId: string,
    before: BranchState,
    answerId: string,
    now: number,
): boolean {
    const change = db
        .prepare(`UPDATE ai_conversations SET active_leaf_message_id=?,branch_revision=branch_revision+1,
        closed_at=NULL,updated_at=? WHERE id=? AND user_id=? AND deleted_at IS NULL AND revision=?
        AND active_leaf_message_id IS ? AND branch_revision=? AND EXISTS
        (SELECT 1 FROM ai_messages WHERE id=? AND conversation_id=? AND status='complete' AND side_thread_id IS NULL)`)
        .run(
            answerId,
            now,
            before.id,
            userId,
            before.revision,
            before.activeLeafMessageId,
            before.branchRevision,
            answerId,
            before.id,
        );
    return change.changes === 1;
}

export interface VerifiedAnswer {
    id: string;
    conversationId: string;
    content: string;
    providerId: string | null;
    modelId: string | null;
    partsJson: string | null;
    contextJson: string | null;
    historyEnabled: boolean;
    spaceId: string | null;
}
export function requireVerifiedAnswer(
    db: DatabaseSync,
    userId: string,
    messageId: string,
    now = Date.now(),
    committedTarget?: { documentId: string; version: number },
): VerifiedAnswer {
    const row = db
        .prepare(`SELECT m.id,m.content,m.conversation_id AS conversationId,m.provider_id AS providerId,
        m.model_id AS modelId,m.parts_json AS partsJson,m.context_json AS contextJson,c.history_enabled AS historyEnabled,
        c.space_id AS spaceId,m.status FROM ai_messages m JOIN ai_conversations c ON c.id=m.conversation_id
        WHERE c.user_id=? AND c.deleted_at IS NULL AND m.id=? AND m.role='assistant'`)
        .get(userId, messageId) as
        | (Omit<VerifiedAnswer, "historyEnabled"> & {
              historyEnabled: number;
              status: string;
          })
        | undefined;
    if (!row) throw new AiServiceError("回答不存在", 404);
    const context: MessageContext | null = row.contextJson
        ? JSON.parse(row.contextJson)
        : null;
    if (
        row.status === "streaming" ||
        (context?.mode === "strict" && context.verification !== "verified")
    ) {
        throw new AiServiceError(
            "回答尚未完成核验，不能将它保存为成果或资料。",
            409,
        );
    }
    if (
        (!row.historyEnabled && !db.prepare(
            "SELECT 1 FROM ai_temporary_leases WHERE conversation_id=? AND user_id=? AND released=0 AND expires_at>?",
        ).get(row.conversationId, userId, now)) ||
        !new ReplayAccess(db, userId, row.conversationId, { now: () => now, committedTarget }).permits(messageId)
    )
        throw new AiServiceError("回答不存在", 404);
    return { ...row, historyEnabled: Boolean(row.historyEnabled) };
}
