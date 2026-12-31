import type { DatabaseSync } from "node:sqlite";
import type { DatabaseStore } from "../../db/database.ts";
import type { AiBlobStore } from "../../internal/storage/binary-asset-store.ts";
import type {
    AiStreamDonePayload,
    AiStreamTimingDto,
} from "@shared/contracts.ts";
import type {
    MessageContentPart,
    MessageStatus,
    SourcesPart,
} from "./types.ts";
import type { PreparedChat } from "./chat-plan.ts";
import { advanceBranch, requireBranch, type BranchState } from "./branch.ts";
import {
    projectMessage,
    projectTitle,
    questionTitle,
} from "@shared/ai/projection.ts";
import { TEMP_LEASE_TTL_MS } from "./temporary-lease-service.ts";
import { assertVisible } from "./task-state.ts";
import { AiServiceError } from "./errors.ts";
import { encodeInteraction } from "./chat-request.ts";
import { withStagedAttachments } from "./attachments.ts";
import { insertAsset } from "./asset-service.ts";
import { recordDocumentReferences } from "./artifact-service.ts";
import { requireSpaceNative } from "./space-service.ts";
import type { MessageContext } from "@shared/ai/context.ts";
import { ReplayAccess } from "./replay-access.ts";

function initialLease(
    db: DatabaseSync,
    userId: string,
    conversationId: string,
    now: number,
) {
    const lease = { id: crypto.randomUUID(), expiresAt: now + TEMP_LEASE_TTL_MS };
    db.prepare(
        "INSERT INTO ai_temporary_leases(id,conversation_id,user_id,expires_at,claimed,released) VALUES(?,?,?,?,0,0)",
    ).run(lease.id, conversationId, userId, lease.expiresAt);
    return lease;
}

export function createConversation(
    db: DatabaseSync,
    userId: string,
    plan: PreparedChat,
    now: number,
) {
    const id = crypto.randomUUID();
    const title = questionTitle(projectMessage("user", plan.request.message));
    if (plan.spaceId)
        requireSpaceNative(
            db,
            userId,
            plan.spaceId,
            plan.space.space?.revision,
        );
    db.prepare(
        `INSERT INTO ai_conversations(id,user_id,title,history_enabled,system_instruction,interaction_json,space_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)`,
    ).run(
        id,
        userId,
        title,
        Number(plan.history),
        plan.request.systemInstruction ?? null,
        plan.history && plan.request.interaction
            ? encodeInteraction(plan.request.interaction)
            : null,
        plan.spaceId,
        now,
        now,
    );
    const temporaryLease = plan.history
        ? undefined
        : initialLease(db, userId, id, now);
    return { id, title, temporaryLease };
}

function streamTitle(
    db: DatabaseSync,
    id: string,
    title: string,
    manual: boolean,
) {
    if (manual || !title.startsWith("<referenced_notes>")) return title;
    const first = db
        .prepare(
            `SELECT content,projection FROM ai_messages WHERE conversation_id=? AND role='user' ORDER BY created_at,rowid LIMIT 1`,
        )
        .get(id);
    return projectTitle(
        title,
        manual,
        String(
            first?.projection ??
                projectMessage("user", String(first?.content ?? "")),
        ),
    );
}

/** Live document excerpts must never be included in a task or message snapshot. */
export function persistedSources(sources: SourcesPart["sources"]): SourcesPart {
    return {
        type: "sources",
        sources: sources.some((source) => source.type === "document")
            ? sources.map((source) => source.type === "document"
                ? { ...source, snippet: undefined } : source)
            : sources,
    };
}

/** A previously claimed task may have staged a complete turn before the first dispatch. */
export function openChat(
    db: DatabaseSync,
    userId: string,
    plan: PreparedChat,
    now: number,
    taskId?: string,
) {
    const bound = taskId
        ? db
              .prepare(
                  "SELECT conversation_id FROM ai_tasks WHERE id=? AND user_id=? AND status='running'",
              )
              .get(taskId, userId)
        : null;
    if (taskId && !bound) throw new AiServiceError("生成任务已失效", 409);
    const id = plan.branch?.id ?? (bound?.conversation_id as string | null);
    if (!id) {
        const opened = createConversation(db, userId, plan, now);
        if (taskId)
            db.prepare(
                "UPDATE ai_tasks SET conversation_id=? WHERE id=? AND user_id=?",
            ).run(opened.id, taskId, userId);
        return { ...opened, created: true };
    }
    if (taskId) assertVisible(db, userId, id, now);
    const title = db
        .prepare(
            "SELECT title,title_manual FROM ai_conversations WHERE id=? AND user_id=? AND deleted_at IS NULL",
        )
        .get(id, userId);
    if (!title) throw new AiServiceError("对话不存在", 404);
    const temporaryLease =
        !plan.history && !plan.branch
            ? (db
                  .prepare(
                      "SELECT id,expires_at AS expiresAt FROM ai_temporary_leases WHERE conversation_id=? AND user_id=? AND claimed=0 AND released=0 AND expires_at>? ORDER BY expires_at DESC LIMIT 1",
                  )
                  .get(id, userId, now) as
                  | { id: string; expiresAt: number }
                  | undefined) ?? initialLease(db, userId, id, now)
            : undefined;
    return {
        id,
        title: streamTitle(db, id, String(title.title), !!title.title_manual),
        temporaryLease,
        created: false,
    };
}

