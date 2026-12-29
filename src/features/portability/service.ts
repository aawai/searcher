import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import * as fflate from "fflate";
import { mainLeaf } from "../ai/conversation-service.ts";
import { readAiAsset } from "../ai/asset-service.ts";
import type { AiBlobStore } from "../../internal/storage/binary-asset-store.ts";
import {
    checkDocumentCount,
    MAX_MANIFEST_BYTES,
    PackageBudget,
    pathKey,
    requireImport,
    reservedName,
} from "./archive.ts";
import { DOCUMENT_JSON_MAX_BYTES } from "../../shared/documents.ts";
import { BACKUP_UPLOAD_MAX_SIZE } from "../../internal/hono/body-policy.ts";
import {
    decoration,
    destinations,
    digest,
    internalAssetUrl,
    type Manifest,
    type PackageDoc,
    PERSONAL_ASSET_DIR,
    PERSONAL_EXPORT_MARKER,
    relativeUrl,
} from "./package.ts";
import { parseDocumentHref } from "../../shared/document-links.ts";
import type { DatabaseStore } from "../../db/database.ts";
import { aiConversations, aiMessages } from "../../db/ai-schema.ts";
import {
    documentAssets,
    documentNotebooks,
    documents,
    webappGroups,
    webapps,
} from "../../db/schema.ts";
import {
    documentAssetIdFromUrl,
    documentAssetReferences,
    documentDisplayTitle,
} from "../documents/markdown.ts";
import {
    type DocumentAssetStore,
    parseDocumentAssetFsFilename,
} from "../documents/asset-store.ts";
import { getFileExtensionLower } from "../../shared/document-attachments.ts";
import {
    exportBookmarksHtml,
    parseBookmarksHtml,
    validateAndNormalizeBookmarkUrl,
} from "./bookmarks-html.ts";

export interface BookmarkImportPreviewItemDto {
    name: string;
    url: string;
    folder: string | null;
}

export interface BookmarkImportPreviewDto {
    totalParsed: number;
    toImportCount: number;
    duplicateCount: number;
    invalidCount: number;
    truncated: boolean;
    newGroups: string[];
    existingGroups: string[];
    sampleItems: BookmarkImportPreviewItemDto[];
}

export interface BookmarkImportResultDto {
    importedCount: number;
    createdGroupsCount: number;
    duplicateCount: number;
    invalidCount: number;
    truncated: boolean;
}

const SAMPLE_PREVIEW_LIMIT = 20;
const MAX_FILENAME_LENGTH = 80;

function stripControlChars(input: string): string {
    return input.replace(/\p{Cc}/gu, " ");
}

