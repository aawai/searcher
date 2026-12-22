import {
    and,
    asc,
    desc,
    eq,
    gt,
    inArray,
    isNotNull,
    isNull,
    lt,
    ne,
    or,
    sql,
} from "drizzle-orm";
import type { DatabaseStore, SearchDatabase } from "../../db/database.ts";
import {
    documentAssets,
    documentNotebooks,
    documents,
    documentVersions,
} from "../../db/schema.ts";
import {
    type CreateDocumentInput,
    DOCUMENT_BODY_MAX_LENGTH,
    DOCUMENT_PAGE_DEFAULT_LIMIT,
    DOCUMENT_PAGE_MAX_LIMIT,
    DOCUMENT_SNAPSHOT_INTERVAL_MS,
    DOCUMENT_SNAPSHOT_RETENTION,
    DOCUMENT_TITLE_MAX_LENGTH,
    type DocumentBacklinksDto,
    type DocumentDto,
    type DocumentLinkItemDto,
    type DocumentListInput,
    type DocumentPageDto,
    type DocumentScope,
    type DocumentSummaryDto,
    type DocumentTagsDto,
    type DocumentVersionDto,
    type DocumentVersionReason,
    type HomeOrderDto,
    type PositionDocumentInput,
    type UpdateDocumentInput,
    type UpdateHomeOrderInput,
} from "../../shared/documents.ts";
import {
    DocumentConflictError,
    DocumentHomeOrderConflictError,
    DocumentNotFoundError,
    DocumentValidationError,
} from "./errors.ts";
import { documentDisplayTitle, documentSnippet } from "./markdown.ts";
import {
    extractBacklinkSnippet,
    extractDocumentMetadata,
    extractTags,
    extractWikiLinks,
    normalizeLinkTarget,
    normalizeTag,
} from "./links-tags.ts";
import { DocumentsEvents } from "./events.ts";
import {
    type DocumentAssetStore,
    parseDocumentAssetFsFilename,
} from "./asset-store.ts";

// SQLite trim defaults to ASCII space; match ECMAScript String.trim for titles.
const TITLE_WHITESPACE =
    "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";
const INVALID_CURSOR_ERROR = "分页参数无效，请刷新页面重试";

type DbTx = Parameters<Parameters<SearchDatabase["transaction"]>[0]>[0];
type DbHandle = SearchDatabase | DbTx;
type DocRow = typeof documents.$inferSelect;
type DocWithNotebook = { doc: DocRow; notebookName: string | null };

const SUMMARY_COLUMNS = {
    id: documents.id,
    title: documents.title,
    notebookId: documents.notebookId,
    notebookName: documentNotebooks.name,
    isFavorite: documents.isFavorite,
    isHomeFixed: documents.isHomeFixed,
    homeSortOrder: documents.homeSortOrder,
    createdAt: documents.createdAt,
    updatedAt: documents.updatedAt,
} as const;

function docWhere(userId: string, id: string, liveOnly = false) {
    return and(
        eq(documents.id, id),
        eq(documents.userId, userId),
        liveOnly ? isNull(documents.deletedAt) : undefined,
    );
}

function bodyPreviewExpr() {
    return sql<
        string
    >`CASE WHEN length(trim(coalesce(${documents.title}, ''), ${TITLE_WHITESPACE})) = 0 THEN substr(${documents.currentBody}, 1, 4096) ELSE substr(${documents.currentBody}, 1, 300) END`
        .as("body_preview");
}

function updatedAtCursorCondition(upd: number, id: string) {
    return or(
        lt(documents.updatedAt, upd),
        and(eq(documents.updatedAt, upd), lt(documents.id, id)),
    );
}

function notebookScopeFilter(notebookId: string | null) {
    return notebookId === null
        ? isNull(documents.notebookId)
        : eq(documents.notebookId, notebookId);
}

interface ListCursorPayload {
    readonly u: string;
    readonly s: string;
    readonly v: {
        readonly fav?: number;
        readonly home?: number;
        readonly created?: number;
        readonly sort?: number;
        readonly upd: number;
        readonly id: string;
    };
}

interface SearchCursorPayload {
    readonly u: string;
    readonly q: string;
    readonly v: {
        readonly rank: number;
        readonly id: string;
    };
}

function encodeCursor(data: unknown): string {
    const bytes = new TextEncoder().encode(JSON.stringify(data));
    let binary = "";
    for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary)
        .replace(/\+/g, "-")
        .replace(/\//g, "_")
        .replace(/=+$/, "");
}

function decodeCursor<T>(cursor: string): T {
    try {
        let base64 = cursor.replace(/-/g, "+").replace(/_/g, "/");
        while (base64.length % 4 !== 0) base64 += "=";
        const binary = atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }
        return JSON.parse(new TextDecoder().decode(bytes)) as T;
    } catch {
        throw new DocumentValidationError(INVALID_CURSOR_ERROR);
    }
}

function paginate<T>(
    rows: T[],
    limit: number,
    buildCursor: (last: T) => unknown,
): { items: T[]; nextCursor: string | null } {
    const hasNext = rows.length > limit;
    const items = hasNext ? rows.slice(0, limit) : rows;
    const nextCursor = hasNext && items.length > 0
        ? encodeCursor(buildCursor(items[items.length - 1]))
        : null;
    return { items, nextCursor };
}

function scopeToKey(scope: DocumentScope): string {
    if (scope.type === "notebook") return `notebook:${scope.notebookId}`;
    if (scope.type === "tag") return `tag:${normalizeTag(scope.tag)}`;
    return scope.type;
}

// documents_fts uses the trigram tokenizer: MATCH is a substring search for phrases of at least
// 3 characters and can never match a shorter one. Shorter terms are answered by scanning the
// owner's live documents instead. Every term is a literal; none of it reaches FTS5 as syntax.
const TRIGRAM_MIN_LENGTH = 3;
// Scan results have no bm25 score; ranking by recency keeps the cursor shape (rank, id) identical
// to MATCH results. A title hit sorts ahead of any body hit by this constant (> any epoch ms).
const SCAN_TITLE_HIT_BONUS = 10_000_000_000_000;

