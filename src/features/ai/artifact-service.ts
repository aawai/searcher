import { createHash, randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
    aiArtifactLinks,
    aiArtifactReceipts,
} from "../../db/ai-artifact-schema.ts";
import { aiConversations, aiMessages } from "../../db/ai-schema.ts";
import { DatabaseStore } from "../../db/database.ts";
import {
    appendToNoteMarkdown,
    type ArtifactLink,
    type ArtifactMark,
    type ArtifactReceipt,
    type ArtifactUndo,
    type ArtifactWrite,
} from "../../shared/ai/artifacts.ts";
import {
    DocumentsService,
    type DocumentWriteHook,
} from "../documents/service.ts";
import {
    DocumentNotFoundError,
    DocumentConflictError,
    DocumentLockedError,
} from "../documents/errors.ts";
import { ReplayAccess } from "./replay-access.ts";
import { requireVerifiedAnswer } from "./branch.ts";
import { requireSpaceNative } from "./space-service.ts";
import { AiServiceError } from "./errors.ts";
import { publishAiChange } from "./ai-events.ts";

// Both writes and reverse navigation must re-check live scope. Never resolve a
// historical title or snippet as an authorization token.
const visibleOrigins = `
 NOT EXISTS (
   SELECT 1 FROM (
     SELECT ref.value->>'id' AS id FROM json_each(m.context_json,'$.references') ref WHERE ref.value->>'type'='document'
     UNION ALL
     SELECT src.value->>'documentId' FROM json_each(m.parts_json) part, json_each(part.value,'$.sources') src WHERE part.value->>'type'='sources' AND src.value->>'type'='document'
   ) origin WHERE NOT EXISTS (SELECT 1 FROM documents d WHERE d.id=origin.id AND d.user_id=c.user_id AND d.deleted_at IS NULL AND d.is_locked=0)
 ) AND NOT EXISTS (
   SELECT 1 FROM (
     SELECT ref.value->>'id' AS id,ref.value->>'versionId' AS versionId,NULL AS chunkId FROM json_each(m.context_json,'$.references') ref WHERE ref.value->>'type'='source'
     UNION ALL
     SELECT cite.value->>'sourceId',cite.value->>'versionId',cite.value->>'chunkId' FROM json_each(m.context_json,'$.citations') cite
   ) origin WHERE NOT EXISTS (
     SELECT 1 FROM ai_sources s JOIN ai_spaces a ON a.id=s.space_id AND a.user_id=s.user_id AND a.deleted_at IS NULL
       JOIN ai_source_links l ON l.source_id=s.id JOIN ai_source_versions v ON v.id=l.version_id AND v.user_id=s.user_id
       WHERE s.user_id=c.user_id AND s.id=origin.id AND (c.space_id IS NULL OR s.space_id=c.space_id) AND v.id=origin.versionId AND v.id IS NOT s.pending_id
       AND (origin.chunkId IS NULL OR EXISTS (SELECT 1 FROM ai_source_chunks h WHERE h.version_id=v.id AND h.id=origin.chunkId))
       AND (v.document_id IS NULL OR EXISTS (SELECT 1 FROM documents d WHERE d.user_id=s.user_id AND d.id=v.document_id AND d.deleted_at IS NULL AND d.is_locked=0))
       AND (v.asset_id IS NULL OR EXISTS (SELECT 1 FROM ai_blobs b JOIN ai_asset_holds h ON h.asset_id=b.id WHERE b.id=v.asset_id AND b.user_id=s.user_id AND b.state='ready' AND h.kind='source' AND h.holder_id=v.id))
   )
 ) AND NOT EXISTS (
   SELECT 1 FROM json_each(m.context_json,'$.references') ref WHERE ref.value->>'type' IN ('conversation','message') AND NOT EXISTS (
     SELECT 1 FROM ai_conversations refc WHERE refc.user_id=c.user_id AND refc.deleted_at IS NULL AND (refc.history_enabled=1 OR refc.id=c.id)
       AND ((ref.value->>'type'='conversation' AND refc.id=ref.value->>'id') OR (ref.value->>'type'='message' AND EXISTS (SELECT 1 FROM ai_messages rm WHERE rm.conversation_id=refc.id AND rm.id=ref.value->>'id' AND rm.excluded=0)))
   )
 )`;