export function sanitizePathSegment(raw: string, fallback: string): string {
    let cleaned = stripControlChars(raw.toWellFormed())
        .replace(/[/\\<>:"|?*]+/g, "_")
        .replace(/\.\.+/g, "_")
        .replace(/_+/g, "_")
        .replace(/\s+/g, " ")
        .trim()
        .replace(/^[._\s]+|[._\s]+$/g, "");

    if (cleaned.length > MAX_FILENAME_LENGTH) {
        cleaned = cleaned
            .slice(0, MAX_FILENAME_LENGTH)
            .replace(/[\uD800-\uDBFF]$/, "")
            .trim()
            .replace(/[._\s]+$/g, "");
    }

    if (!cleaned) {
        return fallback;
    }

    if (reservedName.test(cleaned)) {
        return cleaned.replace(/^[^.]+/, "$&_");
    }

    return cleaned;
}

function allocateUniquePath(
    usedLower: Set<string>,
    dirPrefix: string,
    baseName: string,
    ext: string,
): string {
    let candidate = `${dirPrefix}${baseName}${ext}`;
    if (!usedLower.has(pathKey(candidate))) {
        usedLower.add(pathKey(candidate));
        return candidate;
    }
    let suffix = 2;
    while (true) {
        candidate = `${dirPrefix}${baseName} (${suffix})${ext}`;
        if (!usedLower.has(pathKey(candidate))) {
            usedLower.add(pathKey(candidate));
            return candidate;
        }
        suffix++;
    }
}

function mimeTypeToExtension(mimeType: string): string {
    switch (mimeType) {
        case "image/png":
            return "png";
        case "image/jpeg":
            return "jpg";
        case "image/webp":
            return "webp";
        case "application/pdf":
            return "pdf";
        case "application/zip":
            return "zip";
        case "application/gzip":
            return "gz";
        case "application/x-tar":
            return "tar";
        case "application/x-7z-compressed":
            return "7z";
        case "application/vnd.rar":
            return "rar";
        case "application/msword":
            return "doc";
        case "application/vnd.openxmlformats-officedocument.wordprocessingml.document":
            return "docx";
        case "application/vnd.ms-excel":
            return "xls";
        case "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet":
            return "xlsx";
        case "application/vnd.ms-powerpoint":
            return "ppt";
        case "application/vnd.openxmlformats-officedocument.presentationml.presentation":
            return "pptx";
        case "application/rtf":
            return "rtf";
        case "text/plain":
            return "txt";
        case "text/markdown":
            return "md";
        case "text/csv":
            return "csv";
        case "application/json":
            return "json";
        case "application/yaml":
        case "text/yaml":
            return "yaml";
        case "application/xml":
        case "text/xml":
            return "xml";
        default:
            return "bin";
    }
}

function resolveExportAssetExtension(
    originalName: string,
    mimeType: string,
): string {
    const ext = getFileExtensionLower(originalName);
    if (ext && /^\.[a-z0-9]{1,10}$/.test(ext)) {
        return ext.slice(1);
    }
    return mimeTypeToExtension(mimeType);
}

export class PortabilityService {
    readonly #store: DatabaseStore;
    readonly #now: () => number;
    readonly #assetStore?: DocumentAssetStore;
    readonly #aiBlobs?: AiBlobStore;

    constructor(
        store: DatabaseStore,
        now: () => number = () => Date.now(),
        assetStore?: DocumentAssetStore,
        aiBlobs?: AiBlobStore,
    ) {
        this.#store = store;
        this.#now = now;
        this.#assetStore = assetStore;
        this.#aiBlobs = aiBlobs;
    }

    async #loadExistingBookmarks(
        db: Parameters<Parameters<DatabaseStore["run"]>[0]>[0],
        userId: string,
    ) {
        const [appRows, groupRows] = await Promise.all([
            db
                .select({ url: webapps.url, sortOrder: webapps.sortOrder })
                .from(webapps)
                .where(
                    and(eq(webapps.userId, userId), isNull(webapps.deletedAt)),
                )
                .all(),
            db
                .select({
                    id: webappGroups.id,
                    name: webappGroups.name,
                    sortOrder: webappGroups.sortOrder,
                })
                .from(webappGroups)
                .where(eq(webappGroups.userId, userId))
                .all(),
        ]);

        const existingUrls = new Set<string>();
        let maxAppSort = -1;
        for (const row of appRows) {
            existingUrls.add(
                validateAndNormalizeBookmarkUrl(row.url) ?? row.url,
            );
            if (row.sortOrder > maxAppSort) maxAppSort = row.sortOrder;
        }

        const groupByName = new Map<string, string>();
        let maxGroupSort = -1;
        for (const row of groupRows) {
            const key = row.name.trim();
            if (!groupByName.has(key)) groupByName.set(key, row.id);
            if (row.sortOrder > maxGroupSort) maxGroupSort = row.sortOrder;
        }

        return { existingUrls, groupByName, maxAppSort, maxGroupSort };
    }

    async previewBookmarkImport(
        userId: string,
        html: string,
    ): Promise<BookmarkImportPreviewDto> {
        const parsed = parseBookmarksHtml(html);
        const { existingUrls, groupByName } = await this.#store.run((db) =>
            this.#loadExistingBookmarks(db, userId),
        );

        const seenUrls = new Set<string>(existingUrls);
        const toImport: BookmarkImportPreviewItemDto[] = [];
        let duplicateCount = 0;
        const newGroupsSet = new Set<string>();
        const existingGroupsSet = new Set<string>();

        for (const item of parsed.items) {
            if (seenUrls.has(item.url)) {
                duplicateCount++;
                continue;
            }
            seenUrls.add(item.url);
            toImport.push(item);

            if (item.folder !== null) {
                if (groupByName.has(item.folder)) {
                    existingGroupsSet.add(item.folder);
                } else {
                    newGroupsSet.add(item.folder);
                }
            }
        }

        return {
            totalParsed: parsed.items.length,
            toImportCount: toImport.length,
            duplicateCount,
            invalidCount: parsed.invalidCount,
            truncated: parsed.truncated,
            newGroups: [...newGroupsSet],
            existingGroups: [...existingGroupsSet],
            sampleItems: toImport.slice(0, SAMPLE_PREVIEW_LIMIT),
        };
    }

    async importBookmarks(
        userId: string,
        html: string,
    ): Promise<BookmarkImportResultDto> {
        const parsed = parseBookmarksHtml(html);
        const now = this.#now();

        return await this.#store.run(async (db) => {
            const {
                existingUrls: seenUrls,
                groupByName,
                maxAppSort,
                maxGroupSort,
            } = await this.#loadExistingBookmarks(db, userId);

            let duplicateCount = 0;
            let importedCount = 0;
            let createdGroupsCount = 0;
            let nextGroupSort = maxGroupSort + 1;
            let nextAppSort = maxAppSort + 1;

            for (const item of parsed.items) {
                if (seenUrls.has(item.url)) {
                    duplicateCount++;
                    continue;
                }
                seenUrls.add(item.url);

                let groupId: string | null = null;
                if (item.folder !== null) {
                    const existingGroupId = groupByName.get(item.folder);
                    if (existingGroupId) {
                        groupId = existingGroupId;
                    } else {
                        const newGroupId = crypto.randomUUID();
                        await db
                            .insert(webappGroups)
                            .values({
                                id: newGroupId,
                                userId,
                                name: item.folder,
                                sortOrder: nextGroupSort++,
                                folderSize: "small",
                                createdAt: now,
                                updatedAt: now,
                            })
                            .run();
                        groupByName.set(item.folder, newGroupId);
                        groupId = newGroupId;
                        createdGroupsCount++;
                    }
                }

                await db
                    .insert(webapps)
                    .values({
                        id: crypto.randomUUID(),
                        userId,
                        name: item.name,
                        url: item.url,
                        groupId,
                        iconAssetId: null,
                        iconSource: "website",
                        sortOrder: nextAppSort++,
                        openMode: "global",
                        deletedAt: null,
                        createdAt: now,
                        updatedAt: now,
                    })
                    .run();
                importedCount++;
            }

            return {
                importedCount,
                createdGroupsCount,
                duplicateCount,
                invalidCount: parsed.invalidCount,
                truncated: parsed.truncated,
            };
        });
    }

    async exportUserDataZip(
        userId: string,
        report = { missingAssets: 0 },
    ): Promise<Uint8Array> {
        const snapshot = await this.#store.run(async (db) => {
            const [
                groups,
                apps,
                notebooks,
                docs,
                assets,
                conversations,
                messages,
            ] = await Promise.all([
                db
                    .select()
                    .from(webappGroups)
                    .where(eq(webappGroups.userId, userId))
                    .orderBy(
                        asc(webappGroups.sortOrder),
                        asc(webappGroups.createdAt),
                    )
                    .all(),
                db
                    .select()
                    .from(webapps)
                    .where(
                        and(
                            eq(webapps.userId, userId),
                            isNull(webapps.deletedAt),
                        ),
                    )
                    .orderBy(asc(webapps.sortOrder), asc(webapps.createdAt))
                    .all(),
                db
                    .select()
                    .from(documentNotebooks)
                    .where(eq(documentNotebooks.userId, userId))
                    .orderBy(
                        asc(documentNotebooks.sortOrder),
                        asc(documentNotebooks.createdAt),
                    )
                    .all(),
                db
                    .select()
                    .from(documents)
                    .where(
                        and(
                            eq(documents.userId, userId),
                            isNull(documents.deletedAt),
                            eq(documents.isLocked, false),
                        ),
                    )
                    .orderBy(asc(documents.sortOrder), asc(documents.createdAt))
                    .all(),
                db
                    .select()
                    .from(documentAssets)
                    .where(
                        and(
                            eq(documentAssets.userId, userId),
                            eq(documentAssets.detached, false),
                        ),
                    )
                    .all(),
                db
                    .select()
                    .from(aiConversations)
                    .where(
                        and(
                            eq(aiConversations.userId, userId),
                            isNull(aiConversations.deletedAt),
                            eq(aiConversations.historyEnabled, true),
                        ),
                    )
                    .orderBy(desc(aiConversations.updatedAt))
                    .all(),
                db
                    .select({
                        id: aiMessages.id,
                        conversationId: aiMessages.conversationId,
                        parentMessageId: aiMessages.parentMessageId,
                        role: aiMessages.role,
                        status: aiMessages.status,
                        sideThreadId: aiMessages.sideThreadId,
                        content: aiMessages.content,
                        parts: aiMessages.partsJson,
                        createdAt: aiMessages.createdAt,
                    })
                    .from(aiMessages)
                    .innerJoin(
                        aiConversations,
                        eq(aiMessages.conversationId, aiConversations.id),
                    )
                    .where(
                        and(
                            eq(aiConversations.userId, userId),
                            isNull(aiConversations.deletedAt),
                            eq(aiConversations.historyEnabled, true),
                            isNull(aiMessages.sideThreadId),
                            eq(aiMessages.status, "complete"),
                        ),
                    )
                    .orderBy(asc(aiMessages.createdAt), sql`ai_messages.rowid ASC`)
                    .all(),
            ]);

            return {
                groups,
                apps,
                notebooks,
                docs,
                assets,
                conversations,
                messages,
            };
        });

        checkDocumentCount(snapshot.docs.length);
        const budget = new PackageBudget();
        const encoder = new TextEncoder();
        const zipFiles: fflate.AsyncZippable = {};
        const usedPaths = new Set<string>();
        function addFile(path: string, bytes: Uint8Array, level: 0 | 6) {
            budget.reserve(path, bytes.length);
            zipFiles[path] = [bytes, { level }];
        }

        // 1. bookmarks.html
        const bookmarksHtml = exportBookmarksHtml(
            snapshot.groups,
            snapshot.apps,
        );
        addFile(
            "bookmarks.html",
            encoder.encode(bookmarksHtml + PERSONAL_EXPORT_MARKER),
            6,
        );
        usedPaths.add("bookmarks.html");

        const manifest: Manifest = {
            version: 2,
            directories: [],
            documents: [],
        };
        const notebooks = new Map(snapshot.notebooks.map((nb) => [nb.id, nb]));
        const folders = new Map<string, Manifest["directories"][number]>();
        usedPaths.add(pathKey(`notes/${PERSONAL_ASSET_DIR}`));
        function folder(
            id: string | null,
        ): Manifest["directories"][number] | undefined {
            if (!id) return;
            if (folders.has(id)) return folders.get(id);
            const nb = notebooks.get(id);
            if (!nb) return;
            const parent = folder(nb.parentId);
            const path = allocateUniquePath(
                usedPaths,
                `${parent?.path ?? "notes"}/`,
                sanitizePathSegment(nb.name, "未命名文件夹"),
                "",
            );
            const entry = {
                id: digest(`folder:${nb.id}`),
                parentId: parent?.id ?? null,
                name: nb.name,
                path,
            };
            usedPaths.add(pathKey(`${path}/${PERSONAL_ASSET_DIR}`));
            manifest.directories.push(entry);
            folders.set(id, entry);
            return entry;
        }
        // Allocate the entire namespace before emitting a single destination.
        const notes = new Map<string, PackageDoc>();
        for (const doc of snapshot.docs) {
            const dir = folder(doc.notebookId);
            // Autolinks also contribute visible text to a derived filename.
            const title =
                doc.title?.trim() ||
                documentDisplayTitle(
                    null,
                    destinations(doc.currentBody, (url) =>
                        /^asset:/i.test(url) || internalAssetUrl(url)
                            ? "#missing-asset"
                            : url,
                    ),
                );
            const path = allocateUniquePath(
                usedPaths,
                `${dir?.path ?? "notes"}/`,
                sanitizePathSegment(title, "无标题文档"),
                ".md",
            );
            const entry: PackageDoc = {
                id: digest(`note:${doc.id}`),
                directoryId: dir?.id ?? null,
                path,
                title: doc.title,
                links: [],
                linksSha256: "",
                assets: [],
                prefix: "",
                suffix: "",
                sha256: "",
                missing: false,
            };
            notes.set(doc.id, entry);
            manifest.documents.push(entry);
        }
        const assetsByDoc = new Map<string, typeof snapshot.assets>();
        for (const asset of snapshot.assets) {
            const rows = assetsByDoc.get(asset.documentId) ?? [];
            rows.push(asset);
            assetsByDoc.set(asset.documentId, rows);
        }
        for (const doc of snapshot.docs) {
            const paths = new Map<string, string>();
            const note = notes.get(doc.id)!;
            const refs = documentAssetReferences(doc.currentBody);
            for (const asset of assetsByDoc.get(doc.id) ?? []) {
                const listed = !refs.has(asset.id);
                if (listed && !asset.mounted) continue;
                const base = note.path.slice(0, note.path.lastIndexOf("/") + 1);
                const ext = resolveExportAssetExtension(
                    asset.originalName,
                    asset.mimeType,
                );
                const path = allocateUniquePath(
                    usedPaths,
                    `${base}${PERSONAL_ASSET_DIR}/`,
                    digest(`asset:${asset.id}`),
                    `.${ext}`,
                );
                let bytes: Uint8Array | null = null;
                if (
                    this.#assetStore &&
                    parseDocumentAssetFsFilename(asset.storageRef)
                ) {
                    try {
                        bytes = await this.#assetStore.readBytes(
                            asset.storageRef,
                        );
                    } catch (error) {
                        if (!(error instanceof Error && "code" in error))
                            throw error;
                        // Keep the expected size and digest in the manifest so the
                        // missing file is recoverable and blocks only its own group.
                    }
                }
                const checksum = bytes ? digest(bytes) : asset.sha256;
                const valid =
                    bytes &&
                    bytes.length === asset.byteSize &&
                    (asset.sha256.length !== 64 || checksum === asset.sha256);
                if (valid) {
                    addFile(path, bytes, 0);
                } else {
                    note.missing = true;
                    report.missingAssets++;
                }
                paths.set(asset.id, path);
                note.assets.push({
                    path,
                    name: asset.originalName,
                    kind: asset.kind,
                    mimeType: asset.mimeType,
                    size: asset.byteSize,
                    sha256: valid ? checksum : asset.sha256,
                    listed,
                    mounted: asset.mounted,
                    problem: valid ? undefined : bytes ? "checksum" : "missing",
                });
            }
            const body = destinations(doc.currentBody, (url, index, unused) => {
                note.links[index] = null;
                if (/^asset:/i.test(url) || internalAssetUrl(url)) {
                    const id = documentAssetIdFromUrl(url);
                    const path = id && paths.get(id);
                    if (path) {
                        note.links[index] = { assetPath: path };
                        return relativeUrl(note.path, path);
                    }
                    if (unused) return "#missing-asset";
                    note.missing = true;
                    note.unresolved = (note.unresolved ?? 0) + 1;
                    report.missingAssets++;
                    return "#missing-asset";
                }
                const link = parseDocumentHref(url);
                if (!link)
                    return /^\/documents\//i.test(url) ? "#unavailable" : url;
                const target = notes.get(link.id);
                if (!target) return "#unavailable";
                note.links[index] = { documentId: target.id };
                return (
                    relativeUrl(note.path, target.path) +
                    (url.includes("#") ? url.slice(url.indexOf("#")) : "")
                );
            });
            note.linksSha256 = digest(JSON.stringify(note.links));
            Object.assign(note, decoration(note, body));
            const data = encoder.encode(note.prefix + body + note.suffix);
            requireImport(
                data.length <= DOCUMENT_JSON_MAX_BYTES,
                "导出文档超过迁入大小限制：" + note.path,
            );
            addFile(note.path, data, 6);
            note.sha256 = digest(data);
        }
        const metadata = encoder.encode(JSON.stringify(manifest));
        requireImport(metadata.length <= MAX_MANIFEST_BYTES, "清单超过 32 MB");
        addFile("documents.json", metadata, 6);

        // 3. conversations/<safe-filename>.md (main branch)
        const messagesByConv = new Map<
            string,
            Array<(typeof snapshot.messages)[number]>
        >();
        for (const msg of snapshot.messages) {
            const list = messagesByConv.get(msg.conversationId) ?? [];
            list.push(msg);
            messagesByConv.set(msg.conversationId, list);
        }

        for (const conv of snapshot.conversations) {
            const convMsgs = messagesByConv.get(conv.id) ?? [];
            const msgMap = new Map(convMsgs.map((m) => [m.id, m]));
            const branch: Array<(typeof snapshot.messages)[number]> = [];
            let currId = mainLeaf(conv.activeLeafMessageId, convMsgs);
            while (currId) {
                const msg = msgMap.get(currId);
                if (!msg) break;
                msgMap.delete(currId);
                if (msg.role !== "system") branch.push(msg);
                currId = msg.parentMessageId ?? undefined;
            }
            const titleText = conv.title.trim() || "未命名对话";
            const mdLines: string[] = [`# ${titleText}`, ""];

            for (const msg of branch.reverse()) {
                const roleName = msg.role === "user" ? "User" : "Assistant";
                mdLines.push(`## ${roleName}`, "", msg.content, "");
                if (!msg.parts) continue;
                let parts: unknown;
                try {
                    parts = JSON.parse(msg.parts);
                } catch {
                    continue;
                }
                if (!Array.isArray(parts)) continue;
                for (const part of parts) {
                    const image = part?.type === "image-result";
                    if (!image && part?.type !== "attachment") continue;
                    const id = image ? part.assetId : part.id;
                    if (
                        typeof id !== "string" ||
                        (image && typeof part.imageId !== "string")
                    )
                        continue;
                    const inlineText =
                        !image &&
                        typeof part.data === "string" &&
                        typeof part.mimeType === "string" &&
                        !part.mimeType.toLowerCase().startsWith("image/");
                    let bytes: Uint8Array;
                    let extension: string;
                    let filename = id;
                    if (inlineText) {
                        bytes = encoder.encode(part.data);
                        // Extraction keeps the source name but changes the payload.
                        const mime = part.mimeType.split(";", 1)[0].trim().toLowerCase();
                        const name = typeof part.name === "string" ? part.name : "";
                        extension = mime === "text/markdown"
                            ? "md"
                            : resolveExportAssetExtension(name, mime);
                        if (extension === "bin" && mime.startsWith("text/"))
                            extension = "txt";
                        if (name) {
                            filename = name;
                            if (filename.toLowerCase().endsWith(`.${extension}`))
                                filename = filename.slice(0, -extension.length - 1);
                        }
                    } else {
                        if (!this.#aiBlobs) continue;
                        const asset = await readAiAsset(
                            this.#store,
                            this.#aiBlobs,
                            userId,
                            id,
                            image
                                ? {
                                      kind: "image",
                                      id: part.imageId,
                                      conversationId: conv.id,
                                  }
                                : { kind: "conversation", id: conv.id },
                        );
                        if (!asset) continue;
                        bytes = asset.bytes;
                        extension = mimeTypeToExtension(asset.mimeType);
                    }
                    const path = allocateUniquePath(
                        usedPaths,
                        "conversations/assets/",
                        sanitizePathSegment(filename, "attachment"),
                        `.${extension}`,
                    );
                    addFile(path, bytes, inlineText ? 6 : 0);
                    const link = path
                        .slice("conversations/".length)
                        .split("/")
                        .map(encodeURIComponent)
                        .join("/");
                    mdLines.push(
                        `[${image ? "生成图片" : "附件"}](<${link}>)`,
                        "",
                    );
                }
            }

            const safeConvTitle = sanitizePathSegment(titleText, "未命名对话");
            const convPath = allocateUniquePath(
                usedPaths,
                "conversations/",
                safeConvTitle,
                ".md",
            );
            const data = encoder.encode(mdLines.join("\n"));
            addFile(convPath, data, 6);
        }

        // Export each linked original once. Never follow its provenance into a
        // temporary conversation or export an uncommitted or private document.
        if (this.#aiBlobs) {
            const originals = await this.#store.nativeTransaction((db) =>
                db
                    .prepare(`SELECT DISTINCT v.id,v.title,v.asset_id,v.digest
                FROM ai_source_versions v JOIN ai_source_links l ON l.version_id=v.id
                JOIN ai_sources s ON s.id=l.source_id AND s.user_id=v.user_id
                JOIN ai_spaces p ON p.id=s.space_id AND p.user_id=v.user_id
                WHERE v.user_id=? AND p.deleted_at IS NULL AND v.asset_id IS NOT NULL
                AND v.document_id IS NULL AND v.id IS NOT s.pending_id ORDER BY v.id`)
                    .all(userId),
            );
            const exported = new Set<string>();
            for (const row of originals) {
                const id = String(row.asset_id);
                if (exported.has(id)) continue;
                const asset = await readAiAsset(
                    this.#store,
                    this.#aiBlobs,
                    userId,
                    id,
                    { kind: "source", id: String(row.id) },
                );
                if (!asset || asset.sha256 !== row.digest) continue;
                const path = allocateUniquePath(
                    usedPaths,
                    "sources/",
                    sanitizePathSegment(String(row.title), "source"),
                    `.${mimeTypeToExtension(asset.mimeType)}`,
                );
                addFile(path, asset.bytes, 0);
                exported.add(id);
            }
        }
        const { promise, resolve, reject } =
            Promise.withResolvers<Uint8Array>();
        fflate.zip(zipFiles, (error, output) =>
            error ? reject(error) : resolve(output),
        );
        const zip = await promise;
        requireImport(
            zip.length <= BACKUP_UPLOAD_MAX_SIZE,
            "导出 ZIP 超过 500 MB 迁入限制",
        );
        return zip;
    }
}
