import { isDeepStrictEqual } from "node:util";
import type { DatabaseSync } from "node:sqlite";
import type {
    ContextEntry,
    ContextReference,
    ConversationBackground,
    ConversationSummary,
} from "@shared/ai/context.ts";
import { visibleMessageText, projectTitle } from "@shared/ai/projection.ts";
import { AiServiceError } from "./errors.ts";
import { requireBranch, type BranchState } from "./branch.ts";
import { digest } from "./task-state.ts";
import { activeMemoryVersions } from "./space-service.ts";
import {
    ReplayAccess,
    type ReplayPolicy,
    messageVersion,
} from "./replay-access.ts";
import { freezeSources, savedSource } from "./source-read.ts";

function messageText(row: Record<string, unknown>) {
    return visibleMessageText({
        role: String(row.role),
        content: String(row.content),
        projection: row.projection as string | null,
    });
}

export interface ReferenceData {
    entry: ContextEntry;
    body: string;
    messageIds?: string[];
    check: (db: DatabaseSync) => void;
}
interface Summary extends ConversationSummary {
    signature: string;
    materials: string;
}
const missing = () => new AiServiceError("引用不存在或已不可用", 404);
const conflict = () =>
    new AiServiceError("引用内容或范围已变化，请核对版本后重新发送。", 409);

function documentRow(db: DatabaseSync, userId: string, id: string) {
    const row = db
        .prepare(
            "SELECT current_version,display_title,current_body,is_locked FROM documents WHERE id=? AND user_id=? AND deleted_at IS NULL",
        )
        .get(id, userId);
    if (!row) throw missing();
    if (row.is_locked)
        throw new AiServiceError("文档已锁定，请移除引用或先解锁。", 423);
    return {
        version: Number(row.current_version),
        title: String(row.display_title) || "无标题文档",
        body: String(row.current_body),
    };
}

function selection(text: string, ref: ContextReference) {
    const { start = 0, end = text.length } = ref;
    if (start < 0 || end < start || end > text.length) throw conflict();
    return text.slice(start, end);
}

function readDocument(
    db: DatabaseSync,
    userId: string,
    convId: string | undefined,
    ref: ContextReference,
): ReferenceData {
    const current = documentRow(db, userId, ref.id);
    if (
        (ref.start !== undefined || ref.end !== undefined) &&
        (ref.version === undefined || ref.start === undefined ||
            ref.end === undefined || ref.start >= ref.end)
    ) throw conflict();
    if (
        ref.policy === "follow" &&
        (ref.start !== undefined || ref.end !== undefined) &&
        ref.version !== current.version
    )
        throw new AiServiceError("文档选区已变化，请在最新版本重新选择。", 409);
    const snapshot =
        ref.policy === "snapshot" && convId
            ? db
                  .prepare(
                      `SELECT title,body FROM ai_document_snapshots WHERE document_id=? AND conversation_id=? AND version=?`,
                  )
                  .get(ref.id, convId, ref.version ?? current.version)
            : null;
    if (
        !snapshot &&
        ref.version !== undefined &&
        ref.version !== current.version &&
        ref.policy !== "follow"
    )
        throw conflict();
    const version = snapshot
        ? (ref.version ?? current.version)
        : current.version;
    const title = snapshot ? String(snapshot.title) : current.title;
    const body = selection(
        snapshot ? String(snapshot.body) : current.body,
        ref,
    );
    return {
        entry: {
            ...ref,
            version,
            selectedVersion: ref.version,
            title,
            updated:
                ref.version !== undefined && ref.version !== current.version,
        },
        body,
        check: (native) => {
            const row = native
                .prepare(
                    "SELECT current_version,is_locked FROM documents WHERE id=? AND user_id=? AND deleted_at IS NULL",
                )
                .get(ref.id, userId);
            if (!row) throw missing();
            if (row.is_locked)
                throw new AiServiceError("引用的文档已锁定", 423);
            if (snapshot) {
                if (
                    !native
                        .prepare(
                            "SELECT 1 FROM ai_document_snapshots WHERE conversation_id=? AND document_id=? AND version=?",
                        )
                        .get(convId!, ref.id, version)
                )
                    throw conflict();
            } else if (row.current_version !== version) throw conflict();
        },
    };
}

