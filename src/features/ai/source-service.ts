import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
    SOURCE_LIMITS as limits,
    type SourceImport,
    type SourceOrigin,
    type SourceSelection,
} from "@shared/ai/sources.ts";
import { requireSpaceNative } from "./space-service.ts";
import { historyTitle } from "./search-service.ts";
import { requireVerifiedAnswer } from "./branch.ts";
import { assertStorageCapacity } from "./usage-ledger.ts";
import { AiServiceError } from "./errors.ts";
import {
    holdAsset,
    insertAsset,
    releaseAsset,
    type AssetHolder,
    type StagedAsset,
} from "./asset-service.ts";
import type { MessageContentPart } from "@shared/ai/types.ts";
import type { MessageContext } from "@shared/ai/context.ts";
import {
    missing,
    conflict,
    savedSource,
    freezeSources,
    usage,
    hasSourceOriginal,
    readSourceChunk,
} from "./source-read.ts";
export {
    freezeSources,
    guardSources,
    searchSources,
    readSourceBatch,
    readSourceChunk,
    splitSourceText,
    listSources,
} from "./source-read.ts";

export function sourceDigest(input: string | Uint8Array) {
    return createHash("sha256").update(input).digest("hex");
}
function existing(
    db: DatabaseSync,
    userId: string,
    spaceId: string,
    id: string,
    revision: number,
) {
    const row = db
        .prepare(
            "SELECT * FROM ai_sources WHERE id=? AND user_id=? AND space_id=?",
        )
        .get(id, userId, spaceId);
    if (!row) throw missing();
    if (row.revision !== revision) throw conflict();
    return row;
}
function link(
    db: DatabaseSync,
    userId: string,
    spaceId: string,
    title: string,
    versionId: string,
    now: number,
    ready: boolean,
    replace?: SourceSelection,
    separate = false,
): SourceSelection {
    requireSpaceNative(db, userId, spaceId);
    const sourceId = replace?.sourceId ?? crypto.randomUUID();
    let version = 1;
    if (replace) {
        const row = existing(db, userId, spaceId, sourceId, replace.revision);
        if (row.pending_id || row.current_id !== replace.versionId)
            throw conflict();
        version =
            Number(
                db
                    .prepare(
                        "SELECT max(version) AS n FROM ai_source_links WHERE source_id=?",
                    )
                    .get(sourceId)!.n,
            ) + 1;
        db.prepare(
            `UPDATE ai_sources SET ${ready ? "current_id=?,title=?,revision=revision+1" : "pending_id=?"},updated_at=? WHERE id=?`,
        ).run(versionId, ...(ready ? [title] : []), now, sourceId);
    } else {
        const info = db
            .prepare(
                "SELECT count(*) AS n,max(title=?) AS duplicate FROM ai_sources WHERE space_id=? AND user_id=?",
            )
            .get(title, spaceId, userId)!;
        if (Number(info.n) >= limits.space)
            throw new AiServiceError("空间资料数量已达上限，请先解除关联", 409);
        if (!separate && info.duplicate)
            throw new AiServiceError("已有同名资料，请选择另存或更新", 409);
        db.prepare(
            "INSERT INTO ai_sources(id,user_id,space_id,title,revision,current_id,pending_id,updated_at) VALUES(?,?,?,?,1,?,?,?)",
        ).run(
            sourceId,
            userId,
            spaceId,
            title,
            ready ? versionId : null,
            ready ? null : versionId,
            now,
        );
    }
    db.prepare(
        "INSERT INTO ai_source_links(source_id,version_id,version) VALUES(?,?,?)",
    ).run(sourceId, versionId, version);
    return {
        sourceId,
        versionId,
        revision: replace ? replace.revision + Number(ready) : 1,
    };
}
function assetInfo(db: DatabaseSync, userId: string, id: string) {
    const row = db
        .prepare(
            `SELECT size,sha256 FROM ai_blobs WHERE user_id=? AND id=? AND state='ready' AND mime_type LIKE 'image/%'`,
        )
        .get(userId, id);
    if (!row) throw missing();
    return { size: Number(row.size), digest: String(row.sha256) };
}
export function saveImageSource(
    db: DatabaseSync,
    userId: string,
    spaceId: string,
    title: string,
    assetId: string,
    from: { kind: "image"; id: string; conversationId: string },
    now: number,
) {
    const image = db
        .prepare(
            `SELECT i.message_id,i.model_id,m.provider_id FROM ai_images i JOIN ai_messages m ON m.id=i.message_id AND m.conversation_id=i.conversation_id WHERE i.id=? AND i.user_id=? AND i.asset_id=? AND i.conversation_id=?`,
        )
        .get(from.id, userId, assetId, from.conversationId);
    if (!image) throw missing();
    return createVersion(
        db,
        userId,
        spaceId,
        { title, kind: "image" },
        now,
        "",
        {
            ...assetInfo(db, userId, assetId),
            assetId,
            from,
            origin: {
                messageId: String(image.message_id),
                conversationId: from.conversationId,
                modelId: String(image.model_id),
                providerId: image.provider_id as string | null,
                evidence: [],
            },
        },
    );
}
function checkDuplicate(
    db: DatabaseSync,
    userId: string,
    spaceId: string,
    digest: string,
) {
    const duplicate = db
        .prepare(
            `SELECT v.id,v.asset_id,v.kind FROM ai_source_versions v JOIN ai_source_links l ON l.version_id=v.id JOIN ai_sources s ON s.id=l.source_id JOIN ai_spaces p ON p.id=s.space_id AND p.deleted_at IS NULL LEFT JOIN documents d ON d.id=v.document_id AND d.user_id=v.user_id AND d.deleted_at IS NULL AND d.is_locked=0 WHERE v.user_id=? AND v.digest=? AND (v.document_id IS NULL OR d.id IS NOT NULL) AND s.space_id=?`,
        )
        .iterate(userId, digest, spaceId)
        .some((row) => (!row.asset_id && row.kind !== "image" && row.kind !== "file") ||
            hasSourceOriginal(db, userId, String(row.id)));
    if (duplicate)
        throw new AiServiceError(
            "空间中已有相同内容，请跳过或复用已有版本",
            409,
        );
}
function createVersion(
    db: DatabaseSync,
    userId: string,
    spaceId: string,
    input: SourceImport,
    now: number,
    text: string,
    data: {
        size: number;
        digest: string;
        assetId?: string;
        from?: AssetHolder;
        asset?: StagedAsset;
        origin?: SourceOrigin;
    },
) {
    const title = input.title.trim();
    if (!title || title.length > 240 || /[\r\n\0]/.test(title))
        throw new AiServiceError("资料名称无效");
    if (
        input.kind !== "image" &&
        (!text.trim() || text.includes("\0") || text.length > limits.characters)
    )
        throw new AiServiceError("未提取到有效文字，或内容过长");
    const textBytes = Buffer.byteLength(text);
    const size = data.size + textBytes;
    if (usage(db, userId) + size > limits.account)
        throw new AiServiceError("账户资料容量不足，请先删除不需要的版本", 409);
    checkDuplicate(db, userId, spaceId, data.digest);
    const id = crypto.randomUUID();
    const holder = { kind: "source" as const, id };
    if (data.asset) insertAsset(db, userId, data.asset, holder);
    else if (data.assetId && data.from)
        holdAsset(db, userId, data.assetId, holder, data.from);
    assertStorageCapacity(db, userId, textBytes);
    const doc = input.kind === "document";
    // Provider deletion clears the message FK. Preserve the retained attribution
    // before the source becomes independent of the original conversation.
    if (data.origin?.messageId && !data.origin.providerId) {
        const retained = db.prepare("SELECT provider_id FROM ai_history_origins WHERE message_id=?")
            .get(data.origin.messageId);
        if (retained) data.origin.providerId = String(retained.provider_id);
    }
    db.prepare(
        `INSERT INTO ai_source_versions(id,user_id,title,kind,document_id,document_version,asset_id,generated,digest,size,characters,gaps,extractor,staging,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
        id,
        userId,
        title,
        input.kind,
        doc ? input.documentId! : null,
        doc ? input.documentVersion! : null,
        data.assetId ?? data.asset?.id ?? null,
        data.origin ? JSON.stringify(data.origin) : null,
        data.digest,
        size,
        text.length,
        JSON.stringify(input.gaps ?? []),
        data.asset ? "verified-file-v1" : "markdown-v1",
        doc || !text ? null : text,
        now,
    );
    return link(
        db,
        userId,
        spaceId,
        title,
        id,
        now,
        input.kind === "image",
        input.replace,
        input.separate,
    );
}
const attachmentQuery = `FROM ai_messages m JOIN ai_conversations c ON c.id=m.conversation_id JOIN json_each(m.parts_json) part WHERE c.user_id=? AND c.history_enabled=1 AND c.deleted_at IS NULL AND m.role='user' AND m.status='complete' AND json_extract(part.value,'$.type')='attachment'`;
export function candidates(db: DatabaseSync, userId: string) {
    const documents = db
        .prepare(
            `SELECT d.id AS documentId,d.current_version AS documentVersion,coalesce(nullif(d.display_title,''),d.title,'无标题') title,n.id folderId,n.name folder,length(CAST(d.current_body AS BLOB)) size,substr(d.current_body,1,240) preview FROM documents d LEFT JOIN document_notebooks n ON n.id=d.notebook_id AND n.user_id=d.user_id WHERE d.user_id=? AND d.deleted_at IS NULL AND d.is_locked=0 ORDER BY d.updated_at DESC`,
        )
        .all(userId);
    const attachments = db
        .prepare(
            `SELECT m.id messageId,part.key attachmentIndex,json_extract(part.value,'$.name') title,coalesce(octet_length(json_extract(part.value,'$.data')),json_extract(part.value,'$.size')) size,substr(json_extract(part.value,'$.data'),1,240) preview,c.id conversationId,c.title_manual manual,c.title conversation ${attachmentQuery} ORDER BY m.created_at DESC`,
        )
        .all(userId)
        .map(({ conversationId, manual, ...item }) => ({
            ...item,
            conversation: historyTitle(db, String(conversationId), String(item.conversation), !!manual),
        }));
    return { documents, attachments };
}
export function stageSource(
    db: DatabaseSync,
    userId: string,
    spaceId: string,
    input: SourceImport,
    now: number,
    asset?: StagedAsset,
) {
    requireSpaceNative(db, userId, spaceId);
    let text = input.text ?? "";
    let origin: SourceOrigin | undefined;
    switch (input.kind) {
        case "reuse": {
            if (!input.reuse || input.replace) throw missing();
            const v = freezeSources(db, userId, null, [input.reuse])
                .versions[0];
            const row = db
                .prepare("SELECT digest FROM ai_source_versions WHERE id=? AND user_id=?")
                .get(v.versionId, userId)!;
            checkDuplicate(db, userId, spaceId, String(row.digest));
            return link(
                db,
                userId,
                spaceId,
                v.title,
                v.versionId,
                now,
                true,
                undefined,
                input.separate,
            );
        }
        case "file":
            if (!asset || asset.size > limits.file)
                throw new AiServiceError("请提供符合大小要求的原件");
            break;
        case "text":
            break;
        case "answer": {
            if (!input.messageId || !input.confirmed)
                throw new AiServiceError("请确认保存这条 AI 回答");
            const m = requireVerifiedAnswer(db, userId, input.messageId, now);
            if (text && !m.content.includes(text)) throw conflict();
            text = text || m.content;
            const context: MessageContext | null = m.contextJson
                ? JSON.parse(m.contextJson)
                : null;
            const evidence: SourceOrigin["evidence"] = [];
            const parts: MessageContentPart[] = m.partsJson
                ? JSON.parse(m.partsJson)
                : [];
            for (const part of parts) {
                if (part.type !== "sources") continue;
                for (const source of part.sources) {
                    if (source.type === "document") {
                        const doc = db
                            .prepare(
                                "SELECT current_version FROM documents WHERE id=? AND user_id=? AND deleted_at IS NULL AND is_locked=0",
                            )
                            .get(source.documentId, userId);
                        if (!doc) throw missing();
                        evidence.push({
                            id: source.documentId,
                            version: source.version,
                        });
                    } else {
                        // URLs may include private tokens. Keep the publication host, not its query or path.
                        if (URL.canParse(source.url)) {
                            const url = new URL(source.url);
                            if (
                                url.protocol === "https:" ||
                                url.protocol === "http:"
                            )
                                evidence.push({ id: url.hostname });
                        }
                    }
                }
            }
            for (const ref of context?.references ?? []) {
                if (ref.type === "source") {
                    const version = savedSource(db, userId, m.spaceId, ref);
                    if (version.versionId !== ref.versionId) throw conflict();
                }
                if (
                    ref.type === "document" &&
                    !db
                        .prepare(
                            "SELECT 1 FROM documents WHERE id=? AND user_id=? AND deleted_at IS NULL AND is_locked=0",
                        )
                        .get(ref.id, userId)
                )
                    throw missing();
                evidence.push({
                    id: ref.id,
                    version: ref.version,
                    versionId: ref.versionId,
                });
            }
            for (const ref of context?.citations ?? []) {
                const row = db
                    .prepare(
                        "SELECT revision FROM ai_sources WHERE id=? AND user_id=?",
                    )
                    .get(ref.sourceId, userId);
                if (!row) throw missing();
                const scope = freezeSources(db, userId, m.spaceId, [
                    {
                        sourceId: ref.sourceId,
                        versionId: ref.versionId,
                        revision: Number(row.revision),
                    },
                ]);
                readSourceChunk(db, scope, ref.chunkId);
                evidence.push({
                    id: ref.sourceId,
                    versionId: ref.versionId,
                    version: ref.version,
                    chunkId: ref.chunkId,
                });
            }
            origin = {
                messageId: m.id,
                conversationId: m.conversationId,
                modelId: m.modelId,
                providerId: m.providerId,
                evidence,
            };
            break;
        }
        case "document": {
            const doc = db
                .prepare(
                    "SELECT current_version,current_body,is_locked FROM documents WHERE user_id=? AND id=? AND deleted_at IS NULL",
                )
                .get(userId, input.documentId ?? "");
            if (!doc) throw missing();
            if (doc.is_locked) throw new AiServiceError("文档已锁定", 423);
            if (doc.current_version !== input.documentVersion) throw conflict();
            text = String(doc.current_body);
            // An editable document may already contain an AI answer. Its attribution outlives the backlink.
            const attribution = db
                .prepare(
                    `SELECT m.id,m.model_id,m.provider_id,m.context_json,c.id conversation_id FROM ai_artifact_links l LEFT JOIN ai_messages m ON m.id=l.message_id LEFT JOIN ai_conversations c ON c.id=m.conversation_id AND c.user_id=l.user_id AND c.history_enabled=1 AND c.deleted_at IS NULL WHERE l.user_id=? AND l.document_id=? AND l.kind='answer' AND l.version<=? ORDER BY l.version DESC LIMIT 1`,
                )
                .get(userId, input.documentId!, input.documentVersion!);
            if (attribution) {
                const context: MessageContext | null =
                    attribution.conversation_id && attribution.context_json
                        ? JSON.parse(String(attribution.context_json))
                        : null;
                origin = {
                    messageId: attribution.conversation_id
                        ? String(attribution.id)
                        : null,
                    conversationId: attribution.conversation_id as
                        | string
                        | null,
                    modelId: attribution.model_id as string | null,
                    providerId: attribution.provider_id as string | null,
                    evidence: (context?.citations ?? []).map((c) => ({
                        id: c.sourceId,
                        versionId: c.versionId,
                        version: c.version,
                        chunkId: c.chunkId,
                    })),
                };
            }
            break;
        }
        case "attachment": {
            const row = db
                .prepare(
                    `SELECT part.value,m.conversation_id ${attachmentQuery} AND m.id=? AND part.key=?`,
                )
                .get(
                    userId,
                    input.messageId ?? "",
                    input.attachmentIndex ?? -1,
                );
            if (!row) throw missing();
            const part = JSON.parse(String(row.value));
            if (part.url) {
                return createVersion(
                    db,
                    userId,
                    spaceId,
                    { ...input, kind: "image" },
                    now,
                    "",
                    {
                        ...assetInfo(db, userId, part.id),
                        assetId: part.id,
                        from: {
                            kind: "conversation",
                            id: String(row.conversation_id),
                        },
                    },
                );
            }
            if (typeof part.data !== "string") throw missing();
            text = part.data;
            break;
        }
        default:
            throw new AiServiceError("不支持的资料类型");
    }
    return createVersion(db, userId, spaceId, input, now, text, {
        asset,
        origin,
        size: asset?.size ?? 0,
        digest: asset?.sha256 ?? sourceDigest(text),
    });
}
function purgeUnused(db: DatabaseSync, userId: string, versionId: string) {
    const deleted = db
        .prepare(
            `DELETE FROM ai_source_versions WHERE user_id=? AND id=? AND NOT EXISTS (SELECT 1 FROM ai_source_links WHERE version_id=?)`,
        )
        .run(userId, versionId, versionId);
    if (deleted.changes)
        releaseAsset(db, userId, { kind: "source", id: versionId });
}
export function unlinkSource(
    db: DatabaseSync,
    userId: string,
    spaceId: string,
    id: string,
    revision: number,
    pendingId: string | null,
) {
    const source = existing(db, userId, spaceId, id, revision);
    if (source.pending_id !== pendingId) throw conflict();
    const versions = db
        .prepare("SELECT version_id FROM ai_source_links WHERE source_id=?")
        .all(id);
    db.prepare("DELETE FROM ai_sources WHERE id=? AND user_id=?").run(
        id,
        userId,
    );
    for (const row of versions) purgeUnused(db, userId, String(row.version_id));
}
export function discardPending(
    db: DatabaseSync,
    userId: string,
    spaceId: string,
    selection: SourceSelection,
) {
    const { sourceId, versionId, revision } = selection;
    const row = existing(db, userId, spaceId, sourceId, revision);
    if (row.pending_id !== versionId) throw conflict();
    if (!row.current_id) {
        unlinkSource(db, userId, spaceId, sourceId, revision, versionId);
        return;
    }
    db.prepare(
        "DELETE FROM ai_source_links WHERE source_id=? AND version_id=?",
    ).run(sourceId, versionId);
    db.prepare("UPDATE ai_sources SET pending_id=NULL WHERE id=?").run(
        sourceId,
    );
    purgeUnused(db, userId, versionId);
}
export function releaseSpaceSources(
    db: DatabaseSync,
    userId: string,
    spaceId: string,
) {
    for (const r of db
        .prepare(
            "SELECT id,revision,pending_id FROM ai_sources WHERE user_id=? AND space_id=?",
        )
        .all(userId, spaceId))
        unlinkSource(
            db, userId, spaceId, String(r.id), Number(r.revision),
            r.pending_id === null ? null : String(r.pending_id),
        );
}
export function sourceImpact(
    db: DatabaseSync,
    userId: string,
    selection: SourceSelection,
) {
    const v = freezeSources(db, userId, null, [selection]).versions[0];
    const rows = db
        .prepare(
            `SELECT s.id,s.space_id spaceId,p.name,s.revision,s.pending_id pendingId,s.current_id=? AS current FROM ai_sources s JOIN ai_spaces p ON p.id=s.space_id AND p.user_id=s.user_id JOIN ai_source_links l ON l.source_id=s.id WHERE s.user_id=? AND l.version_id=? ORDER BY s.id`,
        )
        .all(v.versionId, userId, v.versionId);
    // Removing even a historical link advances the revision bound to the index job.
    const blocked = rows.find((row) => row.pendingId !== null);
    if (blocked)
        throw new AiServiceError(
            `「${String(blocked.name)}」有待索引版本，请等待索引完成或放弃该版本后再删除原件`,
            409,
        );
    return {
        rows,
        token: sourceDigest(JSON.stringify([selection.versionId, rows])),
    };
}
export function deleteOriginal(
    db: DatabaseSync,
    userId: string,
    spaceId: string,
    selection: SourceSelection,
    token: string,
) {
    freezeSources(db, userId, spaceId, [selection]);
    const impact = sourceImpact(db, userId, selection);
    if (token !== impact.token) throw conflict();
    for (const row of impact.rows) {
        const id = String(row.id);
        if (row.current) {
            unlinkSource(
                db,
                userId,
                String(row.spaceId),
                id,
                Number(row.revision),
                row.pendingId === null ? null : String(row.pendingId),
            );
            continue;
        }
        db.prepare(
            "DELETE FROM ai_source_links WHERE source_id=? AND version_id=?",
        ).run(id, selection.versionId);
        db.prepare("UPDATE ai_sources SET revision=revision+1 WHERE id=?").run(
            id,
        );
    }
    purgeUnused(db, userId, selection.versionId);
    return impact.rows;
}