interface UndoState {
    answerId: string;
    markId: string;
    spaceId: string | null;
    previous: { version: number; createdAt: number } | null;
}
class DuplicateWrite extends Error {}
function missing(): never {
    throw new AiServiceError("内容不存在", 404);
}
function conflict(): never {
    throw new AiServiceError("文档或来源已变更，请重新预览", 409);
}
function digest(value: string) {
    return createHash("sha256").update(value).digest("hex");
}
function requireDocument(
    db: DatabaseSync,
    userId: string,
    id: string,
    version?: number,
) {
    const row = db
        .prepare(
            "SELECT current_version,is_locked FROM documents WHERE id=? AND user_id=? AND deleted_at IS NULL AND kind IN ('doc','snippet')",
        )
        .get(id, userId);
    if (!row) missing();
    if (row.is_locked) throw new AiServiceError("文档已锁定", 423);
    if (version !== undefined && version !== row.current_version) conflict();
}

/** Only call inside the transaction that persisted the message and checked its context. */
export function recordDocumentReferences(
    db: DatabaseSync,
    userId: string,
    messageId: string,
    refs: readonly { documentId: string; version: number }[],
    now: number,
) {
    if (!refs.length) return;
    const row = db
        .prepare(
            `SELECT c.space_id FROM ai_messages m JOIN ai_conversations c ON c.id=m.conversation_id WHERE m.id=? AND c.user_id=? AND c.deleted_at IS NULL AND c.temporary_delete_pending=0`,
        )
        .get(messageId, userId);
    if (!row) missing();
    const insert = db.prepare(
        `INSERT INTO ai_artifact_links(id,user_id,document_id,version,message_id,kind,space_id,created_at) VALUES(?,?,?,?,?,'reference',?,?) ON CONFLICT(message_id,document_id,version,kind) DO NOTHING`,
    );
    for (const ref of refs) {
        const doc = db
            .prepare(
                "SELECT current_version,is_locked FROM documents WHERE user_id=? AND id=? AND deleted_at IS NULL",
            )
            .get(userId, ref.documentId);
        if (!doc) missing();
        if (doc.is_locked) throw new AiServiceError("文档已锁定", 423);
        if (
            !Number.isSafeInteger(ref.version) ||
            ref.version < 1 ||
            ref.version > Number(doc.current_version)
        )
            conflict();
        insert.run(
            randomUUID(),
            userId,
            ref.documentId,
            ref.version,
            messageId,
            row.space_id,
            now,
        );
    }
}

