import { and, asc, desc, eq, isNull } from "drizzle-orm";
import * as fflate from "fflate";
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
    documentAssetReferences,
    documentDisplayTitle,
} from "../documents/markdown.ts";
import {
    type DocumentAssetStore,
    parseDocumentAssetFsFilename,
} from "../documents/asset-store.ts";
import {
    escapeMarkdownLinkLabel,
    getFileExtensionLower,
} from "../../shared/document-attachments.ts";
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
const WINDOWS_RESERVED_RE = /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;

function stripControlChars(input: string): string {
    let out = "";
    for (let i = 0; i < input.length; i++) {
        const code = input.charCodeAt(i);
        out += (code <= 0x1f || code === 0x7f) ? " " : input[i];
    }
    return out;
}

export function sanitizePathSegment(raw: string, fallback: string): string {
    let cleaned = stripControlChars(raw)
        .replace(/[/\\<>:"|?*]+/g, "_")
        .replace(/\.\.+/g, "_")
        .replace(/_+/g, "_")
        .replace(/\s+/g, " ")
        .trim()
        .replace(/^[._\s]+|[._\s]+$/g, "");

    if (cleaned.length > MAX_FILENAME_LENGTH) {
        cleaned = cleaned.slice(0, MAX_FILENAME_LENGTH).trim().replace(
            /[._\s]+$/g,
            "",
        );
    }

    if (!cleaned) {
        return fallback;
    }

    if (WINDOWS_RESERVED_RE.test(cleaned)) {
        return `${cleaned}_`;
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
    if (!usedLower.has(candidate.toLowerCase())) {
        usedLower.add(candidate.toLowerCase());
        return candidate;
    }
    let suffix = 2;
    while (true) {
        candidate = `${dirPrefix}${baseName} (${suffix})${ext}`;
        if (!usedLower.has(candidate.toLowerCase())) {
            usedLower.add(candidate.toLowerCase());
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

    constructor(
        store: DatabaseStore,
        now: () => number = () => Date.now(),
        assetStore?: DocumentAssetStore,
    ) {
        this.#store = store;
        this.#now = now;
        this.#assetStore = assetStore;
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
            this.#loadExistingBookmarks(db, userId)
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

    async exportUserDataZip(userId: string): Promise<Uint8Array> {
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
                    .where(eq(documentAssets.userId, userId))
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
                        content: aiMessages.content,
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
                        ),
                    )
                    .orderBy(asc(aiMessages.createdAt), asc(aiMessages.id))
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

        const encoder = new TextEncoder();
        const zipFiles: fflate.AsyncZippable = {};
        const usedPaths = new Set<string>();

        // 1. bookmarks.html
        const bookmarksHtml = exportBookmarksHtml(
            snapshot.groups,
            snapshot.apps,
        );
        zipFiles["bookmarks.html"] = [
            encoder.encode(bookmarksHtml),
            { level: 6 },
        ];
        usedPaths.add("bookmarks.html");

        // 2. notes/<notebook-path>/<safe-filename>.md + relative ./assets/<assetId>.<ext>
        const notebookById = new Map(
            snapshot.notebooks.map((nb) => [nb.id, nb]),
        );
        const notebookDirById = new Map<string, string>();
        const usedNotebookDirs = new Set<string>();

        const resolveNotebookDir = (
            notebookId: string,
            visiting = new Set<string>(),
        ): string | null => {
            const cached = notebookDirById.get(notebookId);
            if (cached !== undefined) return cached;
            if (visiting.has(notebookId)) return null;
            const nb = notebookById.get(notebookId);
            if (!nb) return null;

            visiting.add(notebookId);
            const parentDir = nb.parentId
                ? resolveNotebookDir(nb.parentId, visiting)
                : null;
            visiting.delete(notebookId);

            const baseSegment = sanitizePathSegment(nb.name, "未命名文件夹");
            const prefix = parentDir ? `${parentDir}/` : "";
            const candidate = allocateUniquePath(
                usedNotebookDirs,
                prefix,
                baseSegment,
                "",
            );
            notebookDirById.set(notebookId, candidate);
            return candidate;
        };

        for (const nb of snapshot.notebooks) {
            resolveNotebookDir(nb.id);
        }

        const assetsByDoc = new Map<
            string,
            Map<string, typeof snapshot.assets[number]>
        >();
        for (const asset of snapshot.assets) {
            let map = assetsByDoc.get(asset.documentId);
            if (!map) {
                map = new Map();
                assetsByDoc.set(asset.documentId, map);
            }
            map.set(asset.id, asset);
        }

        for (const doc of snapshot.docs) {
            const nbDir = doc.notebookId
                ? notebookDirById.get(doc.notebookId)
                : undefined;
            const noteDir = nbDir ? `notes/${nbDir}/` : "notes/";
            const displayTitle = documentDisplayTitle(
                doc.title,
                doc.currentBody,
            );
            const safeTitle = sanitizePathSegment(displayTitle, "无标题文档");
            const notePath = allocateUniquePath(
                usedPaths,
                noteDir,
                safeTitle,
                ".md",
            );

            const docAssets = assetsByDoc.get(doc.id);
            let body = doc.currentBody;
            const unreferencedAttachments: Array<{
                name: string;
                relPath: string;
            }> = [];

            if (docAssets && docAssets.size > 0) {
                const referencedIds = documentAssetReferences(body);
                const rewrittenExtById = new Map<string, string>();

                const readAssetBytes = async (
                    asset: typeof snapshot.assets[number],
                ): Promise<Uint8Array | null> => {
                    if (
                        !this.#assetStore ||
                        !parseDocumentAssetFsFilename(asset.storageRef)
                    ) {
                        return null;
                    }
                    return await this.#assetStore.readBytes(asset.storageRef);
                };

                for (const assetId of referencedIds) {
                    const asset = docAssets.get(assetId);
                    if (!asset) continue;
                    const payload = await readAssetBytes(asset);
                    if (!payload) continue;
                    const ext = resolveExportAssetExtension(
                        asset.originalName,
                        asset.mimeType,
                    );
                    rewrittenExtById.set(assetId, ext);
                    const assetZipPath = `${noteDir}assets/${assetId}.${ext}`;
                    if (!usedPaths.has(assetZipPath.toLowerCase())) {
                        usedPaths.add(assetZipPath.toLowerCase());
                        zipFiles[assetZipPath] = [payload, { level: 0 }];
                    }
                }

                // Also export note-level attachments (`kind === 'file'`) not referenced in body.
                for (const asset of docAssets.values()) {
                    if (asset.kind !== "file" || referencedIds.has(asset.id)) {
                        continue;
                    }
                    const payload = await readAssetBytes(asset);
                    if (!payload) continue;
                    const ext = resolveExportAssetExtension(
                        asset.originalName,
                        asset.mimeType,
                    );
                    const assetZipPath = `${noteDir}assets/${asset.id}.${ext}`;
                    if (!usedPaths.has(assetZipPath.toLowerCase())) {
                        usedPaths.add(assetZipPath.toLowerCase());
                        zipFiles[assetZipPath] = [payload, { level: 0 }];
                    }
                    unreferencedAttachments.push({
                        name: asset.originalName,
                        relPath: `./assets/${asset.id}.${ext}`,
                    });
                }

                if (rewrittenExtById.size > 0) {
                    body = body.replace(
                        /asset:\/\/([A-Za-z0-9_-]+)/g,
                        (fullMatch, assetId: string) => {
                            const ext = rewrittenExtById.get(assetId);
                            if (!ext) return fullMatch;
                            return `./assets/${assetId}.${ext}`;
                        },
                    );
                }
            }

            if (unreferencedAttachments.length > 0) {
                const section = unreferencedAttachments
                    .map((att) =>
                        `- [${escapeMarkdownLinkLabel(att.name)}](${att.relPath})`
                    )
                    .join("\n");
                body = body.length > 0
                    ? `${body}\n\n## 附件\n\n${section}`
                    : `## 附件\n\n${section}`;
            }

            const explicitTitle = doc.title?.trim();
            const markdown = explicitTitle
                ? (body.length > 0
                    ? `# ${explicitTitle}\n\n${body}`
                    : `# ${explicitTitle}\n`)
                : body;

            zipFiles[notePath] = [encoder.encode(markdown), { level: 6 }];
        }

        // 3. conversations/<safe-filename>.md (main branch)
        const messagesByConv = new Map<
            string,
            Array<typeof snapshot.messages[number]>
        >();
        for (const msg of snapshot.messages) {
            const list = messagesByConv.get(msg.conversationId) ?? [];
            list.push(msg);
            messagesByConv.set(msg.conversationId, list);
        }

        for (const conv of snapshot.conversations) {
            const convMsgs = messagesByConv.get(conv.id) ?? [];
            const msgMap = new Map(convMsgs.map((m) => [m.id, m]));
            const branch: Array<typeof snapshot.messages[number]> = [];
            const visited = new Set<string>();

            let currId = conv.activeLeafMessageId ??
                (convMsgs.length > 0 ? convMsgs[convMsgs.length - 1].id : null);
            while (currId && !visited.has(currId)) {
                visited.add(currId);
                const msg = msgMap.get(currId);
                if (!msg) break;
                branch.unshift(msg);
                currId = msg.parentMessageId;
            }

            const msgsToExport = branch.length > 0 ? branch : convMsgs;
            const titleText = conv.title.trim() || "未命名对话";
            const mdLines: string[] = [`# ${titleText}`, ""];

            for (const msg of msgsToExport) {
                const roleName = msg.role === "user"
                    ? "User"
                    : msg.role === "assistant"
                    ? "Assistant"
                    : "System";
                mdLines.push(`## ${roleName}`, "", msg.content, "");
            }

            const safeConvTitle = sanitizePathSegment(titleText, "未命名对话");
            const convPath = allocateUniquePath(
                usedPaths,
                "conversations/",
                safeConvTitle,
                ".md",
            );
            zipFiles[convPath] = [
                encoder.encode(mdLines.join("\n")),
                { level: 6 },
            ];
        }

        return await new Promise<Uint8Array>((resolve, reject) => {
            fflate.zip(
                zipFiles,
                (error, output) => error ? reject(error) : resolve(output),
            );
        });
    }
}
