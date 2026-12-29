import { and, eq, gte, isNull, lt, sql } from "drizzle-orm";
import type { AppDeps } from "../../serve/env.ts";
import type {
    DocumentImportOptions,
    DocumentImportPreview,
} from "../../shared/document-import.ts";
import {
    DOCUMENT_BODY_MAX_LENGTH,
    DOCUMENT_JSON_MAX_BYTES,
    DOCUMENT_MAX_ASSETS_PER_DOC,
    type DocumentOperationKind,
    DOCUMENT_USER_ASSETS_QUOTA_BYTES,
    type NotebookPath,
} from "../../shared/documents.ts";
import {
    computeDocumentMaterializedMetadata,
    syncDocumentRelations,
} from "../../db/m4-backfill.ts";
import {
    documentAssets,
    documentAssetReclaims,
    documentImportFolders,
    documentNotebooks,
    documentOperations,
    documents,
    documentVersions,
} from "../../db/schema.ts";
import {
    type AssetWrites,
    inspectHistoryAssets,
    reconcileCurrentAssets,
    validateAsset,
    withAssetWrites,
} from "../documents/assets.ts";
import {
    documentOperation,
    type DocumentTx,
    findDocumentReceipt,
    recordDocumentReceipt,
} from "../documents/operations.ts";
import { assertNotebookPath, notebookPath } from "../documents/notebooks.ts";
import {
    DocumentNotFoundError,
    DocumentPositionConflictError,
    DocumentValidationError,
} from "../documents/errors.ts";
import { ImportError, requireImport } from "./archive.ts";
import { digest } from "./package.ts";
import { commitOrder, fail, plan, render, type Source } from "./import-plan.ts";

interface Folder {
    id: string;
    name: string;
    parentId: string | null;
    sourceKey: string;
    revision: number;
}
interface Target {
    folders: Folder[];
    operation: {
        kind: DocumentOperationKind;
        requestId: string;
        fingerprint: string;
    };
    ids: Map<string, string>;
    overwrite?: {
        version: number;
        position: number;
        path: NotebookPath;
        fingerprint: string;
    };
}

function batchReceipts(userId: string, batchId: string) {
    // Request IDs have a fixed UUID prefix followed by "." and the path digest.
    return and(
        eq(documentOperations.userId, userId),
        eq(documentOperations.kind, "import"),
        gte(documentOperations.requestId, `${batchId}.`),
        lt(documentOperations.requestId, `${batchId}/`),
    );
}
function visible(userId: string) {
    return and(
        eq(documents.userId, userId),
        isNull(documents.deletedAt),
        eq(documents.isLocked, false),
    );
}

function checkBody(title: string | null, body: string) {
    requireImport(
        body.length <= DOCUMENT_BODY_MAX_LENGTH &&
            Buffer.byteLength(JSON.stringify({ title, body })) <=
                DOCUMENT_JSON_MAX_BYTES,
        "映射后正文或请求超过上限",
    );
}

function message(error: unknown) {
    return error instanceof ImportError ||
        error instanceof DocumentValidationError ||
        error instanceof DocumentNotFoundError ||
        error instanceof DocumentPositionConflictError
        ? error.message
        : "本组迁入失败，请重新预览后重试";
}

export class ImportSession {
    readonly preview: DocumentImportPreview;
    private readonly sources: Map<string, Source>;
    private readonly groups: Source[][];
    private readonly targets = new Map<Source, Target>();
    private root: NotebookPath = [];
    private running?: Promise<void>;
    private cancelled = false;

    private readonly deps: AppDeps;
    private readonly userId: string;

    constructor(
        deps: AppDeps,
        userId: string,
        options: DocumentImportOptions,
        entries: Map<string, Uint8Array>,
    ) {
        this.deps = deps;
        this.userId = userId;
        const parsed = plan(entries, options);
        this.preview = parsed.preview;
        this.preview.executed = false;
        this.sources = parsed.sources;
        this.groups = commitOrder(this.sources);
        for (const source of this.sources.values()) {
            const path = source.item.path;
            const file = entries.get(path);
            const operation = documentOperation(
                "import",
                `${options.batchId}.${digest(path)}`,
                {
                    path,
                    file: file && digest(file),
                    manifest: source.manifestDoc,
                    folders: source.folders,
                    mappings: [...source.urls],
                    assets: Array.from(source.assets, ([key, asset]) => [
                        key,
                        digest(asset.bytes),
                    ]),
                },
            );
            this.targets.set(source, {
                operation,
                folders: [],
                ids: new Map(),
            });
        }
    }

