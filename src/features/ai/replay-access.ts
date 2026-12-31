import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ContextEntry, MessageContext } from "@shared/ai/context.ts";
import { projectMessage } from "@shared/ai/projection.ts";
import { requireBranch } from "./branch.ts";
import { AiServiceError } from "./errors.ts";
import { savedSource } from "./source-read.ts";
import { digest } from "./task-state.ts";

export function messageVersion(text: string) {
    return Number.parseInt(digest(text).slice(0, 12), 16);
}

export interface ReplayPolicy {
    // Only for an identical, already committed artifact. It must not authorize a new write.
    committedTarget?: { documentId: string; version: number };
    memories?: readonly { id: string; revision: number }[];
    excludeMemoryIds?: readonly string[];
    sameSpace?: boolean;
    omittedIds?: readonly string[];
    now?: () => number;
}
interface Dependency {
    id: string;
    conversationId?: string;
    spaceId?: string | null;
    version?: ContextEntry;
    digest?: string;
    history?: boolean;
    assistant?: boolean;
    sameSpace?: boolean;
}
interface Origin {
    conversationId: string;
    spaceId: string | null;
    historyEnabled: number;
    main: number;
    role: string;
    context: string | null;
}
function unavailable(): never {
    throw new AiServiceError("引用的来源已失效，请重新选择。", 409);
}

/** One instance per synchronous read/guard. Never cache authorization across a dispatch. */
export class ReplayAccess {
    private readonly checked = new Map<string, Origin>();
    private readonly checkedInSpace = new Map<string, Origin>();
    private readonly allowed?: Map<string, number>;
    private readonly now: number;
    private readonly lookup;
    private readonly db: DatabaseSync;
    private readonly userId: string;
    private readonly ownConversation?: string;
    private readonly policy: ReplayPolicy;
    constructor(
        db: DatabaseSync,
        userId: string,
        ownConversation?: string,
        policy: ReplayPolicy = {},
    ) {
        this.db = db;
        this.userId = userId;
        this.ownConversation = ownConversation;
        this.policy = policy;
        this.allowed =
            policy.memories &&
            new Map(policy.memories.map((m) => [m.id, m.revision]));
        this.now = (policy.now ?? Date.now)();
        this.lookup =
            db.prepare(`SELECT m.role,m.context_json AS context,m.conversation_id AS conversationId,
            c.space_id AS spaceId,c.history_enabled AS historyEnabled,m.side_thread_id IS NULL AS main
            FROM ai_messages m JOIN ai_conversations c ON c.id=m.conversation_id
            WHERE m.id=? AND c.user_id=? AND c.deleted_at IS NULL AND m.excluded=0
              AND c.temporary_delete_pending=0
              AND (m.parts_json IS NULL OR CASE WHEN json_valid(m.parts_json) THEN NOT EXISTS (
                SELECT 1 FROM json_each(m.parts_json) part, json_each(part.value,'$.sources') src
                WHERE part.value->>'type'='sources' AND src.value->>'type'='document'
                  AND NOT EXISTS (SELECT 1 FROM documents d WHERE d.user_id=c.user_id
                    AND d.id=src.value->>'documentId' AND d.deleted_at IS NULL AND d.is_locked=0)
              ) ELSE 0 END)
              AND (m.context_json IS NULL OR json_valid(m.context_json))
              AND m.role IN ('user','assistant') AND m.status IN ('complete','interrupted')`);
    }

    permits(id: string): boolean {
        try {
            this.check(id);
            return true;
        } catch (error) {
            if (!(error instanceof AiServiceError)) throw error;
            return false;
        }
    }

    check(id: string) {
        this.walk([{ id, sameSpace: this.policy.sameSpace }]);
    }

    checkContext(
        context: MessageContext,
        conversationId: string,
        spaceId: string | null,
    ): void {
        const roots: Dependency[] = [];
        this.dependencies(context, { conversationId, spaceId }, this.policy.sameSpace, roots);
        this.walk(roots);
    }

