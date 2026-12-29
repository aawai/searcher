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
import { filterDocuments, matchDocument } from "./search.ts";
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
    getAppCryptoVault,
    isEncryptionKeyConfigured,
} from "../../internal/crypto/app-vault.ts";
import {
    type CreateDocumentInput,
    DOCUMENT_BODY_MAX_LENGTH,
    DOCUMENT_PAGE_DEFAULT_LIMIT,
    DOCUMENT_PAGE_MAX_LIMIT,
    DOCUMENT_MOVE_MAX_ITEMS,
    DOCUMENT_SNAPSHOT_INTERVAL_MS,
    DOCUMENT_SNAPSHOT_RETENTION,
    DOCUMENT_TITLE_MAX_LENGTH,
    type DocumentBacklinksDto,
    type DocumentDto,
    type DocumentKind,
    type DocumentLinkItemDto,
    type DocumentListInput,
    type DocumentOperationKind,
    type DocumentOperationReceipt,
    type DocumentPageDto,
    type DocumentScope,
    type DocumentSnippetLangCountDto,
    type DocumentSnippetLangsDto,
    type DocumentSearchFilters,
    type DocumentSummaryDto,
    type DocumentTagsDto,
    type DocumentTasksOverviewDto,
    type DocumentTasksSummaryDto,
    DOCUMENT_VERSION_PAGE_SIZE,
    type DocumentContentSource,
    type DocumentCleanupPreview,
    type DocumentRestorePreview,
    type DocumentVersionDetail,
    type DocumentVersionDto,
    type DocumentVersionReason,
    type HomeOrderDto,
    LOCKED_DOCUMENT_FALLBACK_TITLE,
    type PositionDocumentInput,
    type DocumentMoveResult,
    type MoveDocumentsInput,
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
    DocumentEncryptionUnavailableError,
    DocumentHomeOrderConflictError,
    DocumentPositionConflictError,
    DocumentLockedError,
    DocumentNotFoundError,
    DocumentVersionNotFoundError,
    DocumentValidationError,
} from "./errors.ts";
import { documentDisplayTitle, documentSnippet } from "./markdown.ts";
import { normalizeTag } from "./links-tags.ts";
import { documentBindings } from "../../shared/document-links.ts";
import { assertNotebookPath } from "./notebooks.ts";
import { DocumentsEvents } from "./events.ts";
import type { DocumentAssetStore } from "./asset-store.ts";
import {
    drainAssetReclaims,
    queueDocumentAssets,
} from "./asset-reclamation.ts";
import {
    type AssetWrites,
    collectDetachedAssets,
    inspectHistoryAssets,
    previewAssetCleanup,
    reconcileCurrentAssets,
    withAssetWrites,
} from "./assets.ts";
import {
    documentOperation,
    findDocumentReceipt,
    recordDocumentReceipt,
} from "./operations.ts";
import type { DocumentLockGrantStore } from "./lock-grants.ts";

import { createHash } from "node:crypto";

function historyFingerprint(...values: unknown[]): string {
    return createHash("sha256").update(JSON.stringify(values)).digest("hex");
}

const VERSION_COLUMNS = {
    id: documentVersions.id,
    documentId: documentVersions.documentId,
    version: documentVersions.version,
    reason: documentVersions.reason,
    protected: documentVersions.protected,
    source: documentVersions.source,
    createdAt: documentVersions.createdAt,
};

// SQLite trim defaults to ASCII space; match ECMAScript String.trim for titles.
const TITLE_WHITESPACE =
    "\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";
const INVALID_CURSOR_ERROR = "分页参数无效，请刷新页面重试";

type DbTx = Parameters<Parameters<SearchDatabase["transaction"]>[0]>[0];
type DbHandle = SearchDatabase | DbTx;
// Related records must commit (or roll back) with the document.
export type DocumentWriteHook = (tx: DbTx, document: DocumentDto) => Promise<void>;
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
    positionRevision: documents.positionRevision,
    isFavorite: documents.isFavorite,
    isHomeFixed: documents.isHomeFixed,
    homeSortOrder: documents.homeSortOrder,
    isLocked: documents.isLocked,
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
    readonly filters: string;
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

export interface DocumentsServiceOptions {
    lockGrants?: DocumentLockGrantStore;
    events?: DocumentsEvents;
    encryptionKey?: string;
}

export class DocumentsService {
    readonly events: DocumentsEvents;
    private readonly store: DatabaseStore;
    private readonly now: () => number;
    private readonly assetStore?: DocumentAssetStore;
    private readonly lockGrants?: DocumentLockGrantStore;
    private readonly encryptionKey?: string;

    constructor(
        store: DatabaseStore,
        now: () => number = Date.now,
        assetStore?: DocumentAssetStore,
        options?: DocumentsServiceOptions,
    ) {
        this.store = store;
        this.now = now;
        this.assetStore = assetStore;
        this.lockGrants = options?.lockGrants;
        this.events = options?.events ?? new DocumentsEvents();
        this.encryptionKey = options?.encryptionKey;
    }