export async function stageTurn(
    store: DatabaseStore,
    blobs: AiBlobStore,
    plan: PreparedChat,
    userId: string,
    conversationId: string,
    now: number,
    task?: { id: string; now: () => number },
) {
    const taskId = task?.id;
    const { request, target, manifest } = plan;
    function requireStagingGrant(db: DatabaseSync) {
        if (!task) return;
        if (!db.prepare(
            `select 1 from ai_tasks where id=? and user_id=? and conversation_id=?
             and status='running' and payload_json is not null`,
        ).get(task.id, userId, conversationId))
            throw new AiServiceError("生成任务已失效", 409);
        assertVisible(db, userId, conversationId, task.now());
    }
    if (taskId) {
        const saved = await store.nativeTransaction((db) => {
            requireStagingGrant(db);
            const row = db
                .prepare(
                    `SELECT a.id,a.parent_message_id AS question FROM ai_messages a JOIN ai_messages u ON u.id=a.parent_message_id AND u.conversation_id=a.conversation_id WHERE a.conversation_id=? AND a.task_id=? AND a.role='assistant' AND a.status='streaming' AND u.role='user'`,
                )
                .get(conversationId, taskId);
            if (!row) return null;
            plan.guard(db, true);
            const before = requireBranch(db, userId, conversationId);
            return {
                userMessageId: String(row.question),
                assistantMessageId: String(row.id),
                before,
            };
        });
        if (saved) return saved;
    }
    const userMessageId = request.regenerateMessageId
        ? plan.parent
        : crypto.randomUUID();
    if (!userMessageId) throw new AiServiceError("找不到原提问", 404);
    const assistantMessageId = crypto.randomUUID();
    return withStagedAttachments(
        store,
        blobs,
        request.regenerateMessageId ? undefined : request.attachments,
        (parts, assets) =>
            store.nativeTransaction((db) => {
                // The lease or task may have been revoked during asynchronous file I/O.
                requireStagingGrant(db);
                plan.guard(db, true);
                const before = requireBranch(db, userId, conversationId);
                const side = request.sideThreadId ?? null;
                if (!request.regenerateMessageId) {
                    const userParts: MessageContentPart[] = [];
                    if (request.message)
                        userParts.push({ type: "text", text: request.message });
                    for (const part of parts) {
                        if (part.mimeType.startsWith("image/")) {
                            const { data: _, ...meta } = part;
                            userParts.push(meta);
                        } else userParts.push(part);
                    }
                    for (const asset of assets)
                        insertAsset(db, userId, asset, {
                            kind: "conversation",
                            id: conversationId,
                        });
                    db.prepare(`INSERT INTO ai_messages(id,conversation_id,parent_message_id,role,content,projection,parts_json,context_json,side_thread_id,task_id,created_at)
                VALUES(?,?,?,'user',?,?,?,?,?,?,?)`).run(
                        userMessageId,
                        conversationId,
                        plan.parent,
                        request.message,
                        projectMessage("user", request.message),
                        userParts.length ? JSON.stringify(userParts) : null,
                        JSON.stringify(manifest),
                        side,
                        taskId ?? null,
                        now,
                    );
                    if (plan.history)
                        recordDocumentReferences(
                            db,
                            userId,
                            userMessageId,
                            manifest.references.flatMap((ref) =>
                                ref.type === "document" &&
                                ref.version !== undefined
                                    ? [
                                          {
                                              documentId: ref.id,
                                              version: ref.version,
                                          },
                                      ]
                                    : [],
                            ),
                            now,
                        );
                }
                db.prepare(`INSERT INTO ai_messages(id,conversation_id,parent_message_id,role,content,projection,provider_id,model_id,status,variant_group_id,context_json,side_thread_id,task_id,created_at)
            VALUES(?,?,?,'assistant','','',?,?,'streaming',?,?,?,?,?)`).run(
                    assistantMessageId,
                    conversationId,
                    userMessageId,
                    target.provider.id,
                    target.model.modelId,
                    plan.variantGroupId,
                    JSON.stringify(manifest),
                    side,
                    taskId ?? null,
                    now,
                );
                return { userMessageId, assistantMessageId, before };
            }),
    );
}