    private walk(roots: Dependency[]) {
        // Iterative postorder keeps long branches stack-safe and rejects circular grants.
        const visiting = new Set<string>();
        const pending: (Dependency | {
            finish: string;
            row: Origin;
            cache: Map<string, Origin>;
        })[] = roots;
        while (pending.length) {
            const item = pending.pop()!;
            if ("finish" in item) {
                visiting.delete(item.finish);
                item.cache.set(item.finish, item.row);
                continue;
            }
            const cache = item.sameSpace ? this.checkedInSpace : this.checked;
            const cached = cache.get(item.id);
            const row =
                cached ??
                (this.lookup.get(item.id, this.userId) as unknown as
                    | Origin
                    | undefined);
            if (
                !row ||
                visiting.has(item.id) ||
                (item.conversationId !== undefined &&
                    item.conversationId !== row.conversationId) ||
                (item.spaceId !== undefined && item.spaceId !== row.spaceId) ||
                (item.assistant && row.role !== "assistant") ||
                (!row.historyEnabled &&
                    row.conversationId !== this.ownConversation) ||
                ((item.history || item.digest) &&
                    (!row.historyEnabled || !row.main))
            )
                unavailable();
            if (item.digest || item.version?.version !== undefined) {
                const text = this.db
                    .prepare(
                        `SELECT projection,content FROM ai_messages WHERE id=?`,
                    )
                    .get(item.id)!;
                const body =
                    text.projection === null
                        ? projectMessage(row.role, String(text.content))
                        : String(text.projection);
                if (
                    item.digest &&
                    createHash("sha256").update(body).digest("hex") !==
                        item.digest
                )
                    unavailable();
                if (
                    item.version &&
                    messageVersion(
                        body.slice(item.version.start, item.version.end),
                    ) !== item.version.version
                )
                    unavailable();
            }
            if (cached) continue;
            visiting.add(item.id);
            pending.push({ finish: item.id, row, cache });
            if (row.role !== "assistant" || !row.context) continue;
            const context = JSON.parse(row.context) as MessageContext;
            if (context.mode === "strict" && context.verification !== "verified")
                unavailable();
            this.dependencies(context, row, item.sameSpace, pending);
        }
    }

