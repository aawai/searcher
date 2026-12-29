import { logger } from "@logger";
import { and, desc, eq, isNull, lte } from "drizzle-orm";
import type { DatabaseStore, SearchDatabase } from "../../db/database.ts";
import { documentAssetReclaims, documentAssets, documents, documentVersions } from "../../db/schema.ts";
import type { DocumentAssetDto, DocumentAssetKind } from "../../shared/documents.ts";
import { drainAssetReclaims } from "./asset-reclamation.ts";
import type { UploadAssetInput } from "./asset-validation.ts";
import { assetScope, withAssetWrites } from "./asset-transactions.ts";
export type { UploadAssetInput } from "./asset-validation.ts";
export { validateAsset } from "./asset-validation.ts";
export { type AssetWrites, withAssetWrites, inspectHistoryAssets, previewAssetCleanup, reconcileCurrentAssets } from "./asset-transactions.ts";
import {
    DocumentAssetStore,
    parseDocumentAssetFsFilename,
} from "./asset-store.ts";
import {
    getAppCryptoVault,
    isEncryptionKeyConfigured,
} from "../../internal/crypto/app-vault.ts";
import {
    DocumentEncryptionUnavailableError,
    DocumentLockedError,
    DocumentNotFoundError,
    DocumentValidationError,
} from "./errors.ts";
import { documentAssetReferences } from "./markdown.ts";
import type { DocumentLockGrantStore } from "./lock-grants.ts";

type DbTx = Parameters<Parameters<SearchDatabase["transaction"]>[0]>[0];
type DbHandle = SearchDatabase | DbTx;

export interface ReadAssetResult {
    asset: DocumentAssetDto;
    bytes: Uint8Array<ArrayBuffer>;
}

const METADATA_COLUMNS = {
    id: documentAssets.id,
    documentId: documentAssets.documentId,
    kind: documentAssets.kind,
    mimeType: documentAssets.mimeType,
    byteSize: documentAssets.byteSize,
    sha256: documentAssets.sha256,
    originalName: documentAssets.originalName,
    storageRef: documentAssets.storageRef,
    createdAt: documentAssets.createdAt,
};

function toDto(
    row: {
        id: string;
        documentId: string;
        kind: DocumentAssetKind;
        mimeType: string;
        byteSize: number;
        sha256: string;
        originalName: string;
        createdAt: number;
    },
    referencedInBody?: boolean,
): DocumentAssetDto {
    return {
        assetId: row.id,
        documentId: row.documentId,
        kind: row.kind,
        mimeType: row.mimeType,
        byteSize: row.byteSize,
        sha256: row.sha256,
        originalName: row.originalName,
        ...(referencedInBody !== undefined ? { referencedInBody } : {}),
        createdAt: row.createdAt,
    };
}

export interface ReadAssetStreamResult {
    asset: DocumentAssetDto;
    stream: ReadableStream<Uint8Array>;
    isLocked?: boolean;
}

export interface DocumentAssetsServiceOptions {
    lockGrants?: DocumentLockGrantStore;
    encryptionKey?: string;
}

export class DocumentAssetsService {
    readonly #assetStore: DocumentAssetStore;
    readonly #lockGrants?: DocumentLockGrantStore;
    readonly #encryptionKey?: string;
    private readonly store: DatabaseStore;
    private readonly now: () => number;

    constructor(
        store: DatabaseStore,
        now: () => number = Date.now,
        assetStore?: DocumentAssetStore,
        options?: DocumentAssetsServiceOptions,
    ) {
        this.store = store;
        this.now = now;
        this.#assetStore = assetStore ?? DocumentAssetStore.forDatabase(store.storagePath);
        this.#lockGrants = options?.lockGrants;
        this.#encryptionKey = options?.encryptionKey;
    }