export interface TerminalData {
    id: string;
    before: BranchState;
    userId: string;
    status: MessageStatus;
    content: string;
    parts: MessageContentPart[];
    plan: PreparedChat;
    inputTokens: number | null;
    outputTokens: number | null;
    now: number;
}
/** The assistant manifest includes dependencies learned after the original request. */
export function checkTaskAnswer(
    db: DatabaseSync,
    userId: string,
    taskId: string,
    now: () => number,
) {
    const row = db
        .prepare(
            `SELECT m.context_json, m.conversation_id, m.excluded, c.space_id
         FROM ai_messages m JOIN ai_conversations c ON c.id=m.conversation_id
         WHERE m.task_id=? AND m.role='assistant' AND c.user_id=? AND c.deleted_at IS NULL`,
        )
        .get(taskId, userId);
    if (!row) return;
    if (row.excluded || !row.context_json)
        throw new AiServiceError("回答不可用", 404);
    const context = JSON.parse(String(row.context_json)) as MessageContext;
    const conversationId = String(row.conversation_id);
    new ReplayAccess(db, userId, conversationId, { now }).checkContext(
        context,
        conversationId,
        row.space_id as string | null,
    );
    return context;
}

export function retainsAssistant(status: MessageStatus, content: string) {
    return status !== "interrupted" || !!content;
}

export function commitTurn(
    db: DatabaseSync,
    data: TerminalData,
    cancelled = false,
) {
    const { id, before, userId, plan, parts, content, now } = data;
    const live = requireBranch(db, userId, before.id);
    if (live.revision !== before.revision)
        throw new AiServiceError("原授权已更改，未保存迟到的生成结果。", 409);
    const status = cancelled ? "interrupted" : data.status;
    if (!retainsAssistant(status, content)) {
        db.prepare(
            `DELETE FROM ai_messages WHERE id=? AND conversation_id=? AND status='streaming'`,
        ).run(id, before.id);
        return { advanced: false, branch: live };
    }
    const committed = db
        .prepare(
            `UPDATE ai_messages SET content=?,projection=?,parts_json=?,context_json=?,status=?,input_tokens=?,output_tokens=? WHERE id=? AND conversation_id=? AND status='streaming'`,
        )
        .run(
            content,
            projectMessage("assistant", content),
            JSON.stringify(parts),
            JSON.stringify(plan.manifest),
            status,
            data.inputTokens,
            data.outputTokens,
            id,
            before.id,
        );
    if (committed.changes && plan.history)
        recordDocumentReferences(
            db,
            userId,
            id,
            plan.manifest.references.flatMap((ref) =>
                ref.type === "document" &&
                ref.origin === "tool" &&
                ref.version !== undefined
                    ? [{ documentId: ref.id, version: ref.version }]
                    : [],
            ),
            now,
        );
    const advanced =
        committed.changes === 1 &&
        status === "complete" &&
        !plan.request.sideThreadId &&
        advanceBranch(db, userId, before, id, now);
    if (!advanced && committed.changes)
        db.prepare(
            "UPDATE ai_conversations SET updated_at=? WHERE id=? AND user_id=?",
        ).run(now, before.id, userId);
    return {
        advanced,
        branch: advanced
            ? {
                  ...live,
                  activeLeafMessageId: id,
                  branchRevision: live.branchRevision + 1,
              }
            : live,
    };
}

export function committedResult(
    db: DatabaseSync,
    userId: string,
    id: string,
    messageId: string,
    taskId: string,
) {
    const branch = requireBranch(db, userId, id);
    const msg = db
        .prepare(`SELECT m.parent_message_id,m.content,m.model_id,m.provider_id,m.input_tokens,m.output_tokens,m.variant_group_id,m.parts_json,c.title,c.title_manual,c.updated_at
        FROM ai_messages m JOIN ai_conversations c ON c.id=m.conversation_id WHERE m.id=? AND m.conversation_id=? AND m.task_id=? AND m.status='complete'`)
        .get(messageId, id, taskId);
    if (!msg) throw new AiServiceError("结果不存在", 404);
    const parts: MessageContentPart[] = JSON.parse(
        String(msg.parts_json ?? "[]"),
    );
    const metrics = parts.find((p) => p.type === "metrics");
    const timing: AiStreamTimingDto | undefined = metrics
        ? {
              durationMs: metrics.durationMs,
              firstTokenMs: metrics.firstTokenMs ?? null,
              toolDurationMs: metrics.toolDurationMs ?? 0,
          }
        : undefined;
    const usage = {
        inputTokens: msg.input_tokens as number | null,
        outputTokens: msg.output_tokens as number | null,
    };
    const payload: AiStreamDonePayload = {
        conversationId: id,
        assistantMessageId: messageId,
        status: "complete",
        providerId: String(msg.provider_id),
        modelId: String(msg.model_id),
        updatedAt: Number(msg.updated_at),
        variantGroupId: msg.variant_group_id as string | null,
        ...usage,
        usage,
        timing,
        revision: branch.revision,
        advanced: branch.activeLeafMessageId === messageId,
        activeLeafMessageId: branch.activeLeafMessageId,
        branchRevision: branch.branchRevision,
    };
    const meta = {
        taskId,
        conversationId: id,
        assistantMessageId: messageId,
        messageId,
        userMessageId: msg.parent_message_id,
        title: streamTitle(db, id, String(msg.title), !!msg.title_manual),
        revision: branch.revision,
        activeLeafMessageId: branch.activeLeafMessageId,
        branchRevision: branch.branchRevision,
        modelId: msg.model_id,
        providerId: msg.provider_id,
    };
    return { payload, meta, text: String(msg.content) };
}