function loadDiscussion(
    db: DatabaseSync,
    userId: string,
    ref: ContextReference,
    ownConversation: string | undefined,
    policy: ReplayPolicy,
) {
    const message = ref.type === "message";
    const conversation = message
        ? db
              .prepare("SELECT conversation_id FROM ai_messages WHERE id=?")
              .get(ref.id)?.conversation_id
        : ref.id;
    if (typeof conversation !== "string") throw missing();
    const conv = requireBranch(db, userId, conversation);
    if (!conv.historyEnabled && conversation !== ownConversation)
        throw missing();
    const root = message ? ref.id : conv.activeLeafMessageId;
    if (!root) throw missing();
    const rows = db
        .prepare(`WITH RECURSIVE path(id) AS (
        SELECT id FROM ai_messages WHERE id=? AND conversation_id=? UNION
        SELECT m.parent_message_id FROM ai_messages m JOIN path p ON m.id=p.id WHERE m.conversation_id=? AND ?=0 AND m.parent_message_id IS NOT NULL)
        SELECT m.id,m.content,m.role,m.projection,m.status,m.excluded FROM ai_messages m JOIN path p ON m.id=p.id WHERE m.conversation_id=? ORDER BY m.created_at,m.rowid`)
        .all(root, conversation, conversation, Number(message), conversation);
    if (!rows.length) throw missing();
    const inputs: string[] = [];
    const messageIds: string[] = [];
    let offset = 0;
    const used: string[] = [];
    const access = new ReplayAccess(db, userId, ownConversation, policy);
    for (const row of rows) {
        if (
            row.excluded ||
            row.status === "streaming" ||
            row.status === "failed" ||
            row.role === "system"
        )
            continue;
        access.check(String(row.id));
        used.push(String(row.id));
        const text = messageText(row);
        if (!text) continue;
        inputs.push(text);
        const end = offset + text.length;
        if (Math.max(offset, ref.start ?? 0) < Math.min(end, ref.end ?? Infinity))
            messageIds.push(String(row.id));
        offset = end + 2; // inputs are joined with two newlines
    }
    if (!inputs.length) throw missing();
    const record = db
        .prepare(
            "SELECT title,title_manual FROM ai_conversations WHERE user_id=? AND id=?",
        )
        .get(userId, conversation)!;
    const title = projectTitle(
        String(record.title),
        Boolean(record.title_manual),
        inputs[0],
    );
    return { title, conv, used, messageIds, body: selection(inputs.join("\n\n"), ref) };
}

export function resolveReference(
    db: DatabaseSync,
    userId: string,
    conversationId: string | undefined,
    ref: ContextReference,
    policy: ReplayPolicy = {},
): ReferenceData {
    if (ref.type === "document")
        return readDocument(db, userId, conversationId, ref);
    if (ref.type === "source")
        throw new AiServiceError("空间资料必须指定授权版本");
    const { title, body, conv, used, messageIds } = loadDiscussion(
        db,
        userId,
        ref,
        conversationId,
        policy,
    );
    const version =
        ref.type === "conversation"
            ? conv.branchRevision
            : messageVersion(body);
    if (
        ref.version !== undefined &&
        ref.version !== version &&
        ref.policy !== "follow"
    )
        throw conflict();
    return {
        entry: {
            ...ref,
            title,
            version,
            conversationId: conv.id,
            selectedVersion: ref.version,
            revision:
                ref.type === "conversation" ? conv.revision : ref.revision,
            updated: ref.version !== undefined && ref.version !== version,
        },
        body,
        messageIds,
        check: (native) => {
            const live = requireBranch(native, userId, conv.id);
            const access = new ReplayAccess(
                native,
                userId,
                conversationId,
                policy,
            );
            for (const id of used) access.check(id);
            if (
                live.revision !== conv.revision ||
                (!live.historyEnabled && conv.id !== conversationId) ||
                (ref.type === "conversation" &&
                    live.branchRevision !== conv.branchRevision)
            )
                throw conflict();
        },
    };
}