    #assertUnlocked(
        userId: string,
        doc: { id: string; isLocked: boolean },
        sessionToken?: string,
        touch = true,
    ): void {
        if (!doc.isLocked) return;
        if (
            !this.#lockGrants ||
            !sessionToken ||
            !this.#lockGrants.isUnlocked(userId, sessionToken, doc.id, {
                touch,
            })
        ) {
            throw new DocumentLockedError();
        }
    }

    async #decryptBody(cipher: string): Promise<string> {
        if (!isEncryptionKeyConfigured(this.#encryptionKey)) {
            throw new DocumentEncryptionUnavailableError();
        }
        return await getAppCryptoVault(this.#encryptionKey).fields.decrypt(
            cipher,
        );
    }

    get assetStore(): DocumentAssetStore {
        return this.#assetStore;
    }

    #liveDocumentWhere(userId: string, documentId: string) {
        return and(
            eq(documents.id, documentId),
            eq(documents.userId, userId),
            isNull(documents.deletedAt),
        );
    }

    #assetWhere(userId: string, documentId: string, assetId: string) {
        return and(
            eq(documentAssets.id, assetId),
            eq(documentAssets.documentId, documentId),
            eq(documentAssets.userId, userId),
        );
    }

    async #assertLiveDocument(
        db: DbHandle,
        userId: string,
        documentId: string,
        sessionToken?: string,
        touch = true,
    ): Promise<{ id: string; isLocked: boolean; currentBody: string }> {
        const [row] = await db
            .select({
                id: documents.id,
                isLocked: documents.isLocked,
                currentBody: documents.currentBody,
            })
            .from(documents)
            .where(this.#liveDocumentWhere(userId, documentId))
            .limit(1);
        if (!row) throw new DocumentNotFoundError();
        this.#assertUnlocked(userId, row, sessionToken, touch);
        return row;
    }

    async upload(
        userId: string,
        documentId: string,
        input: UploadAssetInput,
        sessionToken?: string,
    ): Promise<DocumentAssetDto> {
        return await withAssetWrites(this.#assetStore, (writes) => this.store.run((db) =>
            db.transaction(async (tx) => {
                const doc = await this.#assertLiveDocument(tx, userId, documentId, sessionToken);
                const row = await writes.put(tx, userId, documentId, input, this.now());
                this.#assertUnlocked(userId, doc, sessionToken, false);
                return toDto(row);
            }, { behavior: "immediate" })
        ), this.store);
    }

    async list(
        userId: string,
        documentId: string,
        options?: { kind?: DocumentAssetKind; sessionToken?: string },
    ): Promise<DocumentAssetDto[]> {
        const { doc, rows } = await this.store.run(async (db) => {
            const [foundDoc] = await db
                .select({
                    id: documents.id,
                    isLocked: documents.isLocked,
                    currentBody: documents.currentBody,
                })
                .from(documents)
                .where(this.#liveDocumentWhere(userId, documentId))
                .limit(1);
            if (!foundDoc) throw new DocumentNotFoundError();
            this.#assertUnlocked(
                userId,
                foundDoc,
                options?.sessionToken,
                true,
            );

            const whereClause = and(
                eq(documentAssets.documentId, documentId),
                eq(documentAssets.userId, userId),
                eq(documentAssets.detached, false),
                options?.kind ? eq(documentAssets.kind, options.kind) : undefined,
            );
            const assetRows = await db
                .select(METADATA_COLUMNS)
                .from(documentAssets)
                .where(whereClause)
                .orderBy(desc(documentAssets.createdAt), desc(documentAssets.id))
                .all();

            return { doc: foundDoc, rows: assetRows };
        });

        const plainBody = doc.isLocked
            ? await this.#decryptBody(doc.currentBody)
            : doc.currentBody;
        this.#assertUnlocked(userId, doc, options?.sessionToken, false);
        const refs = documentAssetReferences(plainBody);
        return rows.map((row) => toDto(row, refs.has(row.id)));
    }

    async #readable(db: DbHandle, userId: string, documentId: string, assetId: string, sessionToken?: string) {
        const doc = await this.#assertLiveDocument(db, userId, documentId, sessionToken);
        const [row] = await db.select({ ...METADATA_COLUMNS, detached: documentAssets.detached, pasteExpiresAt: documentAssets.pasteExpiresAt })
            .from(documentAssets).where(this.#assetWhere(userId, documentId, assetId)).limit(1);
        if (!row || !parseDocumentAssetFsFilename(row.storageRef)) throw new DocumentNotFoundError("附件不存在");
        if (row.pasteExpiresAt !== null) {
            if (row.pasteExpiresAt <= this.now()) throw new DocumentNotFoundError("暂存附件已过期");
        } else if (row.detached) {
            const { history } = await this.#holds(db, userId, documentId, sessionToken);
            if (!history.has(assetId)) throw new DocumentNotFoundError("附件不存在");
        }
        return { row, doc };
    }

    async read(userId: string, documentId: string, assetId: string, sessionToken?: string): Promise<ReadAssetResult> {
        return await this.store.run(async (db) => {
            const { row, doc } = await this.#readable(db, userId, documentId, assetId, sessionToken);
            const bytes = await this.#assetStore.readBytes(row.storageRef);
            this.#assertUnlocked(userId, doc, sessionToken, false);
            if (!bytes || bytes.length !== row.byteSize) throw new DocumentNotFoundError("附件文件不存在或已损坏");
            return { asset: toDto(row), bytes };
        });
    }

    async readStream(userId: string, documentId: string, assetId: string, sessionToken?: string): Promise<ReadAssetStreamResult> {
        return await this.store.run(async (db) => {
            const { row, doc } = await this.#readable(db, userId, documentId, assetId, sessionToken);
            const opened = await this.#assetStore.openStream(row.storageRef);
            if (!opened) throw new DocumentNotFoundError("附件文件不存在");
            try {
                this.#assertUnlocked(userId, doc, sessionToken, false);
                if (opened.size !== row.byteSize) throw new DocumentNotFoundError("附件文件已损坏");
                return { asset: toDto(row), stream: opened.stream, isLocked: doc.isLocked };
            } catch (error) {
                await opened.stream.cancel();
                throw error;
            }
        });
    }

    async #holds(db: DbHandle, userId: string, documentId: string, sessionToken?: string) {
        const doc = await this.#assertLiveDocument(db, userId, documentId, sessionToken, false);
        const read = async (body: string) => documentAssetReferences(doc.isLocked ? await this.#decryptBody(body) : body);
        const current = await read(doc.currentBody);
        const history = new Set<string>();
        const rows = await db.select({ body: documentVersions.body }).from(documentVersions)
            .where(and(eq(documentVersions.documentId, documentId), eq(documentVersions.userId, userId)));
        for (const row of rows) {
            for (const id of await read(row.body)) history.add(id);
        }
        this.#assertUnlocked(userId, doc, sessionToken, false);
        return { current, history, doc };
    }

    async delete(userId: string, documentId: string, assetId: string, sessionToken?: string) {
        const retained = await this.#assetStore.withLock(() => this.store.run((db) =>
            db.transaction(async (tx) => {
                const { current, history } = await this.#holds(tx, userId, documentId, sessionToken);
                const where = and(this.#assetWhere(userId, documentId, assetId), eq(documentAssets.detached, false));
                const [row] = await tx.select({ kind: documentAssets.kind }).from(documentAssets).where(where);
                if (!row) throw new DocumentNotFoundError("附件不存在");
                if (current.has(assetId)) {
                    throw new DocumentValidationError(row.kind === "image"
                        ? "该图片正在被文档引用，无法删除"
                        : "该附件正在被文档正文引用，请先从正文移除后再删除");
                }
                await tx.update(documentAssets).set({ mounted: false, detached: true }).where(where);
                return history.has(assetId);
            }, { behavior: "immediate" })
        ));
        if (!retained) await this.collect(userId, documentId, sessionToken);
        return { retained };
    }

    // A failed unlink keeps its accounting row. The earlier detach/cleanup
    // already committed, so retry collection without undoing the user action.
    async collect(userId: string, documentId: string, sessionToken?: string) {
        try {
            await this.#assetStore.withLock(() => this.store.run((db) =>
                db.transaction(async (tx) => {
                    const where = and(assetScope(userId, documentId), eq(documentAssets.detached, true), eq(documentAssets.mounted, false), isNull(documentAssets.pasteExpiresAt));
                    const rows = await tx.select({ id: documentAssets.id, ref: documentAssets.storageRef, byteSize: documentAssets.byteSize })
                        .from(documentAssets).where(where);
                    if (!rows.length) return;
                    const { current, history, doc } = await this.#holds(tx, userId, documentId, sessionToken);
                    for (const { id, ref, byteSize } of rows) {
                        if (current.has(id) || history.has(id) || !parseDocumentAssetFsFilename(ref)) continue;
                        this.#assertUnlocked(userId, doc, sessionToken, false);
                        await tx.insert(documentAssetReclaims).values({ storageRef: ref, byteSize, userId, createdAt: this.now() });
                        await tx.delete(documentAssets).where(and(where, eq(documentAssets.id, id)));
                    }
                }, { behavior: "immediate" })
            ));
            await drainAssetReclaims(this.store, this.#assetStore, userId);
        } catch (error) {
            if (error instanceof DocumentLockedError || error instanceof DocumentNotFoundError) return;
            logger.warn("Document asset collection deferred; retained quota until retry");
        }
    }
}

