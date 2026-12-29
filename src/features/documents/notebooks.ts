import { and, asc, eq, isNull, max, ne, sql } from "drizzle-orm";
import type { DatabaseStore, SearchDatabase } from "../../db/database.ts";
import { documentNotebooks, documents } from "../../db/schema.ts";
import type {
    DocumentNotebookDto,
    NotebookPath,
} from "../../shared/documents.ts";
import {
    DocumentNotFoundError,
    DocumentPositionConflictError,
    DocumentValidationError,
} from "./errors.ts";

export interface CreateNotebookInput {
    name: string;
    parentId?: string | null;
}

export interface MoveNotebookPosition {
    sourcePath: NotebookPath;
    targetPath: NotebookPath;
    anchorRevision?: number;
    beforeId?: string;
    afterId?: string;
}

type DbTx = Parameters<Parameters<SearchDatabase["transaction"]>[0]>[0];
type DbHandle = SearchDatabase | DbTx;
type NotebookRow = typeof documentNotebooks.$inferSelect;

function notebookWhere(userId: string, id: string) {
    return and(
        eq(documentNotebooks.id, id),
        eq(documentNotebooks.userId, userId),
    );
}

export async function notebookPath(
    db: DbHandle,
    userId: string,
    notebookId: string | null,
): Promise<NotebookPath> {
    const path: NotebookPath = [];
    while (notebookId !== null) {
        const [node] = await db
            .select({
                id: documentNotebooks.id,
                parentId: documentNotebooks.parentId,
                hierarchyRevision: documentNotebooks.hierarchyRevision,
            })
            .from(documentNotebooks)
            .where(notebookWhere(userId, notebookId))
            .limit(1);
        if (!node) throw new DocumentNotFoundError("文件夹不存在");
        if (path.length >= 2) throw new DocumentPositionConflictError();
        path.unshift({
            id: node.id,
            hierarchyRevision: node.hierarchyRevision,
        });
        notebookId = node.parentId;
    }
    return path;
}

export async function assertNotebookPath(
    db: DbHandle,
    userId: string,
    notebookId: string | null,
    path: NotebookPath,
): Promise<void> {
    const actual = await notebookPath(db, userId, notebookId);
    if (
        actual.length !== path.length ||
        actual.some(
            (node, i) =>
                node.id !== path[i].id ||
                node.hierarchyRevision !== path[i].hierarchyRevision,
        )
    )
        throw new DocumentPositionConflictError(
            "文件夹已变化，请刷新后重新确认",
        );
}

export class DocumentNotebooksService {
    private readonly store: DatabaseStore;
    private readonly now: () => number;

    constructor(
        store: DatabaseStore,
        now: () => number = Date.now,
    ) {
        this.store = store;
        this.now = now;
    }