    #requireVault() {
        if (!isEncryptionKeyConfigured(this.encryptionKey)) {
            throw new DocumentEncryptionUnavailableError();
        }
        return getAppCryptoVault(this.encryptionKey);
    }

    #isDocUnlocked(
        userId: string,
        docId: string,
        isLocked: boolean,
        sessionToken?: string,
        touch = false,
    ): boolean {
        if (!isLocked) return true;
        if (!this.lockGrants || !sessionToken) return false;
        return this.lockGrants.isUnlocked(userId, sessionToken, docId, {
            touch,
        });
    }

    #assertDocUnlocked(
        userId: string,
        doc: { id: string; isLocked: boolean },
        sessionToken?: string,
        touch = true,
    ): void {
        if (
            !this.#isDocUnlocked(
                userId,
                doc.id,
                Boolean(doc.isLocked),
                sessionToken,
                touch,
            )
        ) {
            throw new DocumentLockedError();
        }
    }

    #lockedMaterializedColumns(title: string | null) {
        return {
            displayTitle: title?.trim() || LOCKED_DOCUMENT_FALLBACK_TITLE,
            snippet: "",
            metaSynced: 1,
            openTaskCount: 0,
            totalTaskCount: 0,
            primaryCommand: null,
            primaryCommandLang: null,
        };
    }

    async #encryptBody(plain: string): Promise<string> {
        const vault = this.#requireVault();
        const { cipher } = await vault.fields.encrypt(plain);
        return cipher;
    }

    async #decryptBody(cipher: string): Promise<string> {
        const vault = this.#requireVault();
        return await vault.fields.decrypt(cipher);
    }

    async #buildConflictError(
        userId: string,
        existing: DocWithNotebook,
        sessionToken?: string,
    ): Promise<DocumentConflictError> {
        if (existing.doc.isLocked) {
            const access = this.#historyAccess(userId, existing.doc, sessionToken, false);
            const plainBody = await this.#decryptBody(existing.doc.currentBody);
            access.assertCurrent();
            return new DocumentConflictError(
                this.#toDocumentDto(
                    existing.doc,
                    existing.notebookName,
                    { plainBody, locked: false },
                ),
            );
        }
        return new DocumentConflictError(
            this.#toDocumentDto(existing.doc, existing.notebookName),
        );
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
                            eq(documents.isLocked, false),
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
                                eq(documents.isLocked, false),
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
                        eq(documents.isLocked, false),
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

    #toSummaryDto(
        row: {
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
            positionRevision: number;
            isFavorite: boolean;
            isHomeFixed: boolean;
            homeSortOrder: number;
            isLocked?: boolean;
            createdAt: number;
            updatedAt: number;
            bodyPreview?: string;
        },
        options?: { locked?: boolean; version?: number },
    ): DocumentSummaryDto {
        const isLocked = Boolean(row.isLocked);
        const locked = options?.locked ?? isLocked;
        if (isLocked) {
            return {
                id: row.id,
                title: row.title,
                displayTitle: row.title?.trim() ||
                    LOCKED_DOCUMENT_FALLBACK_TITLE,
                snippet: "",
                kind: row.kind,
                openTaskCount: 0,
                totalTaskCount: 0,
                primaryCommand: null,
                primaryCommandLang: null,
                notebookId: row.notebookId,
                positionRevision: row.positionRevision,
                ...(row.notebookName ? { notebookName: row.notebookName } : {}),
                isFavorite: Boolean(row.isFavorite),
                isHomeFixed: false,
                homeSortOrder: row.homeSortOrder,
                isLocked: true,
                locked,
                createdAt: row.createdAt,
                updatedAt: row.updatedAt,
            };
        }
        const synced = row.metaSynced === 1;
        const fallbackBody = synced ? "" : (row.bodyPreview ?? "");
        return {
            id: row.id,
            title: row.title,
            ...(options?.version !== undefined
                ? { version: options.version }
                : {}),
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
            positionRevision: row.positionRevision,
            ...(row.notebookName ? { notebookName: row.notebookName } : {}),
            isFavorite: Boolean(row.isFavorite),
            isHomeFixed: Boolean(row.isHomeFixed),
            homeSortOrder: row.homeSortOrder,
            isLocked: false,
            locked: false,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
        };
    }

    #toDocumentDto(
        doc: DocRow,
        notebookName?: string | null,
        options?: { plainBody?: string; locked?: boolean },
    ): DocumentDto {
        const isLocked = Boolean(doc.isLocked);
        const locked = options?.locked ?? isLocked;
        return {
            ...this.#toSummaryDto({
                ...doc,
                notebookName,
                bodyPreview: isLocked || doc.metaSynced === 1
                    ? undefined
                    : doc.currentBody,
            }, { locked }),
            body: isLocked
                ? (locked ? "" : (options?.plainBody ?? ""))
                : doc.currentBody,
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
            source?: DocumentContentSource | null;
            protected?: boolean;
            createdAt: number;
        },
    ): Promise<void> {
        await tx.insert(documentVersions).values({
            id: crypto.randomUUID(),
            ...row,
        }).run();
    }

    // Restores and AI write-backs both promise an exact undo, even if the
    // last autosave was coalesced and never produced its own snapshot.
    async #protectVersion(tx: DbTx, doc: DocRow) {
        const existing = await tx
            .update(documentVersions)
            .set({ protected: true })
            .where(
                and(
                    eq(documentVersions.documentId, doc.id),
                    eq(documentVersions.userId, doc.userId),
                    eq(documentVersions.version, doc.currentVersion),
                ),
            )
            .returning({ id: documentVersions.id });
        if (!existing.length) {
            await this.#insertVersion(tx, {
                documentId: doc.id,
                userId: doc.userId,
                version: doc.currentVersion,
                title: doc.title,
                body: doc.currentBody,
                reason: "system",
                source: doc.contentSource,
                protected: true,
                createdAt: doc.updatedAt,
            });
        }
    }

    #emitUpdated(
        userId: string,
        documentId: string,
        version: number,
        updatedAt: number,
        restricted = false,
    ): void {
        this.events.emit(userId, {
            documentId,
            version,
            updatedAt,
            ...(restricted ? { restricted } : {}),
        });
    }

    async #collectAfterWrite(
        userId: string,
        dto: DocumentDto,
        sessionToken?: string,
    ): Promise<void> {
        if (!this.assetStore) return;
        await collectDetachedAssets(
            this.store,
            this.assetStore,
            userId,
            dto.id,
            sessionToken,
            this.lockGrants,
            this.encryptionKey,
        );
        // A newer transaction can delete or restrict the document while
        // collection waits for storage. Best-effort cleanup cannot authorize a read.
        const [live] = await this.store.read((db) =>
            db.select({ isLocked: documents.isLocked })
                .from(documents)
                .where(docWhere(userId, dto.id, true))
                .limit(1)
        );
        if (!live) throw new DocumentNotFoundError();
        if (live.isLocked !== Boolean(dto.isLocked))
            throw new DocumentLockedError();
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

    // Receipt handoff only needs to know if an old conditional write can still
    // commit. Never read or decrypt the title, body or snippet for this check.
    async revision(userId: string, id: string) {
        const [row] = await this.store.read((db) =>
            db.select({
                id: documents.id,
                version: documents.currentVersion,
                positionRevision: documents.positionRevision,
            }).from(documents).where(docWhere(userId, id, true)).limit(1),
        );
        if (!row) throw new DocumentNotFoundError();
        return row;
    }

    async get(
        userId: string,
        id: string,
        sessionToken?: string,
        liveOnly = false,
    ): Promise<DocumentDto> {
        const { doc, notebookName } = await this.store.read((db) =>
            this.#findDocWithNotebook(db, userId, id, liveOnly)
        );
        if (doc.isLocked) {
            const unlocked = this.#isDocUnlocked(
                userId,
                id,
                true,
                sessionToken,
                true,
            );
            if (!unlocked) {
                return this.#toDocumentDto(doc, notebookName, {
                    locked: true,
                });
            }
            const access = this.#historyAccess(userId, doc, sessionToken, false);
            const plainBody = await this.#decryptBody(doc.currentBody);
            access.assertCurrent();
            return this.#toDocumentDto(doc, notebookName, {
                plainBody,
                locked: false,
            });
        }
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
                    positionRevision: 1,
                    contentSource: "manual",
                    currentVersion: 1,
                    isFavorite: false,
                    isHomeFixed: false,
                    homeSortOrder: 0,
                    isLocked: false,
                    lockedAt: null,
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
                    source: docRow.contentSource,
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
            source?: DocumentContentSource | null;
        },
    ): Promise<boolean> {
        if (params.source !== "ai" && params.source !== "mixed") {
            const [recent] = await tx
                .select({ id: documentVersions.id })
                .from(documentVersions)
                .where(
                    and(
                        eq(documentVersions.documentId, params.documentId),
                        eq(documentVersions.userId, params.userId),
                        gt(
                            documentVersions.createdAt,
                            params.createdAt - DOCUMENT_SNAPSHOT_INTERVAL_MS,
                        ),
                    ),
                )
                .limit(1);
            if (recent) return false;
        }
        await this.#insertVersion(tx, {
            documentId: params.documentId,
            userId: params.userId,
            version: params.version,
            title: params.title,
            body: params.body,
            source: params.source,
            reason: "snapshot",
            createdAt: params.createdAt,
        });
        const removed = await tx
            .delete(documentVersions)
            .where(
                and(
                    eq(documentVersions.documentId, params.documentId),
                    eq(documentVersions.reason, "snapshot"),
                    eq(documentVersions.protected, false),
                    sql`${documentVersions.id} NOT IN (
                SELECT id FROM document_versions
                WHERE document_id = ${params.documentId} AND reason = 'snapshot'
                  AND protected = 0
                ORDER BY created_at DESC, version DESC
                LIMIT ${DOCUMENT_SNAPSHOT_RETENTION}
            )`,
                ),
            )
            .returning({ id: documentVersions.id });
        return removed.length > 0;
    }

    async quickAddTask(
        userId: string,
        input: QuickAddTaskInput,
        sessionToken?: string,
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
            const access = current.isLocked
                ? this.#historyAccess(userId, current, sessionToken)
                : null;
            const currentPlainBody = current.isLocked
                ? await this.#decryptBody(current.currentBody)
                : current.currentBody;
            const nextPlainBody = insertTaskIntoMarkdown(
                currentPlainBody,
                input.text,
            );
            if (nextPlainBody === null) {
                throw new DocumentValidationError("请输入待办内容");
            }
            this.#validateBody(nextPlainBody);
            const nextStoredBody = current.isLocked
                ? await this.#encryptBody(nextPlainBody)
                : nextPlainBody;
            const meta = current.isLocked
                ? null
                : computeDocumentMaterializedMetadata(
                    current.title,
                    nextPlainBody,
                );
            const outcome = await this.#tx(async (tx) => {
                const { doc: live, notebookName } = await this
                    .#findDocWithNotebook(tx, userId, targetId, true);
                if (live.isLocked) {
                    this.#assertDocUnlocked(userId, live, sessionToken, false);
                }
                if (
                    live.currentVersion !== current.currentVersion ||
                    live.isLocked !== current.isLocked
                ) {
                    return { retry: true as const };
                }
                const currentTime = this.now();
                const nextVersion = live.currentVersion + 1;
                const patch = {
                    currentBody: nextStoredBody,
                    currentVersion: nextVersion,
                    contentSource: "manual" as const,
                    updatedAt: currentTime,
                    ...(meta
                        ? this.#materializedColumns(meta)
                        : this.#lockedMaterializedColumns(live.title)),
                };
                const updated = await tx
                    .update(documents)
                    .set(patch)
                    .where(
                        and(
                            docWhere(userId, targetId, true),
                            eq(documents.currentVersion, current.currentVersion),
                            eq(documents.isLocked, current.isLocked),
                        ),
                    )
                    .returning({ id: documents.id })
                    .all();
                if (updated.length === 0) {
                    return { retry: true as const };
                }
                if (meta) {
                    await syncDocumentRelations(tx, targetId, userId, meta);
                }
                const detached = await reconcileCurrentAssets(
                    tx,
                    userId,
                    targetId,
                    nextPlainBody,
                    currentPlainBody,
                );
                const evicted = await this.#maybeRecordAutosaveSnapshot(tx, {
                    source: "manual",
                    documentId: targetId,
                    userId,
                    version: nextVersion,
                    title: live.title,
                    body: nextStoredBody,
                    createdAt: currentTime,
                });
                access?.assertCurrent();
                return {
                    retry: false as const,
                    collect: detached || evicted,
                    dto: this.#toDocumentDto(
                        { ...live, ...patch },
                        notebookName,
                        live.isLocked
                            ? { plainBody: nextPlainBody, locked: false }
                            : undefined,
                    ),
                };
            });
            if (!outcome.retry) {
                this.#emitUpdated(
                    userId,
                    outcome.dto.id,
                    outcome.dto.version,
                    outcome.dto.updatedAt,
                );
                if (outcome.collect)
                    await this.#collectAfterWrite(userId, outcome.dto, sessionToken);
                access?.assertCurrent();
                return { document: outcome.dto };
            }
        }
        throw new DocumentConflictError(
            await this.get(userId, targetId, sessionToken),
        );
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
                contentSource: "manual" as const,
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
            const detached = await reconcileCurrentAssets(
                tx,
                userId,
                current.id,
                nextBody,
                current.currentBody,
            );
            await this.#insertVersion(tx, {
                documentId: current.id,
                userId,
                version: nextVersion,
                title: current.title,
                body: nextBody,
                reason: "manual",
                source: "manual",
                createdAt: currentTime,
            });
            return {
                detached,
                dto: this.#toDocumentDto({ ...current, ...patch }, null),
            };
        });
        const { dto, detached } = result;
        this.#emitUpdated(userId, dto.id, dto.version, dto.updatedAt);
        if (detached) await this.#collectAfterWrite(userId, dto);
        return dto;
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

    async #checkPosition(
        tx: DbTx,
        userId: string,
        doc: Pick<DocRow, "notebookId" | "positionRevision">,
        source: PositionDocumentInput["source"],
    ) {
        if (
            doc.positionRevision !== source.positionRevision ||
            doc.notebookId !== source.notebookId
        ) {
            throw new DocumentPositionConflictError();
        }
        await assertNotebookPath(tx, userId, doc.notebookId, source.path);
    }

    async readPositions(
        userId: string,
        ids: string[],
        sessionToken?: string,
    ): Promise<DocumentSummaryDto[]> {
        return this.store.read(async (db) => {
            const rows = await db
                .select(SUMMARY_COLUMNS)
                .from(documents)
                .leftJoin(
                    documentNotebooks,
                    and(
                        eq(documents.notebookId, documentNotebooks.id),
                        eq(documentNotebooks.userId, userId),
                    ),
                )
                .where(
                    and(
                        eq(documents.userId, userId),
                        isNull(documents.deletedAt),
                        inArray(documents.id, ids),
                    ),
                );
            return rows.map((row) =>
                this.#toSummaryDto(row, {
                    locked: !this.#isDocUnlocked(
                        userId,
                        row.id,
                        row.isLocked,
                        sessionToken,
                    ),
                }),
            );
        });
    }

    async moveBatch(
        userId: string,
        input: MoveDocumentsInput,
        sessionToken?: string,
    ): Promise<DocumentMoveResult[]> {
        const ids = input.items.map(({ id }) => id);
        if (
            ids.length === 0 ||
            ids.length > DOCUMENT_MOVE_MAX_ITEMS ||
            new Set(ids).size !== ids.length
        ) {
            throw new DocumentValidationError(
                `请选择 1 至 ${DOCUMENT_MOVE_MAX_ITEMS} 篇不同的文档`,
            );
        }
        const { results, moved } = await this.#tx(async (tx) => {
            const rows = await tx
                .select({
                    id: documents.id,
                    notebookId: documents.notebookId,
                    kind: documents.kind,
                    positionRevision: documents.positionRevision,
                    isLocked: documents.isLocked,
                    currentVersion: documents.currentVersion,
                    updatedAt: documents.updatedAt,
                })
                .from(documents)
                .where(
                    and(
                        eq(documents.userId, userId),
                        isNull(documents.deletedAt),
                        inArray(documents.id, ids),
                    ),
                );
            const byId = new Map(rows.map((row) => [row.id, row]));
            let targetError: string | undefined;
            try {
                await assertNotebookPath(
                    tx,
                    userId,
                    input.notebookId,
                    input.targetPath,
                );
            } catch (error) {
                if (!(
                    error instanceof DocumentNotFoundError ||
                    error instanceof DocumentPositionConflictError
                ))
                    throw error;
                targetError = error.message;
            }
            const results: DocumentMoveResult[] = [];
            const moved: typeof rows = [];
            // Validate against the same snapshot before assigning a contiguous block at the top.
            for (const { id, source } of input.items) {
                const doc = byId.get(id);
                if (
                    !doc ||
                    doc.kind === "inbox" ||
                    !this.#isDocUnlocked(userId, id, doc.isLocked, sessionToken)
                ) {
                    const message = !doc
                        ? "文档不存在"
                        : doc.kind === "inbox"
                          ? "待办文档不能移动"
                          : "私密文档已锁定";
                    results.push({ id, status: "skipped", message });
                    continue;
                }
                try {
                    await this.#checkPosition(tx, userId, doc, source);
                    if (targetError) {
                        results.push({
                            id,
                            status: "failed",
                            message: targetError,
                        });
                        continue;
                    }
                } catch (error) {
                    if (!(
                        error instanceof DocumentPositionConflictError ||
                        error instanceof DocumentNotFoundError
                    ))
                        throw error;
                    results.push({
                        id,
                        status: "failed",
                        message: error.message,
                    });
                    continue;
                }
                moved.push(doc);
                results.push({
                    id,
                    status: "moved",
                    positionRevision: doc.positionRevision + 1,
                });
            }
            if (moved.length) {
                let sortOrder =
                    (await this.#nextSortOrder(tx, userId, input.notebookId)) -
                    moved.length +
                    1;
                for (const doc of moved) {
                    this.#assertDocUnlocked(userId, doc, sessionToken, false);
                    await tx
                        .update(documents)
                        .set({
                            notebookId: input.notebookId,
                            sortOrder: sortOrder++,
                            positionRevision: doc.positionRevision + 1,
                        })
                        .where(docWhere(userId, doc.id, true))
                        .run();
                }
            }
            return { results, moved };
        });
        for (const doc of moved) {
            this.events.emit(userId, {
                documentId: doc.id,
                version: doc.currentVersion,
                updatedAt: doc.updatedAt,
                positionRevision: doc.positionRevision + 1,
            });
        }
        return results;
    }

    async position(
        userId: string,
        id: string,
        input: PositionDocumentInput,
        sessionToken?: string,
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
            if (current.kind === "inbox")
                throw new DocumentValidationError("待办文档不能移动");
            this.#assertDocUnlocked(userId, current, sessionToken, false);
            await this.#checkPosition(tx, userId, current, input.source);
            await assertNotebookPath(
                tx,
                userId,
                input.notebookId,
                input.targetPath,
            );

            const notebookName = input.notebookId !== null
                ? await this.#requireNotebookName(tx, userId, input.notebookId)
                : null;

            const anchor = input.beforeId ?? input.afterId;
            if (anchor !== undefined) {
                const [anchorRow] = await tx
                    .select({
                        id: documents.id,
                        positionRevision: documents.positionRevision,
                        notebookId: documents.notebookId,
                    })
                    .from(documents)
                    .where(docWhere(userId, anchor, true))
                    .limit(1);
                if (!anchorRow) throw new DocumentNotFoundError();
                if (anchorRow.positionRevision !== input.anchorRevision) {
                    throw new DocumentPositionConflictError(
                        "排序目标已变化，请重新选择",
                    );
                }
                if (
                    anchorRow.notebookId !== input.notebookId || anchor === id
                ) {
                    throw new DocumentValidationError(
                        "目标文档不在目标文件夹中",
                    );
                }
            }

            let index: number;
            if (anchor === undefined) {
                index = await this.#nextSortOrder(tx, userId, input.notebookId);
            } else {
                const siblings = await tx
                    .select({
                        id: documents.id,
                        sortOrder: documents.sortOrder,
                    })
                    .from(documents)
                    .where(
                        and(
                            eq(documents.userId, userId),
                            isNull(documents.deletedAt),
                            ne(documents.id, id),
                            notebookScopeFilter(input.notebookId),
                        ),
                    )
                    .orderBy(asc(documents.sortOrder), asc(documents.id))
                    .all();
                index =
                    siblings.findIndex((row) => row.id === anchor) +
                    (input.afterId ? 1 : 0);
                for (const [i, sibling] of siblings.entries()) {
                    const sortOrder = i < index ? i : i + 1;
                    if (sibling.sortOrder !== sortOrder) {
                        // Renumbering other rows is not a move of those documents.
                        await tx
                            .update(documents)
                            .set({ sortOrder })
                            .where(docWhere(userId, sibling.id, true))
                            .run();
                    }
                }
            }
            this.#assertDocUnlocked(userId, current, sessionToken, false);
            await tx
                .update(documents)
                .set({
                    notebookId: input.notebookId,
                    sortOrder: index,
                    positionRevision: current.positionRevision + 1,
                })
                .where(docWhere(userId, id, true))
                .run();

            return {
                summary: this.#toSummaryDto(
                    {
                        ...current,
                        notebookId: input.notebookId,
                        positionRevision: current.positionRevision + 1,
                        notebookName,
                        bodyPreview:
                            current.metaSynced === 1
                                ? undefined
                                : current.currentBody,
                    },
                    { locked: false },
                ),
                version: current.currentVersion,
            };
        });
        this.events.emit(userId, {
            documentId: id,
            version: result.version,
            updatedAt: result.summary.updatedAt,
            positionRevision: result.summary.positionRevision,
        });
        return result.summary;
    }

    async operationReceipt(
        userId: string,
        kind: DocumentOperationKind,
        requestId: string,
        sessionToken?: string,
    ): Promise<DocumentOperationReceipt | null> {
        return this.store.read(async (db) => {
            const receipt = await findDocumentReceipt(db, userId, {
                kind,
                requestId,
            });
            if (!receipt) return null;
            const [doc] = await db
                .select({ id: documents.id, isLocked: documents.isLocked })
                .from(documents)
                .where(docWhere(userId, receipt.documentId, true))
                .limit(1);
            if (!doc) throw new DocumentNotFoundError();
            this.#assertDocUnlocked(userId, doc, sessionToken, false);
            return receipt;
        });
    }

    async #replayDocument(
        db: DbHandle,
        userId: string,
        receipt: DocumentOperationReceipt,
        sessionToken?: string,
    ): Promise<DocumentDto> {
        const { doc, notebookName } = await this.#findDocWithNotebook(
            db,
            userId,
            receipt.documentId,
            true,
        );
        const access = this.#historyAccess(userId, doc, sessionToken, false);
        const plainBody = doc.isLocked
            ? await this.#decryptBody(doc.currentBody)
            : undefined;
        access.assertCurrent();
        return {
            ...this.#toDocumentDto(doc, notebookName, {
                plainBody,
                locked: false,
            }),
            receipt,
        };
    }

    async create(
        userId: string,
        input: CreateDocumentInput,
        sessionToken?: string,
        onWrite?: DocumentWriteHook,
    ): Promise<DocumentDto> {
        this.#validateTitle(input.title);
        this.#validateBody(input.body);
        const { copyFromId, requestId } = input;
        if (copyFromId !== undefined && !requestId) {
            throw new DocumentValidationError("另存副本需要请求标识");
        }
        const operation =
            requestId !== undefined
                ? documentOperation(
                      copyFromId ? "copy" : "create",
                      requestId,
                      input,
                  )
                : null;
        const title = input.title ?? null;
        const body = input.body ?? "";
        const notebookId = input.notebookId ?? null;
        const kind = input.kind ?? "doc";
        if (kind !== "doc" && kind !== "snippet") {
            throw new DocumentValidationError("文档类型无效");
        }
        const documentId = crypto.randomUUID();
        const commit = (copy?: { from: string; writes: AssetWrites }) =>
            this.#tx(async (tx) => {
                if (operation) {
                    const receipt = await findDocumentReceipt(
                        tx,
                        userId,
                        operation,
                    );
                    if (receipt)
                        return await this.#replayDocument(
                            tx,
                            userId,
                            receipt,
                            sessionToken,
                        );
                }
                const notebookName =
                    notebookId !== null
                        ? await this.#requireNotebookName(
                              tx,
                              userId,
                              notebookId,
                          )
                        : null;
                const sortOrder = await this.#nextSortOrder(
                    tx,
                    userId,
                    notebookId,
                );
                const isHomeFixed = input.isHomeFixed ?? false;
                const homeSortOrder =
                    isHomeFixed && input.homeSortOrder === undefined
                        ? await this.#nextHomeSortOrder(tx, userId)
                        : (input.homeSortOrder ?? 0);
                const now = this.now();
                const source = input.source ?? "manual";
                const base = {
                    id: documentId,
                    userId,
                    notebookId,
                    title,
                    kind,
                    currentVersion: 1,
                    positionRevision: 1,
                    contentSource: source,
                    isFavorite: input.isFavorite ?? false,
                    isHomeFixed,
                    homeSortOrder,
                    isLocked: false,
                    lockedAt: null,
                    sortOrder,
                    lastOpenedAt: null,
                    deletedAt: null,
                    createdAt: now,
                    updatedAt: now,
                };
                // Asset rows reference the target document. Reserve it within this transaction only.
                if (copy) await tx.insert(documents).values(base).run();
                const currentBody = copy
                    ? await copy.writes.copy(
                          tx,
                          userId,
                          copy.from,
                          documentId,
                          body,
                          now,
                      )
                    : body;
                if (copy) this.#validateBody(currentBody);
                const meta = computeDocumentMaterializedMetadata(
                    title,
                    currentBody,
                );
                const content = {
                    currentBody,
                    ...this.#materializedColumns(meta),
                };
                const docRow: DocRow = { ...base, ...content };
                if (copy) {
                    await tx
                        .update(documents)
                        .set(content)
                        .where(docWhere(userId, documentId, true))
                        .run();
                } else {
                    await tx.insert(documents).values(docRow).run();
                }
                await syncDocumentRelations(tx, documentId, userId, meta);
                await this.#insertVersion(tx, {
                    documentId,
                    userId,
                    version: 1,
                    title,
                    body: currentBody,
                    reason: "snapshot",
                    source,
                    createdAt: now,
                });
                const dto = this.#toDocumentDto(docRow, notebookName);
                await onWrite?.(tx, dto);
                if (operation)
                    dto.receipt = await recordDocumentReceipt(
                        tx,
                        userId,
                        operation,
                        dto,
                        now,
                    );
                return dto;
            });
        const result = copyFromId
            ? await withAssetWrites(
                  this.assetStore,
                  (writes) => commit({ from: copyFromId, writes }),
                  this.store,
              )
            : await commit();
        if (result.id === documentId) {
            this.#emitUpdated(
                userId,
                result.id,
                result.version,
                result.updatedAt,
            );
        }
        return result;
    }

    async update(
        userId: string,
        id: string,
        input: UpdateDocumentInput,
        sessionToken?: string,
        onWrite?: DocumentWriteHook,
        beforeWrite?: (tx: DbTx) => Promise<void>,
    ): Promise<DocumentDto> {
        this.#assertVersion(input.version);
        this.#validateTitle(input.title);
        this.#validateBody(input.body);
        const operation =
            input.requestId !== undefined
                ? documentOperation("update", input.requestId, { id, input })
                : null;
        const snapshot = await this.store.read((db) =>
            this.#findDocWithNotebook(db, userId, id, true)
        );
        // Gate lock before checking version conflict so locked requests always get 423.
        const writeAccess = snapshot.doc.isLocked
            ? this.#historyAccess(userId, snapshot.doc, sessionToken)
            : null;
        if (snapshot.doc.currentVersion !== input.version) {
            // A retry can carry an older expected version because the first request already committed.
            if (operation) {
                const committed = await this.store.read(async (db) => {
                    const receipt = await findDocumentReceipt(
                        db,
                        userId,
                        operation,
                    );
                    return (
                        receipt &&
                        (await this.#replayDocument(
                            db,
                            userId,
                            receipt,
                            sessionToken,
                        ))
                    );
                });
                if (committed) return committed;
            }
            throw await this.#buildConflictError(
                userId,
                snapshot,
                sessionToken,
            );
        }
        if (input.kind !== undefined) {
            if (snapshot.doc.kind === "inbox") {
                if ((input.kind as string) !== "inbox") {
                    throw new DocumentValidationError("待办文档类型不可更改");
                }
            } else if (input.kind !== "doc" && input.kind !== "snippet") {
                throw new DocumentValidationError("文档类型无效");
            }
        }
        if (snapshot.doc.isLocked && input.isHomeFixed === true) {
            throw new DocumentValidationError("已锁定的文档不能固定到首页");
        }
        const nextTitle = input.title !== undefined
            ? input.title
            : snapshot.doc.title;

        // Avoid double-encrypting when updating title/flags without a new body.
        const isLockedDoc = Boolean(snapshot.doc.isLocked);
        const bodyChanged = input.body !== undefined;
        const storedBody = isLockedDoc
            ? (bodyChanged
                ? await this.#encryptBody(input.body!)
                : snapshot.doc.currentBody)
            : (input.body ?? snapshot.doc.currentBody);
        const plainBody = isLockedDoc
            ? (bodyChanged
                ? input.body!
                : await this.#decryptBody(snapshot.doc.currentBody))
            : storedBody;

        const needsFullMeta = !isLockedDoc && (
            bodyChanged ||
            snapshot.doc.totalTaskCount === null ||
            snapshot.doc.metaSynced === 0
        );
        const fullMeta = needsFullMeta
            ? computeDocumentMaterializedMetadata(nextTitle, plainBody)
            : null;
        const nextDisplayTitle = isLockedDoc
            ? (nextTitle?.trim() || LOCKED_DOCUMENT_FALLBACK_TITLE)
            : fullMeta
            ? fullMeta.displayTitle
            : (nextTitle !== snapshot.doc.title
                ? documentDisplayTitle(nextTitle, plainBody)
                : snapshot.doc.displayTitle);

        const txResult = await this.#tx(async (tx) => {
            if (operation) {
                const receipt = await findDocumentReceipt(
                    tx,
                    userId,
                    operation,
                );
                if (receipt)
                    return {
                        conflict: false as const,
                        replay: true as const,
                        dto: await this.#replayDocument(
                            tx,
                            userId,
                            receipt,
                            sessionToken,
                        ),
                    };
            }
            const existing = await this.#findDocWithNotebook(
                tx,
                userId,
                id,
                true,
            );
            if (existing.doc.isLocked) {
                this.#assertDocUnlocked(userId, existing.doc, sessionToken, false);
            }
            if (
                existing.doc.currentVersion !== input.version ||
                existing.doc.isLocked !== snapshot.doc.isLocked
            ) {
                return { conflict: true as const, existing };
            }
            if (beforeWrite) await beforeWrite(tx);
            const review = input.reviewFingerprint
                ? this.#historyAccess(userId, existing.doc, sessionToken)
                : null;
            if (review) {
                const basis = await this.#editingFingerprint(
                    tx,
                    userId,
                    id,
                    input.version,
                    review.epoch,
                );
                review.assertCurrent();
                if (input.reviewFingerprint !== basis)
                    return { conflict: true as const, existing };
            }
            if (input.position) {
                const expected = input.position;
                if (existing.doc.isLocked)
                    throw new DocumentLockedError("不能追加到私密文档");
                if (
                    existing.doc.notebookId !== expected.notebookId ||
                    existing.doc.positionRevision !== expected.positionRevision
                ) {
                    throw new DocumentPositionConflictError();
                }
                await assertNotebookPath(
                    tx,
                    userId,
                    expected.notebookId,
                    expected.path,
                );
            }
            const current = existing.doc;
            const notebookName = existing.notebookName;
            const currentTime = this.now();
            const nextVersion = current.currentVersion + 1;
            const updatedIsHomeFixed = isLockedDoc
                ? false
                : (input.isHomeFixed ?? current.isHomeFixed);
            const derivedCols = isLockedDoc
                ? this.#lockedMaterializedColumns(nextTitle)
                : fullMeta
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
                currentBody: storedBody,
                contentSource:
                    bodyChanged || nextTitle !== current.title
                        ? (input.source ?? "manual")
                        : current.contentSource,
                isFavorite: input.isFavorite ?? current.isFavorite,
                isHomeFixed: updatedIsHomeFixed,
                homeSortOrder: !isLockedDoc &&
                        !current.isHomeFixed &&
                        updatedIsHomeFixed &&
                        input.homeSortOrder === undefined
                    ? await this.#nextHomeSortOrder(tx, userId, id)
                    : (input.homeSortOrder ?? current.homeSortOrder),
                currentVersion: nextVersion,
                updatedAt: currentTime,
            };

            const updatedRows = await tx
                .update(documents)
                .set(patch)
                .where(
                    and(
                        docWhere(userId, id, true),
                        eq(documents.currentVersion, input.version),
                        eq(documents.isLocked, snapshot.doc.isLocked),
                    ),
                )
                .returning({ id: documents.id })
                .all();
            if (updatedRows.length === 0) {
                const latest = await this.#findDocWithNotebook(
                    tx,
                    userId,
                    id,
                    true,
                );
                return { conflict: true as const, existing: latest };
            }
            if (fullMeta) {
                await syncDocumentRelations(tx, id, userId, fullMeta);
            }

            let pruned = false;
            if (bodyChanged) {
                const previous = current.isLocked
                    ? await this.#decryptBody(current.currentBody)
                    : current.currentBody;
                pruned = await reconcileCurrentAssets(
                    tx,
                    userId,
                    id,
                    plainBody,
                    previous,
                    this.assetStore,
                    this.now(),
                );
                if (review || onWrite) {
                    const assets = await inspectHistoryAssets(
                        tx,
                        this.assetStore,
                        userId,
                        id,
                        null,
                        plainBody,
                    );
                    if (assets.missing.length || assets.overLimit) {
                        throw new DocumentValidationError(
                            "附件缺失、损坏或超出数量限制，请核对正文后重试",
                        );
                    }
                }
            }
            if (patch.title !== current.title || bodyChanged) {
                const origin = input.origin ?? "autosave";
                if (origin === "autosave") {
                    pruned =
                        (await this.#maybeRecordAutosaveSnapshot(tx, {
                            documentId: id,
                            userId,
                            version: nextVersion,
                            title: patch.title,
                            body: patch.currentBody,
                            source: patch.contentSource,
                            createdAt: currentTime,
                        })) || pruned;
                } else {
                    const reason: DocumentVersionReason = origin;
                    await this.#insertVersion(tx, {
                        documentId: id,
                        userId,
                        version: nextVersion,
                        title: patch.title,
                        body: patch.currentBody,
                        source: patch.contentSource,
                        reason,
                        createdAt: currentTime,
                    });
                }
            }

            const dto = this.#toDocumentDto(
                { ...current, ...patch },
                notebookName,
                isLockedDoc ? { plainBody, locked: false } : undefined,
            );
            if (onWrite) {
                await this.#protectVersion(tx, current);
                await onWrite(tx, dto);
            }
            review?.assertCurrent();
            if (operation)
                dto.receipt = await recordDocumentReceipt(
                    tx,
                    userId,
                    operation,
                    dto,
                    currentTime,
                );
            writeAccess?.assertCurrent();
            return {
                conflict: false as const,
                replay: false as const,
                dto,
                pruned,
            };
        });
        if (txResult.conflict) {
            throw await this.#buildConflictError(
                userId,
                txResult.existing,
                sessionToken,
            );
        }
        const result = txResult.dto;
        if (txResult.replay) return result;
        this.#emitUpdated(userId, id, result.version, result.updatedAt);
        if (txResult.pruned)
            await this.#collectAfterWrite(userId, result, sessionToken);
        writeAccess?.assertCurrent();
        return result;
    }

    async assertLockableTarget(
        userId: string,
        id: string,
        action: "lock" | "unlock-permanent",
    ): Promise<void> {
        const row = await this.store.read(async (db) => {
            const [found] = await db
                .select({
                    id: documents.id,
                    kind: documents.kind,
                    isLocked: documents.isLocked,
                })
                .from(documents)
                .where(docWhere(userId, id, true))
                .limit(1)
                .all();
            return found ?? null;
        });
        if (!row) throw new DocumentNotFoundError();
        if (action === "lock" && row.kind === "inbox") {
            throw new DocumentValidationError("待办文档不支持加密锁定");
        }
    }

    async lockDocument(
        userId: string,
        id: string,
        input: { title?: string | null; version?: number } = {},
        sessionToken?: string,
    ): Promise<DocumentDto> {
        this.#validateTitle(input.title);
        if (input.version !== undefined) this.#assertVersion(input.version);

        for (let attempt = 0; attempt < 3; attempt++) {
            const snapshot = await this.store.read(async (db) => {
                const found = await this.#findDocWithNotebook(
                    db,
                    userId,
                    id,
                    true,
                );
                const versionRows = await db
                    .select({
                        id: documentVersions.id,
                        body: documentVersions.body,
                    })
                    .from(documentVersions)
                    .where(
                        and(
                            eq(documentVersions.documentId, id),
                            eq(documentVersions.userId, userId),
                        ),
                    )
                    .all();
                return { ...found, versionRows };
            });

            if (snapshot.doc.kind === "inbox") {
                throw new DocumentValidationError("待办文档不支持加密锁定");
            }
            if (snapshot.doc.isLocked) {
                return await this.get(userId, id, sessionToken);
            }
            if (
                input.version !== undefined &&
                snapshot.doc.currentVersion !== input.version
            ) {
                throw await this.#buildConflictError(
                    userId,
                    snapshot,
                    sessionToken,
                );
            }

            const vault = this.#requireVault();
            const nextTitle = input.title !== undefined
                ? input.title
                : snapshot.doc.title;
            const lockAccess = this.#isDocUnlocked(userId, id, true, sessionToken, false)
                ? this.#historyAccess(userId, { id, isLocked: true }, sessionToken, false)
                : null;
            const plainBody = snapshot.doc.currentBody;
            const encryptedBody = (await vault.fields.encrypt(plainBody)).cipher;
            const encryptedVersions: Array<{ id: string; body: string }> = [];
            for (const row of snapshot.versionRows) {
                encryptedVersions.push({
                    id: row.id,
                    body: (await vault.fields.encrypt(row.body)).cipher,
                });
            }

            const txResult = await this.#tx(async (tx) => {
                const existing = await this.#findDocWithNotebook(
                    tx,
                    userId,
                    id,
                    true,
                );
                if (existing.doc.isLocked) {
                    return { retry: false as const, alreadyLocked: true as const };
                }
                if (existing.doc.currentVersion !== snapshot.doc.currentVersion) {
                    return { retry: true as const };
                }
                const currentTime = this.now();
                const nextVersion = existing.doc.currentVersion + 1;
                const patch = {
                    title: nextTitle,
                    currentBody: encryptedBody,
                    isLocked: true,
                    lockedAt: currentTime,
                    isHomeFixed: false,
                    currentVersion: nextVersion,
                    updatedAt: currentTime,
                    ...this.#lockedMaterializedColumns(nextTitle),
                };
                const updated = await tx
                    .update(documents)
                    .set(patch)
                    .where(
                        and(
                            docWhere(userId, id, true),
                            eq(
                                documents.currentVersion,
                                snapshot.doc.currentVersion,
                            ),
                            eq(documents.isLocked, false),
                        ),
                    )
                    .returning({ id: documents.id })
                    .all();
                if (updated.length === 0) {
                    return { retry: true as const };
                }
                for (const vRow of encryptedVersions) {
                    await tx
                        .update(documentVersions)
                        .set({ body: vRow.body })
                        .where(
                            and(
                                eq(documentVersions.id, vRow.id),
                                eq(documentVersions.documentId, id),
                                eq(documentVersions.userId, userId),
                            ),
                        )
                        .run();
                }
                await clearDocumentRelations(tx, id);
                return {
                    retry: false as const,
                    alreadyLocked: false as const,
                    dto: this.#toDocumentDto(
                        { ...existing.doc, ...patch },
                        existing.notebookName,
                        lockAccess
                            ? { plainBody, locked: false }
                            : { locked: true },
                    ),
                };
            });

            if (txResult.retry) continue;
            if (txResult.alreadyLocked) {
                return await this.get(userId, id, sessionToken);
            }
            this.#emitUpdated(
                userId,
                id,
                txResult.dto.version,
                txResult.dto.updatedAt,
                true,
            );
            lockAccess?.assertCurrent();
            return txResult.dto;
        }
        throw await this.#buildConflictError(
            userId,
            await this.store.read((db) =>
                this.#findDocWithNotebook(db, userId, id, true)
            ),
            sessionToken,
        );
    }

    async unlockDocumentPermanently(
        userId: string,
        id: string,
        sessionToken?: string,
    ): Promise<DocumentDto> {
        for (let attempt = 0; attempt < 3; attempt++) {
            const snapshot = await this.store.read(async (db) => {
                const found = await this.#findDocWithNotebook(
                    db,
                    userId,
                    id,
                    true,
                );
                const versionRows = await db
                    .select({
                        id: documentVersions.id,
                        body: documentVersions.body,
                    })
                    .from(documentVersions)
                    .where(
                        and(
                            eq(documentVersions.documentId, id),
                            eq(documentVersions.userId, userId),
                        ),
                    )
                    .all();
                return { ...found, versionRows };
            });

            if (!snapshot.doc.isLocked) {
                return await this.get(userId, id, sessionToken);
            }
            const access = this.#historyAccess(userId, snapshot.doc, sessionToken);

            const vault = this.#requireVault();
            const plainBody = await vault.fields.decrypt(
                snapshot.doc.currentBody,
            );
            const decryptedVersions: Array<{ id: string; body: string }> = [];
            for (const row of snapshot.versionRows) {
                decryptedVersions.push({
                    id: row.id,
                    body: await vault.fields.decrypt(row.body),
                });
            }
            const meta = computeDocumentMaterializedMetadata(
                snapshot.doc.title,
                plainBody,
            );

            const txResult = await this.#tx(async (tx) => {
                const existing = await this.#findDocWithNotebook(
                    tx,
                    userId,
                    id,
                    true,
                );
                if (!existing.doc.isLocked) {
                    return {
                        retry: false as const,
                        alreadyUnlocked: true as const,
                    };
                }
                if (existing.doc.currentVersion !== snapshot.doc.currentVersion) {
                    return { retry: true as const };
                }
                const currentTime = this.now();
                const nextVersion = existing.doc.currentVersion + 1;
                const patch = {
                    currentBody: plainBody,
                    isLocked: false,
                    lockedAt: null,
                    currentVersion: nextVersion,
                    updatedAt: currentTime,
                    ...this.#materializedColumns(meta),
                };
                const updated = await tx
                    .update(documents)
                    .set(patch)
                    .where(
                        and(
                            docWhere(userId, id, true),
                            eq(
                                documents.currentVersion,
                                snapshot.doc.currentVersion,
                            ),
                            eq(documents.isLocked, true),
                        ),
                    )
                    .returning({ id: documents.id })
                    .all();
                if (updated.length === 0) {
                    return { retry: true as const };
                }
                for (const vRow of decryptedVersions) {
                    await tx
                        .update(documentVersions)
                        .set({ body: vRow.body })
                        .where(
                            and(
                                eq(documentVersions.id, vRow.id),
                                eq(documentVersions.documentId, id),
                                eq(documentVersions.userId, userId),
                            ),
                        )
                        .run();
                }
                await syncDocumentRelations(tx, id, userId, meta);
                access.assertCurrent();
                return {
                    retry: false as const,
                    alreadyUnlocked: false as const,
                    dto: this.#toDocumentDto(
                        { ...existing.doc, ...patch },
                        existing.notebookName,
                    ),
                };
            });

            if (txResult.retry) continue;
            if (txResult.alreadyUnlocked) {
                return await this.get(userId, id, sessionToken);
            }
            this.#emitUpdated(
                userId,
                id,
                txResult.dto.version,
                txResult.dto.updatedAt,
            );
            access.assertCurrent();
            return txResult.dto;
        }
        throw await this.#buildConflictError(
            userId,
            await this.store.read((db) =>
                this.#findDocWithNotebook(db, userId, id, true)
            ),
            sessionToken,
        );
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
        sessionToken?: string,
    ): Promise<void> {
        this.#assertVersion(version);

        const txResult = await this.#tx(async (tx) => {
            const existing = await this.#findDocWithNotebook(
                tx,
                userId,
                id,
                true,
            );
            if (existing.doc.isLocked) {
                this.#assertDocUnlocked(userId, existing.doc, sessionToken, true);
            }
            if (existing.doc.currentVersion !== version) {
                return { conflict: true as const, existing };
            }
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
            return {
                conflict: false as const,
                version: nextVersion,
                updatedAt: currentTime,
            };
        });
        if (txResult.conflict) {
            throw await this.#buildConflictError(
                userId,
                txResult.existing,
                sessionToken,
            );
        }
        this.#emitUpdated(
            userId,
            id,
            txResult.version,
            txResult.updatedAt,
            true,
        );
    }

    async restore(
        userId: string,
        id: string,
        sessionToken?: string,
    ): Promise<DocumentDto> {
        for (let attempt = 0; attempt < 3; attempt++) {
            const snapshot = await this.store.read((db) =>
                this.#findDocWithNotebook(db, userId, id)
            );
            if (snapshot.doc.deletedAt === null) {
                return await this.get(userId, id, sessionToken);
            }
            const isLockedDoc = Boolean(snapshot.doc.isLocked);
            const meta = isLockedDoc
                ? null
                : computeDocumentMaterializedMetadata(
                    snapshot.doc.title,
                    snapshot.doc.currentBody,
                );
            const outcome = await this.#tx(async (tx) => {
                const { doc: current, notebookName } = await this
                    .#findDocWithNotebook(tx, userId, id);
                if (current.deletedAt === null) {
                    return {
                        retry: false as const,
                        needsRead: current.isLocked,
                        dto: this.#toDocumentDto(current, notebookName, {
                            locked: Boolean(current.isLocked),
                        }),
                        changed: false,
                    };
                }
                if (
                    current.currentVersion !== snapshot.doc.currentVersion ||
                    current.isLocked !== snapshot.doc.isLocked
                ) {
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
                    positionRevision: current.positionRevision + 1,
                    sortOrder: await this.#nextSortOrder(
                        tx,
                        userId,
                        finalNotebookId,
                    ),
                    updatedAt: this.now(),
                    currentVersion: current.currentVersion + 1,
                    ...(meta
                        ? this.#materializedColumns(meta)
                        : this.#lockedMaterializedColumns(current.title)),
                };

                await tx
                    .update(documents)
                    .set(patch)
                    .where(docWhere(userId, id))
                    .run();
                if (meta) {
                    await syncDocumentRelations(tx, id, userId, meta);
                }

                return {
                    retry: false as const,
                    needsRead: Boolean(current.isLocked),
                    dto: this.#toDocumentDto(
                        { ...current, ...patch },
                        finalNotebookName,
                        { locked: Boolean(current.isLocked) },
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
                if (outcome.needsRead) {
                    return await this.get(userId, id, sessionToken);
                }
                return outcome.dto;
            }
        }
        return await this.get(userId, id, sessionToken);
    }

    async permanentDelete(
        userId: string,
        id: string,
        version?: number,
        sessionToken?: string,
    ): Promise<void> {
        if (version !== undefined) this.#assertVersion(version);

        const runDelete = async () => {
            const result = await this.#tx(async (tx) => {
                const existing = await this.#findDocWithNotebook(
                    tx,
                    userId,
                    id,
                );
                if (existing.doc.isLocked) {
                    this.#assertDocUnlocked(
                        userId,
                        existing.doc,
                        sessionToken,
                        true,
                    );
                }
                if (existing.doc.kind === "inbox") {
                    throw new DocumentValidationError("待办文档不可删除");
                }
                if (
                    version !== undefined &&
                    existing.doc.currentVersion !== version
                ) {
                    return { conflict: true as const, existing };
                }
                await queueDocumentAssets(tx, userId, id, this.now());
                await tx.delete(documents).where(docWhere(userId, id)).run();
                return {
                    conflict: false as const,
                    event: {
                        version: existing.doc.currentVersion + 1,
                        updatedAt: this.now(),
                    },
                };
            });
            if (result.conflict) {
                throw await this.#buildConflictError(
                    userId,
                    result.existing,
                    sessionToken,
                );
            }
            if (this.assetStore) {
                await drainAssetReclaims(this.store, this.assetStore, userId);
            }
            return result.event;
        };
        const event = this.assetStore
            ? await this.assetStore.withLock(runDelete)
            : await runDelete();
        this.#emitUpdated(userId, id, event.version, event.updatedAt, true);
    }

    #historyAccess(
        userId: string,
        doc: { id: string; isLocked: boolean },
        sessionToken?: string,
        touch = true,
    ) {
        this.#assertDocUnlocked(userId, doc, sessionToken, touch);
        const epoch = doc.isLocked
            ? this.lockGrants?.sessionEpoch(sessionToken)
            : null;
        return {
            epoch,
            assertCurrent: () => {
                if (
                    doc.isLocked &&
                    (!epoch ||
                        epoch !== this.lockGrants?.sessionEpoch(sessionToken))
                ) {
                    throw new DocumentLockedError();
                }
            },
        };
    }

    async versions(
        userId: string,
        id: string,
        sessionToken?: string,
        before?: number,
    ): Promise<DocumentVersionDto[]> {
        if (before !== undefined) this.#assertVersion(before);
        return await this.store.read(async (db) => {
            const [doc] = await db
                .select({ id: documents.id, isLocked: documents.isLocked })
                .from(documents)
                .where(docWhere(userId, id, true))
                .limit(1);
            if (!doc) throw new DocumentNotFoundError();
            const access = this.#historyAccess(userId, doc, sessionToken);
            const rows = await db
                .select(VERSION_COLUMNS)
                .from(documentVersions)
                .where(
                    and(
                        eq(documentVersions.documentId, id),
                        eq(documentVersions.userId, userId),
                        before === undefined
                            ? undefined
                            : lt(documentVersions.version, before),
                    ),
                )
                .orderBy(desc(documentVersions.version))
                .limit(DOCUMENT_VERSION_PAGE_SIZE);
            access.assertCurrent();
            return rows;
        });
    }

    async #editingFingerprint(
        db: DbHandle,
        userId: string,
        id: string,
        version: number,
        epoch: string | null | undefined,
    ) {
        const rows = await db
            .select({
                id: documentAssets.id,
                sha256: documentAssets.sha256,
                mounted: documentAssets.mounted,
                detached: documentAssets.detached,
                expiresAt: documentAssets.pasteExpiresAt,
            })
            .from(documentAssets)
            .where(
                and(
                    eq(documentAssets.documentId, id),
                    eq(documentAssets.userId, userId),
                ),
            )
            .orderBy(documentAssets.id);
        return historyFingerprint(userId, id, version, epoch, rows);
    }

    async checkWritingVersion(
        userId: string,
        id: string,
        version: number,
        editingSession?: string,
    ) {
        this.#assertVersion(version);
        return await this.store.read(async (db) => {
            const [doc] = await db
                .select({
                    id: documents.id,
                    version: documents.currentVersion,
                    isLocked: documents.isLocked,
                })
                .from(documents)
                .where(docWhere(userId, id, true))
                .limit(1);
            if (!doc) throw new DocumentNotFoundError();
            // Writing assistance never receives an unlock grant. Local editing may.
            const access = this.#historyAccess(userId, doc, editingSession);
            if (doc.version !== version) return { current: false };
            const fingerprint = await this.#editingFingerprint(
                db,
                userId,
                id,
                version,
                access.epoch,
            );
            access.assertCurrent();
            return { current: true, fingerprint };
        });
    }

    async #versionRow(
        db: DbHandle,
        userId: string,
        id: string,
        targetVersion: number,
    ) {
        this.#assertVersion(targetVersion, "目标版本号");
        const [target] = await db
            .select({
                ...VERSION_COLUMNS,
                title: documentVersions.title,
                body: documentVersions.body,
            })
            .from(documentVersions)
            .where(
                and(
                    eq(documentVersions.documentId, id),
                    eq(documentVersions.userId, userId),
                    eq(documentVersions.version, targetVersion),
                ),
            )
            .limit(1);
        if (!target) throw new DocumentVersionNotFoundError();
        return target;
    }

    async versionDetail(
        userId: string,
        id: string,
        targetVersion: number,
        sessionToken?: string,
    ): Promise<DocumentVersionDetail> {
        return await this.store.read(async (db) => {
            const [doc] = await db
                .select({ id: documents.id, isLocked: documents.isLocked })
                .from(documents)
                .where(docWhere(userId, id, true))
                .limit(1);
            if (!doc) throw new DocumentNotFoundError();
            const access = this.#historyAccess(userId, doc, sessionToken);
            const row = await this.#versionRow(db, userId, id, targetVersion);
            if (doc.isLocked) row.body = await this.#decryptBody(row.body);
            access.assertCurrent();
            return row;
        });
    }

    async #restorePlan(
        db: DbHandle,
        userId: string,
        id: string,
        targetVersion: number,
        version: number,
        sessionToken?: string,
    ) {
        this.#assertVersion(version);
        const existing = await this.#findDocWithNotebook(db, userId, id, true);
        const { doc } = existing;
        const access = this.#historyAccess(userId, doc, sessionToken);
        if (doc.currentVersion !== version) {
            const conflict = await this.#buildConflictError(
                userId,
                existing,
                sessionToken,
            );
            access.assertCurrent();
            throw conflict;
        }
        const target = await this.#versionRow(db, userId, id, targetVersion);
        const body = doc.isLocked
            ? await this.#decryptBody(target.body)
            : target.body;
        const currentBody = doc.isLocked
            ? await this.#decryptBody(doc.currentBody)
            : doc.currentBody;
        const assets = await inspectHistoryAssets(
            db,
            this.assetStore,
            userId,
            id,
            currentBody,
            body,
        );
        access.assertCurrent();
        const preview: DocumentRestorePreview = {
            documentId: id,
            ...assets,
            targetVersion,
            version,
            fingerprint: historyFingerprint(
                id,
                version,
                doc.lockedAt,
                access.epoch,
                target.id,
                assets,
            ),
        };
        return { existing, target, body, currentBody, preview, access };
    }

    async previewRestore(
        userId: string,
        id: string,
        targetVersion: number,
        version: number,
        sessionToken?: string,
    ): Promise<DocumentRestorePreview> {
        return await this.store.read(
            async (db) =>
                (
                    await this.#restorePlan(
                        db,
                        userId,
                        id,
                        targetVersion,
                        version,
                        sessionToken,
                    )
                ).preview,
        );
    }

    async restoreVersion(
        userId: string,
        id: string,
        targetVersion: number,
        version: number,
        fingerprint: string,
        sessionToken?: string,
        onWrite?: DocumentWriteHook,
    ): Promise<DocumentDto> {
        const restore = () =>
            this.#tx(async (tx) => {
                const { existing, target, body, currentBody, preview, access } =
                    await this.#restorePlan(
                        tx,
                        userId,
                        id,
                        targetVersion,
                        version,
                        sessionToken,
                    );
                if (
                    preview.fingerprint !== fingerprint ||
                    preview.overLimit ||
                    preview.missing.length
                ) {
                    throw new DocumentValidationError(
                        "附件缺失、超限或状态已变化，请重新比较",
                    );
                }
                const { doc } = existing;
                await this.#protectVersion(tx, doc);
                const meta = doc.isLocked
                    ? null
                    : computeDocumentMaterializedMetadata(target.title, body);
                const patch = {
                    title: target.title,
                    currentBody: target.body,
                    contentSource: target.source,
                    ...(meta
                        ? this.#materializedColumns(meta)
                        : this.#lockedMaterializedColumns(target.title)),
                    currentVersion: version + 1,
                    updatedAt: this.now(),
                };
                await reconcileCurrentAssets(tx, userId, id, body, currentBody);
                const updated = await tx
                    .update(documents)
                    .set(patch)
                    .where(
                        and(
                            docWhere(userId, id),
                            eq(documents.currentVersion, version),
                            eq(documents.isLocked, doc.isLocked),
                        ),
                    )
                    .returning({ id: documents.id });
                if (!updated.length)
                    throw new DocumentValidationError(
                        "当前版本已变化，请重新比较",
                    );
                if (meta) await syncDocumentRelations(tx, id, userId, meta);
                await this.#insertVersion(tx, {
                    documentId: id,
                    userId,
                    version: patch.currentVersion,
                    title: target.title,
                    body: target.body,
                    reason: "restore",
                    source: target.source,
                    createdAt: patch.updatedAt,
                });
                access.assertCurrent();
                const dto = this.#toDocumentDto(
                    { ...doc, ...patch },
                    existing.notebookName,
                    doc.isLocked
                        ? { plainBody: body, locked: false }
                        : undefined,
                );
                await onWrite?.(tx, dto);
                return { dto, access };
            });
        const { dto, access } = this.assetStore
            ? await this.assetStore.withLock(restore)
            : await restore();
        this.#emitUpdated(userId, id, dto.version, dto.updatedAt);
        access.assertCurrent();
        return dto;
    }

    async #cleanupPlan(
        db: DbHandle,
        userId: string,
        id: string,
        targetVersion: number,
        version: number,
        sessionToken?: string,
    ) {
        this.#assertVersion(targetVersion);
        this.#assertVersion(version);
        const existing = await this.#findDocWithNotebook(db, userId, id, true);
        const { doc } = existing;
        const access = this.#historyAccess(userId, doc, sessionToken);
        if (doc.currentVersion !== version) {
            const conflict = await this.#buildConflictError(
                userId,
                existing,
                sessionToken,
            );
            access.assertCurrent();
            throw conflict;
        }
        const rows = await db
            .select({
                id: documentVersions.id,
                version: documentVersions.version,
                body: documentVersions.body,
                protected: documentVersions.protected,
            })
            .from(documentVersions)
            .where(
                and(
                    eq(documentVersions.documentId, id),
                    eq(documentVersions.userId, userId),
                ),
            )
            .orderBy(desc(documentVersions.version));
        const target = rows.find((row) => row.version === targetVersion);
        if (!target) throw new DocumentVersionNotFoundError();
        if (doc.isLocked) {
            for (const row of rows)
                row.body = await this.#decryptBody(row.body);
        }
        const body = doc.isLocked
            ? await this.#decryptBody(doc.currentBody)
            : doc.currentBody;
        const assets = await previewAssetCleanup(
            db,
            userId,
            id,
            body,
            rows,
            [targetVersion],
            this.assetStore,
        );
        access.assertCurrent();
        const preview: DocumentCleanupPreview = {
            documentId: id,
            files: assets.files,
            historyBytes: assets.historyBytes,
            releaseBytes: assets.releaseBytes,
            targetVersion,
            version,
            protected: target.protected,
            fingerprint: historyFingerprint(
                id,
                version,
                doc.lockedAt,
                access.epoch,
                target.id,
                target.protected,
                rows.map((row) => row.id),
                assets,
            ),
        };
        return { preview, target, access };
    }

    async previewCleanup(
        userId: string,
        id: string,
        targetVersion: number,
        version: number,
        sessionToken?: string,
    ): Promise<DocumentCleanupPreview> {
        return await this.store.read(
            async (db) =>
                (
                    await this.#cleanupPlan(
                        db,
                        userId,
                        id,
                        targetVersion,
                        version,
                        sessionToken,
                    )
                ).preview,
        );
    }

    async cleanupVersion(
        userId: string,
        id: string,
        targetVersion: number,
        version: number,
        fingerprint: string,
        sessionToken?: string,
    ): Promise<void> {
        const remove = () =>
            this.#tx(async (tx) => {
                const { preview, target, access } = await this.#cleanupPlan(
                    tx,
                    userId,
                    id,
                    targetVersion,
                    version,
                    sessionToken,
                );
                if (preview.fingerprint !== fingerprint)
                    throw new DocumentValidationError(
                        "历史或附件已变化，请重新确认",
                    );
                await tx
                    .delete(documentVersions)
                    .where(eq(documentVersions.id, target.id))
                    .run();
                access.assertCurrent();
            });
        if (this.assetStore) await this.assetStore.withLock(remove);
        else await remove();
        await collectDetachedAssets(
            this.store,
            this.assetStore,
            userId,
            id,
            sessionToken,
            this.lockGrants,
            this.encryptionKey,
        );
    }

    async list(
        userId: string,
        input: DocumentListInput & { includeBody: true },
        sessionToken?: string,
    ): Promise<{ items: DocumentDto[]; nextCursor: string | null }>;
    async list(
        userId: string,
        input?: DocumentListInput,
        sessionToken?: string,
    ): Promise<DocumentPageDto>;
    async list(
        userId: string,
        input: DocumentListInput = {},
        sessionToken?: string,
    ): Promise<
        DocumentPageDto | { items: DocumentDto[]; nextCursor: string | null }
    > {
        const limit = this.#validateLimit(input.limit);
        const scope = input.scope ?? { type: "all" };
        if (scope.type === "tag") {
            return await this.#listByTag(
                userId,
                scope.tag,
                {
                    limit,
                    cursor: input.cursor,
                },
                sessionToken,
            );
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
                items: items.map((r): DocumentDto => {
                    const isLocked = Boolean(r.isLocked);
                    const locked = !this.#isDocUnlocked(
                        userId,
                        r.id,
                        isLocked,
                        sessionToken,
                        false,
                    );
                    return {
                        ...this.#toSummaryDto(r, { locked }),
                        // Never return locked bodies in list responses.
                        body: isLocked
                            ? ""
                            : ("currentBody" in r ? String(r.currentBody) : ""),
                        version: r.currentVersion,
                    };
                }),
                nextCursor,
            };
        }
        return {
            items: items.map((r) =>
                this.#toSummaryDto(r, {
                    version:
                        scope.type === "recent" ? r.currentVersion : undefined,
                    locked: !this.#isDocUnlocked(
                        userId,
                        r.id,
                        Boolean(r.isLocked),
                        sessionToken,
                        false,
                    ),
                })
            ),
            nextCursor,
        };
    }

    async listTrash(
        userId: string,
        input: { limit?: number; cursor?: string } = {},
        sessionToken?: string,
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
            items: items.map((r) =>
                this.#toSummaryDto(r, {
                    locked: !this.#isDocUnlocked(
                        userId,
                        r.id,
                        Boolean(r.isLocked),
                        sessionToken,
                        false,
                    ),
                })
            ),
            nextCursor,
        };
    }

    async search(
        userId: string,
        q: string,
        input: DocumentSearchFilters & {
            limit?: number;
            cursor?: string;
            includeTotal?: boolean;
        } = {},
        sessionToken?: string,
    ): Promise<DocumentPageDto> {
        const limit = this.#validateLimit(input.limit);
        const cleanQuery = q.trim();
        if (cleanQuery.length === 0) return { items: [], nextCursor: null };

        const terms = parseSearchTerms(cleanQuery);
        const tag =
            input.tag === undefined ? undefined : normalizeTag(input.tag);
        if (
            (input.tag !== undefined && !tag) ||
            (input.descendants && !input.notebookId)
        ) {
            throw new DocumentValidationError("请指定有效的搜索范围");
        }
        const filters = filterDocuments(userId, { ...input, tag });
        let cursorPayload: SearchCursorPayload | null = null;
        if (input.cursor) {
            cursorPayload = decodeCursor<SearchCursorPayload>(input.cursor);
            if (
                !cursorPayload ||
                typeof cursorPayload !== "object" ||
                cursorPayload.u !== userId ||
                cursorPayload.q !== cleanQuery ||
                cursorPayload.filters !== filters.key ||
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
            sql`(${scanTitleHit(
                term,
            )} OR (d.is_locked = 0 AND instr(lower(d.current_body), lower(${term})) > 0))`;
        const scanTitleBonus =
            terms.scan.length > 0
                ? sql`CASE WHEN ${sql.join(
                      terms.scan.map(scanTitleHit),
                      sql` AND `,
                  )} THEN ${SCAN_TITLE_HIT_BONUS} ELSE 0 END`
                : sql`0`;
        const rankExpr =
            input.sort === "updated"
                ? sql`-d.updated_at`
                : terms.match !== null
                  ? sql`documents_fts.rank`
                  : sql`(-d.updated_at - ${scanTitleBonus})`;
        const scanSql =
            terms.scan.length > 0
                ? sql` AND ${sql.join(terms.scan.map(scanHit), sql` AND `)}`
                : sql``;
        const sourceSql =
            terms.match !== null
                ? sql`FROM documents_fts
                JOIN document_fts_map m ON m.fts_rowid = documents_fts.rowid
                JOIN documents d ON d.id = m.document_id
                WHERE documents_fts MATCH ${terms.match}
                  AND d.user_id = ${userId}`
            : sql`FROM documents d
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
            number,
            string | null,
            number,
            number,
            number,
            string,
            number | null,
        ];
        const count = input.includeTotal && !cursorPayload;
        const rawRows = await this.store.read((db) =>
            db.all<RawRow>(sql`
                WITH page AS MATERIALIZED (
                    SELECT d.id, ${rankExpr} AS score,
                        ${count ? sql`count(*) OVER ()` : sql`NULL`} AS total
                    ${sourceSql}
                      AND d.deleted_at IS NULL
                      ${filters.clause}
                      ${scanSql}
                      ${cursorSql}
                    ORDER BY score ASC, d.id DESC
                    LIMIT ${limit + 1}
                )
                SELECT
                    d.id, d.title, d.display_title, d.snippet, d.meta_synced,
                    d.kind, d.open_task_count, d.total_task_count,
                    d.primary_command, d.primary_command_lang,
                    d.notebook_id, d.is_favorite, d.is_home_fixed,
                    d.home_sort_order, d.is_locked, d.created_at, d.updated_at,
                    nb.name AS notebook_name,
                    page.score, d.position_revision, d.current_version,
                    CASE WHEN d.is_locked = 0 THEN d.current_body ELSE '' END, page.total
                FROM page JOIN documents d ON d.id = page.id
                LEFT JOIN document_notebooks nb ON nb.id = d.notebook_id AND nb.user_id = d.user_id
                ORDER BY page.score ASC, d.id DESC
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
            isLocked: Boolean(r[14]),
            createdAt: Number(r[15]),
            updatedAt: Number(r[16]),
            notebookName: r[17] ? String(r[17]) : null,
            rank: Number(r[18]),
            positionRevision: Number(r[19]),
            version: Number(r[20]),
            body: r[21],
        }));

        const { items, nextCursor } = paginate(
            rows,
            limit,
            (last): SearchCursorPayload => ({
                u: userId,
                q: cleanQuery,
                filters: filters.key,
                v: { rank: last.rank, id: last.id },
            }),
        );
        const match = matchDocument(cleanQuery);
        return {
            ...(count ? { total: Number(rawRows[0]?.[22] ?? 0) } : {}),
            items: items.map((r) => {
                const summary = this.#toSummaryDto(r, {
                    version: r.version,
                    locked: !this.#isDocUnlocked(
                        userId,
                        r.id,
                        r.isLocked,
                        sessionToken,
                        false,
                    ),
                });
                summary.match = match(r.title, r.body, r.version);
                summary.snippet = summary.match.excerpts.join(" · ");
                return summary;
            }),
            nextCursor,
        };
    }

    async #listByTag(
        userId: string,
        rawTag: string,
        input: { limit: number; cursor?: string },
        sessionToken?: string,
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
            items: items.map((row) =>
                this.#toSummaryDto(row, {
                    locked: !this.#isDocUnlocked(
                        userId,
                        row.id,
                        Boolean(row.isLocked),
                        sessionToken,
                        false,
                    ),
                })
            ),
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

    async copyLinkedAssets(
        userId: string,
        id: string,
        input: { sourceId: string; version: number; body: string },
        sessionToken?: string,
    ) {
        return withAssetWrites(
            this.assetStore,
            (writes) =>
                this.#tx(async (tx) => {
                    const target = await this.#findDocWithNotebook(
                        tx,
                        userId,
                        id,
                        true,
                    );
                    const access = this.#historyAccess(
                        userId,
                        target.doc,
                        sessionToken,
                    );
                    if (target.doc.currentVersion !== input.version) {
                        const conflict = await this.#buildConflictError(
                            userId,
                            target,
                            sessionToken,
                        );
                        access.assertCurrent();
                        throw conflict;
                    }
                    if (input.sourceId === id)
                        throw new DocumentValidationError("请选择其他来源文档");
                    const body = await writes.copy(
                        tx,
                        userId,
                        input.sourceId,
                        id,
                        input.body,
                        this.now(),
                        input.version,
                    );
                    access.assertCurrent();
                    if (body.length > DOCUMENT_BODY_MAX_LENGTH) {
                        throw new DocumentValidationError(
                            "粘贴内容超出正文上限",
                        );
                    }
                    return { body };
                }),
            this.store,
        );
    }

    async getBacklinks(
        userId: string,
        id: string,
        sessionToken?: string,
    ): Promise<DocumentBacklinksDto> {
        await this.#ensureDerivedMetadataForUser(userId);
        const { tags, outlinks, backlinkRows } = await this.store.read(
            async (db) => {
                const [currentDoc] = await db
                    .select({
                        id: documents.id,
                        displayTitle: documents.displayTitle,
                        isLocked: documents.isLocked,
                    })
                    .from(documents)
                    .where(docWhere(userId, id, true))
                    .limit(1)
                    .all();
                if (!currentDoc) {
                    throw new DocumentNotFoundError();
                }
                if (currentDoc.isLocked) {
                    this.#assertDocUnlocked(
                        userId,
                        currentDoc,
                        sessionToken,
                        true,
                    );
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

                const resolvedOutlinks = await db
                    .select({
                        id: documents.id,
                        displayTitle: documents.displayTitle,
                        snippet: documents.snippet,
                        updatedAt: documents.updatedAt,
                    })
                    .from(documentLinks)
                    .innerJoin(
                        documents,
                        eq(documents.id, documentLinks.rawTarget),
                    )
                    .where(
                        and(
                            eq(documentLinks.sourceDocumentId, id),
                            eq(documentLinks.userId, userId),
                            eq(
                                documentLinks.targetNorm,
                                sql`'id:' || ${documents.id}`,
                            ),
                            eq(documents.userId, userId),
                            eq(documents.isLocked, false),
                            isNull(documents.deletedAt),
                            ne(documents.id, id),
                        ),
                    )
                    .orderBy(desc(documents.updatedAt), desc(documents.id))
                    .all();

                const matchedBacklinks = await db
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
                            eq(documentLinks.targetNorm, `id:${id}`),
                            eq(documentLinks.rawTarget, id),
                            eq(documents.isLocked, false),
                            ne(documentLinks.sourceDocumentId, id),
                            eq(documents.userId, userId),
                            isNull(documents.deletedAt),
                        ),
                    )
                    .orderBy(desc(documents.updatedAt), desc(documents.id))
                    .all();

                this.#assertDocUnlocked(
                    userId,
                    currentDoc,
                    sessionToken,
                    false,
                );
                return {
                    tags: tagRows.map((row) => row.tag),
                    outlinks: resolvedOutlinks,
                    backlinkRows: matchedBacklinks,
                };
            },
        );

        const backlinks: DocumentLinkItemDto[] = [];
        for (const other of backlinkRows) {
            const link = documentBindings(other.currentBody).find(
                (item) => item.id === id,
            );
            if (!link) continue;
            const left = other.currentBody.slice(
                Math.max(0, link.start - 50),
                link.start,
            );
            const right = other.currentBody.slice(link.end, link.end + 50);
            backlinks.push({
                id: other.id,
                displayTitle: other.displayTitle,
                snippet: `${left}${link.label.slice(0, 40)}${right}`.trim(),
                updatedAt: other.updatedAt,
            });
        }

        return { tags, outlinks, backlinks };
    }
}