export async function collectDetachedAssets(
    store: DatabaseStore, assets: DocumentAssetStore | undefined, userId: string, documentId: string,
    sessionToken?: string, lockGrants?: DocumentLockGrantStore, encryptionKey?: string,
) {
    if (!assets) return;
    await new DocumentAssetsService(store, Date.now, assets, { lockGrants, encryptionKey })
        .collect(userId, documentId, sessionToken);
}

// A lease has never appeared in a committed body: promotion clears the expiry
// in that same transaction. Expiry therefore needs no private document access.
export async function expirePasteAssets(store: DatabaseStore, assets: DocumentAssetStore, now = Date.now()) {
    await assets.withLock(() => store.run((db) => db.transaction(async (tx) => {
        const expired = and(lte(documentAssets.pasteExpiresAt, now), eq(documentAssets.detached, true), eq(documentAssets.mounted, false));
        const rows = await tx.select({ storageRef: documentAssets.storageRef, userId: documentAssets.userId, byteSize: documentAssets.byteSize })
            .from(documentAssets).where(expired);
        if (!rows.length) return;
        for (const row of rows) await tx.insert(documentAssetReclaims).values({ ...row, createdAt: now });
        await tx.delete(documentAssets).where(expired);
    }, { behavior: "immediate" })));
    await drainAssetReclaims(store, assets);
}

export async function retryDocumentAssetCollection(store: DatabaseStore, assets: DocumentAssetStore) {
    await expirePasteAssets(store, assets);
    const docs = await store.read((db) => db.selectDistinct({ userId: documentAssets.userId, id: documentAssets.documentId })
        .from(documentAssets).where(and(eq(documentAssets.detached, true), isNull(documentAssets.pasteExpiresAt))));
    const service = new DocumentAssetsService(store, Date.now, assets);
    for (const { userId, id } of docs) await service.collect(userId, id);
}
