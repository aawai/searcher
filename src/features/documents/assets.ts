import { Buffer } from "node:buffer";
import { and, eq, isNull } from "drizzle-orm";
import type { DatabaseStore, SearchDatabase } from "../../db/database.ts";
import { documentAssets, documents } from "../../db/schema.ts";
import {
    DOCUMENT_ASSET_MAX_BYTES,
    type DocumentAssetDto,
} from "../../shared/documents.ts";
import { validateRasterMagicBytes } from "../wallpaper/service.ts";
import { DocumentNotFoundError, DocumentValidationError } from "./errors.ts";
import { documentAssetReferences } from "./markdown.ts";

const ALLOWED_MIME_TYPES: Record<string, true> = {
    "image/png": true,
    "image/jpeg": true,
    "image/webp": true,
};

type DbTx = Parameters<Parameters<SearchDatabase["transaction"]>[0]>[0];
type DbHandle = SearchDatabase | DbTx;

async function computeSha256(bytes: Uint8Array): Promise<string> {
    const input = bytes.buffer instanceof ArrayBuffer
        ? bytes as Uint8Array<ArrayBuffer>
        : new Uint8Array(bytes);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", input));
    return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
}

export interface UploadAssetInput {
    bytes: Uint8Array;
    mimeType: string;
    originalName: string;
}

export interface ReadAssetResult {
    asset: DocumentAssetDto;
    bytes: Uint8Array<ArrayBuffer>;
}

export class DocumentAssetsService {
    constructor(
        private readonly store: DatabaseStore,
        private readonly now: () => number = Date.now,
    ) {}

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
    ): Promise<void> {
        const rows = await db
            .select({ id: documents.id })
            .from(documents)
            .where(this.#liveDocumentWhere(userId, documentId))
            .limit(1);
        if (rows.length === 0) throw new DocumentNotFoundError();
    }

    async upload(
        userId: string,
        documentId: string,
        input: UploadAssetInput,
    ): Promise<DocumentAssetDto> {
        if (!input.bytes || !(input.bytes instanceof Uint8Array)) {
            throw new DocumentValidationError("无效的文件内容");
        }

        const byteSize = input.bytes.length;
        if (byteSize < 1) {
            throw new DocumentValidationError("笔记图片不能为空");
        }
        if (byteSize > DOCUMENT_ASSET_MAX_BYTES) {
            throw new DocumentValidationError("笔记图片大小不能超过 10 MB");
        }
        if (!ALLOWED_MIME_TYPES[input.mimeType]) {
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
        if (raster.contentType !== input.mimeType) {
            throw new DocumentValidationError(
                "图片文件内容与文件类型不符，请重新选择有效图片",
            );
        }

        const originalName = (input.originalName ?? "").trim();
        if (!originalName) {
            throw new DocumentValidationError("文件名不能为空");
        }

        const sha256 = await computeSha256(input.bytes);

        return await this.store.run(async (db) => {
            await this.#assertLiveDocument(db, userId, documentId);

            const id = crypto.randomUUID();
            const now = this.now();
            const dataBuffer = Buffer.isBuffer(input.bytes)
                ? input.bytes
                : Buffer.from(
                    input.bytes.buffer,
                    input.bytes.byteOffset,
                    input.bytes.byteLength,
                );
            const mimeType = input.mimeType as DocumentAssetDto["mimeType"];

            await db.insert(documentAssets).values({
                id,
                documentId,
                userId,
                mimeType,
                byteSize,
                sha256,
                originalName,
                storageRef: `sqlite:${id}`,
                data: dataBuffer,
                createdAt: now,
            });

            return {
                assetId: id,
                documentId,
                mimeType,
                byteSize,
                sha256,
                originalName,
                createdAt: now,
            };
        });
    }

    async read(
        userId: string,
        documentId: string,
        assetId: string,
    ): Promise<ReadAssetResult> {
        return await this.store.run(async (db) => {
            await this.#assertLiveDocument(db, userId, documentId);

            const [row] = await db
                .select()
                .from(documentAssets)
                .where(this.#assetWhere(userId, documentId, assetId))
                .limit(1);

            if (!row) throw new DocumentNotFoundError("图片不存在");
            if (!(row.data.buffer instanceof ArrayBuffer)) {
                throw new Error("SQLite asset buffer must be an ArrayBuffer");
            }

            return {
                asset: {
                    assetId: row.id,
                    documentId: row.documentId,
                    mimeType: row.mimeType,
                    byteSize: row.byteSize,
                    sha256: row.sha256,
                    originalName: row.originalName,
                    createdAt: row.createdAt,
                },
                bytes: new Uint8Array(
                    row.data.buffer,
                    row.data.byteOffset,
                    row.data.byteLength,
                ),
            };
        });
    }

    async delete(
        userId: string,
        documentId: string,
        assetId: string,
    ): Promise<void> {
        await this.store.run((db) =>
            db.transaction(async (tx) => {
                const [doc] = await tx
                    .select({ currentBody: documents.currentBody })
                    .from(documents)
                    .where(this.#liveDocumentWhere(userId, documentId))
                    .limit(1);

                if (!doc) throw new DocumentNotFoundError();
                if (documentAssetReferences(doc.currentBody).has(assetId)) {
                    throw new DocumentValidationError(
                        "该图片正在被笔记引用，无法删除",
                    );
                }

                const where = this.#assetWhere(userId, documentId, assetId);
                const assetRows = await tx
                    .select({ id: documentAssets.id })
                    .from(documentAssets)
                    .where(where)
                    .limit(1);
                if (assetRows.length === 0) {
                    throw new DocumentNotFoundError("图片不存在");
                }

                await tx.delete(documentAssets).where(where);
            })
        );
    }
}