interface SearchTerms {
    /** Quoted FTS5 phrases for terms of >= 3 characters, ANDed. */
    readonly match: string | null;
    /** Raw terms of 1–2 characters, matched as case-insensitive substrings. */
    readonly scan: readonly string[];
}

function parseSearchTerms(raw: string): SearchTerms {
    const phrases: string[] = [];
    const scan: string[] = [];
    for (const term of raw.split(/\s+/)) {
        if (term.length === 0) continue;
        if ([...term].length >= TRIGRAM_MIN_LENGTH) {
            phrases.push(`"${term.replaceAll('"', '""')}"`);
        } else {
            scan.push(term);
        }
    }
    return {
        match: phrases.length > 0 ? phrases.join(" AND ") : null,
        scan,
    };
}

export class DocumentsService {
    readonly events = new DocumentsEvents();

    constructor(
        private readonly store: DatabaseStore,
        private readonly now: () => number = Date.now,
        private readonly assetStore?: DocumentAssetStore,
    ) {}

    #tx<T>(fn: (tx: DbTx) => Promise<T>): Promise<T> {
        return this.store.run((db) => db.transaction(fn));
    }

    #assertVersion(version: number, label = "版本号"): void {
        if (
            typeof version !== "number" ||
            !Number.isInteger(version) ||
            version < 1
        ) {
            throw new DocumentValidationError(`${label}必须是正整数`);
        }
    }

    #validateTitle(title: string | null | undefined): void {
        if (title === undefined || title === null) return;
        if (typeof title !== "string") {
            throw new DocumentValidationError("标题必须是字符串");
        }
        if (title.length > DOCUMENT_TITLE_MAX_LENGTH) {
            throw new DocumentValidationError(
                `笔记标题不能超过 ${DOCUMENT_TITLE_MAX_LENGTH} 个字符`,
            );
        }
    }

    #validateBody(body: string | undefined): void {
        if (body === undefined) return;
        if (typeof body !== "string") {
            throw new DocumentValidationError("正文必须是字符串");
        }
        if (body.length > DOCUMENT_BODY_MAX_LENGTH) {
            throw new DocumentValidationError(
                `笔记正文不能超过 ${DOCUMENT_BODY_MAX_LENGTH} 个字符`,
            );
        }
    }

    #validateLimit(limit: number | undefined): number {
        if (limit === undefined) return DOCUMENT_PAGE_DEFAULT_LIMIT;
        if (
            typeof limit !== "number" ||
            !Number.isInteger(limit) ||
            limit < 1 ||
            limit > DOCUMENT_PAGE_MAX_LIMIT
        ) {
            throw new DocumentValidationError(
                `每页条数需为 1–${DOCUMENT_PAGE_MAX_LIMIT} 之间的整数`,
            );
        }
        return limit;
    }

    #toSummaryDto(row: {
        id: string;
        title: string | null;
        notebookId: string | null;
        notebookName?: string | null;
        isFavorite: boolean;
        isHomeFixed: boolean;
        homeSortOrder: number;
        createdAt: number;
        updatedAt: number;
        bodyPreview: string;
    }): DocumentSummaryDto {
        return {
            id: row.id,
            title: row.title,
            displayTitle: documentDisplayTitle(row.title, row.bodyPreview),
            snippet: documentSnippet(row.bodyPreview),
            notebookId: row.notebookId,
            ...(row.notebookName ? { notebookName: row.notebookName } : {}),
            isFavorite: Boolean(row.isFavorite),
            isHomeFixed: Boolean(row.isHomeFixed),
            homeSortOrder: row.homeSortOrder,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
        };
    }

    #toDocumentDto(
        doc: DocRow,
        notebookName?: string | null,
    ): DocumentDto {
        return {
            ...this.#toSummaryDto({
                ...doc,
                notebookName,
                bodyPreview: doc.currentBody,
            }),
            body: doc.currentBody,
            version: doc.currentVersion,
        };
    }

    async #findDocWithNotebook(
        db: DbHandle,
        userId: string,
        id: string,
        liveOnly = false,
    ): Promise<DocWithNotebook> {
        const [row] = await db
            .select({ doc: documents, notebookName: documentNotebooks.name })
            .from(documents)
            .leftJoin(
                documentNotebooks,
                eq(documents.notebookId, documentNotebooks.id),
            )
            .where(docWhere(userId, id, liveOnly))
            .limit(1);
        if (!row) throw new DocumentNotFoundError();
        return row;
    }

    #assertCurrentVersion(existing: DocWithNotebook, version: number): void {
        if (existing.doc.currentVersion !== version) {
            throw new DocumentConflictError(
                this.#toDocumentDto(existing.doc, existing.notebookName),
            );
        }
    }

    async #requireLiveDocForVersion(
        tx: DbHandle,
        userId: string,
        id: string,
        version: number,
    ): Promise<DocWithNotebook> {
        const existing = await this.#findDocWithNotebook(tx, userId, id, true);
        this.#assertCurrentVersion(existing, version);
        return existing;
    }

    async #findNotebookName(
        tx: DbHandle,
        userId: string,
        notebookId: string,
    ): Promise<string | null> {
        const rows = await tx
            .select({ name: documentNotebooks.name })
            .from(documentNotebooks)
            .where(
                and(
                    eq(documentNotebooks.id, notebookId),
                    eq(documentNotebooks.userId, userId),
                ),
            )
            .limit(1);
        return rows[0]?.name ?? null;
    }

    async #requireNotebookName(
        tx: DbHandle,
        userId: string,
        notebookId: string,
    ): Promise<string> {
        const name = await this.#findNotebookName(tx, userId, notebookId);
        if (name === null) throw new DocumentNotFoundError("笔记本不存在");
        return name;
    }

    async #nextSortOrder(
        tx: DbHandle,
        userId: string,
        notebookId: string | null,
    ): Promise<number> {
        const first = await tx
            .select({ sort: documents.sortOrder })
            .from(documents)
            .where(
                and(
                    eq(documents.userId, userId),
                    notebookScopeFilter(notebookId),
                    isNull(documents.deletedAt),
                ),
            )
            .orderBy(asc(documents.sortOrder))
            .limit(1);
        return (first[0]?.sort ?? 0) - 1;
    }

    async #nextHomeSortOrder(
        tx: DbHandle,
        userId: string,
        excludeId?: string,
    ): Promise<number> {
        const lastHome = await tx
            .select({ homeSortOrder: documents.homeSortOrder })
            .from(documents)
            .where(
                and(
                    eq(documents.userId, userId),
                    eq(documents.isHomeFixed, true),
                    excludeId ? ne(documents.id, excludeId) : undefined,
                    isNull(documents.deletedAt),
                ),
            )
            .orderBy(desc(documents.homeSortOrder))
            .limit(1);
        return lastHome.length > 0 ? lastHome[0].homeSortOrder + 1 : 0;
    }

    async #insertVersion(
        tx: DbHandle,
        row: {
            documentId: string;
            userId: string;
            version: number;
            title: string | null;
            body: string;
            reason: DocumentVersionReason;
            createdAt: number;
        },
    ): Promise<void> {
        await tx.insert(documentVersions).values({
            id: crypto.randomUUID(),
            ...row,
        }).run();
    }

    #emitUpdated(
        userId: string,
        documentId: string,
        version: number,
        updatedAt: number,
    ): void {
        this.events.emit(userId, { documentId, version, updatedAt });
    }

    #parseListCursor(
        cursor: string | undefined,
        userId: string,
        scopeKey: string,
        scopeType?: DocumentScope["type"],
    ): ListCursorPayload | null {
        if (!cursor) return null;
        const payload = decodeCursor<ListCursorPayload>(cursor);
        const v = payload?.v;
        const valid = payload &&
            typeof payload === "object" &&
            payload.u === userId &&
            payload.s === scopeKey &&
            v &&
            typeof v.upd === "number" &&
            typeof v.id === "string" &&
            (scopeType !== "all" || typeof v.fav === "number") &&
            (scopeType !== "home" ||
                (typeof v.home === "number" &&
                    typeof v.created === "number")) &&
            ((scopeType !== "notebook" && scopeType !== "uncategorized") ||
                typeof v.sort === "number");
        if (!valid) throw new DocumentValidationError(INVALID_CURSOR_ERROR);
        return payload;
    }

    async get(userId: string, id: string): Promise<DocumentDto> {
        return await this.store.run(async (db) => {
            const { doc, notebookName } = await this.#findDocWithNotebook(
                db,
                userId,
                id,
            );
            return this.#toDocumentDto(doc, notebookName);
        });
    }

    async markOpened(userId: string, id: string): Promise<void> {
        await this.store.run(async (db) => {
            const rows = await db
                .select({ id: documents.id })
                .from(documents)
                .where(docWhere(userId, id, true))
                .limit(1);
            if (!rows.length) throw new DocumentNotFoundError();
            await db
                .update(documents)
                .set({ lastOpenedAt: this.now() })
                .where(docWhere(userId, id))
                .run();
        });
    }

    async lastOpened(userId: string): Promise<{ id: string } | null> {
        return await this.store.run(async (db) => {
            const rows = await db
                .select({ id: documents.id })
                .from(documents)
                .where(
                    and(
                        eq(documents.userId, userId),
                        isNull(documents.deletedAt),
                        isNotNull(documents.lastOpenedAt),
                    ),
                )
                .orderBy(desc(documents.lastOpenedAt), desc(documents.id))
                .limit(1);
            return rows[0] ?? null;
        });
    }

    async position(
        userId: string,
        id: string,
        input: PositionDocumentInput,
    ): Promise<DocumentSummaryDto> {
        if (input.beforeId !== undefined && input.afterId !== undefined) {
            throw new DocumentValidationError("不能同时指定前后位置");
        }
        const result = await this.#tx(async (tx) => {
            const [current] = await tx
                .select()
                .from(documents)
                .where(docWhere(userId, id, true))
                .limit(1);
            if (!current) throw new DocumentNotFoundError();

            const notebookName = input.notebookId !== null
                ? await this.#requireNotebookName(tx, userId, input.notebookId)
                : null;

            const anchor = input.beforeId ?? input.afterId;
            if (anchor !== undefined) {
                const [anchorRow] = await tx
                    .select({
                        id: documents.id,
                        notebookId: documents.notebookId,
                    })
                    .from(documents)
                    .where(docWhere(userId, anchor, true))
                    .limit(1);
                if (!anchorRow) throw new DocumentNotFoundError();
                if (
                    anchorRow.notebookId !== input.notebookId || anchor === id
                ) {
                    throw new DocumentValidationError(
                        "目标笔记不在目标笔记本中",
                    );
                }
            }

            const siblings = await tx
                .select({ id: documents.id, sortOrder: documents.sortOrder })
                .from(documents)
                .where(
                    and(
                        eq(documents.userId, userId),
                        isNull(documents.deletedAt),
                        notebookScopeFilter(input.notebookId),
                    ),
                )
                .orderBy(asc(documents.sortOrder), asc(documents.id))
                .all();

            const previous = new Map(
                siblings.map((row) => [row.id, row.sortOrder]),
            );
            const ids = siblings
                .map((row) => row.id)
                .filter((siblingId) => siblingId !== id);
            const index = anchor === undefined ? 0 : ids.indexOf(anchor) +
                (input.afterId !== undefined ? 1 : 0);
            ids.splice(index, 0, id);

            for (const [sortOrder, siblingId] of ids.entries()) {
                const moved = siblingId === id;
                if (!moved && previous.get(siblingId) === sortOrder) continue;
                await tx
                    .update(documents)
                    .set(
                        moved
                            ? { notebookId: input.notebookId, sortOrder }
                            : { sortOrder },
                    )
                    .where(docWhere(userId, siblingId))
                    .run();
            }

            return {
                summary: this.#toSummaryDto({
                    ...current,
                    notebookId: input.notebookId,
                    notebookName,
                    bodyPreview: current.currentBody,
                }),
                version: current.currentVersion,
            };
        });
        this.#emitUpdated(
            userId,
            id,
            result.version,
            result.summary.updatedAt,
        );
        return result.summary;
    }

    async create(
        userId: string,
        input: CreateDocumentInput,
    ): Promise<DocumentDto> {
        this.#validateTitle(input.title);
        this.#validateBody(input.body);

        const currentTime = this.now();
        const documentId = crypto.randomUUID();
        const initialTitle = input.title ?? null;
        const initialBody = input.body ?? "";
        const notebookId = input.notebookId ?? null;

        const result = await this.#tx(async (tx) => {
            const notebookName = notebookId !== null
                ? await this.#requireNotebookName(tx, userId, notebookId)
                : null;
            const sortOrder = await this.#nextSortOrder(tx, userId, notebookId);
            const isHomeFixed = input.isHomeFixed ?? false;
            const homeSortOrder =
                isHomeFixed && input.homeSortOrder === undefined
                    ? await this.#nextHomeSortOrder(tx, userId)
                    : (input.homeSortOrder ?? 0);

            const docRow: DocRow = {
                id: documentId,
                userId,
                notebookId,
                title: initialTitle,
                currentBody: initialBody,
                currentVersion: 1,
                isFavorite: input.isFavorite ?? false,
                isHomeFixed,
                homeSortOrder,
                sortOrder,
                lastOpenedAt: null,
                deletedAt: null,
                createdAt: currentTime,
                updatedAt: currentTime,
            };

            await tx.insert(documents).values(docRow).run();
            await this.#insertVersion(tx, {
                documentId,
                userId,
                version: 1,
                title: initialTitle,
                body: initialBody,
                reason: "snapshot",
                createdAt: currentTime,
            });
            return this.#toDocumentDto(docRow, notebookName);
        });
        this.#emitUpdated(userId, result.id, result.version, result.updatedAt);
        return result;
    }

    async update(
        userId: string,
        id: string,
        input: UpdateDocumentInput,
    ): Promise<DocumentDto> {
        this.#assertVersion(input.version);
        this.#validateTitle(input.title);
        this.#validateBody(input.body);

        const result = await this.#tx(async (tx) => {
            const { doc: current, notebookName } = await this
                .#requireLiveDocForVersion(tx, userId, id, input.version);
            const currentTime = this.now();
            const nextVersion = current.currentVersion + 1;
            const updatedIsHomeFixed = input.isHomeFixed ?? current.isHomeFixed;
            const patch = {
                title: input.title !== undefined ? input.title : current.title,
                currentBody: input.body ?? current.currentBody,
                isFavorite: input.isFavorite ?? current.isFavorite,
                isHomeFixed: updatedIsHomeFixed,
                homeSortOrder: !current.isHomeFixed &&
                        updatedIsHomeFixed &&
                        input.homeSortOrder === undefined
                    ? await this.#nextHomeSortOrder(tx, userId, id)
                    : (input.homeSortOrder ?? current.homeSortOrder),
                currentVersion: nextVersion,
                updatedAt: currentTime,
            };

            await tx
                .update(documents)
                .set(patch)
                .where(
                    and(
                        docWhere(userId, id, true),
                        eq(documents.currentVersion, input.version),
                    ),
                )
                .run();

            if (
                patch.title !== current.title ||
                patch.currentBody !== current.currentBody
            ) {
                const origin = input.origin ?? "autosave";
                let shouldSnapshot = origin !== "autosave";

                if (origin === "autosave") {
                    const lastSnapshots = await tx
                        .select({ createdAt: documentVersions.createdAt })
                        .from(documentVersions)
                        .where(
                            and(
                                eq(documentVersions.documentId, id),
                                eq(documentVersions.userId, userId),
                            ),
                        )
                        .orderBy(desc(documentVersions.createdAt))
                        .limit(1);
                    const lastSnapshotAt = lastSnapshots[0]?.createdAt ?? 0;
                    shouldSnapshot = currentTime - lastSnapshotAt >=
                        DOCUMENT_SNAPSHOT_INTERVAL_MS;
                }

                if (shouldSnapshot) {
                    const reason: DocumentVersionReason = origin === "autosave"
                        ? "snapshot"
                        : origin;
                    await this.#insertVersion(tx, {
                        documentId: id,
                        userId,
                        version: nextVersion,
                        title: patch.title,
                        body: patch.currentBody,
                        reason,
                        createdAt: currentTime,
                    });
                    if (reason === "snapshot") {
                        await tx.run(sql`
                            DELETE FROM document_versions
                            WHERE document_id = ${id}
                              AND reason = 'snapshot'
                              AND id NOT IN (
                                SELECT id FROM document_versions
                                WHERE document_id = ${id} AND reason = 'snapshot'
                                ORDER BY created_at DESC, version DESC
                                LIMIT ${DOCUMENT_SNAPSHOT_RETENTION}
                              )
                        `);
                    }
                }
            }

            return this.#toDocumentDto({ ...current, ...patch }, notebookName);
        });
        this.#emitUpdated(userId, id, result.version, result.updatedAt);
        return result;
    }

    async updateHomeOrder(
        userId: string,
        input: UpdateHomeOrderInput,
    ): Promise<HomeOrderDto> {
        if (
            !input ||
            !Array.isArray(input.ids) ||
            input.ids.length < 1 ||
            input.ids.length > 500
        ) {
            throw new DocumentValidationError(
                "首页笔记排序列表长度必须为 1 到 500",
            );
        }
        const ids: string[] = [];
        const seen = new Set<string>();
        for (const rawId of input.ids) {
            const id = typeof rawId === "string" ? rawId.trim() : "";
            if (id.length === 0) {
                throw new DocumentValidationError("ID 不能为空");
            }
            if (seen.has(id)) {
                throw new DocumentValidationError("笔记 ID 不能重复");
            }
            seen.add(id);
            ids.push(id);
        }

        return await this.#tx(async (tx) => {
            const ownedRows = await tx
                .select({
                    id: documents.id,
                    isHomeFixed: documents.isHomeFixed,
                })
                .from(documents)
                .where(
                    and(
                        eq(documents.userId, userId),
                        isNull(documents.deletedAt),
                        inArray(documents.id, ids),
                    ),
                )
                .all();

            if (ownedRows.length !== ids.length) {
                throw new DocumentNotFoundError();
            }
            if (ownedRows.some((row) => !row.isHomeFixed)) {
                throw new DocumentHomeOrderConflictError();
            }

            const homeRows = await tx
                .select({ id: documents.id })
                .from(documents)
                .where(
                    and(
                        eq(documents.userId, userId),
                        isNull(documents.deletedAt),
                        eq(documents.isHomeFixed, true),
                    ),
                )
                .all();

            if (homeRows.length !== ids.length) {
                throw new DocumentHomeOrderConflictError();
            }

            const items: Array<{ id: string; homeSortOrder: number }> = [];
            for (let index = 0; index < ids.length; index++) {
                const id = ids[index];
                await tx
                    .update(documents)
                    .set({ homeSortOrder: index })
                    .where(docWhere(userId, id, true))
                    .run();
                items.push({ id, homeSortOrder: index });
            }
            return { items };
        });
    }

    async softDelete(
        userId: string,
        id: string,
        version: number,
    ): Promise<void> {
        this.#assertVersion(version);

        const event = await this.#tx(async (tx) => {
            const existing = await this.#requireLiveDocForVersion(
                tx,
                userId,
                id,
                version,
            );
            const currentTime = this.now();
            const nextVersion = existing.doc.currentVersion + 1;
            await tx
                .update(documents)
                .set({
                    deletedAt: currentTime,
                    currentVersion: nextVersion,
                    updatedAt: currentTime,
                })
                .where(
                    and(
                        docWhere(userId, id, true),
                        eq(documents.currentVersion, version),
                    ),
                )
                .run();
            return { version: nextVersion, updatedAt: currentTime };
        });
        this.#emitUpdated(userId, id, event.version, event.updatedAt);
    }

    async restore(userId: string, id: string): Promise<DocumentDto> {
        const result = await this.#tx(async (tx) => {
            const { doc: current, notebookName } = await this
                .#findDocWithNotebook(tx, userId, id);
            if (current.deletedAt === null) {
                return {
                    dto: this.#toDocumentDto(current, notebookName),
                    changed: false,
                };
            }
            let finalNotebookId = current.notebookId;
            let finalNotebookName = notebookName;

            if (finalNotebookId !== null) {
                const foundName = await this.#findNotebookName(
                    tx,
                    userId,
                    finalNotebookId,
                );
                if (foundName === null) {
                    finalNotebookId = null;
                    finalNotebookName = null;
                } else {
                    finalNotebookName = foundName;
                }
            }

            const patch = {
                deletedAt: null,
                notebookId: finalNotebookId,
                sortOrder: await this.#nextSortOrder(
                    tx,
                    userId,
                    finalNotebookId,
                ),
                updatedAt: this.now(),
                currentVersion: current.currentVersion + 1,
            };

            await tx
                .update(documents)
                .set(patch)
                .where(docWhere(userId, id))
                .run();

            return {
                dto: this.#toDocumentDto(
                    { ...current, ...patch },
                    finalNotebookName,
                ),
                changed: true,
            };
        });
        if (result.changed) {
            this.#emitUpdated(
                userId,
                id,
                result.dto.version,
                result.dto.updatedAt,
            );
        }
        return result.dto;
    }

    async permanentDelete(
        userId: string,
        id: string,
        version?: number,
    ): Promise<void> {
        if (version !== undefined) this.#assertVersion(version);

        const runDelete = async () => {
            const { event, fsRefs } = await this.#tx(async (tx) => {
                const existing = await this.#findDocWithNotebook(
                    tx,
                    userId,
                    id,
                );
                if (version !== undefined) {
                    this.#assertCurrentVersion(existing, version);
                }
                const assetRows = await tx
                    .select({ storageRef: documentAssets.storageRef })
                    .from(documentAssets)
                    .where(
                        and(
                            eq(documentAssets.documentId, id),
                            eq(documentAssets.userId, userId),
                        ),
                    )
                    .all();
                const fsRefs = assetRows
                    .map((row) => row.storageRef)
                    .filter((ref) =>
                        parseDocumentAssetFsFilename(ref) !== null
                    );
                await tx.delete(documents).where(docWhere(userId, id)).run();
                return {
                    event: {
                        version: existing.doc.currentVersion + 1,
                        updatedAt: this.now(),
                    },
                    fsRefs,
                };
            });
            if (this.assetStore) {
                for (const ref of fsRefs) {
                    await this.assetStore.remove(ref).catch(() => {});
                }
            }
            return event;
        };
        const event = this.assetStore
            ? await this.assetStore.withLock(runDelete)
            : await runDelete();
        this.#emitUpdated(userId, id, event.version, event.updatedAt);
    }

    async versions(userId: string, id: string): Promise<DocumentVersionDto[]> {
        return await this.store.run(async (db) => {
            const docExists = await db
                .select({ id: documents.id })
                .from(documents)
                .where(docWhere(userId, id))
                .limit(1);
            if (docExists.length === 0) throw new DocumentNotFoundError();

            const rows = await db
                .select()
                .from(documentVersions)
                .where(
                    and(
                        eq(documentVersions.documentId, id),
                        eq(documentVersions.userId, userId),
                    ),
                )
                .orderBy(desc(documentVersions.version))
                .all();

            return rows.map((r) => ({
                id: r.id,
                documentId: r.documentId,
                version: r.version,
                title: r.title,
                body: r.body,
                reason: r.reason as DocumentVersionReason,
                createdAt: r.createdAt,
            }));
        });
    }

    async restoreVersion(
        userId: string,
        id: string,
        targetVersion: number,
        version: number,
    ): Promise<DocumentDto> {
        this.#assertVersion(version);
        this.#assertVersion(targetVersion, "目标版本号");

        const result = await this.#tx(async (tx) => {
            const { doc: current, notebookName } = await this
                .#requireLiveDocForVersion(tx, userId, id, version);

            const [target] = await tx
                .select()
                .from(documentVersions)
                .where(
                    and(
                        eq(documentVersions.documentId, id),
                        eq(documentVersions.userId, userId),
                        eq(documentVersions.version, targetVersion),
                    ),
                )
                .limit(1);
            if (!target) {
                throw new DocumentNotFoundError("指定历史版本不存在");
            }

            const patch = {
                title: target.title,
                currentBody: target.body,
                currentVersion: current.currentVersion + 1,
                updatedAt: this.now(),
            };

            await tx
                .update(documents)
                .set(patch)
                .where(
                    and(
                        docWhere(userId, id),
                        eq(documents.currentVersion, version),
                    ),
                )
                .run();

            await this.#insertVersion(tx, {
                documentId: id,
                userId,
                version: patch.currentVersion,
                title: target.title,
                body: target.body,
                reason: "restore",
                createdAt: patch.updatedAt,
            });

            return this.#toDocumentDto({ ...current, ...patch }, notebookName);
        });
        this.#emitUpdated(userId, id, result.version, result.updatedAt);
        return result;
    }

    async list(
        userId: string,
        input: DocumentListInput & { includeBody: true },
    ): Promise<{ items: DocumentDto[]; nextCursor: string | null }>;
    async list(
        userId: string,
        input?: DocumentListInput,
    ): Promise<DocumentPageDto>;
    async list(
        userId: string,
        input: DocumentListInput = {},
    ): Promise<
        DocumentPageDto | { items: DocumentDto[]; nextCursor: string | null }
    > {
        const limit = this.#validateLimit(input.limit);
        const scope = input.scope ?? { type: "all" };
        if (scope.type === "tag") {
            return await this.#listByTag(userId, scope.tag, {
                limit,
                cursor: input.cursor,
            });
        }
        const scopeKey = scopeToKey(scope);
        const includeBody = Boolean(input.includeBody);
        const cursorPayload = this.#parseListCursor(
            input.cursor,
            userId,
            scopeKey,
            scope.type,
        );

        return await this.store.run(async (db) => {
            const baseWhere = and(
                eq(documents.userId, userId),
                isNull(documents.deletedAt),
                scope.type === "home"
                    ? eq(documents.isHomeFixed, true)
                    : scope.type === "favorite"
                    ? eq(documents.isFavorite, true)
                    : scope.type === "notebook"
                    ? eq(documents.notebookId, scope.notebookId)
                    : scope.type === "uncategorized"
                    ? isNull(documents.notebookId)
                    : undefined,
            );

            let cursorCondition;
            if (cursorPayload) {
                const { fav, home, created, upd, id, sort } = cursorPayload.v;
                if (
                    (scope.type === "notebook" ||
                        scope.type === "uncategorized") && sort !== undefined
                ) {
                    cursorCondition = or(
                        gt(documents.sortOrder, sort),
                        and(
                            eq(documents.sortOrder, sort),
                            gt(documents.id, id),
                        ),
                    );
                } else if (
                    scope.type === "home" && home !== undefined &&
                    created !== undefined
                ) {
                    cursorCondition = or(
                        gt(documents.homeSortOrder, home),
                        and(
                            eq(documents.homeSortOrder, home),
                            or(
                                gt(documents.createdAt, created),
                                and(
                                    eq(documents.createdAt, created),
                                    gt(documents.id, id),
                                ),
                            ),
                        ),
                    );
                } else if (scope.type === "all" && fav !== undefined) {
                    const favExpr = sql<
                        number
                    >`CASE WHEN ${documents.isFavorite} THEN 1 ELSE 0 END`;
                    cursorCondition = or(
                        lt(favExpr, fav),
                        and(
                            eq(favExpr, fav),
                            updatedAtCursorCondition(upd, id),
                        ),
                    );
                } else {
                    cursorCondition = updatedAtCursorCondition(upd, id);
                }
            }

            const order = scope.type === "home"
                ? [
                    asc(documents.homeSortOrder),
                    asc(documents.createdAt),
                    asc(documents.id),
                ]
                : scope.type === "notebook" || scope.type === "uncategorized"
                ? [asc(documents.sortOrder), asc(documents.id)]
                : [
                    ...(scope.type === "all"
                        ? [desc(documents.isFavorite)]
                        : []),
                    desc(documents.updatedAt),
                    desc(documents.id),
                ];

            const rows = await db
                .select({
                    ...SUMMARY_COLUMNS,
                    sortOrder: documents.sortOrder,
                    bodyPreview: includeBody
                        ? documents.currentBody
                        : bodyPreviewExpr(),
                    currentVersion: documents.currentVersion,
                })
                .from(documents)
                .leftJoin(
                    documentNotebooks,
                    eq(documents.notebookId, documentNotebooks.id),
                )
                .where(and(baseWhere, cursorCondition))
                .orderBy(...order)
                .limit(limit + 1);

            const { items, nextCursor } = paginate(
                rows,
                limit,
                (last): ListCursorPayload => ({
                    u: userId,
                    s: scopeKey,
                    v: {
                        ...(scope.type === "all"
                            ? { fav: last.isFavorite ? 1 : 0 }
                            : {}),
                        ...(scope.type === "home"
                            ? {
                                home: last.homeSortOrder,
                                created: last.createdAt,
                            }
                            : {}),
                        ...(scope.type === "notebook" ||
                                scope.type === "uncategorized"
                            ? { sort: last.sortOrder }
                            : {}),
                        upd: last.updatedAt,
                        id: last.id,
                    },
                }),
            );

            if (includeBody) {
                return {
                    items: items.map((r): DocumentDto => ({
                        ...this.#toSummaryDto(r),
                        body: r.bodyPreview,
                        version: r.currentVersion,
                    })),
                    nextCursor,
                };
            }
            return {
                items: items.map((r) => this.#toSummaryDto(r)),
                nextCursor,
            };
        });
    }

    async listTrash(
        userId: string,
        input: { limit?: number; cursor?: string } = {},
    ): Promise<DocumentPageDto> {
        const limit = this.#validateLimit(input.limit);
        const scopeKey = "trash";
        const cursorPayload = this.#parseListCursor(
            input.cursor,
            userId,
            scopeKey,
        );

        return await this.store.run(async (db) => {
            const cursorCondition = cursorPayload
                ? updatedAtCursorCondition(
                    cursorPayload.v.upd,
                    cursorPayload.v.id,
                )
                : undefined;

            const rows = await db
                .select({
                    ...SUMMARY_COLUMNS,
                    bodyPreview: bodyPreviewExpr(),
                })
                .from(documents)
                .leftJoin(
                    documentNotebooks,
                    eq(documents.notebookId, documentNotebooks.id),
                )
                .where(
                    and(
                        eq(documents.userId, userId),
                        isNotNull(documents.deletedAt),
                        cursorCondition,
                    ),
                )
                .orderBy(desc(documents.updatedAt), desc(documents.id))
                .limit(limit + 1);

            const { items, nextCursor } = paginate(
                rows,
                limit,
                (last): ListCursorPayload => ({
                    u: userId,
                    s: scopeKey,
                    v: { upd: last.updatedAt, id: last.id },
                }),
            );
            return {
                items: items.map((r) => this.#toSummaryDto(r)),
                nextCursor,
            };
        });
    }

    async search(
        userId: string,
        q: string,
        input: { limit?: number; cursor?: string } = {},
    ): Promise<DocumentPageDto> {
        const limit = this.#validateLimit(input.limit);
        const cleanQuery = q.trim();
        if (cleanQuery.length === 0) return { items: [], nextCursor: null };

        const terms = parseSearchTerms(cleanQuery);
        let cursorPayload: SearchCursorPayload | null = null;
        if (input.cursor) {
            cursorPayload = decodeCursor<SearchCursorPayload>(input.cursor);
            if (
                !cursorPayload ||
                typeof cursorPayload !== "object" ||
                cursorPayload.u !== userId ||
                cursorPayload.q !== cleanQuery ||
                !cursorPayload.v ||
                typeof cursorPayload.v.rank !== "number" ||
                typeof cursorPayload.v.id !== "string"
            ) {
                throw new DocumentValidationError(INVALID_CURSOR_ERROR);
            }
        }

        return await this.store.run(async (db) => {
            // MATCH results rank by bm25 (lower is better); scan-only results by recency.
            const scanTitleHit = (term: string) =>
                sql`instr(lower(coalesce(d.title, '')), lower(${term})) > 0`;
            const scanHit = (term: string) =>
                sql`(${
                    scanTitleHit(term)
                } OR instr(lower(d.current_body), lower(${term})) > 0)`;
            const scanTitleBonus = terms.scan.length > 0
                ? sql`CASE WHEN ${
                    sql.join(terms.scan.map(scanTitleHit), sql` AND `)
                } THEN ${SCAN_TITLE_HIT_BONUS} ELSE 0 END`
                : sql`0`;
            const rankExpr = terms.match !== null
                ? sql`documents_fts.rank`
                : sql`(-d.updated_at - ${scanTitleBonus})`;
            const scanSql = terms.scan.length > 0
                ? sql` AND ${sql.join(terms.scan.map(scanHit), sql` AND `)}`
                : sql``;
            const sourceSql = terms.match !== null
                ? sql`FROM documents_fts
                JOIN documents d ON d.id = documents_fts.document_id
                LEFT JOIN document_notebooks nb ON nb.id = d.notebook_id
                WHERE documents_fts MATCH ${terms.match}
                  AND documents_fts.user_id = ${userId}`
                : sql`FROM documents d
                LEFT JOIN document_notebooks nb ON nb.id = d.notebook_id
                WHERE d.user_id = ${userId}`;
            const cursorSql = cursorPayload
                ? sql`AND (${rankExpr} > ${cursorPayload.v.rank} OR (${rankExpr} = ${cursorPayload.v.rank} AND d.id < ${cursorPayload.v.id}))`
                : sql``;

            type RawRow = [
                string,
                string | null,
                string | null,
                number,
                number,
                number,
                number,
                number,
                string,
                string | null,
                number,
            ];

            const rawRows = await db.all<RawRow>(sql`
                SELECT
                    d.id, d.title, d.notebook_id, d.is_favorite, d.is_home_fixed,
                    d.home_sort_order, d.created_at, d.updated_at,
                    CASE WHEN length(trim(coalesce(d.title, ''), ${TITLE_WHITESPACE})) = 0 THEN substr(d.current_body, 1, 4096) ELSE substr(d.current_body, 1, 300) END AS body_preview,
                    nb.name AS notebook_name,
                    ${rankExpr} AS rank
                ${sourceSql}
                  AND d.deleted_at IS NULL
                  ${scanSql}
                  ${cursorSql}
                ORDER BY rank ASC, d.id DESC
                LIMIT ${limit + 1}
            `);

            const rows = rawRows.map((r) => ({
                id: String(r[0]),
                title: r[1] === null ? null : String(r[1]),
                notebookId: r[2] ? String(r[2]) : null,
                isFavorite: Boolean(r[3]),
                isHomeFixed: Boolean(r[4]),
                homeSortOrder: Number(r[5]),
                createdAt: Number(r[6]),
                updatedAt: Number(r[7]),
                bodyPreview: String(r[8] ?? ""),
                notebookName: r[9] ? String(r[9]) : null,
                rank: Number(r[10]),
            }));

            const { items, nextCursor } = paginate(
                rows,
                limit,
                (last): SearchCursorPayload => ({
                    u: userId,
                    q: cleanQuery,
                    v: { rank: last.rank, id: last.id },
                }),
            );
            return {
                items: items.map((r) => this.#toSummaryDto(r)),
                nextCursor,
            };
        });
    }

    async #listByTag(
        userId: string,
        rawTag: string,
        input: { limit: number; cursor?: string },
    ): Promise<DocumentPageDto> {
        const normalizedTag = normalizeTag(rawTag);
        if (!normalizedTag) {
            throw new DocumentValidationError("请指定要筛选的标签");
        }
        const scopeKey = `tag:${normalizedTag}`;
        const { limit } = input;
        const cursorPayload = this.#parseListCursor(
            input.cursor,
            userId,
            scopeKey,
        );

        return await this.store.run(async (db) => {
            const cursorCondition = cursorPayload
                ? updatedAtCursorCondition(
                    cursorPayload.v.upd,
                    cursorPayload.v.id,
                )
                : undefined;

            const candidates = await db
                .select({
                    ...SUMMARY_COLUMNS,
                    currentBody: documents.currentBody,
                })
                .from(documents)
                .leftJoin(
                    documentNotebooks,
                    eq(documents.notebookId, documentNotebooks.id),
                )
                .where(
                    and(
                        eq(documents.userId, userId),
                        isNull(documents.deletedAt),
                        sql`instr(${documents.currentBody}, '#') > 0`,
                        cursorCondition,
                    ),
                )
                .orderBy(desc(documents.updatedAt), desc(documents.id))
                .all();

            const matched: typeof candidates = [];
            for (const row of candidates) {
                if (extractTags(row.currentBody).includes(normalizedTag)) {
                    matched.push(row);
                    if (matched.length > limit) break;
                }
            }

            const { items, nextCursor } = paginate(
                matched,
                limit,
                (last): ListCursorPayload => ({
                    u: userId,
                    s: scopeKey,
                    v: { upd: last.updatedAt, id: last.id },
                }),
            );
            return {
                items: items.map((row) =>
                    this.#toSummaryDto({ ...row, bodyPreview: row.currentBody })
                ),
                nextCursor,
            };
        });
    }

    async listTags(userId: string): Promise<DocumentTagsDto> {
        return await this.store.run(async (db) => {
            const rows = await db
                .select({ currentBody: documents.currentBody })
                .from(documents)
                .where(
                    and(
                        eq(documents.userId, userId),
                        isNull(documents.deletedAt),
                        sql`instr(${documents.currentBody}, '#') > 0`,
                    ),
                )
                .all();

            const counts = new Map<string, number>();
            for (const row of rows) {
                for (const tag of extractTags(row.currentBody)) {
                    counts.set(tag, (counts.get(tag) ?? 0) + 1);
                }
            }

            const items = [...counts.entries()]
                .map(([tag, count]) => ({ tag, count }))
                .sort((a, b) =>
                    b.count - a.count || a.tag.localeCompare(b.tag)
                );

            return { items };
        });
    }

    async getBacklinks(
        userId: string,
        id: string,
    ): Promise<DocumentBacklinksDto> {
        return await this.store.run(async (db) => {
            const rows = await db
                .select({
                    id: documents.id,
                    title: documents.title,
                    currentBody: documents.currentBody,
                    updatedAt: documents.updatedAt,
                })
                .from(documents)
                .where(
                    and(
                        eq(documents.userId, userId),
                        isNull(documents.deletedAt),
                    ),
                )
                .all();

            if (!rows.some((row) => row.id === id)) {
                throw new DocumentNotFoundError();
            }

            const enriched = rows.map((row) => ({
                ...row,
                displayTitle: documentDisplayTitle(row.title, row.currentBody),
            }));
            const current = enriched.find((row) => row.id === id)!;

            const byTitle = new Map<string, typeof enriched>();
            for (const row of enriched) {
                const key = normalizeLinkTarget(row.displayTitle);
                if (!key) continue;
                const bucket = byTitle.get(key);
                if (bucket) bucket.push(row);
                else byTitle.set(key, [row]);
            }

            const currentTitleKey = normalizeLinkTarget(current.displayTitle);
            const { tags, links } = extractDocumentMetadata(
                current.currentBody,
            );

            const outlinks: DocumentLinkItemDto[] = [];
            const seenOutlinkIds = new Set<string>();
            for (const link of links) {
                const targets = byTitle.get(normalizeLinkTarget(link.target));
                if (!targets) continue;
                for (const target of targets) {
                    if (target.id === id || seenOutlinkIds.has(target.id)) {
                        continue;
                    }
                    seenOutlinkIds.add(target.id);
                    outlinks.push({
                        id: target.id,
                        displayTitle: target.displayTitle,
                        snippet: documentSnippet(target.currentBody),
                        updatedAt: target.updatedAt,
                    });
                }
            }

            const backlinks: DocumentLinkItemDto[] = [];
            if (currentTitleKey) {
                for (const other of enriched) {
                    if (other.id === id || !other.currentBody.includes("[[")) {
                        continue;
                    }
                    const matchesCurrent = extractWikiLinks(other.currentBody)
                        .some(
                            (link) =>
                                normalizeLinkTarget(link.target) ===
                                    currentTitleKey,
                        );
                    if (!matchesCurrent) continue;
                    backlinks.push({
                        id: other.id,
                        displayTitle: other.displayTitle,
                        snippet: extractBacklinkSnippet(
                            other.currentBody,
                            current.displayTitle,
                        ),
                        updatedAt: other.updatedAt,
                    });
                }
            }

            backlinks.sort(
                (a, b) => b.updatedAt - a.updatedAt || b.id.localeCompare(a.id),
            );

            return { tags, outlinks, backlinks };
        });
    }
}
