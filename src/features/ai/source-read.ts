import type { DatabaseSync } from "node:sqlite";
import { DatabaseStore } from "../../db/database.ts";
import type { AiBlobStore } from "../../internal/storage/binary-asset-store.ts";
import type {
    SourceVersion,
    SourceScope,
    SourceSelection,
    SourceChunk,
    SourceList,
} from "@shared/ai/sources.ts";
import type { ContextReference } from "@shared/ai/context.ts";
import { AiServiceError } from "./errors.ts";
import { requireSpaceNative } from "./space-service.ts";

const stores = new WeakMap<DatabaseStore, () => AiBlobStore>();
export function bindSourceBlobs(store: DatabaseStore, getBlobs: () => AiBlobStore) {
    stores.set(store, getBlobs);
}

export function hasSourceOriginal(db: DatabaseSync, userId: string, versionId: string) {
    const row = db.prepare(
        `SELECT v.kind,v.asset_id,v.extractor,b.storage_ref,b.size
         FROM ai_source_versions v
         LEFT JOIN ai_asset_holds h ON h.asset_id=v.asset_id AND h.kind='source' AND h.holder_id=v.id
         LEFT JOIN ai_blobs b ON b.id=h.asset_id AND b.user_id=v.user_id AND b.state='ready' AND b.sha256=v.digest
         WHERE v.id=? AND v.user_id=?`,
    ).get(versionId, userId);
    if (!row) return false;
    if (!row.asset_id) return row.kind !== "file" && row.kind !== "image";
    if (row.kind === "file" && row.extractor !== "verified-file-v1") return false;
    const store = DatabaseStore.activeFor(db);
    return !!store && typeof row.storage_ref === "string" &&
        !!stores.get(store)?.().hasBytes(row.storage_ref, Number(row.size));
}

export const missing = () => new AiServiceError("资料不存在或已失效", 404);
export const conflict = () =>
    new AiServiceError("资料已变更，请刷新后重新选择", 409);