    async prepare() {
        const { userId, preview } = this;
        const { batchId, notebookId } = preview;
        let available = 0;
        await this.deps.store.read(async (db) => {
            this.root = await notebookPath(db, userId, notebookId);
            const notebooks = new Map(
                (
                    await db
                        .select()
                        .from(documentNotebooks)
                        .where(eq(documentNotebooks.userId, userId))
                ).map((row) => [row.id, row]),
            );
            preview.notebookPath = this.root
                .map(
                    ({ id }) =>
                        `${notebooks.get(id)?.name} (${id.slice(0, 8)})`,
                )
                .join(" / ");
            const prior = await db
                .select()
                .from(documentImportFolders)
                .where(
                    and(
                        eq(documentImportFolders.userId, userId),
                        eq(documentImportFolders.batchId, batchId),
                    ),
                );
            const mapped = new Map(prior.map((row) => [row.sourceKey, row]));
            const folders = new Map<string, Folder>();
            const docs = await db
                .select({
                    id: documents.id,
                    title: documents.displayTitle,
                    rawTitle: documents.title,
                    body: documents.currentBody,
                    version: documents.currentVersion,
                    notebookId: documents.notebookId,
                    position: documents.positionRevision,
                })
                .from(documents)
                .where(visible(userId));
            const byTitle = new Map<string, typeof docs>();
            const byBody = new Map<string, typeof docs>();
            for (const row of docs) {
                for (const [key, index] of [
                    [row.title, byTitle],
                    [row.body, byBody],
                ] as const) {
                    const matches = index.get(key) ?? [];
                    matches.push(row);
                    index.set(key, matches);
                }
            }
            const byId = new Map(docs.map((doc) => [doc.id, doc]));
            const [usage] = await db
                .select({
                    bytes: sql<number>`coalesce(sum(${documentAssets.byteSize}), 0)`,
                })
                .from(documentAssets)
                .where(eq(documentAssets.userId, userId));
            const [pending] = await db
                .select({
                    bytes: sql<number>`coalesce(sum(${documentAssetReclaims.byteSize}), 0)`,
                })
                .from(documentAssetReclaims)
                .where(eq(documentAssetReclaims.userId, userId));
            available =
                DOCUMENT_USER_ASSETS_QUOTA_BYTES - usage.bytes - pending.bytes;
            const committed = await db
                .select()
                .from(documentOperations)
                .where(batchReceipts(userId, batchId));
            const receipts = new Map(committed.map((r) => [r.requestId, r]));
            const protectedIds = new Set(committed.map((r) => r.documentId));
            // Resolve every prior target before rendering even the first link.
            for (const [source, { operation }] of this.targets) {
                const { item } = source;
                const receipt = receipts.get(operation.requestId);
                if (receipt && item.status !== "failed") {
                    if (receipt.fingerprint !== operation.fingerprint) {
                        item.status = "failed";
                        item.message = "已提交项的文件或映射已变化，请另开批次";
                        continue;
                    }
                    if (!byId.has(receipt.documentId)) {
                        item.status = "failed";
                        item.message = "已提交的文档不可用，不能重复迁入";
                        continue;
                    }
                    item.status = "success";
                    item.message = undefined;
                    item.targetId = receipt.documentId;
                    item.version = receipt.version;
                }
            }
            const chosen = new Map<string, Source>();
            const groups: NonNullable<DocumentImportPreview["conflictGroups"]> = [];
            preview.conflictGroups = groups;
            const indices = new Map<typeof docs, number>();
            function conflictGroup(matches: typeof docs, sameBody: boolean) {
                const cached = indices.get(matches);
                if (cached !== undefined) return cached;
                const index = groups.length;
                groups.push(
                    matches
                        .filter((doc) => !protectedIds.has(doc.id))
                        .map(({ id, title, version }) => ({
                            id,
                            title,
                            version,
                            sameBody,
                        })),
                );
                indices.set(matches, index);
                return index;
            }
            for (const [source, target] of this.targets) {
                const { item } = source;
                if (item.status !== "ready") continue;
                try {
                    for (const path of source.assets.keys())
                        target.ids.set(path, crypto.randomUUID());
                    source.body = render(source, this.sources, target.ids);
                    source.urls.clear();
                    checkBody(source.title, source.body);
                } catch (error) {
                    fail(item, message(error));
                    continue;
                }
                const bodies = byBody.get(source.body);
                const titles = byTitle.get(item.title);
                if (bodies || titles) {
                    item.conflictGroups = [];
                    if (bodies)
                        item.conflictGroups.push(conflictGroup(bodies, true));
                    if (titles)
                        item.conflictGroups.push(conflictGroup(titles, false));
                }
                if (item.action === "overwrite") {
                    if (protectedIds.has(item.targetId)) {
                        fail(item, "本批已提交的目标不可再次覆盖");
                        continue;
                    }
                    const doc = byId.get(item.targetId);
                    if (
                        !doc ||
                        (doc.title !== item.title && doc.body !== source.body)
                    ) {
                        fail(item, "覆盖目标不可用或内容已变，请重新选择");
                        continue;
                    }
                    const duplicate = chosen.get(item.targetId);
                    if (duplicate) {
                        fail(duplicate.item, "目标重复，请另存");
                        delete duplicate.item.review;
                        fail(item, "目标重复，请另存");
                        continue;
                    }
                    const assets = await inspectHistoryAssets(
                        db,
                        this.deps.documentAssets,
                        userId,
                        doc.id,
                        doc.body,
                        "",
                    );
                    if (assets.missing.length) {
                        fail(item, "目标文档的附件缺失，无法安全覆盖");
                        continue;
                    }
                    const current = await db
                        .select({
                            id: documentAssets.id,
                            name: documentAssets.originalName,
                            bytes: documentAssets.byteSize,
                            mounted: documentAssets.mounted,
                            kind: documentAssets.kind,
                        })
                        .from(documentAssets)
                        .where(
                            and(
                                eq(documentAssets.userId, userId),
                                eq(documentAssets.documentId, doc.id),
                                eq(documentAssets.detached, false),
                            ),
                        );
                    const retained = current.filter((a) => a.mounted);
                    let files = retained.filter(
                        (a) => a.kind === "file",
                    ).length;
                    const incoming = Array.from(
                        source.assets,
                        ([path, input]) => {
                            const meta = validateAsset(input);
                            if (meta.kind === "file") files++;
                            return {
                                id: target.ids.get(path)!,
                                name: meta.originalName,
                                bytes: meta.byteSize,
                            };
                        },
                    );
                    if (files > DOCUMENT_MAX_ASSETS_PER_DOC) {
                        fail(
                            item,
                            `覆盖后附件超过 ${DOCUMENT_MAX_ASSETS_PER_DOC} 个`,
                        );
                        continue;
                    }
                    item.review = {
                        before: {
                            title: doc.rawTitle,
                            body: doc.body,
                            assets: current,
                        },
                        after: {
                            title: source.title,
                            body: source.body,
                            assets: [...retained, ...incoming],
                        },
                    };
                    target.overwrite = {
                        version: doc.version,
                        position: doc.position,
                        path: await notebookPath(db, userId, doc.notebookId),
                        fingerprint: assets.fingerprint,
                    };
                    item.version = doc.version;
                    item.directory = target.overwrite.path
                        .map(({ id }) => notebooks.get(id)?.name)
                        .join(" / ");
                } else {
                    if (this.root.length + source.folders.length > 2)
                        fail(item, "目标目录超过两层，请改选上级目录");
                    let parentId = notebookId;
                    for (const folder of source.folders) {
                        const sourceKey = digest(
                            JSON.stringify([notebookId, folder.id]),
                        );
                        let entry = folders.get(sourceKey);
                        if (!entry) {
                            const old = mapped.get(sourceKey);
                            const row = old && notebooks.get(old.targetId);
                            const reuse =
                                row &&
                                row.parentId === parentId &&
                                row.name === folder.name;
                            entry = {
                                id: reuse ? row.id : crypto.randomUUID(),
                                name: folder.name,
                                parentId,
                                revision: reuse ? row.hierarchyRevision : 1,
                                sourceKey,
                            };
                            if (
                                old &&
                                (!reuse ||
                                    old.hierarchyRevision !== entry.revision)
                            )
                                preview.warnings.push(
                                    `目录已变化，请核对新位置：${item.directory}`,
                                );
                            folders.set(sourceKey, entry);
                        }
                        target.folders.push(entry);
                        parentId = entry.id;
                    }
                }
                chosen.set(item.targetId, source);
            }
        });
        for (const group of this.groups) {
            let required = 0;
            for (const source of group) {
                if (source.item.status !== "ready") continue;
                for (const asset of source.assets.values())
                    required += asset.bytes.byteLength;
            }
            if (required > available)
                for (const s of group) fail(s.item, "本组所需账户附件空间不足");
            if (
                group.some(
                    (s) =>
                        s.item.status === "failed" ||
                        s.item.status === "skipped" ||
                        s.item.dependencies.some((path) =>
                            ["failed", "skipped"].includes(
                                this.sources.get(path)!.item.status,
                            ),
                        ),
                )
            ) {
                for (const s of group)
                    fail(
                        s.item,
                        "依赖文档缺失、失败或已跳过，请调整后重新预览",
                    );
            }
            for (const { item } of group)
                if (item.status !== "ready") delete item.review;
        }
        return this.result();
    }

