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
    type SQL,
    sql,
} from "drizzle-orm";
import type { DatabaseStore, SearchDatabase } from "../../db/database.ts";
import {
    documentAssets,
    documentLinks,
    documentNotebooks,
    documents,
    documentTags,
    documentVersions,
} from "../../db/schema.ts";
import {
    clearDocumentRelations,
    computeDocumentMaterializedMetadata,
    type DocumentMaterializedMetadata,
    syncDocumentRelations,
} from "../../db/m4-backfill.ts";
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
    type DocumentKind,
    type DocumentLinkItemDto,
    type DocumentListInput,
    type DocumentPageDto,
    type DocumentScope,
    type DocumentSnippetLangCountDto,
    type DocumentSnippetLangsDto,
    type DocumentSummaryDto,
    type DocumentTagsDto,
    type DocumentTasksOverviewDto,
    type DocumentTasksSummaryDto,
    type DocumentVersionDto,
    type DocumentVersionReason,
    type HomeOrderDto,
    type PositionDocumentInput,
    type QuickAddTaskInput,
    type QuickAddTaskResultDto,
    type UpdateDocumentInput,
    type UpdateHomeOrderInput,
} from "../../shared/documents.ts";
import { insertTaskIntoMarkdown, normalizeCodeLang } from "../../shared/markdown.ts";
import { remark } from "remark";
import remarkGfm from "remark-gfm";
import {
    DocumentConflictError,
    DocumentHomeOrderConflictError,
    DocumentNotFoundError,
    DocumentValidationError,
} from "./errors.ts";
import { documentDisplayTitle, documentSnippet } from "./markdown.ts";
import {
    extractBacklinkSnippet,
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
    displayTitle: documents.displayTitle,
    snippet: documents.snippet,
    metaSynced: documents.metaSynced,
    kind: documents.kind,
    openTaskCount: documents.openTaskCount,
    totalTaskCount: documents.totalTaskCount,
    primaryCommand: documents.primaryCommand,
    primaryCommandLang: documents.primaryCommandLang,
    notebookId: documents.notebookId,
    notebookName: documentNotebooks.name,
    isFavorite: documents.isFavorite,
    isHomeFixed: documents.isHomeFixed,
    homeSortOrder: documents.homeSortOrder,
    createdAt: documents.createdAt,
    updatedAt: documents.updatedAt,
} as const;

const taskAstProcessor = remark().use(remarkGfm);

function removeCompletedTaskLines(body: string): string {
    interface NodePos {
        type: string;
        checked?: boolean | null;
        position?: { start?: { line?: number }; end?: { line?: number } };
        children?: NodePos[];
    }
    const hasOpenDescendantTask = (node: NodePos): boolean => {
        for (const child of node.children ?? []) {
            if (child.type === "listItem" && child.checked === false) {
                return true;
            }
            if (hasOpenDescendantTask(child)) return true;
        }
        return false;
    };
    const lines = body.split("\n");
    const dropLines = new Set<number>();
    const walk = (node: NodePos): void => {
        if (node.type === "listItem" && node.checked === true) {
            if (hasOpenDescendantTask(node)) {
                for (const child of node.children ?? []) walk(child);
                return;
            }
            const start = node.position?.start?.line;
            const end = node.position?.end?.line ?? start;
            if (
                typeof start === "number" && typeof end === "number" &&
                start >= 1 && start <= lines.length
            ) {
                for (
                    let line = start - 1;
                    line < Math.min(end, lines.length);
                    line++
                ) {
                    dropLines.add(line);
                }
            }
            return;
        }
        for (const child of node.children ?? []) walk(child);
    };
    walk(taskAstProcessor.parse(body) as NodePos);
    if (dropLines.size === 0) return body;
    return lines.filter((_, idx) => !dropLines.has(idx)).join("\n")
        .replace(/\n{3,}/g, "\n\n").trimEnd();
}

