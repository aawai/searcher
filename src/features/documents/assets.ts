import { dirname, join } from "node:path";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import type { DatabaseStore, SearchDatabase } from "../../db/database.ts";
import { documentAssets, documents } from "../../db/schema.ts";
import {
    ALLOWED_ATTACHMENT_EXTENSIONS,
    type AllowedAttachmentSpec,
    BLOCKED_ATTACHMENT_EXTENSIONS,
    BLOCKED_ATTACHMENT_MIME_TYPES,
    DOCUMENT_ASSET_NAME_MAX_LENGTH,
    DOCUMENT_IMAGE_MIME_TYPES,
    getFileExtensionLower,
} from "../../shared/document-attachments.ts";
import {
    DOCUMENT_ASSET_MAX_BYTES,
    DOCUMENT_ATTACHMENT_MAX_BYTES,
    DOCUMENT_MAX_ASSETS_PER_DOC,
    DOCUMENT_USER_ASSETS_QUOTA_BYTES,
    type DocumentAssetDto,
    type DocumentAssetKind,
} from "../../shared/documents.ts";
import { validateRasterMagicBytes } from "../wallpaper/service.ts";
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

const PDF_SIG = [0x25, 0x50, 0x44, 0x46, 0x2d] as const; // %PDF-
const ZIP_LOCAL_SIG = [0x50, 0x4b, 0x03, 0x04] as const;
const ZIP_EMPTY_SIG = [0x50, 0x4b, 0x05, 0x06] as const;
const ZIP_SPAN_SIG = [0x50, 0x4b, 0x07, 0x08] as const;
const OLE2_SIG = [0xd0, 0xcf, 0x11, 0xe0] as const;
const SEVEN_Z_SIG = [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c] as const;
const GZIP_SIG = [0x1f, 0x8b] as const;
const RAR_SIG = [0x52, 0x61, 0x72, 0x21] as const;
const RTF_SIG = [0x7b, 0x5c, 0x72, 0x74, 0x66] as const; // {\rtf

const TEXT_SNIFF_SAMPLE_BYTES = 65_536;
const MAX_CONTROL_CHAR_RATIO = 0.01;

function startsWithBytes(bytes: Uint8Array, sig: readonly number[]): boolean {
    if (bytes.length < sig.length) return false;
    for (let i = 0; i < sig.length; i++) {
        if (bytes[i] !== sig[i]) return false;
    }
    return true;
}

function isSafeTextBytes(bytes: Uint8Array): boolean {
    if (bytes.length === 0) return false;
    const sampleLen = Math.min(bytes.length, TEXT_SNIFF_SAMPLE_BYTES);
    let controlCount = 0;
    for (let i = 0; i < sampleLen; i++) {
        const b = bytes[i];
        if (b === 0x00) return false;
        if (b < 0x09 || b === 0x0b || (b >= 0x0e && b < 0x20)) {
            controlCount++;
        }
    }
    return controlCount / sampleLen <= MAX_CONTROL_CHAR_RATIO;
}

function isTarArchive(bytes: Uint8Array): boolean {
    // POSIX ustar magic sits at offset 257 ("ustar").
    if (bytes.length >= 262) {
        const ustar = [0x75, 0x73, 0x74, 0x61, 0x72];
        let matched = true;
        for (let i = 0; i < ustar.length; i++) {
            if (bytes[257 + i] !== ustar[i]) {
                matched = false;
                break;
            }
        }
        if (matched) return true;
    }
    return false;
}

function isLegacyOfficeTextVariant(bytes: Uint8Array, ext: string): boolean {
    if (ext !== ".xls" && ext !== ".doc") return false;
    if (!isSafeTextBytes(bytes)) return false;
    if (ext === ".doc" && startsWithBytes(bytes, RTF_SIG)) return true;

    const head = new TextDecoder("utf-8", { fatal: false })
        .decode(bytes.subarray(0, 2048))
        .replace(/^\uFEFF/, "")
        .trimStart()
        .toLowerCase();

    if (
        head.startsWith("<?xml") && (
            head.includes("schemas-microsoft-com:office") ||
            head.includes("<workbook") ||
            head.includes("<w:worddocument") ||
            head.includes("excel.sheet") ||
            head.includes("word.document")
        )
    ) {
        return true;
    }
    if (ext === ".xls" && head.startsWith("<workbook")) return true;
    if (
        head.startsWith("<!doctype html") ||
        head.startsWith("<html") ||
        head.startsWith("<head") ||
        head.startsWith("<meta") ||
        head.startsWith("<table")
    ) {
        return true;
    }
    return false;
}