export class ArtifactService {
    private readonly store: DatabaseStore;
    private readonly documents: DocumentsService;
    private readonly now: () => number;
    constructor(
        store: DatabaseStore,
        documents: DocumentsService,
        now: () => number = Date.now,
    ) {
        this.store = store;
        this.documents = documents;
        this.now = now;
    }
    list(
        userId: string,
        filter: { spaceId?: string; messageId?: string; documentId?: string },
    ) {
        return this.store.nativeTransaction((db) => {
            if (filter.spaceId) requireSpaceNative(db, userId, filter.spaceId);
            if (filter.documentId)
                requireDocument(db, userId, filter.documentId);
            const args = [userId, userId, userId];
            const where: string[] = [];
            if (filter.documentId) {
                where.push("l.document_id=?");
                args.push(filter.documentId);
            }
            if (filter.messageId) {
                where.push("m.id=?");
                args.push(filter.messageId);
            }
            if (filter.spaceId) {
                where.push("s.id=?");
                args.push(filter.spaceId);
            }
            if (!filter.documentId && !filter.messageId)
                where.push("l.kind IN ('artifact','decision')");
            const links = db
                .prepare(`SELECT l.id,l.kind,d.id AS documentId,d.display_title AS title,l.version,d.current_version AS currentVersion,m.id AS messageId,c.id AS conversationId,c.title AS conversationTitle,s.id AS spaceId,l.created_at AS createdAt
 FROM ai_artifact_links l JOIN documents d ON d.id=l.document_id AND d.user_id=? AND d.deleted_at IS NULL AND d.is_locked=0
 LEFT JOIN ai_messages m ON m.id=l.message_id AND m.excluded=0 AND m.status IN ('complete','interrupted') AND m.side_thread_id IS NULL
 LEFT JOIN ai_conversations c ON c.id=m.conversation_id AND c.user_id=? AND c.history_enabled=1 AND c.deleted_at IS NULL AND c.temporary_delete_pending=0
 LEFT JOIN ai_spaces s ON s.id=l.space_id AND s.user_id=l.user_id AND s.deleted_at IS NULL
 WHERE l.user_id=? AND (l.kind IN ('artifact','decision') OR (c.id IS NOT NULL AND ${visibleOrigins})) AND ${where.join(" AND ")} ORDER BY l.created_at DESC,l.id`)
                .all(...args) as unknown as ArtifactLink[];
            const access = new ReplayAccess(db, userId, undefined, { now: this.now });
            return links.filter((link) => {
                if (!link.messageId || access.permits(link.messageId)) return true;
                // Only an answer link committed with this exact write can account
                // for the advance. Never share its exception with other links.
                if (link.kind !== "answer" || link.version <= 1 || link.currentVersion !== link.version)
                    return false;
                return new ReplayAccess(db, userId, undefined, {
                    now: this.now, committedTarget: link,
                }).permits(link.messageId);
            });
        });
    }
    async mark(userId: string, input: ArtifactMark) {
        const { spaceId, documentId, expectedVersion, kind } = input;
        const id = await this.store.nativeTransaction((db) => {
            if (spaceId) requireSpaceNative(db, userId, spaceId);
            requireDocument(db, userId, documentId, expectedVersion);
            const row = db
                .prepare(
                    "SELECT id FROM ai_artifact_links WHERE user_id=? AND document_id=? AND space_id IS ? AND kind=?",
                )
                .get(userId, documentId, spaceId, kind);
            if (row) return String(row.id);
            const id = randomUUID();
            db.prepare(
                "INSERT INTO ai_artifact_links(id,user_id,document_id,version,kind,space_id,created_at) VALUES(?,?,?,?,?,?,?)",
            ).run(
                id,
                userId,
                documentId,
                expectedVersion,
                kind,
                spaceId,
                this.now(),
            );
            return id;
        });
        if (spaceId) publishAiChange(userId, "space", spaceId);
        return { id };
    }
    async unlink(userId: string, id: string, expectedVersion: number) {
        const space = await this.store.nativeTransaction((db) => {
            const row = db
                .prepare(
                    "SELECT document_id,space_id FROM ai_artifact_links WHERE user_id=? AND id=?",
                )
                .get(userId, id);
            if (!row) missing();
            requireDocument(
                db,
                userId,
                String(row.document_id),
                expectedVersion,
            );
            db.prepare(
                "DELETE FROM ai_artifact_links WHERE user_id=? AND id=?",
            ).run(userId, id);
            return row.space_id;
        });
        if (space) publishAiChange(userId, "space", String(space));
        return { id };
    }
    async undo(userId: string, { receiptId, expectedVersion }: ArtifactUndo) {
        const { documentId, state } = await this.store.nativeTransaction((db) => {
            const receipt = db.prepare(
                "SELECT document_id,version,undo_json FROM ai_artifact_receipts WHERE user_id=? AND id=?",
            ).get(userId, receiptId);
            if (!receipt) missing();
            const documentId = String(receipt.document_id);
            requireDocument(db, userId, documentId, expectedVersion);
            if (receipt.version !== expectedVersion || !receipt.undo_json) conflict();
            return {
                documentId,
                state: JSON.parse(String(receipt.undo_json)) as UndoState,
            };
        });
        const revert: DocumentWriteHook = async (tx) => {
            const [consumed] = await tx.update(aiArtifactReceipts)
                .set({ undoJson: null, digest: "undone" })
                .where(and(
                    eq(aiArtifactReceipts.id, receiptId),
                    eq(aiArtifactReceipts.userId, userId),
                    eq(aiArtifactReceipts.documentId, documentId),
                    eq(aiArtifactReceipts.version, expectedVersion),
                    eq(aiArtifactReceipts.undoJson, JSON.stringify(state)),
                ))
                .returning({ id: aiArtifactReceipts.id }).all();
            if (!consumed) conflict();
            // A removed link may have been independently re-created with a new ID.
            const writtenLink = (id: string) => and(
                eq(aiArtifactLinks.id, id),
                eq(aiArtifactLinks.userId, userId),
                eq(aiArtifactLinks.documentId, documentId),
                eq(aiArtifactLinks.version, expectedVersion),
            );
            await tx.delete(aiArtifactLinks).where(writtenLink(state.answerId)).run();
            if (state.previous) {
                await tx.update(aiArtifactLinks).set(state.previous)
                    .where(writtenLink(state.markId)).run();
            } else {
                await tx.delete(aiArtifactLinks).where(writtenLink(state.markId)).run();
            }
        };
        try {
            const targetVersion = expectedVersion - 1;
            const { fingerprint } = await this.documents.previewRestore(
                userId, documentId, targetVersion, expectedVersion,
            );
            const doc = await this.documents.restoreVersion(
                userId, documentId, targetVersion, expectedVersion, fingerprint, undefined, revert,
            );
            if (state.spaceId) publishAiChange(userId, "space", state.spaceId);
            return doc;
        } catch (error) {
            if (error instanceof DocumentConflictError) conflict();
            if (error instanceof DocumentNotFoundError) missing();
            if (error instanceof DocumentLockedError)
                throw new AiServiceError("文档已锁定", 423);
            throw error;
        }
    }
    // A selection write can invalidate its own answer. Reconcile without
    // replaying the answer or returning any document content.
    receipt(userId: string, requestId: string) {
        const id = digest(JSON.stringify([userId, requestId]));
        return this.store.nativeTransaction((db) => this.lookup(db, userId, id));
    }