export function loadBackground(
    db: DatabaseSync,
    branch: BranchState | null,
): { references: ContextReference[]; summary: Summary | null } {
    if (!branch) return { references: [], summary: null };
    const row = db
        .prepare(
            "SELECT references_json,summary_json FROM ai_conversation_contexts WHERE conversation_id=?",
        )
        .get(branch.id);
    return {
        references: row ? JSON.parse(String(row.references_json)) : [],
        summary: row?.summary_json
            ? JSON.parse(String(row.summary_json))
            : null,
    };
}

export function materialSignature(
    db: DatabaseSync,
    userId: string,
    branch: BranchState,
    refs: ContextReference[],
    now: number,
) {
    const links = refs.map((ref) => {
        if (ref.type === "source") {
            const live = savedSource(db, userId, branch.spaceId, ref);
            return [live.sourceId, live.versionId];
        }
        const data = resolveReference(db, userId, branch.id, ref);
        return [ref.id, data.entry.version, digest(data.body)];
    });
    const memories = branch.historyEnabled
        ? activeMemoryVersions(db, userId, branch.spaceId, branch.id, now)
        : [];
    const space = branch.spaceId
        ? db
              .prepare(
                  "SELECT revision FROM ai_spaces WHERE user_id=? AND id=? AND deleted_at IS NULL",
              )
              .get(userId, branch.spaceId)
        : null;
    return digest({ links, memories, space });
}

export function summaryRows(
    db: DatabaseSync,
    branch: BranchState,
    through: string,
) {
    const rows = db
        .prepare(`WITH RECURSIVE path(id) AS (
        SELECT id FROM ai_messages WHERE conversation_id=? AND id=? UNION SELECT m.parent_message_id FROM ai_messages m JOIN path p ON m.id=p.id WHERE m.conversation_id=? AND m.parent_message_id IS NOT NULL)
        SELECT m.id,m.role,m.content,m.projection,m.context_json,m.excluded FROM ai_messages m JOIN path p ON m.id=p.id WHERE m.conversation_id=? ORDER BY m.created_at,m.rowid`)
        .all(branch.id, branch.activeLeafMessageId, branch.id, branch.id);
    const last = rows.findIndex((r) => r.id === through);
    if (last < 0) throw conflict();
    const visible = rows.slice(0, last + 1).filter((r) => !r.excluded);
    if (!visible.length) throw new AiServiceError("没有可用于摘要的消息");
    return visible;
}

export function summarySignature(
    db: DatabaseSync,
    userId: string,
    branch: BranchState,
    through: string,
    now: number,
) {
    const rows = summaryRows(db, branch, through);
    const memories = branch.historyEnabled
        ? activeMemoryVersions(db, userId, branch.spaceId, branch.id, now)
        : [];
    const access = new ReplayAccess(db, userId, branch.id, {
        memories,
        now: () => now,
    });
    for (const row of rows) {
        if (row.role === "assistant") access.check(String(row.id));
    }
    return digest(rows.map((r) => [r.id, messageText(r)]));
}

export function readBackground(
    db: DatabaseSync,
    userId: string,
    id: string,
    now: number,
): ConversationBackground {
    const branch = requireBranch(db, userId, id);
    const { references, summary } = loadBackground(db, branch);
    let valid = false;
    if (summary) {
        try {
            valid =
                summary.materials ===
                    materialSignature(db, userId, branch, references, now) &&
                summary.signature ===
                    summarySignature(
                        db,
                        userId,
                        branch,
                        summary.throughId,
                        now,
                    );
        } catch (error) {
            if (!(error instanceof AiServiceError)) throw error;
        }
    }
    return {
        references,
        revision: branch.revision,
        summary: summary
            ? {
                  text: valid ? summary.text : "",
                  valid,
                  count: summary.count,
                  throughId: summary.throughId,
                  fromId: summary.fromId,
              }
            : null,
    };
}

