import { createHash } from "node:crypto";
import { setImmediate } from "node:timers/promises";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { projectMessage, projectTitle } from "@shared/ai/projection.ts";
import type {
    HistoryFacets,
    HistoryHit,
    HistoryPage,
    HistoryQuery,
} from "@shared/ai/search.ts";
import type { DatabaseStore } from "../../db/database.ts";
import { AiServiceError } from "./errors.ts";

const visible = `c.user_id=e.user_id AND c.history_enabled=1 AND c.deleted_at IS NULL`;
const version = 2;

export function historyTitle(
    db: DatabaseSync,
    conversationId: string,
    title: string,
    manual: boolean,
) {
    if (manual || !title.startsWith("<referenced_notes>")) return title;
    const first = db
        .prepare(
            "SELECT projection,content FROM ai_messages WHERE conversation_id=? AND role='user' ORDER BY created_at,rowid LIMIT 1",
        )
        .get(conversationId);
    return projectTitle(
        title,
        manual,
        typeof first?.projection === "string"
            ? first.projection
            : projectMessage("user", String(first?.content ?? "")),
    );
}

// Source reads and publication share BEGIN IMMEDIATE. No batch can publish a
// projection from before a simultaneous revocation or message replacement.
function backfillBatch(db: DatabaseSync, owner: string) {
    const rows = db
        .prepare(`SELECT e.seq,e.message_id,c.id,c.title,c.title_manual,m.role,m.projection,CASE WHEN m.projection IS NULL THEN m.content END content
        FROM ai_search_entries e JOIN ai_conversations c ON c.id=e.conversation_id
        LEFT JOIN ai_messages m ON m.id=e.message_id AND m.conversation_id=c.id
        WHERE e.user_id=? AND ${visible} AND e.body IS NULL ORDER BY e.seq LIMIT 256`)
        .all(owner);
    if (!rows.length) return false;
    const publish = db.prepare(
        `UPDATE ai_search_entries SET body=?,version=? WHERE seq=? AND user_id=? AND body IS NULL`,
    );
    for (const row of rows) {
        const text = row.message_id
            ? typeof row.projection === "string"
                ? row.projection
                : projectMessage(String(row.role), String(row.content))
            : historyTitle(db, String(row.id), String(row.title), !!row.title_manual);
        publish.run(text, version, row.seq, owner);
    }
    return true;
}

export async function rebuildHistoryIndex(store: DatabaseStore, owner: string) {
    await store.nativeTransaction((db) =>
        db
            .prepare("UPDATE ai_search_entries SET body=NULL WHERE user_id=?")
            .run(owner),
    );
    while (await store.nativeTransaction((db) => backfillBatch(db, owner)))
        await setImmediate();
}

function readCursor(owner: string, query: HistoryQuery) {
    const { cursor, ...rest } = query;
    const scope = JSON.stringify([
        owner,
        version,
        Object.entries(rest).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    ]);
    const fingerprint = (position: string) =>
        createHash("sha256").update(scope).update(position).digest("base64url");
    if (!cursor) return { fingerprint };
    const [hash, seq, time, last, ...extra] = cursor.split(":");
    if (
        hash !== fingerprint([seq, time, last].join(":")) ||
        extra.length ||
        ![seq, time, last].every(
            (value) =>
                /^\d+$/.test(value) && Number.isSafeInteger(Number(value)),
        ) ||
        Number(last) > Number(seq)
    )
        throw new AiServiceError("搜索条件已变化，请重新搜索", 400);
    return {
        fingerprint,
        snapshot: Number(seq),
        time: Number(time),
        last: Number(last),
    };
}

const parts = "json_each(CASE WHEN json_valid(m.parts_json) THEN m.parts_json ELSE '[]' END)";
const references = "json_each(CASE WHEN json_valid(m.context_json) THEN m.context_json ELSE '{}' END,'$.references')";
const readableDocument = "d.user_id=:owner AND d.deleted_at IS NULL AND d.is_locked=0";

