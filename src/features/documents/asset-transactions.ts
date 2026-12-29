import { createHash } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import { logger } from "@logger";
import type { DatabaseStore, SearchDatabase } from "../../db/database.ts";
import {
    documentAssetReclaims,
    documentAssets,
    documents,
} from "../../db/schema.ts";
import {
    DOCUMENT_MAX_ASSETS_PER_DOC,
    DOCUMENT_USER_ASSETS_QUOTA_BYTES,
    type DocumentAssetKind,
} from "../../shared/documents.ts";
import type { DocumentAssetStore } from "./asset-store.ts";
import { rewriteAssetReferences } from "./asset-references.ts";
import {
    DocumentLockedError,
    DocumentNotFoundError,
    DocumentValidationError,
} from "./errors.ts";
import { documentAssetReferences } from "./markdown.ts";
import type { DocumentTx } from "./operations.ts";
import { validateAsset, type UploadAssetInput } from "./asset-validation.ts";

type Db = SearchDatabase | DocumentTx;
type Asset = typeof documentAssets.$inferSelect;
type Pending = typeof documentAssetReclaims.$inferInsert;

export function assetScope(userId: string, documentId: string) {
    return and(
        eq(documentAssets.userId, userId),
        eq(documentAssets.documentId, documentId),
    );
}

function digest(bytes: Uint8Array) {
    return createHash("sha256").update(bytes).digest("hex");
}

async function verifiedBytes(
    store: DocumentAssetStore | undefined,
    row: Pick<Asset, "storageRef" | "sha256" | "byteSize">,
) {
    const bytes = await store?.readBytes(row.storageRef);
    return bytes &&
        bytes.byteLength === row.byteSize &&
        digest(bytes) === row.sha256
        ? bytes
        : null;
}

function assertSlotCount(count: number) {
    if (count > DOCUMENT_MAX_ASSETS_PER_DOC) {
        throw new DocumentValidationError(
            `单篇文档最多上传 ${DOCUMENT_MAX_ASSETS_PER_DOC} 个附件，请先移除其他附件`,
        );
    }
}

async function assertQuota(
    tx: DocumentTx,
    userId: string,
    documentId: string,
    kind: DocumentAssetKind,
    byteSize: number,
) {
    if (kind === "file") {
        const [current] = await tx
            .select({ count: sql<number>`count(*)` })
            .from(documentAssets)
            .where(
                and(
                    assetScope(userId, documentId),
                    eq(documentAssets.kind, "file"),
                    eq(documentAssets.detached, false),
                ),
            );
        assertSlotCount(current.count + 1);
    }
    const [usage] = await tx
        .select({
            bytes: sql<number>`coalesce(sum(${documentAssets.byteSize}), 0)`,
        })
        .from(documentAssets)
        .where(eq(documentAssets.userId, userId));
    const [pending] = await tx
        .select({
            bytes: sql<number>`coalesce(sum(${documentAssetReclaims.byteSize}), 0)`,
        })
        .from(documentAssetReclaims)
        .where(eq(documentAssetReclaims.userId, userId));
    if (
        usage.bytes + pending.bytes + byteSize >
        DOCUMENT_USER_ASSETS_QUOTA_BYTES
    ) {
        throw new DocumentValidationError(
            "文档附件总空间已超出 1 GB 配额，请清理无用附件后重试",
        );
    }
}

/** The caller owns the authorized target and commits its body in the same transaction. */
export class AssetWrites {
    private readonly store: DocumentAssetStore | undefined;
    private readonly staged: Pending[];

    constructor(store: DocumentAssetStore | undefined, staged: Pending[]) {
        this.store = store;
        this.staged = staged;
    }

    async put(
        tx: DocumentTx,
        userId: string,
        documentId: string,
        input: UploadAssetInput & { mounted?: boolean },
        now: number,
        id: string = crypto.randomUUID(),
        pasteKey?: string,
    ) {
        const meta = validateAsset(input);
        if (!this.store) throw new DocumentValidationError("附件存储不可用");
        const row = {
            ...meta,
            id,
            userId,
            documentId,
            createdAt: now,
            sha256: digest(input.bytes),
            mounted: pasteKey ? false : (input.mounted ?? true),
            detached: Boolean(pasteKey),
            pasteKey: pasteKey ?? null,
            pasteExpiresAt: pasteKey ? now + 86_400_000 : null,
            storageRef: `fs:${id}.bin`,
        };
        await assertQuota(tx, userId, documentId, meta.kind, meta.byteSize);
        // Acquire the database write lock before staging any bytes. The row
        // remains invisible until verification and the caller's commit.
        await tx.insert(documentAssets).values(row);
        this.staged.push({
            storageRef: row.storageRef,
            userId,
            byteSize: row.byteSize,
            createdAt: now,
        });
        const ref = await this.store.write(id, input.bytes);
        if (ref !== row.storageRef || !(await verifiedBytes(this.store, row))) {
            throw new DocumentValidationError("附件写入校验失败，请重试");
        }
        return row;
    }