const versionFields = `s.id sourceId,s.space_id spaceId,s.revision,v.id versionId,l.version,s.current_id=v.id AS current,v.title,v.kind,v.document_id documentId,v.document_version documentVersion,v.asset_id assetId,v.generated,coalesce((SELECT size FROM ai_blobs b WHERE b.id=v.asset_id AND b.user_id=s.user_id),v.size) size,v.characters,v.chunks,v.gaps,v.created_at createdAt,
CASE WHEN d.is_locked=1 THEN -1 WHEN v.document_id IS NOT NULL AND d.id IS NULL THEN 0 ELSE 1 END available,
v.kind='file' AND v.extractor<>'verified-file-v1' AS unverified
FROM ai_sources s JOIN ai_spaces p ON p.id=s.space_id AND p.user_id=s.user_id AND p.deleted_at IS NULL JOIN ai_source_links l ON l.source_id=s.id JOIN ai_source_versions v ON v.id=l.version_id AND v.user_id=s.user_id LEFT JOIN documents d ON d.id=v.document_id AND d.user_id=s.user_id AND d.deleted_at IS NULL WHERE s.user_id=? AND v.id IS NOT s.pending_id`;
const versionsSql = "SELECT " + versionFields;
function mapVersion(
    db: DatabaseSync,
    userId: string,
    row: Record<string, unknown>,
    strict = true,
): SourceVersion {
    const unverified = !!row.unverified;
    delete row.unverified;
    if (row.available === 1 && (row.assetId || row.kind === "file" || row.kind === "image") &&
        !hasSourceOriginal(db, userId, String(row.versionId))) {
        const gap = unverified ? "旧版提取文字未经核验，请重新导入" :
            row.characters ? "原件缺失，仅剩提取文字，请重新导入" : "原件缺失，请重新导入";
        if (strict) throw new AiServiceError(gap, 404);
        row.available = 0;
        row.assetId = null;
        row.gaps = JSON.stringify([...JSON.parse(String(row.gaps)), gap]);
    } else if (row.available !== 1) {
        if (strict) {
            if (row.available === -1)
                throw new AiServiceError("文档已锁定", 423);
            throw missing();
        }
        row.title = "资料不可用";
        row.generated = null;
        row.assetId = null;
        row.characters = 0;
        row.size = 0;
        row.chunks = 0;
        row.gaps = "[]";
        row.documentId = null;
    }
    return {
        ...row,
        available: row.available === 1,
        current: !!row.current,
        generated:
            typeof row.generated === "string"
                ? JSON.parse(row.generated)
                : null,
        gaps: JSON.parse(String(row.gaps)),
    } as SourceVersion;
}
export function sourceHistory(
    db: DatabaseSync,
    userId: string,
    sourceId: string,
) {
    const rows = db
        .prepare(versionsSql + " AND s.id=? ORDER BY l.version DESC")
        .all(userId, sourceId);
    if (!rows.length) throw missing();
    return rows.map((r) => mapVersion(db, userId, r, false));
}
/** Saved snapshots pin the version link, not a mutable source revision. A new one-off selection is still checked strictly by freezeSources. */
export function savedSource(
    db: DatabaseSync,
    userId: string,
    spaceId: string | null,
    ref: ContextReference,
) {
    if (!ref.versionId || ref.revision === undefined) throw missing();
    const current = ref.policy === "follow";
    const row = db
        .prepare(
            versionsSql +
                (current
                    ? " AND s.id=? AND s.current_id=v.id"
                    : " AND s.id=? AND v.id=?"),
        )
        .get(userId, ref.id, ...(current ? [] : [ref.versionId]));
    if (!row || (spaceId !== null && row.spaceId !== spaceId)) throw missing();
    if (!current && ref.policy !== "snapshot" && row.revision !== ref.revision)
        throw conflict();
    return mapVersion(db, userId, row);
}
export function sourceLinkKey({ sourceId, versionId }: Pick<SourceSelection, "sourceId" | "versionId">) {
    return JSON.stringify([sourceId, versionId]);
}
export function freezeSources(
    db: DatabaseSync,
    userId: string,
    spaceId: string | null,
    selections: SourceSelection[],
): SourceScope {
    if (spaceId !== null) requireSpaceNative(db, userId, spaceId);
    const query = db.prepare(versionsSql + " AND s.id=? AND v.id=?");
    const seen = new Set<string>();
    const versions: SourceVersion[] = [];
    for (const item of selections) {
        if (
            !item ||
            typeof item.sourceId !== "string" ||
            typeof item.versionId !== "string"
        )
            throw missing();
        const r = query.get(userId, item.sourceId, item.versionId);
        if (!r || (spaceId !== null && r.spaceId !== spaceId)) throw missing();
        if (r.revision !== item.revision) throw conflict();
        const link = sourceLinkKey(item);
        if (!seen.has(link)) {
            versions.push(mapVersion(db, userId, r));
            seen.add(link);
        }
    }
    return { userId, spaceId, versions };
}
export function guardSources(db: DatabaseSync, scope: SourceScope) {
    freezeSources(db, scope.userId, scope.spaceId, scope.versions);
}
export function usage(db: DatabaseSync, userId: string) {
    return Number(
        db
            .prepare(
                "SELECT coalesce(sum(size),0) AS used FROM ai_source_versions WHERE user_id=?",
            )
            .get(userId)!.used,
    );
}
export function listSources(
    db: DatabaseSync,
    userId: string,
    spaceId: string,
): SourceList {
    const { name } = requireSpaceNative(db, userId, spaceId);
    const versions = new Map(
        db
            .prepare(versionsSql + " AND s.space_id=? AND v.id=s.current_id")
            .all(userId, spaceId)
            .map((r) => [r.sourceId, mapVersion(db, userId, r, false)]),
    );
    const items = db
        .prepare(
            `SELECT s.id,s.revision,s.pending_id,v.task_id,t.status,
             CASE WHEN v.id IS NULL OR (v.document_id IS NOT NULL AND d.id IS NULL)
                  THEN '资料不可用' ELSE v.title END title
             FROM ai_sources s
             LEFT JOIN ai_source_versions v ON v.id=s.pending_id AND v.user_id=s.user_id
             LEFT JOIN documents d ON d.id=v.document_id AND d.user_id=s.user_id AND d.deleted_at IS NULL AND d.is_locked=0
             LEFT JOIN ai_tasks t ON t.id=v.task_id AND t.user_id=s.user_id
             WHERE s.user_id=? AND s.space_id=? ORDER BY s.updated_at DESC`,
        )
        .all(userId, spaceId)
        .map((r) => {
            const current = versions.get(r.id) ?? null;
            return {
                id: String(r.id),
                spaceId,
                title: current?.title ?? String(r.title),
                revision: Number(r.revision),
                current,
                pending: r.pending_id
                    ? {
                          versionId: String(r.pending_id),
                          taskId: r.task_id ? String(r.task_id) : null,
                          status: String(r.status ?? "failed"),
                      }
                    : null,
            };
        });
    return { items, name, used: usage(db, userId) };
}
export function availableVersions(db: DatabaseSync, userId: string) {
    const sql = "SELECT v.digest fingerprint," + versionFields;
    const rows = db
        .prepare(sql + " AND v.id=s.current_id ORDER BY s.updated_at DESC")
        .all(userId);
    const available: SourceVersion[] = [];
    let history: ReturnType<DatabaseSync["prepare"]> | undefined;
    for (const row of rows) {
        const current = mapVersion(db, userId, row, false);
        if (current.available) {
            available.push(current);
            continue;
        }
        if (current.version === 1) continue;
        history ??= db.prepare(
            sql + " AND s.id=? AND v.id<>s.current_id ORDER BY l.version DESC",
        );
        for (const previous of history.iterate(userId, current.sourceId)) {
            const version = mapVersion(db, userId, previous, false);
            if (version.available) {
                available.push(version);
                break;
            }
        }
    }
    return available;
}
export function splitSourceText(text: string) {
    const parts: { start: number; location: string; text: string }[] = [];
    let start = 0;
    let heading = "";
    while (start < text.length) {
        let end = Math.min(text.length, start + 1200);
        if (end < text.length) {
            const boundary = text.lastIndexOf("\n", end - 1) + 1;
            if (boundary > start + 600) end = boundary;
            else if (/[\uD800-\uDBFF]/.test(text[end - 1])) end--;
        }
        const body = text.slice(start, end);
        const next = body.match(/^#{1,6}\s+([^\n]{1,80})/m);
        if (next) heading = next[1];
        parts.push({
            start,
            text: body,
            location: `${heading ? heading + " · " : ""}字符 ${start + 1}–${end}`,
        });
        start = end;
    }
    return parts;
}
function chunk(row: Record<string, unknown>, v: SourceVersion): SourceChunk {
    const text = String(row.body);
    const start = Number(row.start);
    return {
        sourceId: v.sourceId,
        versionId: v.versionId,
        version: v.version,
        title: v.title,
        generated: !!v.generated,
        chunkId: String(row.id),
        index: Number(row.ordinal),
        location: String(row.location),
        start,
        end: start + text.length,
        text,
    };
}
export function readSourceBatch(
    db: DatabaseSync,
    scope: SourceScope,
    versionId: string,
    offset = 0,
    limit = 32,
) {
    guardSources(db, scope);
    const v = scope.versions.find((v) => v.versionId === versionId);
    if (!v) throw missing();
    if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Number.isSafeInteger(limit) ||
        limit < 1
    )
        throw new AiServiceError("读取范围无效");
    return db
        .prepare(
            "SELECT * FROM ai_source_chunks WHERE version_id=? AND ordinal>=? ORDER BY ordinal LIMIT ?",
        )
        .all(versionId, offset, limit)
        .map((row) => chunk(row, v));
}
export function readSourceChunk(
    db: DatabaseSync,
    scope: SourceScope,
    chunkId: string,
) {
    guardSources(db, scope);
    const row = db
        .prepare(
            "SELECT * FROM ai_source_chunks WHERE id=? AND version_id IN (SELECT value FROM json_each(?))",
        )
        .get(chunkId, JSON.stringify(scope.versions.map((v) => v.versionId)));
    if (!row) throw missing();
    return chunk(
        row,
        scope.versions.find((v) => v.versionId === row.version_id)!,
    );
}
export function searchSources(
    db: DatabaseSync,
    scope: SourceScope,
    query: string,
    limit = 8,
): SourceChunk[] {
    guardSources(db, scope);
    if (!scope.versions.length || !query.trim() || limit <= 0) return [];
    const versions = new Map<string, SourceVersion>();
    for (const v of scope.versions)
        if (!versions.has(v.versionId)) versions.set(v.versionId, v);
    const phrases: string[] = [],
        scan: string[] = [];
    for (const term of query.trim().split(/\s+/).slice(0, 32)) {
        if (/^.{3}/u.test(term))
            phrases.push('"' + term.replaceAll('"', '""') + '"');
        else scan.push(term);
    }
    // Rank only the authorized rows: global FTS document frequencies would let other accounts influence ordering.
    const sql = `SELECT c.* FROM ai_source_chunks c ${phrases.length ? "JOIN ai_source_fts ON ai_source_fts.rowid=c.rowid" : ""} WHERE c.version_id IN (SELECT value FROM json_each(?)) ${phrases.length ? "AND ai_source_fts MATCH ?" : ""} ${scan.map(() => "AND instr(lower(c.body),lower(?))>0").join(" ")} ORDER BY c.ordinal,c.version_id LIMIT ?`;
    return db
        .prepare(sql)
        .all(
            JSON.stringify([...versions.keys()]),
            ...(phrases.length ? [phrases.join(" AND ")] : []),
            ...scan,
            limit,
        )
        .map((r) => chunk(r, versions.get(String(r.version_id))!));
}