    private dependencies(
        context: MessageContext,
        row: Pick<Origin, "conversationId" | "spaceId">,
        sameSpace: boolean | undefined,
        pending: { push(item: Dependency): number },
    ) {
        if (context.spaceId !== undefined && context.spaceId !== row.spaceId)
            unavailable();
        if (
            row.spaceId &&
            context.spaceRevision !== undefined &&
            !this.db
                .prepare(
                    "SELECT 1 FROM ai_spaces WHERE id=? AND user_id=? AND revision=? AND deleted_at IS NULL",
                )
                .get(row.spaceId, this.userId, context.spaceRevision)
        )
            unavailable();
        for (const id of context.excerptMessageIds ?? [])
            pending.push({ id, sameSpace, spaceId: sameSpace ? row.spaceId : undefined });
        for (const answer of context.inheritedAnswerIds ?? [])
            pending.push({
                id: answer,
                conversationId: row.conversationId,
                assistant: true,
                sameSpace,
            });
        for (const memory of context.memories ?? []) {
            if (
                this.policy.excludeMemoryIds?.includes(memory.id) ||
                (this.allowed &&
                    this.allowed.get(memory.id) !== memory.revision)
            )
                unavailable();
            const grant = this.db
                .prepare(`SELECT source_message_id,source_conversation_id,source_digest,space_id FROM ai_memories
                WHERE user_id=? AND id=? AND revision=? AND enabled=1 AND (expires_at IS NULL OR expires_at>?)
                AND (scope='global' OR space_id=? OR conversation_id=?)`)
                .get(
                    this.userId,
                    memory.id,
                    memory.revision,
                    this.now,
                    row.spaceId,
                    row.conversationId,
                );
            if (!grant) unavailable();
            if (grant.source_message_id)
                pending.push({
                    id: String(grant.source_message_id),
                    conversationId: String(grant.source_conversation_id),
                    digest: String(grant.source_digest),
                    spaceId: grant.space_id == null ? undefined : String(grant.space_id),
                    sameSpace: true,
                });
        }
        if (context.historyIds?.length) {
            if (
                !row.spaceId ||
                !this.db
                    .prepare(
                        "SELECT 1 FROM ai_spaces WHERE user_id=? AND id=? AND deleted_at IS NULL AND history_search=1",
                    )
                    .get(this.userId, row.spaceId)
            )
                unavailable();
            for (const messageId of context.historyIds) {
                const anchor = context.historyAnchors?.find(
                    (a) => a.messageId === messageId,
                );
                if (!anchor?.digest) unavailable();
                pending.push({
                    id: messageId,
                    digest: anchor.digest,
                    conversationId: anchor.conversationId,
                    spaceId: row.spaceId,
                    history: true,
                    sameSpace: true,
                });
            }
        }
        for (const cite of context.citations ?? []) {
            if (!this.db.prepare("SELECT 1 FROM ai_source_chunks WHERE version_id=? AND id=?")
                .get(cite.versionId, cite.chunkId))
                unavailable();
            savedSource(this.db, this.userId, row.spaceId, {
                type: "source",
                id: cite.sourceId,
                versionId: cite.versionId,
                policy: "snapshot",
                revision: cite.version,
            });
        }
        for (const ref of context.references ?? []) {
            if (this.policy.omittedIds?.includes(ref.id)) unavailable();
            switch (ref.type) {
                case "document": {
                    const committed = this.policy.committedTarget;
                    const ownAdvance = committed && ref.id === committed.documentId &&
                        ref.version === committed.version - 1;
                    const match = this.db
                        .prepare(`SELECT 1 FROM documents d WHERE d.id=? AND d.user_id=?
                        AND d.deleted_at IS NULL AND d.is_locked=0 AND (d.current_version=? OR (?='snapshot' AND EXISTS
                          (SELECT 1 FROM ai_document_snapshots s WHERE s.document_id=d.id AND s.conversation_id=? AND s.version=?)))`)
                        .get(
                            ref.id,
                            this.userId,
                            ownAdvance ? committed.version : ref.version ?? null,
                            ref.policy ?? null,
                            row.conversationId,
                            ref.version ?? null,
                        );
                    if (!match) unavailable();
                    break;
                }
                case "source":
                    if (
                        savedSource(this.db, this.userId, row.spaceId, ref)
                            .versionId !== ref.versionId
                    )
                        unavailable();
                    break;
                case "message":
                    pending.push({
                        id: ref.id,
                        conversationId: ref.conversationId,
                        version: ref,
                        sameSpace,
                        spaceId: sameSpace
                            ? row.spaceId
                            : undefined,
                    });
                    break;
                case "conversation": {
                    const branch = requireBranch(
                        this.db,
                        this.userId,
                        ref.id,
                    );
                    if (
                        !branch.historyEnabled ||
                        (sameSpace &&
                            branch.spaceId !== row.spaceId) ||
                        !branch.activeLeafMessageId ||
                        branch.branchRevision !== ref.version ||
                        (ref.revision !== undefined &&
                            branch.revision !== ref.revision)
                    )
                        unavailable();
                    const messages = this.db
                        .prepare(`WITH RECURSIVE path(id) AS (
                        SELECT ? UNION SELECT m.parent_message_id FROM ai_messages m JOIN path p ON m.id=p.id
                        WHERE m.conversation_id=? AND m.parent_message_id IS NOT NULL)
                        SELECT m.id FROM path p JOIN ai_messages m ON p.id=m.id WHERE m.conversation_id=? AND m.excluded=0 AND m.role IN ('user','assistant')`)
                        .all(
                            branch.activeLeafMessageId,
                            branch.id,
                            branch.id,
                        );
                    if (!messages.length) unavailable();
                    for (const m of messages)
                        pending.push({
                            id: String(m.id),
                            conversationId: branch.id,
                            sameSpace,
                        });
                    break;
                }
                default:
                    unavailable();
            }
        }
    }
}