function isInboxUniqueConstraintError(cause: unknown): boolean {
    const msg = cause instanceof Error ? cause.message : String(cause);
    return msg.includes("UNIQUE constraint failed") &&
        msg.includes("documents.user_id");
}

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
    >`CASE WHEN ${documents.metaSynced} = 0 THEN CASE WHEN length(trim(coalesce(${documents.title}, ''), ${TITLE_WHITESPACE})) = 0 THEN substr(${documents.currentBody}, 1, 4096) ELSE substr(${documents.currentBody}, 1, 300) END ELSE '' END`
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
        readonly snip?: number;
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
    if (scope.type === "snippets") {
        const lang = normalizeCodeLang(scope.lang);
        return lang ? `snippets:${lang}` : "snippets";
    }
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
    private readonly store: DatabaseStore;
    private readonly now: () => number;
    private readonly assetStore?: DocumentAssetStore;

    constructor(
        store: DatabaseStore,
        now: () => number = Date.now,
        assetStore?: DocumentAssetStore,
    ) {
        this.store = store;
        this.now = now;
        this.assetStore = assetStore;
    }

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
                `文档标题不能超过 ${DOCUMENT_TITLE_MAX_LENGTH} 个字符`,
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
                `文档正文不能超过 ${DOCUMENT_BODY_MAX_LENGTH} 个字符`,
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

    #materializedColumns(meta: DocumentMaterializedMetadata) {
        return {
            displayTitle: meta.displayTitle,
            snippet: meta.snippet,
            metaSynced: 1,
            openTaskCount: meta.openTaskCount,
            totalTaskCount: meta.totalTaskCount,
            primaryCommand: meta.primaryCommand,
            primaryCommandLang: meta.primaryCommandLang,
        };
    }

    async #ensureDerivedMetadataForUser(
        userId: string,
    ): Promise<void> {
        let afterId: string | null = null;
        while (true) {
            const pending = await this.store.read((db) =>
                db
                    .select({
                        id: documents.id,
                        title: documents.title,
                        currentBody: documents.currentBody,
                        currentVersion: documents.currentVersion,
                    })
                    .from(documents)
                    .where(
                        and(
                            eq(documents.userId, userId),
                            isNull(documents.deletedAt),
                            or(
                                isNull(documents.totalTaskCount),
                                eq(documents.metaSynced, 0),
                            ),
                            afterId !== null
                                ? gt(documents.id, afterId)
                                : undefined,
                        ),
                    )
                    .orderBy(asc(documents.id))
                    .limit(200)
                    .all()
            );
            if (pending.length === 0) return;
            const updates = pending.map((row) => ({
                id: row.id,
                currentVersion: row.currentVersion,
                meta: computeDocumentMaterializedMetadata(
                    row.title,
                    row.currentBody,
                ),
            }));
            await this.#tx(async (tx) => {
                for (const item of updates) {
                    const updated = await tx
                        .update(documents)
                        .set(this.#materializedColumns(item.meta))
                        .where(
                            and(
                                eq(documents.id, item.id),
                                eq(documents.userId, userId),
                                isNull(documents.deletedAt),
                                eq(
                                    documents.currentVersion,
                                    item.currentVersion,
                                ),
                                or(
                                    isNull(documents.totalTaskCount),
                                    eq(documents.metaSynced, 0),
                                ),
                            ),
                        )
                        .returning({ id: documents.id })
                        .all();
                    if (updated.length > 0) {
                        await syncDocumentRelations(
                            tx,
                            item.id,
                            userId,
                            item.meta,
                        );
                    }
                }
            });
            afterId = pending[pending.length - 1].id;
            if (pending.length < 200) return;
        }
    }

    async #backfillDerivedMetadata(
        userId: string,
        id: string,
        title: string | null,
        currentBody: string,
        currentVersion: number,
    ): Promise<DocWithNotebook | null> {
        const meta = computeDocumentMaterializedMetadata(title, currentBody);
        return await this.#tx(async (tx) => {
            const updated = await tx
                .update(documents)
                .set(this.#materializedColumns(meta))
                .where(
                    and(
                        docWhere(userId, id, true),
                        eq(documents.currentVersion, currentVersion),
                        or(
                            isNull(documents.totalTaskCount),
                            eq(documents.metaSynced, 0),
                        ),
                    ),
                )
                .returning({ id: documents.id })
                .all();
            if (updated.length > 0) {
                await syncDocumentRelations(tx, id, userId, meta);
            }
            const [row] = await tx
                .select({
                    doc: documents,
                    notebookName: documentNotebooks.name,
                })
                .from(documents)
                .leftJoin(
                    documentNotebooks,
                    eq(documents.notebookId, documentNotebooks.id),
                )
                .where(docWhere(userId, id))
                .limit(1);
            return row ?? null;
        });
    }

    #toSummaryDto(row: {
        id: string;
        title: string | null;
        displayTitle: string;
        snippet: string;
        metaSynced: number;
        kind: DocumentKind;
        openTaskCount: number;
        totalTaskCount: number | null;
        primaryCommand: string | null;
        primaryCommandLang: string | null;
        notebookId: string | null;
        notebookName?: string | null;
        isFavorite: boolean;
        isHomeFixed: boolean;
        homeSortOrder: number;
        createdAt: number;
        updatedAt: number;
        bodyPreview?: string;
    }): DocumentSummaryDto {
        const synced = row.metaSynced === 1;
        const fallbackBody = synced ? "" : (row.bodyPreview ?? "");
        return {
            id: row.id,
            title: row.title,
            displayTitle: synced
                ? row.displayTitle
                : documentDisplayTitle(row.title, fallbackBody),
            snippet: synced ? row.snippet : documentSnippet(fallbackBody),
            kind: row.kind,
            openTaskCount: row.openTaskCount,
            totalTaskCount: row.totalTaskCount ?? 0,
            primaryCommand: row.primaryCommand ?? null,
            primaryCommandLang: row.primaryCommandLang ?? null,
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
                bodyPreview: doc.metaSynced === 1 ? undefined : doc.currentBody,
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
        if (name === null) throw new DocumentNotFoundError("文件夹不存在");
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
            (scopeType !== "snippets" || typeof v.snip === "number") &&
            (scopeType !== "home" ||
                (typeof v.home === "number" &&
                    typeof v.created === "number")) &&
            ((scopeType !== "notebook" && scopeType !== "uncategorized") ||
                typeof v.sort === "number");
        if (!valid) throw new DocumentValidationError(INVALID_CURSOR_ERROR);
        return payload;
    }

    async get(userId: string, id: string): Promise<DocumentDto> {
        const { doc, notebookName } = await this.store.read((db) =>
            this.#findDocWithNotebook(db, userId, id)
        );
        if (
            doc.deletedAt === null &&
            (doc.totalTaskCount === null || doc.metaSynced === 0)
        ) {
            const updated = await this.#backfillDerivedMetadata(
                userId,
                id,
                doc.title,
                doc.currentBody,
                doc.currentVersion,
            );
            if (updated) {
                return this.#toDocumentDto(updated.doc, updated.notebookName);
            }
        }
        return this.#toDocumentDto(doc, notebookName);
    }

    async getInbox(userId: string): Promise<DocumentDto | null> {
        const [doc] = await this.store.read((db) =>
            db
                .select()
                .from(documents)
                .where(
                    and(
                        eq(documents.userId, userId),
                        eq(documents.kind, "inbox"),
                        isNull(documents.deletedAt),
                    ),
                )
                .limit(1)
        );
        if (!doc) return null;
        if (doc.totalTaskCount === null || doc.metaSynced === 0) {
            const updated = await this.#backfillDerivedMetadata(
                userId,
                doc.id,
                doc.title,
                doc.currentBody,
                doc.currentVersion,
            );
            if (updated) {
                return this.#toDocumentDto(updated.doc, null);
            }
        }
        return this.#toDocumentDto(doc, null);
    }

    async ensureInbox(userId: string): Promise<DocumentDto> {
        const existing = await this.getInbox(userId);
        if (existing) return existing;

        const inboxTitle = "待办";
        const inboxMeta = computeDocumentMaterializedMetadata(inboxTitle, "");
        try {
            const result = await this.#tx(async (tx) => {
                const [found] = await tx
                    .select()
                    .from(documents)
                    .where(
                        and(
                            eq(documents.userId, userId),
                            eq(documents.kind, "inbox"),
                            isNull(documents.deletedAt),
                        ),
                    )
                    .limit(1);
                if (found) {
                    return {
                        doc: found,
                        created: false,
                    };
                }
                const currentTime = this.now();
                const documentId = crypto.randomUUID();
                const sortOrder = await this.#nextSortOrder(tx, userId, null);
                const docRow: DocRow = {
                    id: documentId,
                    userId,
                    notebookId: null,
                    title: inboxTitle,
                    ...this.#materializedColumns(inboxMeta),
                    kind: "inbox",
                    currentBody: "",
                    currentVersion: 1,
                    isFavorite: false,
                    isHomeFixed: false,
                    homeSortOrder: 0,
                    sortOrder,
                    lastOpenedAt: null,
                    deletedAt: null,
                    createdAt: currentTime,
                    updatedAt: currentTime,
                };
                await tx.insert(documents).values(docRow).run();
                await syncDocumentRelations(tx, documentId, userId, inboxMeta);
                await this.#insertVersion(tx, {
                    documentId,
                    userId,
                    version: 1,
                    title: docRow.title,
                    body: "",
                    reason: "snapshot",
                    createdAt: currentTime,
                });
                return {
                    doc: docRow,
                    created: true,
                };
            });
            if (result.created) {
                const dto = this.#toDocumentDto(result.doc, null);
                this.#emitUpdated(
                    userId,
                    dto.id,
                    dto.version,
                    dto.updatedAt,
                );
                return dto;
            }
            if (
                result.doc.totalTaskCount === null ||
                result.doc.metaSynced === 0
            ) {
                const updated = await this.#backfillDerivedMetadata(
                    userId,
                    result.doc.id,
                    result.doc.title,
                    result.doc.currentBody,
                    result.doc.currentVersion,
                );
                if (updated) {
                    return this.#toDocumentDto(updated.doc, null);
                }
            }
            return this.#toDocumentDto(result.doc, null);
        } catch (cause) {
            if (isInboxUniqueConstraintError(cause)) {
                const winner = await this.getInbox(userId);
                if (winner) return winner;
            }
            throw cause;
        }
    }

    async #maybeRecordAutosaveSnapshot(
        tx: DbTx,
        params: {
            documentId: string;
            userId: string;
            version: number;
            title: string | null;
            body: string;
            createdAt: number;
        },
    ): Promise<void> {
        const lastSnapshots = await tx
            .select({ createdAt: documentVersions.createdAt })
            .from(documentVersions)
            .where(
                and(
                    eq(documentVersions.documentId, params.documentId),
                    eq(documentVersions.userId, params.userId),
                ),
            )
            .orderBy(desc(documentVersions.createdAt))
            .limit(1);
        const lastSnapshotAt = lastSnapshots[0]?.createdAt ?? 0;
        if (params.createdAt - lastSnapshotAt < DOCUMENT_SNAPSHOT_INTERVAL_MS) {
            return;
        }
        await this.#insertVersion(tx, {
            documentId: params.documentId,
            userId: params.userId,
            version: params.version,
            title: params.title,
            body: params.body,
            reason: "snapshot",
            createdAt: params.createdAt,
        });
        await tx.run(sql`
            DELETE FROM document_versions
            WHERE document_id = ${params.documentId}
              AND reason = 'snapshot'
              AND id NOT IN (
                SELECT id FROM document_versions
                WHERE document_id = ${params.documentId} AND reason = 'snapshot'
                ORDER BY created_at DESC, version DESC
                LIMIT ${DOCUMENT_SNAPSHOT_RETENTION}
              )
        `);
    }

    async quickAddTask(
        userId: string,
        input: QuickAddTaskInput,
    ): Promise<QuickAddTaskResultDto> {
        if (insertTaskIntoMarkdown("", input.text) === null) {
            throw new DocumentValidationError("请输入待办内容");
        }
        const targetId = input.targetDocumentId
            ? input.targetDocumentId
            : (await this.ensureInbox(userId)).id;
        for (let attempt = 0; attempt < 3; attempt++) {
            const { doc: current } = await this.store.read((db) =>
                this.#findDocWithNotebook(db, userId, targetId, true)
            );
            const nextBody = insertTaskIntoMarkdown(
                current.currentBody,
                input.text,
            );
            if (nextBody === null) {
                throw new DocumentValidationError("请输入待办内容");
            }
            this.#validateBody(nextBody);
            const meta = computeDocumentMaterializedMetadata(
                current.title,
                nextBody,
            );
            const outcome = await this.#tx(async (tx) => {
                const { doc: live, notebookName } = await this
                    .#findDocWithNotebook(tx, userId, targetId, true);
                if (live.currentVersion !== current.currentVersion) {
                    return { retry: true as const };
                }
                const currentTime = this.now();
                const nextVersion = live.currentVersion + 1;
                const patch = {
                    currentBody: nextBody,
                    currentVersion: nextVersion,
                    updatedAt: currentTime,
                    ...this.#materializedColumns(meta),
                };
                const updated = await tx
                    .update(documents)
                    .set(patch)
                    .where(
                        and(
                            docWhere(userId, targetId, true),
                            eq(documents.currentVersion, current.currentVersion),
                        ),
                    )
                    .returning({ id: documents.id })
                    .all();
                if (updated.length === 0) {
                    return { retry: true as const };
                }
                await syncDocumentRelations(tx, targetId, userId, meta);
                await this.#maybeRecordAutosaveSnapshot(tx, {
                    documentId: targetId,
                    userId,
                    version: nextVersion,
                    title: live.title,
                    body: nextBody,
                    createdAt: currentTime,
                });
                return {
                    retry: false as const,
                    dto: this.#toDocumentDto({ ...live, ...patch }, notebookName),
                };
            });
            if (!outcome.retry) {
                this.#emitUpdated(
                    userId,
                    outcome.dto.id,
                    outcome.dto.version,
                    outcome.dto.updatedAt,
                );
                return { document: outcome.dto };
            }
        }
        throw new DocumentConflictError(await this.get(userId, targetId));
    }

    async clearCompletedInboxTasks(
        userId: string,
        version: number,
    ): Promise<DocumentDto> {
        this.#assertVersion(version);
        const [initial] = await this.store.read((db) =>
            db
                .select()
                .from(documents)
                .where(
                    and(
                        eq(documents.userId, userId),
                        eq(documents.kind, "inbox"),
                        isNull(documents.deletedAt),
                    ),
                )
                .limit(1)
        );
        if (!initial) throw new DocumentNotFoundError();
        this.#assertCurrentVersion(
            { doc: initial, notebookName: null },
            version,
        );
        const nextBody = removeCompletedTaskLines(initial.currentBody);
        if (nextBody === initial.currentBody) {
            if (initial.totalTaskCount === null || initial.metaSynced === 0) {
                const updated = await this.#backfillDerivedMetadata(
                    userId,
                    initial.id,
                    initial.title,
                    initial.currentBody,
                    initial.currentVersion,
                );
                if (updated) return this.#toDocumentDto(updated.doc, null);
            }
            return this.#toDocumentDto(initial, null);
        }
        const meta = computeDocumentMaterializedMetadata(
            initial.title,
            nextBody,
        );
        const result = await this.#tx(async (tx) => {
            const [current] = await tx
                .select()
                .from(documents)
                .where(
                    and(
                        eq(documents.userId, userId),
                        eq(documents.kind, "inbox"),
                        isNull(documents.deletedAt),
                    ),
                )
                .limit(1);
            if (!current) throw new DocumentNotFoundError();
            this.#assertCurrentVersion(
                { doc: current, notebookName: null },
                version,
            );
            const currentTime = this.now();
            const nextVersion = current.currentVersion + 1;
            const patch = {
                currentBody: nextBody,
                currentVersion: nextVersion,
                updatedAt: currentTime,
                ...this.#materializedColumns(meta),
            };
            await tx
                .update(documents)
                .set(patch)
                .where(
                    and(
                        docWhere(userId, current.id, true),
                        eq(documents.currentVersion, version),
                    ),
                )
                .run();
            await syncDocumentRelations(tx, current.id, userId, meta);
            await this.#insertVersion(tx, {
                documentId: current.id,
                userId,
                version: nextVersion,
                title: current.title,
                body: nextBody,
                reason: "manual",
                createdAt: currentTime,
            });
            return this.#toDocumentDto({ ...current, ...patch }, null);
        });
        this.#emitUpdated(
            userId,
            result.id,
            result.version,
            result.updatedAt,
        );
        return result;
    }

    async tasksOverview(userId: string): Promise<DocumentTasksOverviewDto> {
        await this.#ensureDerivedMetadataForUser(userId);
        const rows = await this.store.read((db) =>
            db
                .select({
                    doc: documents,
                    notebookName: documentNotebooks.name,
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
                        or(
                            eq(documents.kind, "inbox"),
                            gt(documents.totalTaskCount, 0),
                        ),
                    ),
                )
                .orderBy(
                    sql`CASE WHEN ${documents.kind} = 'inbox' THEN 0 ELSE 1 END ASC`,
                    desc(documents.isHomeFixed),
                    desc(documents.updatedAt),
                    desc(documents.id),
                )
                .all()
        );
        let inbox: DocumentDto | null = null;
        const items: DocumentDto[] = [];
        for (const row of rows) {
            const dto = this.#toDocumentDto(row.doc, row.notebookName);
            if (row.doc.kind === "inbox") {
                inbox = dto;
            } else if ((row.doc.totalTaskCount ?? 0) > 0) {
                items.push(dto);
            }
        }
        return { inbox, items };
    }

    async tasksSummary(userId: string): Promise<DocumentTasksSummaryDto> {
        await this.#ensureDerivedMetadataForUser(userId);
        const rows = await this.store.read((db) =>
            db
                .select({
                    id: documents.id,
                    kind: documents.kind,
                    title: documents.title,
                    openTaskCount: documents.openTaskCount,
                })
                .from(documents)
                .where(
                    and(
                        eq(documents.userId, userId),
                        isNull(documents.deletedAt),
                        or(
                            eq(documents.kind, "inbox"),
                            gt(documents.openTaskCount, 0),
                        ),
                    ),
                )
                .all()
        );
        let inboxId: string | null = null;
        let inboxTitle: string | null = null;
        let inboxOpenCount = 0;
        let totalOpenCount = 0;
        for (const row of rows) {
            const open = row.openTaskCount ?? 0;
            totalOpenCount += open;
            if (row.kind === "inbox") {
                inboxId = row.id;
                inboxTitle = row.title?.trim() || "待办";
                inboxOpenCount = open;
            }
        }
        return {
            inboxId,
            inboxTitle,
            inboxOpenCount,
            totalOpenCount,
        };
    }

    async snippetLangs(userId: string): Promise<DocumentSnippetLangsDto> {
        await this.#ensureDerivedMetadataForUser(userId);
        const rows = await this.store.read((db) =>
            db
                .select({
                    lang: documents.primaryCommandLang,
                })
                .from(documents)
                .where(
                    and(
                        eq(documents.userId, userId),
                        isNull(documents.deletedAt),
                        isNotNull(documents.primaryCommandLang),
                        or(
                            eq(documents.kind, "snippet"),
                            isNotNull(documents.primaryCommand),
                        ),
                    ),
                )
                .all()
        );
        const counts = new Map<string, number>();
        for (const row of rows) {
            const lang = normalizeCodeLang(row.lang);
            if (!lang) continue;
            counts.set(lang, (counts.get(lang) ?? 0) + 1);
        }
        const items: DocumentSnippetLangCountDto[] = [...counts.entries()]
            .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
            .map(([lang, count]) => ({ lang, count }));
        return { items };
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
        return await this.store.read(async (db) => {
            const rows = await db
                .select({ id: documents.id })
                .from(documents)
                .where(
                    and(
                        eq(documents.userId, userId),
                        isNull(documents.deletedAt),
                        ne(documents.kind, "inbox"),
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
            if (current.kind === "inbox" && input.notebookId !== null) {
                throw new DocumentValidationError("待办文档不能移入文件夹");
            }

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
                        "目标文档不在目标文件夹中",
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
                    bodyPreview: current.metaSynced === 1
                        ? undefined
                        : current.currentBody,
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
        const kind = input.kind ?? "doc";
        if (kind !== "doc" && kind !== "snippet") {
            throw new DocumentValidationError("文档类型无效");
        }
        const meta = computeDocumentMaterializedMetadata(
            initialTitle,
            initialBody,
        );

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
                ...this.#materializedColumns(meta),
                kind,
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
            await syncDocumentRelations(tx, documentId, userId, meta);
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

        const snapshot = await this.store.read((db) =>
            this.#requireLiveDocForVersion(db, userId, id, input.version)
        );
        if (input.kind !== undefined) {
            if (snapshot.doc.kind === "inbox") {
                if ((input.kind as string) !== "inbox") {
                    throw new DocumentValidationError("待办文档类型不可更改");
                }
            } else if (input.kind !== "doc" && input.kind !== "snippet") {
                throw new DocumentValidationError("文档类型无效");
            }
        }
        const nextTitle = input.title !== undefined
            ? input.title
            : snapshot.doc.title;
        const nextBody = input.body ?? snapshot.doc.currentBody;
        const needsFullMeta = input.body !== undefined ||
            snapshot.doc.totalTaskCount === null ||
            snapshot.doc.metaSynced === 0;
        const fullMeta = needsFullMeta
            ? computeDocumentMaterializedMetadata(nextTitle, nextBody)
            : null;
        const nextDisplayTitle = fullMeta
            ? fullMeta.displayTitle
            : (nextTitle !== snapshot.doc.title
                ? documentDisplayTitle(nextTitle, nextBody)
                : snapshot.doc.displayTitle);

        const result = await this.#tx(async (tx) => {
            const { doc: current, notebookName } = await this
                .#requireLiveDocForVersion(tx, userId, id, input.version);
            const currentTime = this.now();
            const nextVersion = current.currentVersion + 1;
            const updatedIsHomeFixed = input.isHomeFixed ?? current.isHomeFixed;
            const derivedCols = fullMeta
                ? this.#materializedColumns(fullMeta)
                : {
                    displayTitle: nextDisplayTitle,
                    snippet: current.snippet,
                    metaSynced: 1,
                    openTaskCount: current.openTaskCount,
                    totalTaskCount: current.totalTaskCount,
                    primaryCommand: current.primaryCommand,
                    primaryCommandLang: current.primaryCommandLang,
                };
            const patch = {
                title: nextTitle,
                kind: current.kind === "inbox"
                    ? "inbox" as const
                    : (input.kind ?? current.kind),
                ...derivedCols,
                currentBody: nextBody,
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
            if (fullMeta) {
                await syncDocumentRelations(tx, id, userId, fullMeta);
            }

            if (
                patch.title !== current.title ||
                patch.currentBody !== current.currentBody
            ) {
                const origin = input.origin ?? "autosave";
                if (origin === "autosave") {
                    await this.#maybeRecordAutosaveSnapshot(tx, {
                        documentId: id,
                        userId,
                        version: nextVersion,
                        title: patch.title,
                        body: patch.currentBody,
                        createdAt: currentTime,
                    });
                } else {
                    const reason: DocumentVersionReason = origin;
                    await this.#insertVersion(tx, {
                        documentId: id,
                        userId,
                        version: nextVersion,
                        title: patch.title,
                        body: patch.currentBody,
                        reason,
                        createdAt: currentTime,
                    });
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
                "首页文档排序列表长度必须为 1 到 500",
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
                throw new DocumentValidationError("文档 ID 不能重复");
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
            if (existing.doc.kind === "inbox") {
                throw new DocumentValidationError("待办文档不可删除");
            }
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
            await clearDocumentRelations(tx, id);
            return { version: nextVersion, updatedAt: currentTime };
        });
        this.#emitUpdated(userId, id, event.version, event.updatedAt);
    }

    async restore(userId: string, id: string): Promise<DocumentDto> {
        for (let attempt = 0; attempt < 3; attempt++) {
            const snapshot = await this.store.read((db) =>
                this.#findDocWithNotebook(db, userId, id)
            );
            if (snapshot.doc.deletedAt === null) {
                if (
                    snapshot.doc.totalTaskCount === null ||
                    snapshot.doc.metaSynced === 0
                ) {
                    const updated = await this.#backfillDerivedMetadata(
                        userId,
                        id,
                        snapshot.doc.title,
                        snapshot.doc.currentBody,
                        snapshot.doc.currentVersion,
                    );
                    if (updated) {
                        return this.#toDocumentDto(
                            updated.doc,
                            updated.notebookName,
                        );
                    }
                }
                return this.#toDocumentDto(snapshot.doc, snapshot.notebookName);
            }
            const meta = computeDocumentMaterializedMetadata(
                snapshot.doc.title,
                snapshot.doc.currentBody,
            );
            const outcome = await this.#tx(async (tx) => {
                const { doc: current, notebookName } = await this
                    .#findDocWithNotebook(tx, userId, id);
                if (current.deletedAt === null) {
                    return {
                        retry: false as const,
                        dto: this.#toDocumentDto(current, notebookName),
                        changed: false,
                    };
                }
                if (current.currentVersion !== snapshot.doc.currentVersion) {
                    return { retry: true as const };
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
                    ...this.#materializedColumns(meta),
                };

                await tx
                    .update(documents)
                    .set(patch)
                    .where(docWhere(userId, id))
                    .run();
                await syncDocumentRelations(tx, id, userId, meta);

                return {
                    retry: false as const,
                    dto: this.#toDocumentDto(
                        { ...current, ...patch },
                        finalNotebookName,
                    ),
                    changed: true,
                };
            });
            if (!outcome.retry) {
                if (outcome.changed) {
                    this.#emitUpdated(
                        userId,
                        id,
                        outcome.dto.version,
                        outcome.dto.updatedAt,
                    );
                }
                return outcome.dto;
            }
        }
        return await this.get(userId, id);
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
                if (existing.doc.kind === "inbox") {
                    throw new DocumentValidationError("待办文档不可删除");
                }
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
        const rows = await this.store.read(async (db) => {
            const docExists = await db
                .select({ id: documents.id })
                .from(documents)
                .where(docWhere(userId, id))
                .limit(1);
            if (docExists.length === 0) throw new DocumentNotFoundError();

            return await db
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
        });

        return rows.map((r) => ({
            id: r.id,
            documentId: r.documentId,
            version: r.version,
            title: r.title,
            body: r.body,
            reason: r.reason as DocumentVersionReason,
            createdAt: r.createdAt,
        }));
    }

    async restoreVersion(
        userId: string,
        id: string,
        targetVersion: number,
        version: number,
    ): Promise<DocumentDto> {
        this.#assertVersion(version);
        this.#assertVersion(targetVersion, "目标版本号");

        const initialTarget = await this.store.read(async (db) => {
            await this.#requireLiveDocForVersion(db, userId, id, version);
            const [target] = await db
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
            return target;
        });
        const meta = computeDocumentMaterializedMetadata(
            initialTarget.title,
            initialTarget.body,
        );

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
                ...this.#materializedColumns(meta),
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
            await syncDocumentRelations(tx, id, userId, meta);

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

        await this.#ensureDerivedMetadataForUser(userId);
        const baseWhere = and(
            eq(documents.userId, userId),
            isNull(documents.deletedAt),
            scope.type === "home"
                ? eq(documents.isHomeFixed, true)
                : scope.type === "recent"
                ? ne(documents.kind, "inbox")
                : scope.type === "favorite"
                ? eq(documents.isFavorite, true)
                : scope.type === "tasks"
                ? gt(documents.totalTaskCount, 0)
                : scope.type === "snippets"
                ? (() => {
                    const snippetBase = or(
                        eq(documents.kind, "snippet"),
                        isNotNull(documents.primaryCommand),
                    );
                    const lang = normalizeCodeLang(scope.lang);
                    return lang
                        ? and(
                            snippetBase,
                            eq(documents.primaryCommandLang, lang),
                        )
                        : snippetBase;
                })()
                : scope.type === "notebook"
                ? eq(documents.notebookId, scope.notebookId)
                : scope.type === "uncategorized"
                ? isNull(documents.notebookId)
                : undefined,
        );

        let cursorCondition: SQL | undefined;
        if (cursorPayload) {
            const { fav, snip, home, created, upd, id, sort } = cursorPayload.v;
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
            } else if (scope.type === "snippets" && snip !== undefined) {
                const snipExpr = sql<
                    number
                >`CASE WHEN ${documents.kind} = 'snippet' THEN 1 ELSE 0 END`;
                cursorCondition = or(
                    lt(snipExpr, snip),
                    and(
                        eq(snipExpr, snip),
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
            : scope.type === "snippets"
            ? [
                desc(
                    sql<
                        number
                    >`CASE WHEN ${documents.kind} = 'snippet' THEN 1 ELSE 0 END`,
                ),
                desc(documents.updatedAt),
                desc(documents.id),
            ]
            : [
                ...(scope.type === "all" ? [desc(documents.isFavorite)] : []),
                desc(documents.updatedAt),
                desc(documents.id),
            ];

        const rows = await this.store.read((db) =>
            db
                .select({
                    ...SUMMARY_COLUMNS,
                    sortOrder: documents.sortOrder,
                    ...(includeBody ? { currentBody: documents.currentBody } : {}),
                    currentVersion: documents.currentVersion,
                })
                .from(documents)
                .leftJoin(
                    documentNotebooks,
                    eq(documents.notebookId, documentNotebooks.id),
                )
                .where(and(baseWhere, cursorCondition))
                .orderBy(...order)
                .limit(limit + 1)
        );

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
                    ...(scope.type === "snippets"
                        ? { snip: last.kind === "snippet" ? 1 : 0 }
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
                    body: "currentBody" in r ? String(r.currentBody) : "",
                    version: r.currentVersion,
                })),
                nextCursor,
            };
        }
        return {
            items: items.map((r) => this.#toSummaryDto(r)),
            nextCursor,
        };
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
        const cursorCondition = cursorPayload
            ? updatedAtCursorCondition(
                cursorPayload.v.upd,
                cursorPayload.v.id,
            )
            : undefined;

        const rows = await this.store.read((db) =>
            db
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
                .limit(limit + 1)
        );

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

        await this.#ensureDerivedMetadataForUser(userId);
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
                JOIN document_fts_map m ON m.fts_rowid = documents_fts.rowid
                JOIN documents d ON d.id = m.document_id
                LEFT JOIN document_notebooks nb ON nb.id = d.notebook_id
                WHERE documents_fts MATCH ${terms.match}
                  AND d.user_id = ${userId}`
            : sql`FROM documents d
                LEFT JOIN document_notebooks nb ON nb.id = d.notebook_id
                WHERE d.user_id = ${userId}`;
        const cursorSql = cursorPayload
            ? sql`AND (${rankExpr} > ${cursorPayload.v.rank} OR (${rankExpr} = ${cursorPayload.v.rank} AND d.id < ${cursorPayload.v.id}))`
            : sql``;

        type RawRow = [
            string,
            string | null,
            string,
            string,
            number,
            string,
            number,
            number | null,
            string | null,
            string | null,
            string | null,
            number,
            number,
            number,
            number,
            number,
            string | null,
            number,
        ];

        const rawRows = await this.store.read((db) =>
            db.all<RawRow>(sql`
                SELECT
                    d.id, d.title, d.display_title, d.snippet, d.meta_synced,
                    d.kind, d.open_task_count, d.total_task_count,
                    d.primary_command, d.primary_command_lang,
                    d.notebook_id, d.is_favorite, d.is_home_fixed,
                    d.home_sort_order, d.created_at, d.updated_at,
                    nb.name AS notebook_name,
                    ${rankExpr} AS rank
                ${sourceSql}
                  AND d.deleted_at IS NULL
                  ${scanSql}
                  ${cursorSql}
                ORDER BY rank ASC, d.id DESC
                LIMIT ${limit + 1}
            `)
        );

        const rows = rawRows.map((r) => ({
            id: String(r[0]),
            title: r[1] === null ? null : String(r[1]),
            displayTitle: String(r[2] ?? ""),
            snippet: String(r[3] ?? ""),
            metaSynced: Number(r[4] ?? 0),
            kind: (r[5] === "inbox" || r[5] === "snippet"
                ? r[5]
                : "doc") as DocumentKind,
            openTaskCount: Number(r[6] ?? 0),
            totalTaskCount: r[7] === null ? null : Number(r[7]),
            primaryCommand: r[8] === null ? null : String(r[8]),
            primaryCommandLang: r[9] === null ? null : String(r[9]),
            notebookId: r[10] ? String(r[10]) : null,
            isFavorite: Boolean(r[11]),
            isHomeFixed: Boolean(r[12]),
            homeSortOrder: Number(r[13]),
            createdAt: Number(r[14]),
            updatedAt: Number(r[15]),
            notebookName: r[16] ? String(r[16]) : null,
            rank: Number(r[17]),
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
        const cursorCondition = cursorPayload
            ? updatedAtCursorCondition(
                cursorPayload.v.upd,
                cursorPayload.v.id,
            )
            : undefined;

        await this.#ensureDerivedMetadataForUser(userId);
        const rows = await this.store.read((db) =>
            db
                .select(SUMMARY_COLUMNS)
                .from(documentTags)
                .innerJoin(
                    documents,
                    eq(documents.id, documentTags.documentId),
                )
                .leftJoin(
                    documentNotebooks,
                    eq(documents.notebookId, documentNotebooks.id),
                )
                .where(
                    and(
                        eq(documentTags.userId, userId),
                        eq(documentTags.tag, normalizedTag),
                        eq(documents.userId, userId),
                        isNull(documents.deletedAt),
                        cursorCondition,
                    ),
                )
                .orderBy(desc(documents.updatedAt), desc(documents.id))
                .limit(limit + 1)
                .all()
        );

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
            items: items.map((row) => this.#toSummaryDto(row)),
            nextCursor,
        };
    }

    async listTags(userId: string): Promise<DocumentTagsDto> {
        await this.#ensureDerivedMetadataForUser(userId);
        type RawTagRow = [string, number];
        const rows = await this.store.read((db) =>
            db.all<RawTagRow>(sql`
                SELECT tag, COUNT(*) AS count
                FROM document_tags
                WHERE user_id = ${userId}
                GROUP BY tag
                ORDER BY count DESC, tag ASC
            `)
        );
        return {
            items: rows.map((row) => ({
                tag: String(row[0]),
                count: Number(row[1]),
            })),
        };
    }

    async getBacklinks(
        userId: string,
        id: string,
    ): Promise<DocumentBacklinksDto> {
        await this.#ensureDerivedMetadataForUser(userId);
        const { current, tags, outlinks, backlinkRows } = await this.store.read(
            async (db) => {
                const [currentDoc] = await db
                    .select({
                        id: documents.id,
                        displayTitle: documents.displayTitle,
                    })
                    .from(documents)
                    .where(docWhere(userId, id, true))
                    .limit(1)
                    .all();
                if (!currentDoc) {
                    throw new DocumentNotFoundError();
                }

                const tagRows = await db
                    .select({ tag: documentTags.tag })
                    .from(documentTags)
                    .where(
                        and(
                            eq(documentTags.documentId, id),
                            eq(documentTags.userId, userId),
                        ),
                    )
                    .orderBy(asc(documentTags.tag))
                    .all();

                const outlinkRows = await db
                    .select({ targetNorm: documentLinks.targetNorm })
                    .from(documentLinks)
                    .where(
                        and(
                            eq(documentLinks.sourceDocumentId, id),
                            eq(documentLinks.userId, userId),
                        ),
                    )
                    .all();

                const targetNorms = new Set(
                    outlinkRows.map((row) => row.targetNorm).filter(Boolean),
                );
                const resolvedOutlinks: DocumentLinkItemDto[] = [];
                if (targetNorms.size > 0) {
                    const targetCandidates = await db
                        .select({
                            id: documents.id,
                            displayTitle: documents.displayTitle,
                            snippet: documents.snippet,
                            updatedAt: documents.updatedAt,
                        })
                        .from(documents)
                        .where(
                            and(
                                eq(documents.userId, userId),
                                isNull(documents.deletedAt),
                                ne(documents.id, id),
                            ),
                        )
                        .all();
                    const seenOutlinkIds = new Set<string>();
                    for (const target of targetCandidates) {
                        const key = normalizeLinkTarget(target.displayTitle);
                        if (
                            !key || !targetNorms.has(key) ||
                            seenOutlinkIds.has(target.id)
                        ) {
                            continue;
                        }
                        seenOutlinkIds.add(target.id);
                        resolvedOutlinks.push({
                            id: target.id,
                            displayTitle: target.displayTitle,
                            snippet: target.snippet,
                            updatedAt: target.updatedAt,
                        });
                    }
                }

                const currentTitleKey = normalizeLinkTarget(
                    currentDoc.displayTitle,
                );
                const matchedBacklinks = currentTitleKey
                    ? await db
                        .select({
                            id: documents.id,
                            displayTitle: documents.displayTitle,
                            snippet: documents.snippet,
                            currentBody: documents.currentBody,
                            updatedAt: documents.updatedAt,
                        })
                        .from(documentLinks)
                        .innerJoin(
                            documents,
                            eq(documents.id, documentLinks.sourceDocumentId),
                        )
                        .where(
                            and(
                                eq(documentLinks.userId, userId),
                                eq(documentLinks.targetNorm, currentTitleKey),
                                ne(documentLinks.sourceDocumentId, id),
                                eq(documents.userId, userId),
                                isNull(documents.deletedAt),
                            ),
                        )
                        .orderBy(desc(documents.updatedAt), desc(documents.id))
                        .all()
                    : [];

                return {
                    current: currentDoc,
                    tags: tagRows.map((row) => row.tag),
                    outlinks: resolvedOutlinks,
                    backlinkRows: matchedBacklinks,
                };
            },
        );

        const backlinks: DocumentLinkItemDto[] = [];
        const seenBacklinkIds = new Set<string>();
        for (const other of backlinkRows) {
            if (seenBacklinkIds.has(other.id)) continue;
            seenBacklinkIds.add(other.id);
            backlinks.push({
                id: other.id,
                displayTitle: other.displayTitle,
                snippet: extractBacklinkSnippet(
                    other.currentBody,
                    current.displayTitle,
                    140,
                    other.snippet.length <= 140
                        ? other.snippet
                        : other.snippet.slice(0, 140).trim(),
                ),
                updatedAt: other.updatedAt,
            });
        }

        return { tags, outlinks, backlinks };
    }
}