    private lookup(db: DatabaseSync, userId: string, id: string, fingerprint?: string) {
        const row = db
            .prepare(
                "SELECT document_id,version,digest,created_at FROM ai_artifact_receipts WHERE user_id=? AND id=?",
            )
            .get(userId, id);
        if (!row) return null;
        if (this.now() - Number(row.created_at) >= 7 * 24 * 60 * 60 * 1000)
            throw new AiServiceError("本次提交已过期，不能重复使用", 409);
        if (row.digest === "undone")
            throw new AiServiceError("本次提交已撤销", 409);
        if (fingerprint !== undefined && row.digest !== fingerprint)
            throw new AiServiceError("本次提交已用于其他内容", 409);
        requireDocument(db, userId, String(row.document_id));
        return {
            receiptId: id,
            documentId: String(row.document_id),
            version: Number(row.version),
        };
    }

    async save(userId: string, input: ArtifactWrite): Promise<ArtifactReceipt> {
        const { messageId, target, body } = input;
        if (!body.trim()) throw new AiServiceError("正文不能为空");
        const id = digest(JSON.stringify([userId, input.requestId]));
        const fingerprint = digest(
            JSON.stringify([
                messageId,
                body,
                target.mode,
                target.mode === "create"
                    ? [
                          target.title,
                          target.kind ?? "doc",
                          target.isHomeFixed ?? false,
                      ]
                    : target.documentId,
                target.mode === "create" ? null : target.expectedVersion,
                // Preserve the original digest for published AI-only receipts.
                ...(input.source === "mixed" ? ["mixed"] : []),
            ]),
        );
        const inspect = (db: DatabaseSync) => {
            const receipt = this.lookup(db, userId, id, fingerprint);
            const answer = requireVerifiedAnswer(db, userId, messageId, this.now(),
                receipt && target.mode !== "create" ? receipt : undefined);
            if (!receipt && target.mode !== "create")
                requireDocument(
                    db,
                    userId,
                    target.documentId,
                    target.expectedVersion,
                );
            return { answer, receipt };
        };
        const { answer, receipt } = await this.store.nativeTransaction(inspect);
        if (receipt) return receipt;
        const { spaceId } = answer;
        const createdAt = this.now();
        const authorize = async (tx: Parameters<DocumentWriteHook>[0]) => {
            // The document transaction can start after an intervening revocation or competing submit.
            const [live] = await tx
                .select({
                    context: aiMessages.contextJson,
                    spaceId: aiConversations.spaceId,
                    history: aiConversations.historyEnabled,
                })
                .from(aiMessages)
                .innerJoin(
                    aiConversations,
                    eq(aiConversations.id, aiMessages.conversationId),
                )
                .where(
                    and(
                        eq(aiMessages.id, messageId),
                        eq(aiMessages.role, "assistant"),
                        sql`${aiMessages.status} IN ('complete','interrupted')`,
                        eq(aiMessages.excluded, false),
                        eq(aiConversations.userId, userId),
                        eq(aiConversations.temporaryDeletePending, false),
                        isNull(aiConversations.deletedAt),
                    ),
                )
                .all();
            if (!live) missing();
            if (
                live.context !== answer.contextJson ||
                live.spaceId !== spaceId ||
                live.history !== answer.historyEnabled
            )
                conflict();
            if (
                spaceId &&
                !(
                    await tx.all(
                        sql`SELECT 1 FROM ai_spaces WHERE user_id=${userId} AND id=${spaceId} AND deleted_at IS NULL`,
                    )
                ).length
            )
                missing();
            // read() reuses the active writer, so revocations are checked inside the document transaction.
            await this.store.read((db) =>
                requireVerifiedAnswer(DatabaseStore.activeConnection(db), userId, messageId, this.now()),
            );
        };
        const commit: DocumentWriteHook = async (tx, document) => {
            if (target.mode === "create") await authorize(tx);
            const documentId = document.id,
                version = document.version;
            const [marked] = await tx
                .select({
                    id: aiArtifactLinks.id,
                    version: aiArtifactLinks.version,
                    createdAt: aiArtifactLinks.createdAt,
                })
                .from(aiArtifactLinks)
                .where(
                    and(
                        eq(aiArtifactLinks.userId, userId),
                        eq(aiArtifactLinks.documentId, documentId),
                        eq(aiArtifactLinks.kind, "artifact"),
                        spaceId
                            ? eq(aiArtifactLinks.spaceId, spaceId)
                            : isNull(aiArtifactLinks.spaceId),
                    ),
                )
                .all();
            const answerId = randomUUID();
            const markId = marked?.id ?? randomUUID();
            const undo: UndoState = {
                answerId, markId, spaceId,
                previous: marked
                    ? { version: marked.version, createdAt: marked.createdAt }
                    : null,
            };
            const inserted = await tx
                .insert(aiArtifactReceipts)
                .values({
                    id, userId, digest: fingerprint, documentId, version, createdAt,
                    undoJson: target.mode === "create" ? null : JSON.stringify(undo),
                })
                .onConflictDoNothing()
                .returning({ id: aiArtifactReceipts.id })
                .all();
            if (!inserted.length) throw new DuplicateWrite();
            const relation = { userId, documentId, version, createdAt, spaceId };
            await tx.insert(aiArtifactLinks)
                .values({ ...relation, id: answerId, kind: "answer", messageId })
                .run();
            if (!marked)
                await tx
                    .insert(aiArtifactLinks)
                    .values({ ...relation, id: markId, kind: "artifact" })
                    .run();
            else
                await tx
                    .update(aiArtifactLinks)
                    .set({ version, createdAt })
                    .where(
                        and(
                            eq(aiArtifactLinks.userId, userId),
                            eq(aiArtifactLinks.id, marked.id),
                        ),
                    )
                    .run();
        };
        try {
            const document =
                target.mode === "create"
                    ? await this.documents.create(
                          userId,
                          {
                              title: target.title.trim() || null,
                              body,
                              kind: target.kind,
                              isHomeFixed: target.isHomeFixed,
                              source: input.source ?? "ai",
                          },
                          undefined,
                          commit,
                      )
                    : await this.documents.update(
                          userId,
                          target.documentId,
                          {
                              version: target.expectedVersion,
                              body:
                                  target.mode === "append"
                                      ? appendToNoteMarkdown(
                                            (
                                                await this.documents.get(
                                                    userId,
                                                    target.documentId,
                                                )
                                            ).body,
                                            body,
                                        )
                                      : body,
                              origin: "manual",
                              source: input.source ?? "ai",
                          },
                          undefined,
                          commit,
                          authorize,
                      );
            if (spaceId) publishAiChange(userId, "space", spaceId);
            return { receiptId: id, documentId: document.id, version: document.version };
        } catch (error) {
            if (
                error instanceof DocumentConflictError ||
                error instanceof DuplicateWrite
            ) {
                const { receipt: prior } = await this.store.nativeTransaction(inspect);
                if (prior) return prior;
                if (error instanceof DocumentConflictError) conflict();
            }
            if (error instanceof DocumentNotFoundError) missing();
            if (error instanceof DocumentLockedError)
                throw new AiServiceError("文档已锁定", 423);
            throw error;
        }
    }
}