    async copy(
        tx: DocumentTx,
        userId: string,
        sourceId: string,
        targetId: string,
        body: string,
        now: number,
        pasteVersion?: number,
    ) {
        const [source] = await tx
            .select({ locked: documents.isLocked })
            .from(documents)
            .where(
                and(
                    eq(documents.id, sourceId),
                    eq(documents.userId, userId),
                    isNull(documents.deletedAt),
                ),
            );
        if (!source) throw new DocumentNotFoundError();
        if (source.locked) throw new DocumentLockedError();
        const refs = documentAssetReferences(body);
        const rows = await tx
            .select()
            .from(documentAssets)
            .where(assetScope(userId, sourceId));
        const ids = new Map<string, string>();
        const operation =
            pasteVersion === undefined
                ? null
                : createHash("sha256")
                      .update(
                          JSON.stringify([
                              userId,
                              sourceId,
                              targetId,
                              pasteVersion,
                          ]),
                      )
                      .update(body)
                      .digest("hex");
        const existing = operation
            ? await tx
                  .select()
                  .from(documentAssets)
                  .where(assetScope(userId, targetId))
            : [];
        if (operation) {
            const current = existing.filter(
                (row) => !row.detached && row.kind === "file",
            ).length;
            assertSlotCount(
                current +
                    rows.filter(
                        (row) => row.kind === "file" && refs.has(row.id),
                    ).length,
            );
        }
        const leases = new Map(
            existing
                .filter(
                    (row) =>
                        row.pasteExpiresAt !== null && row.pasteExpiresAt > now,
                )
                .map((row) => [row.pasteKey, row]),
        );
        for (const row of rows) {
            if (!refs.has(row.id) && (operation || !row.mounted)) continue;
            if (row.pasteExpiresAt !== null && row.pasteExpiresAt <= now) {
                throw new DocumentValidationError("粘贴附件已过期，请重新复制");
            }
            const pasteKey = operation
                ? createHash("sha256")
                      .update(operation)
                      .update(row.id)
                      .digest("hex")
                : undefined;
            const lease = pasteKey && leases.get(pasteKey);
            if (lease) {
                if (!(await verifiedBytes(this.store, lease)))
                    throw new DocumentValidationError(
                        `暂存附件损坏：${row.originalName}`,
                    );
                ids.set(row.id, lease.id);
                continue;
            }
            const bytes = await verifiedBytes(this.store, row);
            if (!bytes)
                throw new DocumentValidationError(
                    `附件缺失或损坏：${row.originalName}`,
                );
            const asset = await this.put(
                tx,
                userId,
                targetId,
                { ...row, bytes },
                now,
                operation ? `paste-${crypto.randomUUID()}` : undefined,
                pasteKey,
            );
            if (refs.has(row.id)) ids.set(row.id, asset.id);
        }
        if (refs.size !== ids.size)
            throw new DocumentValidationError(
                "正文包含缺失或不属于源文档的附件",
            );
        return rewriteAssetReferences(body, ids);
    }
}

/** Scope includes COMMIT: neither a callback rejection nor a failed COMMIT can publish staged files. */
export async function withAssetWrites<T>(
    store: DocumentAssetStore | undefined,
    run: (writes: AssetWrites) => Promise<T>,
    database: DatabaseStore,
): Promise<T> {
    const execute = async () => {
        const staged: Pending[] = [];
        try {
            return await run(new AssetWrites(store, staged));
        } catch (error) {
            for (const entry of staged) {
                try {
                    await store?.remove(entry.storageRef);
                } catch {
                    try {
                        await database.run((db) =>
                            db.insert(documentAssetReclaims).values(entry),
                        );
                    } catch {
                        logger.warn(
                            "Uncommitted document asset pending startup sweep",
                        );
                    }
                }
            }
            throw error;
        }
    };
    return store ? await store.withLock(execute) : await execute();
}

function currentCount(rows: Asset[], refs: Set<string>) {
    return rows.reduce(
        (count, row) =>
            count +
            Number(row.kind === "file" && (row.mounted || refs.has(row.id))),
        0,
    );
}