    get executing() {
        return !!this.running && !this.preview.executed;
    }

    cancel() {
        this.cancelled = true;
    }

    async result(): Promise<DocumentImportPreview> {
        const execution = this.running;
        if (execution) await execution;
        const rows = await this.deps.store.read((db) =>
            db
                .select({ id: documents.id, version: documents.currentVersion })
                .from(documents)
                .where(visible(this.userId)),
        );
        // Execution may have started during the authorization read. Never
        // publish a partial commit or mark its pending items as unsubmitted.
        if (this.running !== execution) return this.result();
        const versions = new Map(rows.map(({ id, version }) => [id, version]));
        const groups = this.preview.conflictGroups ?? [];
        for (const [index, matches] of groups.entries()) {
            groups[index] = matches.filter(
                (match) => versions.get(match.id) === match.version,
            );
        }
        for (const item of this.preview.items) {
            if (
                ((item.status === "success" || item.action === "overwrite") &&
                    !versions.has(item.targetId)) ||
                (item.review && versions.get(item.targetId) !== item.version)
            ) {
                item.status = "failed";
                item.message = "目标文档不可用或已变化，请重新预览核对回执";
                delete item.version;
                delete item.review;
                item.directory = "";
            }
        }
        return this.preview;
    }

    execute() {
        this.running ??= this.run();
        return this.result();
    }