    #tx<T>(fn: (tx: DbTx) => Promise<T>): Promise<T> {
        return this.store.run((db) => db.transaction(fn));
    }

    #toDto(row: NotebookRow): DocumentNotebookDto {
        return {
            id: row.id,
            hierarchyRevision: row.hierarchyRevision,
            parentId: row.parentId,
            name: row.name,
            sortOrder: row.sortOrder,
            createdAt: row.createdAt,
            updatedAt: row.updatedAt,
        };
    }

    #requireName(name: string): string {
        const trimmed = name.trim();
        if (trimmed.length === 0) {
            throw new DocumentValidationError("文件夹名称不能为空");
        }
        return trimmed;
    }

    #parentScope(parentId: string | null) {
        return parentId === null
            ? isNull(documentNotebooks.parentId)
            : eq(documentNotebooks.parentId, parentId);
    }

    async #requireNotebook(
        tx: DbHandle,
        userId: string,
        id: string,
        message = "文件夹不存在",
    ): Promise<NotebookRow> {
        // 404 hiding for foreign owner or nonexistent notebook
        const [row] = await tx
            .select()
            .from(documentNotebooks)
            .where(notebookWhere(userId, id))
            .limit(1)
            .all();
        if (!row) throw new DocumentNotFoundError(message);
        return row;
    }

    async #requireParentNotebook(
        tx: DbHandle,
        userId: string,
        parentId: string,
        enforceRoot = true,
    ): Promise<NotebookRow> {
        const parent = await this.#requireNotebook(
            tx,
            userId,
            parentId,
            "上级文件夹不存在",
        );
        // Root depth 0, child 1, reject depth >= 2
        if (enforceRoot && parent.parentId !== null) {
            throw new DocumentValidationError("不支持嵌套超过两层");
        }
        return parent;
    }

    async #nextSortOrder(
        tx: DbHandle,
        userId: string,
        parentId: string | null,
        excludeId?: string,
    ): Promise<number> {
        const [maxRow] = await tx
            .select({ maxOrder: max(documentNotebooks.sortOrder) })
            .from(documentNotebooks)
            .where(
                and(
                    eq(documentNotebooks.userId, userId),
                    this.#parentScope(parentId),
                    excludeId ? ne(documentNotebooks.id, excludeId) : undefined,
                ),
            )
            .all();
        return (maxRow?.maxOrder ?? -1) + 1;
    }

    async list(userId: string): Promise<DocumentNotebookDto[]> {
        return await this.store.run(async (db) => {
            const rows = await db
                .select()
                .from(documentNotebooks)
                .where(eq(documentNotebooks.userId, userId))
                .all();

            const roots: DocumentNotebookDto[] = [];
            const childrenByParent = new Map<string, DocumentNotebookDto[]>();
            for (const row of rows) {
                const dto = this.#toDto(row);
                if (dto.parentId === null) {
                    roots.push(dto);
                } else {
                    const list = childrenByParent.get(dto.parentId) ?? [];
                    list.push(dto);
                    childrenByParent.set(dto.parentId, list);
                }
            }

            const sortFn = (a: DocumentNotebookDto, b: DocumentNotebookDto) =>
                a.sortOrder - b.sortOrder || a.id.localeCompare(b.id);
            roots.sort(sortFn);
            for (const children of childrenByParent.values()) {
                children.sort(sortFn);
            }

            const result: DocumentNotebookDto[] = [];
            const rootIds = new Set<string>();
            for (const root of roots) {
                rootIds.add(root.id);
                result.push(root);
                const children = childrenByParent.get(root.id);
                if (children) result.push(...children);
            }
            for (const [parentId, children] of childrenByParent.entries()) {
                if (!rootIds.has(parentId)) result.push(...children);
            }
            return result;
        });
    }

    async create(
        userId: string,
        input: CreateNotebookInput,
    ): Promise<DocumentNotebookDto> {
        const name = this.#requireName(input.name);
        const parentId = input.parentId ?? null;

        return await this.#tx(async (tx) => {
            if (parentId !== null) {
                await this.#requireParentNotebook(tx, userId, parentId);
            }
            const currentTime = this.now();
            const row: NotebookRow = {
                id: crypto.randomUUID(),
                hierarchyRevision: 1,
                userId,
                parentId,
                name,
                sortOrder: await this.#nextSortOrder(tx, userId, parentId),
                createdAt: currentTime,
                updatedAt: currentTime,
            };
            await tx.insert(documentNotebooks).values(row);
            return this.#toDto(row);
        });
    }

    async rename(
        userId: string,
        id: string,
        name: string,
    ): Promise<DocumentNotebookDto> {
        const trimmedName = this.#requireName(name);

        return await this.#tx(async (tx) => {
            const target = await this.#requireNotebook(tx, userId, id);
            const currentTime = this.now();
            await tx
                .update(documentNotebooks)
                .set({
                    name: trimmedName,
                    updatedAt: currentTime,
                    hierarchyRevision: target.hierarchyRevision + 1,
                })
                .where(notebookWhere(userId, id))
                .run();
            return this.#toDto({
                ...target,
                name: trimmedName,
                hierarchyRevision: target.hierarchyRevision + 1,
                updatedAt: currentTime,
            });
        });
    }

    async move(
        userId: string,
        id: string,
        parentId: string | null,
        position: MoveNotebookPosition,
    ): Promise<DocumentNotebookDto> {
        return await this.#tx(async (tx) => {
            const target = await this.#requireNotebook(tx, userId, id);
            if (parentId === id) {
                throw new DocumentValidationError("不能将文件夹移动到自身");
            }
            if (
                position.beforeId !== undefined &&
                position.afterId !== undefined
            ) {
                throw new DocumentValidationError("不能同时指定前后位置");
            }
            const anchorId = position.beforeId ?? position.afterId;
            if (anchorId === id) {
                throw new DocumentValidationError("不能相对自身排序");
            }

            if (parentId !== null) {
                await this.#requireParentNotebook(tx, userId, parentId);
                // If root has children, it cannot be moved to non-root
                const children = await tx
                    .select({ id: documentNotebooks.id })
                    .from(documentNotebooks)
                    .where(
                        and(
                            eq(documentNotebooks.parentId, id),
                            eq(documentNotebooks.userId, userId),
                        ),
                    )
                    .limit(1)
                    .all();
                if (children.length > 0) {
                    throw new DocumentValidationError(
                        "包含子文件夹的文件夹不能再移入其他文件夹",
                    );
                }
            }

            const siblings = await tx
                .select()
                .from(documentNotebooks)
                .where(
                    and(
                        eq(documentNotebooks.userId, userId),
                        this.#parentScope(parentId),
                        ne(documentNotebooks.id, id),
                    ),
                )
                .orderBy(
                    asc(documentNotebooks.sortOrder),
                    asc(documentNotebooks.id),
                )
                .all();

            let insertAt = siblings.length;
            if (anchorId !== undefined) {
                const anchor = await this.#requireNotebook(
                    tx,
                    userId,
                    anchorId,
                );
                if (anchor.hierarchyRevision !== position.anchorRevision)
                    throw new DocumentPositionConflictError();
                const index = siblings.findIndex((s) => s.id === anchorId);
                if (index < 0) {
                    throw new DocumentValidationError("排序目标不属于目标层级");
                }
                insertAt = index + (position.afterId !== undefined ? 1 : 0);
            }

            await assertNotebookPath(tx, userId, id, position.sourcePath);
            await assertNotebookPath(tx, userId, parentId, position.targetPath);
            siblings.splice(insertAt, 0, target);
            const currentTime = this.now();
            for (let i = 0; i < siblings.length; i++) {
                await tx
                    .update(documentNotebooks)
                    .set({
                        parentId,
                        sortOrder: i,
                        updatedAt: currentTime,
                        hierarchyRevision:
                            siblings[i].id === id
                                ? target.hierarchyRevision + 1
                                : undefined,
                    })
                    .where(notebookWhere(userId, siblings[i].id))
                    .run();
            }

            return this.#toDto({
                ...target,
                parentId,
                sortOrder: insertAt,
                hierarchyRevision: target.hierarchyRevision + 1,
                updatedAt: currentTime,
            });
        });
    }

    async reorder(
        userId: string,
        parentId: string | null,
        ids: readonly string[],
        expected: { targetPath: NotebookPath; revisions: NotebookPath },
    ): Promise<DocumentNotebookDto[]> {
        return await this.#tx(async (tx) => {
            if (parentId !== null) {
                await this.#requireParentNotebook(tx, userId, parentId, false);
            }
            if (new Set(ids).size !== ids.length) {
                throw new DocumentValidationError(
                    "排序列表中存在重复文件夹 ID",
                );
            }

            const siblings = await tx
                .select()
                .from(documentNotebooks)
                .where(
                    and(
                        eq(documentNotebooks.userId, userId),
                        this.#parentScope(parentId),
                    ),
                )
                .all();

            if (ids.length !== siblings.length) {
                throw new DocumentValidationError(
                    "排序列表必须精确包含该层级的全部文件夹",
                );
            }

            const siblingMap = new Map(siblings.map((s) => [s.id, s]));
            for (const id of ids) {
                if (!siblingMap.has(id)) {
                    throw new DocumentValidationError(
                        "排序列表中包含不属于当前层级的文件夹 ID",
                    );
                }
            }

            const currentTime = this.now();
            await assertNotebookPath(tx, userId, parentId, expected.targetPath);
            const revisions = new Map(
                expected.revisions.map((item) => [
                    item.id,
                    item.hierarchyRevision,
                ]),
            );
            if (
                siblings.some(
                    (row) => row.hierarchyRevision !== revisions.get(row.id),
                )
            ) {
                throw new DocumentPositionConflictError();
            }
            const result: DocumentNotebookDto[] = [];
            for (let i = 0; i < ids.length; i++) {
                const sibling = siblingMap.get(ids[i])!;
                await tx
                    .update(documentNotebooks)
                    .set({
                        sortOrder: i,
                        updatedAt: currentTime,
                        hierarchyRevision: sibling.hierarchyRevision + 1,
                    })
                    .where(notebookWhere(userId, sibling.id))
                    .run();
                result.push(
                    this.#toDto({
                        ...sibling,
                        hierarchyRevision: sibling.hierarchyRevision + 1,
                        sortOrder: i,
                        updatedAt: currentTime,
                    }),
                );
            }
            return result;
        });
    }

    async delete(userId: string, id: string): Promise<void> {
        return await this.#tx(async (tx) => {
            const target = await this.#requireNotebook(tx, userId, id);

            // Append detached documents in their existing scope order, including trash.
            const [rootMax] = await tx
                .select({ maxOrder: max(documents.sortOrder) })
                .from(documents)
                .where(
                    and(
                        eq(documents.userId, userId),
                        isNull(documents.notebookId),
                    ),
                )
                .all();
            const detached = await tx
                .select({ id: documents.id })
                .from(documents)
                .where(
                    and(
                        eq(documents.notebookId, id),
                        eq(documents.userId, userId),
                    ),
                )
                .orderBy(asc(documents.sortOrder), asc(documents.id))
                .all();

            let nextDocumentOrder = (rootMax?.maxOrder ?? -1) + 1;
            for (const document of detached) {
                await tx
                    .update(documents)
                    .set({
                        notebookId: null,
                        sortOrder: nextDocumentOrder++,
                        positionRevision: sql`${documents.positionRevision} + 1`,
                    })
                    .where(
                        and(
                            eq(documents.id, document.id),
                            eq(documents.userId, userId),
                        ),
                    )
                    .run();
            }

            // 2. If target is root, promote its children to root
            if (target.parentId === null) {
                const children = await tx
                    .select()
                    .from(documentNotebooks)
                    .where(
                        and(
                            eq(documentNotebooks.parentId, id),
                            eq(documentNotebooks.userId, userId),
                        ),
                    )
                    .orderBy(
                        asc(documentNotebooks.sortOrder),
                        asc(documentNotebooks.id),
                    )
                    .all();

                if (children.length > 0) {
                    let nextSortOrder = await this.#nextSortOrder(
                        tx,
                        userId,
                        null,
                        id,
                    );
                    const currentTime = this.now();
                    for (const child of children) {
                        await tx
                            .update(documentNotebooks)
                            .set({
                                parentId: null,
                                sortOrder: nextSortOrder++,
                                hierarchyRevision: child.hierarchyRevision + 1,
                                updatedAt: currentTime,
                            })
                            .where(notebookWhere(userId, child.id))
                            .run();
                    }
                }
            }

            // 3. Delete target notebook
            await tx
                .delete(documentNotebooks)
                .where(notebookWhere(userId, id))
                .run();
        });
    }
}