function matchesAttachmentSignature(
    bytes: Uint8Array,
    ext: string,
    spec: AllowedAttachmentSpec,
): boolean {
    switch (spec.sniff) {
        case "pdf":
            return startsWithBytes(bytes, PDF_SIG);
        case "zip":
            return startsWithBytes(bytes, ZIP_LOCAL_SIG) ||
                startsWithBytes(bytes, ZIP_EMPTY_SIG) ||
                startsWithBytes(bytes, ZIP_SPAN_SIG);
        case "ole2":
            return startsWithBytes(bytes, OLE2_SIG) ||
                startsWithBytes(bytes, ZIP_LOCAL_SIG) ||
                startsWithBytes(bytes, ZIP_EMPTY_SIG) ||
                startsWithBytes(bytes, ZIP_SPAN_SIG) ||
                isLegacyOfficeTextVariant(bytes, ext);
        case "7z":
            return startsWithBytes(bytes, SEVEN_Z_SIG);
        case "gzip":
            return startsWithBytes(bytes, GZIP_SIG);
        case "rar":
            return startsWithBytes(bytes, RAR_SIG);
        case "rtf":
            return startsWithBytes(bytes, RTF_SIG);
        case "text":
            if (ext === ".tar") {
                return isTarArchive(bytes);
            }
            return isSafeTextBytes(bytes);
    }
}