    private async run() {
        for (const group of this.groups) {
            const pending = group.filter((s) => s.item.status === "ready");
            if (!pending.length) continue;
            if (this.cancelled) {
                for (const { item } of pending) fail(item, "迁入已取消");
                continue;
            }
            try {
                const now = this.deps.now?.() ?? Date.now();
                await withAssetWrites(
                    this.deps.documentAssets,
                    (writes) =>
                        this.deps.store.run((db) =>
                            db.transaction(async (tx) => {
                                await assertNotebookPath(
                                    tx,
                                    this.userId,
                                    this.preview.notebookId,
                                    this.root,
                                );
                                for (const source of pending) {
                                    for (const path of source.item
                                        .dependencies) {
                                        const dep = this.sources.get(path)!;
                                        if (pending.includes(dep)) continue;
                                        requireImport(
                                            dep.item.status === "success",
                                            "依赖文档尚未成功",
                                        );
                                        const [row] = await tx
                                            .select({ id: documents.id })
                                            .from(documents)
                                            .where(
                                                and(
                                                    visible(this.userId),
                                                    eq(
                                                        documents.id,
                                                        dep.item.targetId,
                                                    ),
                                                ),
                                            );
                                        requireImport(
                                            row,
                                            "依赖文档已删除或不可用",
                                        );
                                    }
                                    await this.publish(tx, writes, source, now);
                                }
                                requireImport(!this.cancelled, "迁入已取消");
                            }),
                        ),
                    this.deps.store,
                );
                for (const { item } of pending) {
                    item.status = "success";
                    item.version = (item.version ?? 0) + 1;
                    this.deps.documentEvents?.emit(this.userId, {
                        documentId: item.targetId,
                        version: item.version,
                        updatedAt: now,
                    });
                }
            } catch (error) {
                for (const { item } of pending) fail(item, message(error));
            }
        }
        for (const source of this.sources.values()) {
            delete source.item.review;
            source.assets.clear();
            source.body = "";
            source.urls.clear();
        }
        this.targets.clear();
        this.preview.executed = true;
    }