export function historyFacets(store: DatabaseStore, owner: string, spaceId?: string) {
    return store.nativeTransaction((db): HistoryFacets => {
        const messages = (join = "") => `FROM ai_conversations c JOIN ai_messages m ON m.conversation_id=c.id ${join}
            WHERE c.user_id=:owner AND c.history_enabled=1 AND c.deleted_at IS NULL
            AND m.role IN ('user','assistant')
            AND (:space IS NULL OR c.space_id IN (SELECT id FROM ai_spaces WHERE id=:space AND user_id=:owner AND deleted_at IS NULL))`;
        const args = { owner, space: spaceId ?? null };
        // Messages store the upstream name, not the current catalog primary key.
        const models = db.prepare(`WITH used AS (
            SELECT DISTINCT m.provider_id,m.model_id,o.provider_id origin_id,o.label origin_label
            ${messages("LEFT JOIN ai_history_origins o ON o.message_id=m.id AND m.provider_id IS NULL")} AND m.model_id<>''
        ) SELECT u.model_id modelId,coalesce(u.provider_id,u.origin_id) providerId,
            coalesce(u.origin_label, coalesce(nullif(a.display_name,''),u.model_id) || ' · ' ||
                coalesce(p.name,'历史来源未知')) label
            FROM used u LEFT JOIN ai_providers p ON p.id=u.provider_id
                AND (p.scope='system' OR p.owner_user_id=:owner)
            LEFT JOIN ai_models a ON a.provider_id=p.id AND a.model_id=u.model_id
            WHERE p.id IS NOT NULL OR NOT EXISTS (SELECT 1 FROM ai_providers WHERE id=u.provider_id)
            ORDER BY label,modelId,providerId`).all(args) as unknown as HistoryFacets["models"];
        const documents = db.prepare(`WITH history AS (
            SELECT m.context_json,m.parts_json ${messages()}
            AND (m.context_json IS NOT NULL OR m.parts_json IS NOT NULL)
        ), used AS (
            SELECT r.value->>'id' id FROM history m, ${references} r WHERE r.value->>'type'='document'
            UNION
            SELECT r.value->>'documentId' FROM history m, ${parts} p, json_each(p.value,'$.sources') r
            WHERE p.value->>'type'='sources' AND r.value->>'type'='document'
        ) SELECT d.id,coalesce(nullif(d.display_title,''),nullif(d.title,''),'无标题') ||
            ' · ' || coalesce(n.name,'未分组') label
            FROM used JOIN documents d ON d.id=used.id
            LEFT JOIN document_notebooks n ON n.id=d.notebook_id AND n.user_id=d.user_id
            WHERE ${readableDocument} ORDER BY label,d.updated_at DESC,d.id`).all(args) as unknown as HistoryFacets["documents"];
        return { models, documents };
    });
}