// Only an unchanged subsequence may bypass resolution. Using retained
// references still requires live access, as do additions and edits.
function removalOnly(saved: ContextReference[], next: ContextReference[]) {
    if (next.length >= saved.length) return false;
    let index = 0;
    for (const ref of saved) {
        if (isDeepStrictEqual(ref, next[index])) index++;
        if (index === next.length) return true;
    }
    return false;
}

export function saveBackground(
    db: DatabaseSync,
    userId: string,
    id: string,
    patch: {
        expectedRevision: number;
        expectedBranchRevision: number;
        references?: ContextReference[];
        summary?: { text: string; throughId: string } | null;
    },
    now: number,
) {
    const branch = requireBranch(db, userId, id);
    if (
        branch.revision !== patch.expectedRevision ||
        branch.branchRevision !== patch.expectedBranchRevision
    )
        throw conflict();
    const saved = loadBackground(db, branch);
    let refs = saved.references;
    if (patch.references) {
        refs = removalOnly(saved.references, patch.references) ? patch.references : patch.references.map((ref) => {
            if (ref.type === "source") {
                if (!ref.versionId || ref.revision === undefined)
                    throw missing();
                const retained = saved.references.find(
                    (old) =>
                        old.type === "source" &&
                        old.id === ref.id &&
                        old.policy === ref.policy &&
                        old.revision === ref.revision &&
                        old.versionId === ref.versionId,
                );
                if (retained) {
                    // Validate the effective version without silently moving the user's pin.
                    savedSource(db, userId, branch.spaceId, retained);
                    return retained;
                }
                freezeSources(db, userId, branch.spaceId, [
                    {
                        sourceId: ref.id,
                        versionId: ref.versionId,
                        revision: ref.revision,
                    },
                ]);
                return ref;
            }
            const value = resolveReference(db, userId, id, ref);
            if (ref.type === "document" && ref.policy === "snapshot") {
                const doc = documentRow(db, userId, ref.id);
                if (doc.version === value.entry.version)
                    db.prepare(
                        "INSERT OR IGNORE INTO ai_document_snapshots(conversation_id,document_id,version,title,body) VALUES(?,?,?,?,?)",
                    ).run(id, ref.id, doc.version, doc.title, doc.body);
            }
            if (ref.type === "conversation" && ref.id === id)
                throw new AiServiceError("当前对话已在上下文中");
            return { ...ref, version: value.entry.version };
        });
        db.prepare(
            `DELETE FROM ai_document_snapshots WHERE conversation_id=? AND NOT EXISTS (SELECT 1 FROM json_each(?) r WHERE r.value->>'$.type'='document' AND r.value->>'$.id'=document_id AND r.value->>'$.policy'='snapshot' AND r.value->>'$.version'=version)`,
        ).run(id, JSON.stringify(refs));
    }
    let summary =
        patch.references || patch.summary === null ? null : saved.summary;
    if (patch.summary) {
        const { throughId, text } = patch.summary;
        const rows = summaryRows(db, branch, throughId);
        summary = {
            throughId,
            text: text.trim(),
            fromId: String(rows[0].id),
            count: rows.length,
            valid: true,
            signature: summarySignature(db, userId, branch, throughId, now),
            materials: materialSignature(db, userId, branch, refs, now),
        };
    }
    db.prepare(
        "UPDATE ai_conversations SET revision=revision+1 WHERE id=? AND user_id=?",
    ).run(id, userId);
    db.prepare(`INSERT INTO ai_conversation_contexts (conversation_id,references_json,summary_json,updated_at) VALUES (?,?,?,?)
        ON CONFLICT(conversation_id) DO UPDATE SET references_json=excluded.references_json,summary_json=excluded.summary_json,updated_at=excluded.updated_at`).run(
        id,
        JSON.stringify(refs),
        summary ? JSON.stringify(summary) : null,
        now,
    );
    return readBackground(db, userId, id, now);
}