    private async ensureFolder(tx: DocumentTx, folder: Folder, now: number) {
        const { userId } = this;
        const { batchId } = this.preview;
        const { id, parentId, sourceKey, name, revision } = folder;
        const [existing] = await tx
            .select()
            .from(documentNotebooks)
            .where(
                and(
                    eq(documentNotebooks.userId, userId),
                    eq(documentNotebooks.id, id),
                ),
            );
        if (existing) {
            requireImport(
                existing.parentId === parentId &&
                    existing.hierarchyRevision === revision &&
                    existing.name === name,
                "目录已变化，请重新预览",
            );
            return;
        }
        const [mapping] = await tx
            .select()
            .from(documentImportFolders)
            .where(
                and(
                    eq(documentImportFolders.userId, userId),
                    eq(documentImportFolders.batchId, batchId),
                    eq(documentImportFolders.sourceKey, sourceKey),
                ),
            );
        requireImport(mapping?.targetId !== id, "目录已删除，请重新预览");
        await tx.insert(documentNotebooks).values({
            id,
            parentId,
            name,
            userId,
            createdAt: now,
            updatedAt: now,
        });
        await tx
            .insert(documentImportFolders)
            .values({
                userId,
                batchId,
                sourceKey,
                targetId: id,
                hierarchyRevision: revision,
            })
            .onConflictDoUpdate({
                target: [
                    documentImportFolders.userId,
                    documentImportFolders.batchId,
                    documentImportFolders.sourceKey,
                ],
                set: { targetId: id, hierarchyRevision: revision },
            });
    }

    private async publish(
        tx: DocumentTx,
        writes: AssetWrites,
        source: Source,
        now: number,
    ) {
        const { userId } = this;
        const { title, item } = source;
        const { targetId: id } = item;
        const { operation, folders, overwrite, ids } =
            this.targets.get(source)!;
        requireImport(
            !(await findDocumentReceipt(tx, userId, {
                kind: "import",
                requestId: operation.requestId,
            })),
            "本项已提交，请重新预览核对结果",
        );
        const version = (overwrite?.version ?? 0) + 1;
        const where = and(
            visible(userId),
            eq(documents.id, id),
            eq(documents.currentVersion, overwrite?.version ?? 1),
        );
        let previous = "";
        if (overwrite) {
            const [committed] = await tx
                .select({ id: documentOperations.documentId })
                .from(documentOperations)
                .where(
                    and(
                        batchReceipts(userId, this.preview.batchId),
                        eq(documentOperations.documentId, id),
                    ),
                )
                .limit(1);
            requireImport(!committed, "本批已提交的目标不可再次覆盖");
            const [doc] = await tx.select().from(documents).where(where);
            requireImport(
                doc && doc.positionRevision === overwrite.position,
                "目标版本或位置已变化，请重新预览",
            );
            await assertNotebookPath(
                tx,
                userId,
                doc.notebookId,
                overwrite.path,
            );
            previous = doc.currentBody;
            const assets = await inspectHistoryAssets(
                tx,
                this.deps.documentAssets,
                userId,
                id,
                previous,
                "",
            );
            requireImport(
                assets.fingerprint === overwrite.fingerprint,
                "目标附件已变化，请重新预览",
            );
            const protectedRows = await tx
                .update(documentVersions)
                .set({ protected: true })
                .where(
                    and(
                        eq(documentVersions.userId, userId),
                        eq(documentVersions.documentId, id),
                        eq(documentVersions.version, doc.currentVersion),
                    ),
                )
                .returning({ id: documentVersions.id });
            if (!protectedRows.length)
                await tx.insert(documentVersions).values({
                    id: crypto.randomUUID(),
                    documentId: id,
                    userId,
                    version: doc.currentVersion,
                    body: previous,
                    title: doc.title,
                    source: doc.contentSource,
                    protected: true,
                    reason: "system",
                    createdAt: doc.updatedAt,
                });
            await reconcileCurrentAssets(tx, userId, id, "", previous);
        } else {
            for (const folder of folders)
                await this.ensureFolder(tx, folder, now);
            const notebookId = folders.at(-1)?.id ?? this.preview.notebookId;
            await tx.insert(documents).values({
                id,
                userId,
                notebookId,
                createdAt: now,
                updatedAt: now,
            });
        }
        for (const [path, input] of source.assets)
            await writes.put(tx, userId, id, input, now, ids.get(path)!);
        const body = source.body;
        const { tags, links, ...metadata } =
            computeDocumentMaterializedMetadata(title, body);
        const updated = await tx
            .update(documents)
            .set({
                ...metadata,
                metaSynced: 1,
                title,
                currentBody: body,
                currentVersion: version,
                updatedAt: now,
                contentSource: "manual",
            })
            .where(where)
            .returning({ id: documents.id });
        requireImport(updated.length, "文档已变化，请重新预览");
        await syncDocumentRelations(tx, id, userId, { tags, links });
        await reconcileCurrentAssets(tx, userId, id, body, previous);
        await tx.insert(documentVersions).values({
            id: crypto.randomUUID(),
            documentId: id,
            userId,
            title,
            body,
            version,
            reason: "snapshot",
            source: "manual",
            createdAt: now,
        });
        await recordDocumentReceipt(
            tx,
            userId,
            operation,
            { id, version },
            now,
        );
    }
}