function page(db: DatabaseSync, owner: string, q: HistoryQuery): HistoryPage {
    const { snapshot, time, last, fingerprint } = readCursor(owner, q);
    const ceiling =
        snapshot ??
        Number(
            db
                .prepare(
                    "SELECT max(seq) AS ceiling FROM ai_search_entries WHERE user_id=?",
                )
                .get(owner)?.ceiling ?? 0,
        );
    const needle = q.query?.trim() ?? "";
    const limit = q.limit ?? 30;
    const args: Record<string, SQLInputValue> = { owner, ceiling, needle };
    const where = [
        "e.user_id=:owner",
        visible,
        "e.seq<=:ceiling",
        "e.body IS NOT NULL",
        "(e.message_id='' OR m.role IN ('assistant','user'))",
    ];
    if (q.spaceId) {
        where.push("s.id=:space");
        args.space = q.spaceId;
    }
    if (q.view)
        where.push(
            {
                recent: "c.archived_at IS NULL",
                archived: "c.archived_at IS NOT NULL",
                pinned: "c.pinned_at IS NOT NULL",
                closed: "c.closed_at IS NOT NULL",
                favorite:
                    "CASE WHEN e.message_id='' THEN c.favorite_at ELSE m.favorite_at END IS NOT NULL",
            }[q.view],
        );
    if (q.scope)
        where.push(
            q.scope === "message" ? "e.message_id<>''" : "e.message_id=''",
        );
    if (q.role) {
        where.push("m.role=:role");
        args.role = q.role;
    }
    if (q.modelId) {
        where.push("m.model_id=:model");
        args.model = q.modelId;
        if (q.providerId !== undefined) {
            where.push(`coalesce(m.provider_id,(SELECT o.provider_id FROM ai_history_origins o
                WHERE o.message_id=m.id)) IS :provider AND (m.provider_id IS NULL OR EXISTS (
                SELECT 1 FROM ai_providers p WHERE p.id=m.provider_id AND (p.scope='system' OR p.owner_user_id=:owner)))`);
            args.provider = q.providerId;
        }
    }
    const date = "coalesce(m.created_at,c.created_at)";
    if (q.from !== undefined) {
        where.push(`${date}>=:since`);
        args.since = q.from;
    }
    if (q.to !== undefined) {
        where.push(`${date}<:until`);
        args.until = q.to;
    }

    if (q.hasAttachment !== undefined)
        where.push(
            `m.id IS NOT NULL AND ${q.hasAttachment ? "" : "NOT"} EXISTS(SELECT 1 FROM ${parts} p WHERE p.value->>'type'='attachment')`,
        );
    if (q.hasDocument !== undefined || q.documentId) {
        const match = q.documentId ? " AND d.value->>'id'=:document" : "";
        if (q.documentId) {
            args.document = q.documentId;
            where.push(`EXISTS(SELECT 1 FROM documents d WHERE d.id=:document AND ${readableDocument})`);
        }
        where.push(
            `m.id IS NOT NULL AND ${q.hasDocument === false ? "NOT" : ""} (EXISTS(SELECT 1 FROM ${references} d WHERE d.value->>'type'='document'${match}) OR EXISTS(SELECT 1 FROM ${parts} p, json_each(p.value,'$.sources') d WHERE p.value->>'type'='sources' AND d.value->>'type'='document'${q.documentId ? " AND d.value->>'documentId'=:document" : ""}))`,
        );
    }
    // Stream trigram matches into rowid lookups instead of building an IN
    // list and probing the owner index for each candidate.
    const useFts = /^.{3}/su.test(needle);
    const entries = useFts
        ? "ai_search_fts CROSS JOIN ai_search_entries e ON e.seq=ai_search_fts.rowid"
        : "ai_search_entries e";
    if (useFts) {
        where.push("ai_search_fts MATCH :phrase");
        args.phrase = `"${needle.replaceAll('"', '""')}"`;
    }
    // SQLite lower() folds ASCII only. A quoted positional trigram phrase
    // of Han ideographs is already exact; other scripts can have extra FTS
    // case folds, so keep the literal comparison for those candidates.
    const positionSql = /[a-zA-Z]/.test(needle)
        ? "instr(lower(e.body),lower(:needle))"
        : "instr(e.body,:needle)";
    if (needle && !(useFts && /^[\u4e00-\u9fff]+$/u.test(needle)))
        where.push(`${positionSql}>0`);
    const source = `FROM ${entries} JOIN ai_conversations c ON c.id=e.conversation_id
        LEFT JOIN ai_messages m ON m.id=e.message_id AND m.conversation_id=c.id
        LEFT JOIN ai_spaces s ON s.id=c.space_id AND s.user_id=e.user_id AND s.deleted_at IS NULL
        WHERE ${where.join(" AND ")}`;

    const cut = last === undefined ? "" : `WHERE (stamp,seq)<(:time,:last)`;
    if (last !== undefined) {
        args.time = time;
        args.last = last;
    }
    // Drive page hydration from bounded hits, not a second owner-wide scan.
    const rows = db
        .prepare(`WITH matches AS MATERIALIZED (SELECT e.seq,${date} stamp ${source}),
        hits AS MATERIALIZED (SELECT seq,stamp FROM matches ${cut} ORDER BY stamp DESC,seq DESC LIMIT :size),
        page AS (SELECT h.seq, h.stamp createdAt, c.id conversationId, t.body title, s.id spaceId,s.name spaceName,
        m.id messageId,m.id branchAnchor,m.role,m.model_id modelId,
        CASE WHEN e.message_id='' THEN c.favorite_at ELSE m.favorite_at END favoriteAt,
        substr(e.body,max(1,${positionSql}-40),length(:needle)+100) snippet
        FROM hits h CROSS JOIN ai_search_entries e ON e.seq=h.seq JOIN ai_conversations c ON c.id=e.conversation_id
        JOIN ai_search_entries t ON t.conversation_id=c.id AND t.message_id='' AND t.user_id=e.user_id
        LEFT JOIN ai_messages m ON m.id=e.message_id AND m.conversation_id=c.id
        LEFT JOIN ai_spaces s ON s.id=c.space_id AND s.user_id=e.user_id AND s.deleted_at IS NULL
        WHERE e.user_id=:owner AND ${visible})
        SELECT page.*, totals.n FROM (SELECT count(*) n FROM matches) totals LEFT JOIN page ON TRUE ORDER BY createdAt DESC,seq DESC`)
        .all({ ...args, size: limit + 1 }) as unknown as (HistoryHit & {
        seq: number;
        n: number;
    })[];
    const total = rows[0].n;
    if (rows[0].seq == null) return { items: [], total, nextCursor: null };
    const more = rows.length > limit;
    if (more) rows.pop();
    const tail = rows.at(-1);
    const position =
        more && tail ? [ceiling, tail.createdAt, tail.seq].join(":") : null;
    return {
        items: rows.map(({ seq: _seq, n: _count, ...hit }) => hit),
        total,
        nextCursor: position ? `${fingerprint(position)}:${position}` : null,
    };
}

export async function searchHistory(
    store: DatabaseStore,
    owner: string,
    q: HistoryQuery,
): Promise<HistoryPage> {
    for (;;) {
        const result = await store.nativeTransaction((db) => {
            if (
                q.spaceId &&
                !db
                    .prepare(
                        "SELECT 1 FROM ai_spaces WHERE user_id=? AND id=? AND deleted_at IS NULL",
                    )
                    .get(owner, q.spaceId)
            )
                throw new AiServiceError("空间不存在", 404);
            if (backfillBatch(db, owner)) return null;
            return page(db, owner, q);
        });
        if (result) return result;
        await setImmediate();
    }
}
