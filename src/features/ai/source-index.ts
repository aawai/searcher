import type { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";
import type { DatabaseStore } from "../../db/database.ts";
import type { SourceSelection } from "@shared/ai/sources.ts";
import type { TaskIdentity, TaskExecutor } from "./task-executor.ts";
import { publishAiChange } from "./ai-events.ts";
import { missing, conflict, splitSourceText, hasSourceOriginal } from "./source-read.ts";
import { AiServiceError } from "./errors.ts";
import { sourceDigest } from "./source-service.ts";

export const indexKind = "source-index";
function pending(db: DatabaseSync, input: TaskIdentity, phase: string) {
    const { sourceId, versionId, revision } = (input.payload ??
        {}) as SourceSelection;
    if (typeof sourceId !== "string" || typeof versionId !== "string")
        throw missing();
    const row = db
        .prepare(
            `SELECT s.revision,s.pending_id,v.asset_id,v.task_id,t.status,v.document_id,v.document_version,d.is_locked,d.current_version FROM ai_sources s JOIN ai_spaces p ON p.id=s.space_id AND p.user_id=s.user_id AND p.deleted_at IS NULL JOIN ai_source_links l ON l.source_id=s.id JOIN ai_source_versions v ON v.id=l.version_id AND v.user_id=s.user_id LEFT JOIN documents d ON d.id=v.document_id AND d.user_id=s.user_id AND d.deleted_at IS NULL LEFT JOIN ai_tasks t ON t.id=v.task_id AND t.user_id=s.user_id WHERE s.user_id=? AND s.id=? AND v.id=?`,
        )
        .get(input.userId, sourceId, versionId);
    if (!row) throw missing();
    if (row.is_locked) throw new AiServiceError("文档已锁定", 423);
    if (row.asset_id && !hasSourceOriginal(db, input.userId, versionId))
        throw missing();
    if (phase === "read") {
        if (row.document_id && !row.current_version) throw missing();
        return;
    }
    if (
        row.revision !== revision ||
        row.pending_id !== versionId ||
        (row.document_id && row.current_version !== row.document_version)
    )
        throw conflict();
    if (phase === "submit") {
        if (
            row.task_id &&
            row.status !== "failed" &&
            row.status !== "cancelled"
        )
            throw conflict();
    } else if (row.task_id !== input.taskId) throw conflict();
}
export function sourceIndexer(
    store: DatabaseStore,
    now: () => number,
): TaskExecutor {
    return {
        async authorize(input, phase) {
            await store.nativeTransaction((db) => pending(db, input, phase));
            const { sourceId, versionId, revision } =
                input.payload as SourceSelection;
            return {
                providerId: "local",
                modelId: "index",
                authorizationVersion: `${sourceId}:${versionId}:${revision}`,
            };
        },
        guard(db, input, phase) {
            pending(db, input, phase);
            if (phase === "submit")
                db.prepare(
                    "UPDATE ai_source_versions SET task_id=? WHERE id=?",
                ).run(
                    input.taskId,
                    (input.payload as SourceSelection).versionId,
                );
        },
        async execute(ctx) {
            const { sourceId, versionId, revision } =
                ctx.payload as SourceSelection;
            const { text, done } = await store.nativeTransaction((db) => {
                pending(db, ctx, "claim");
                const row = db
                    .prepare(
                        `SELECT coalesce(v.staging,d.current_body) body,v.digest,v.document_id,(SELECT count(*) FROM ai_source_chunks WHERE version_id=v.id) done FROM ai_source_versions v LEFT JOIN documents d ON d.id=v.document_id AND d.user_id=v.user_id WHERE v.id=? AND v.user_id=?`,
                    )
                    .get(versionId, ctx.userId)!;
                const text = String(row.body);
                if (row.document_id && sourceDigest(text) !== row.digest)
                    throw conflict();
                return { text, done: Number(row.done) };
            });
            const parts = splitSourceText(text);
            const batch = 64;
            for (let i = done; i < parts.length; i += batch) {
                ctx.signal.throwIfAborted();
                const end = Math.min(i + batch, parts.length);
                await store.nativeTransaction((db) => {
                    pending(db, ctx, "claim");
                    const insert = db.prepare(
                        "INSERT INTO ai_source_chunks(id,version_id,ordinal,start,location,body) VALUES(?,?,?,?,?,?)",
                    );
                    for (let j = i; j < end; j++) {
                        const part = parts[j];
                        insert.run(
                            crypto.randomUUID(),
                            versionId,
                            j,
                            part.start,
                            part.location,
                            part.text,
                        );
                    }
                });
                await ctx.checkpoint({ completed: end, total: parts.length });
                await setImmediate();
            }
            return {
                resultId: versionId,
                commit(db) {
                    db.prepare(
                        "UPDATE ai_source_versions SET staging=NULL,chunks=? WHERE id=?",
                    ).run(parts.length, versionId);
                    db.prepare(
                        "UPDATE ai_sources SET current_id=?,pending_id=NULL,revision=revision+1,title=(SELECT title FROM ai_source_versions WHERE id=?),updated_at=? WHERE id=?",
                    ).run(versionId, versionId, now(), sourceId);
                    queueMicrotask(() =>
                        publishAiChange(
                            ctx.userId,
                            "source",
                            sourceId,
                            revision + 1,
                        ),
                    );
                },
            };
        },
    };
}