export async function reconcileCurrentAssets(
    tx: DocumentTx,
    userId: string,
    id: string,
    body: string,
    previousBody = "",
    store?: DocumentAssetStore,
    now = Date.now(),
) {
    // Markdown character references can encode both the scheme and the ID.
    if (!/asset|&/.test(body) && !/asset|&/.test(previousBody)) return false;
    const scope = assetScope(userId, id);
    const rows = await tx.select().from(documentAssets).where(scope);
    let detachedAny = false;
    const refs = documentAssetReferences(body);
    assertSlotCount(currentCount(rows, refs));
    let known: Set<string> | undefined;
    for (const ref of refs) {
        if (!ref.startsWith("paste-")) continue;
        known ??= new Set(rows.map((row) => row.id));
        if (!known.has(ref)) {
            throw new DocumentValidationError("粘贴附件已过期，请重新复制");
        }
    }
    for (const row of rows) {
        const detached = !row.mounted && !refs.has(row.id);
        if (row.detached === detached) continue;
        detachedAny ||= detached;
        if (
            row.pasteExpiresAt !== null &&
            (row.pasteExpiresAt <= now || !(await verifiedBytes(store, row)))
        ) {
            throw new DocumentValidationError(
                `粘贴附件已过期或损坏，请重新复制：${row.originalName}`,
            );
        }
        await tx
            .update(documentAssets)
            .set({
                detached,
                // Like uploads, committed pastes survive undo until explicitly deleted.
                mounted: row.mounted || row.pasteExpiresAt !== null,
                pasteKey: null,
                pasteExpiresAt: null,
            })
            .where(and(scope, eq(documentAssets.id, row.id)));
    }
    return detachedAny;
}

/** Caller checks document ownership and the unlock grant before entering. */
export async function inspectHistoryAssets(
    db: Db,
    store: DocumentAssetStore | undefined,
    userId: string,
    id: string,
    currentBody: string | null,
    targetBody: string,
) {
    const rows = await db
        .select()
        .from(documentAssets)
        .where(assetScope(userId, id))
        .orderBy(documentAssets.id);
    const target = documentAssetReferences(targetBody);
    // Only restore protects the previous body and independent mounts.
    const needed = currentBody === null
        ? new Set<string>()
        : documentAssetReferences(currentBody);
    for (const ref of target) needed.add(ref);
    const missing: string[] = [];
    const fingerprint = createHash("sha256");
    for (const row of rows) {
        if (row.pasteExpiresAt !== null) continue;
        const required = needed.delete(row.id) ||
            (currentBody !== null && row.mounted);
        const available = !required || Boolean(await verifiedBytes(store, row));
        if (!available) missing.push(`${row.originalName} (${row.id})`);
        fingerprint.update(
            JSON.stringify([
                row.id,
                row.mounted,
                row.detached,
                row.sha256,
                row.byteSize,
                available,
            ]),
        );
    }
    missing.push(...needed);
    fingerprint.update(JSON.stringify(missing));
    const overLimit = currentCount(rows, target) > DOCUMENT_MAX_ASSETS_PER_DOC;
    return { missing, overLimit, fingerprint: fingerprint.digest("hex") };
}

export async function previewAssetCleanup(
    db: Db,
    userId: string,
    id: string,
    currentBody: string,
    versions: readonly { version: number; body: string }[],
    removeVersions: readonly number[],
    store?: DocumentAssetStore,
) {
    const rows = await db
        .select()
        .from(documentAssets)
        .where(and(assetScope(userId, id), eq(documentAssets.detached, true)))
        .orderBy(documentAssets.id);
    const files: { assetId: string; originalName: string; byteSize: number }[] =
        [];
    const state = createHash("sha256");
    let historyBytes = 0;
    let releaseBytes = 0;
    if (rows.length) {
        const keep = documentAssetReferences(currentBody);
        const removing = new Set<string>();
        for (const version of versions) {
            const refs = removeVersions.includes(version.version)
                ? removing
                : keep;
            for (const ref of documentAssetReferences(version.body))
                refs.add(ref);
        }
        for (const row of rows) {
            if (row.mounted) continue;
            if (keep.has(row.id) || removing.has(row.id))
                historyBytes += row.byteSize;
            if (keep.has(row.id) || !removing.has(row.id)) continue;
            files.push({
                assetId: row.id,
                originalName: row.originalName,
                byteSize: row.byteSize,
            });
            const bytes = await store?.readBytes(row.storageRef);
            state.update(
                JSON.stringify([row.id, bytes ? digest(bytes) : null]),
            );
            releaseBytes += bytes?.byteLength ?? 0;
        }
    }
    return {
        files,
        historyBytes,
        releaseBytes,
        assetFingerprint: state.digest("hex"),
    };
}