async function computeSha256(bytes: Uint8Array): Promise<string> {
    const input = bytes.buffer instanceof ArrayBuffer
        ? bytes as Uint8Array<ArrayBuffer>
        : new Uint8Array(bytes);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", input));
    return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

function defaultAssetStoreFor(store: DatabaseStore): DocumentAssetStore {
    if (store.storagePath === ":memory:") {
        return new DocumentAssetStore(":memory:");
    }
    return new DocumentAssetStore(
        join(dirname(store.storagePath), "document-assets"),
    );
}

export interface UploadAssetInput {
    bytes: Uint8Array;
    mimeType: string;
    originalName: string;
    kind?: DocumentAssetKind;
}

export interface ReadAssetResult {
    asset: DocumentAssetDto;
    bytes: Uint8Array<ArrayBuffer>;
}

export interface ReadAssetStreamResult {
    asset: DocumentAssetDto;
    stream: ReadableStream<Uint8Array>;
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
        this.#assetStore = assetStore ?? defaultAssetStoreFor(store);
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

    #resolveKindAndValidate(input: UploadAssetInput): {
        kind: DocumentAssetKind;
        mimeType: string;
        originalName: string;
        byteSize: number;
    } {
        if (!input.bytes || !(input.bytes instanceof Uint8Array)) {
            throw new DocumentValidationError("无效的文件内容");
        }
        const originalName = (input.originalName ?? "").trim();
        if (!originalName) {
            throw new DocumentValidationError("文件名不能为空");
        }
        if (originalName.length > DOCUMENT_ASSET_NAME_MAX_LENGTH) {
            throw new DocumentValidationError(
                `文件名过长，不能超过 ${DOCUMENT_ASSET_NAME_MAX_LENGTH} 个字符`,
            );
        }

        const byteSize = input.bytes.length;
        const declaredMime = (input.mimeType ?? "").trim().toLowerCase();
        const ext = getFileExtensionLower(originalName);

        let kind: DocumentAssetKind;
        if (input.kind === "image" || input.kind === "file") {
            kind = input.kind;
        } else if (
            DOCUMENT_IMAGE_MIME_TYPES[declaredMime] ||
            (declaredMime.startsWith("image/") &&
                declaredMime !== "image/svg+xml")
        ) {
            kind = "image";
        } else {
            kind = "file";
        }

        if (kind === "image") {
            if (byteSize < 1) {
                throw new DocumentValidationError("文档图片不能为空");
            }
            if (byteSize > DOCUMENT_ASSET_MAX_BYTES) {
                throw new DocumentValidationError("文档图片大小不能超过 10 MB");
            }
            if (!DOCUMENT_IMAGE_MIME_TYPES[declaredMime]) {
                throw new DocumentValidationError(
                    "仅支持 PNG、JPEG 或 WebP 格式图片",
                );
            }
            const raster = validateRasterMagicBytes(input.bytes);
            if (!raster.valid) {
                throw new DocumentValidationError(
                    "图片格式无效，仅支持 PNG、JPEG 或 WebP 格式",
                );
            }
            if (raster.contentType !== declaredMime) {
                throw new DocumentValidationError(
                    "图片文件内容与文件类型不符，请重新选择有效图片",
                );
            }
            return { kind, mimeType: declaredMime, originalName, byteSize };
        }

        // Generic attachment ("file") validation
        if (byteSize < 1) {
            throw new DocumentValidationError("附件不能为空");
        }
        if (byteSize > DOCUMENT_ATTACHMENT_MAX_BYTES) {
            throw new DocumentValidationError("附件大小不能超过 25 MB");
        }
        if (
            BLOCKED_ATTACHMENT_EXTENSIONS.has(ext) ||
            BLOCKED_ATTACHMENT_MIME_TYPES.has(declaredMime)
        ) {
            throw new DocumentValidationError(
                `出于安全考虑，不支持上传 ${ext || declaredMime} 文件`,
            );
        }
        const spec = ALLOWED_ATTACHMENT_EXTENSIONS[ext];
        if (!spec) {
            throw new DocumentValidationError(
                "不支持该附件格式，请上传 PDF、Office 文档、纯文本/数据或常见压缩包",
            );
        }
        if (!matchesAttachmentSignature(input.bytes, ext, spec)) {
            throw new DocumentValidationError(
                "附件内容与文件扩展名不符或已损坏，请检查后重试",
            );
        }
        return {
            kind: "file",
            mimeType: spec.mimeType,
            originalName,
            byteSize,
        };
    }

    async #assertUploadQuota(
        db: DbHandle,
        userId: string,
        documentId: string,
        kind: DocumentAssetKind,
        byteSize: number,
        sessionToken?: string,
    ): Promise<void> {
        await this.#assertLiveDocument(db, userId, documentId, sessionToken);
        if (kind === "file") {
            const [docCount] = await db
                .select({ count: sql<number>`count(*)` })
                .from(documentAssets)
                .where(
                    and(
                        eq(documentAssets.documentId, documentId),
                        eq(documentAssets.userId, userId),
                        eq(documentAssets.kind, "file"),
                    ),
                );
            if (Number(docCount?.count ?? 0) >= DOCUMENT_MAX_ASSETS_PER_DOC) {
                throw new DocumentValidationError(
                    `单篇文档最多上传 ${DOCUMENT_MAX_ASSETS_PER_DOC} 个附件`,
                );
            }
        }
        const [quotaRow] = await db
            .select({
                total: sql<number>`coalesce(sum(${documentAssets.byteSize}), 0)`,
            })
            .from(documentAssets)
            .where(eq(documentAssets.userId, userId));
        if (
            Number(quotaRow?.total ?? 0) + byteSize >
                DOCUMENT_USER_ASSETS_QUOTA_BYTES
        ) {
            throw new DocumentValidationError(
                "文档附件总空间已超出 1 GB 配额，请清理无用附件后重试",
            );
        }
    }

    async upload(
        userId: string,
        documentId: string,
        input: UploadAssetInput,
        sessionToken?: string,
    ): Promise<DocumentAssetDto> {
        const validated = this.#resolveKindAndValidate(input);
        const sha256 = await computeSha256(input.bytes);
        const id = crypto.randomUUID();

        return await this.#assetStore.withLock(async () => {
            // Fast pre-flight check to avoid unnecessary disk writes on obvious rejections.
            await this.store.run((db) =>
                this.#assertUploadQuota(
                    db,
                    userId,
                    documentId,
                    validated.kind,
                    validated.byteSize,
                    sessionToken,
                )
            );

            const storageRef = await this.#assetStore.write(id, input.bytes);
            const now = this.now();

            try {
                return await this.store.run((db) =>
                    db.transaction(async (tx) => {
                        await this.#assertUploadQuota(
                            tx,
                            userId,
                            documentId,
                            validated.kind,
                            validated.byteSize,
                            sessionToken,
                        );
                        await tx.insert(documentAssets).values({
                            id,
                            documentId,
                            userId,
                            kind: validated.kind,
                            mimeType: validated.mimeType,
                            byteSize: validated.byteSize,
                            sha256,
                            originalName: validated.originalName,
                            storageRef,
                            createdAt: now,
                        });
                        return toDto({
                            id,
                            documentId,
                            kind: validated.kind,
                            mimeType: validated.mimeType,
                            byteSize: validated.byteSize,
                            sha256,
                            originalName: validated.originalName,
                            createdAt: now,
                        });
                    })
                );
            } catch (error) {
                await this.#assetStore.remove(storageRef).catch(() => {});
                throw error;
            }
        });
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
        const refs = documentAssetReferences(plainBody);
        return rows.map((row) => toDto(row, refs.has(row.id)));
    }

    async read(
        userId: string,
        documentId: string,
        assetId: string,
        sessionToken?: string,
    ): Promise<ReadAssetResult> {
        const row = await this.store.run(async (db) => {
            await this.#assertLiveDocument(db, userId, documentId, sessionToken);
            const [found] = await db
                .select(METADATA_COLUMNS)
                .from(documentAssets)
                .where(this.#assetWhere(userId, documentId, assetId))
                .limit(1);
            if (!found) throw new DocumentNotFoundError("附件不存在");
            return found;
        });

        if (!parseDocumentAssetFsFilename(row.storageRef)) {
            throw new DocumentNotFoundError("附件文件不存在");
        }
        const bytes = await this.#assetStore.readBytes(row.storageRef);
        if (!bytes) {
            throw new DocumentNotFoundError("附件文件不存在");
        }

        return {
            asset: toDto(row),
            bytes,
        };
    }

    async readStream(
        userId: string,
        documentId: string,
        assetId: string,
        sessionToken?: string,
    ): Promise<ReadAssetStreamResult> {
        const { row, isLocked } = await this.store.run(async (db) => {
            const doc = await this.#assertLiveDocument(
                db,
                userId,
                documentId,
                sessionToken,
            );
            const [found] = await db
                .select(METADATA_COLUMNS)
                .from(documentAssets)
                .where(this.#assetWhere(userId, documentId, assetId))
                .limit(1);
            if (!found) throw new DocumentNotFoundError("附件不存在");
            return { row: found, isLocked: doc.isLocked };
        });

        if (!parseDocumentAssetFsFilename(row.storageRef)) {
            throw new DocumentNotFoundError("附件文件不存在");
        }
        const opened = await this.#assetStore.openStream(row.storageRef);
        if (!opened) {
            throw new DocumentNotFoundError("附件文件不存在");
        }
        return {
            asset: toDto(row),
            stream: opened.stream,
            isLocked,
        };
    }

    async delete(
        userId: string,
        documentId: string,
        assetId: string,
        sessionToken?: string,
    ): Promise<void> {
        await this.#assetStore.withLock(async () => {
            const docSnapshot = await this.store.read(async (db) => {
                return await this.#assertLiveDocument(
                    db,
                    userId,
                    documentId,
                    sessionToken,
                );
            });
            const snapshotPlainBody = docSnapshot.isLocked
                ? await this.#decryptBody(docSnapshot.currentBody)
                : docSnapshot.currentBody;
            const snapshotRefs = documentAssetReferences(snapshotPlainBody);

            const storageRef = await this.store.run((db) =>
                db.transaction(async (tx) => {
                    const [doc] = await tx
                        .select({
                            id: documents.id,
                            isLocked: documents.isLocked,
                            currentBody: documents.currentBody,
                        })
                        .from(documents)
                        .where(this.#liveDocumentWhere(userId, documentId))
                        .limit(1);

                    if (!doc) throw new DocumentNotFoundError();
                    this.#assertUnlocked(userId, doc, sessionToken, true);

                    const where = this.#assetWhere(userId, documentId, assetId);
                    const [assetRow] = await tx
                        .select({
                            id: documentAssets.id,
                            kind: documentAssets.kind,
                            storageRef: documentAssets.storageRef,
                        })
                        .from(documentAssets)
                        .where(where)
                        .limit(1);
                    if (!assetRow) {
                        throw new DocumentNotFoundError("附件不存在");
                    }
                    const refs = doc.isLocked &&
                            doc.currentBody === docSnapshot.currentBody
                        ? snapshotRefs
                        : documentAssetReferences(doc.currentBody);
                    if (doc.isLocked && doc.currentBody !== docSnapshot.currentBody) {
                        throw new DocumentValidationError(
                            "文档内容已变更，请重试",
                        );
                    }
                    if (refs.has(assetId)) {
                        throw new DocumentValidationError(
                            assetRow.kind === "image"
                                ? "该图片正在被文档引用，无法删除"
                                : "该附件正在被文档正文引用，请先从正文移除后再删除",
                        );
                    }

                    await tx.delete(documentAssets).where(where);
                    return assetRow.storageRef;
                })
            );

            if (parseDocumentAssetFsFilename(storageRef)) {
                await this.#assetStore.remove(storageRef);
            }
        });
    }
}
