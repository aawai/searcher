import { and, asc, desc, eq, isNull, max, sql } from "drizzle-orm";
import type { DatabaseStore, SearchDatabase } from "../../db/database.ts";
import { preferences, webappGroups, webapps } from "../../db/schema.ts";

export type WebAppIconSource = "website" | "upload" | "url" | "ai" | "default";
export type WebAppOpenMode = "global" | "current" | "new_tab";

export interface WebAppDto {
    id: string;
    userId: string;
    name: string;
    url: string;
    groupId: string | null;
    iconAssetId: string | null;
    iconSource: WebAppIconSource;
    sortOrder: number;
    isHomeFixed: boolean;
    openMode: WebAppOpenMode;
    deletedAt?: number | null;
    createdAt: number;
    updatedAt: number;
}

export type WebAppFolderSize = "small" | "large";

export interface WebAppGroupDto {
    id: string;
    userId: string;
    name: string;
    sortOrder: number;
    isHomeFixed: boolean;
    folderSize: WebAppFolderSize;
    createdAt: number;
    updatedAt: number;
}

export interface CreateWebAppInput {
    name: string;
    url: string;
    groupId?: string | null;
    iconAssetId?: string | null;
    iconSource?: WebAppIconSource;
    sortOrder?: number;
    isHomeFixed?: boolean;
    openMode?: WebAppOpenMode;
}

export type UpdateWebAppInput = Partial<CreateWebAppInput>;

export class WebAppNotFoundError extends Error {
    constructor(message = "应用不存在") {
        super(message);
        this.name = "WebAppNotFoundError";
    }
}

export class WebAppGroupNotFoundError extends Error {
    constructor(message = "文件夹不存在") {
        super(message);
        this.name = "WebAppGroupNotFoundError";
    }
}

export function normalizeWebAppUrl(rawUrl: string): string {
    const trimmed = rawUrl.trim();
    const candidate = /^https?:\/\//i.test(trimmed)
        ? trimmed
        : `https://${trimmed}`;

    let parsed: URL;
    try {
        parsed = new URL(candidate);
    } catch {
        throw new Error("无效的URL格式");
    }

    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new Error("仅支持HTTP或HTTPS协议");
    }
    if (
        (parsed.protocol === "http:" && parsed.port === "80") ||
        (parsed.protocol === "https:" && parsed.port === "443")
    ) {
        parsed.port = "";
    }
    if (parsed.pathname === "") parsed.pathname = "/";
    return parsed.toString();
}

async function unpinWebAppFromDock(
    db: SearchDatabase,
    userId: string,
    appId: string,
): Promise<void> {
    const [row] = await db
        .select({ dock: preferences.dock })
        .from(preferences)
        .where(eq(preferences.userId, userId))
        .limit(1)
        .all();
    if (!row?.dock) return;
    try {
        const parsed = JSON.parse(row.dock);
        if (
            parsed && Array.isArray(parsed.appIds) &&
            parsed.appIds.includes(appId)
        ) {
            parsed.appIds = parsed.appIds.filter((id: unknown) => id !== appId);
            await db
                .update(preferences)
                .set({ dock: JSON.stringify(parsed) })
                .where(eq(preferences.userId, userId))
                .run();
        }
    } catch (e) {
        if (e instanceof SyntaxError) return;
        throw e;
    }
}

export class BookmarksService {
    constructor(
        private readonly store: DatabaseStore,
        private readonly now: () => number = () => Date.now(),
    ) {}

    private toWebAppDto(row: typeof webapps.$inferSelect): WebAppDto {
        return {
            ...row,
            iconSource: row.iconSource as WebAppIconSource,
            openMode: row.openMode as WebAppOpenMode,
        };
    }

    private async requireWebApp(
        db: SearchDatabase,
        userId: string,
        id: string,
        liveOnly = true,
    ): Promise<typeof webapps.$inferSelect> {
        const [row] = await db
            .select()
            .from(webapps)
            .where(and(
                eq(webapps.id, id),
                eq(webapps.userId, userId),
                liveOnly ? isNull(webapps.deletedAt) : undefined,
            ))
            .limit(1)
            .all();
        if (!row) throw new WebAppNotFoundError();
        return row;
    }

    private async requireGroup(
        db: SearchDatabase,
        userId: string,
        id: string,
    ): Promise<typeof webappGroups.$inferSelect> {
        const [row] = await db
            .select()
            .from(webappGroups)
            .where(
                and(eq(webappGroups.id, id), eq(webappGroups.userId, userId)),
            )
            .limit(1)
            .all();
        if (!row) throw new WebAppGroupNotFoundError();
        return row;
    }

    private async nextWebAppSortOrder(
        db: SearchDatabase,
        userId: string,
    ): Promise<number> {
        const [row] = await db
            .select({ maxOrder: max(webapps.sortOrder) })
            .from(webapps)
            .where(and(eq(webapps.userId, userId), isNull(webapps.deletedAt)))
            .all();
        return (row?.maxOrder ?? -1) + 1;
    }

    private async withImmediateTx<T>(
        fn: (db: SearchDatabase) => Promise<T>,
    ): Promise<T> {
        return await this.store.run(async (db) => {
            await db.run(sql`BEGIN IMMEDIATE`);
            try {
                const result = await fn(db);
                await db.run(sql`COMMIT`);
                return result;
            } catch (error) {
                try {
                    await db.run(sql`ROLLBACK`);
                } catch {
                    // Ignore rollback error if database already rolled back
                }
                throw error;
            }
        });
    }

    async listWebApps(
        userId: string,
        options: {
            includeDeleted?: boolean;
            groupId?: string | null;
        } = {},
    ): Promise<WebAppDto[]> {
        return await this.store.run(async (db) => {
            const conditions = [eq(webapps.userId, userId)];
            if (!options.includeDeleted) {
                conditions.push(isNull(webapps.deletedAt));
            }
            if (options.groupId !== undefined) {
                conditions.push(
                    options.groupId === null
                        ? isNull(webapps.groupId)
                        : eq(webapps.groupId, options.groupId),
                );
            }

            const rows = await db
                .select()
                .from(webapps)
                .where(and(...conditions))
                .orderBy(desc(webapps.sortOrder), desc(webapps.createdAt))
                .all();
            return rows.map((r) => this.toWebAppDto(r));
        });
    }

    /**
     * Live apps whose name or URL contains every whitespace-separated term (case-insensitive,
     * literal substrings, no wildcard syntax). Ranked: name starts with the whole query, then name
     * contains every term, then URL-only matches; ties keep home order (sort_order, created_at, id).
     */
    async searchWebApps(
        userId: string,
        query: string,
        limit: number,
    ): Promise<WebAppDto[]> {
        const terms = query.split(/\s+/).filter((term) => term.length > 0);
        if (terms.length === 0) return [];
        const nameHas = (term: string) =>
            sql`instr(lower(${webapps.name}), lower(${term})) > 0`;
        const urlHas = (term: string) =>
            sql`instr(lower(${webapps.url}), lower(${term})) > 0`;
        const whole = terms.join(" ");
        return await this.store.run(async (db) => {
            const rows = await db
                .select()
                .from(webapps)
                .where(and(
                    eq(webapps.userId, userId),
                    isNull(webapps.deletedAt),
                    ...terms.map((term) =>
                        sql`(${nameHas(term)} OR ${urlHas(term)})`
                    ),
                ))
                .orderBy(
                    sql`CASE
                        WHEN instr(lower(${webapps.name}), lower(${whole})) = 1 THEN 0
                        WHEN ${sql.join(terms.map(nameHas), sql` AND `)} THEN 1
                        ELSE 2
                    END`,
                    asc(webapps.sortOrder),
                    asc(webapps.createdAt),
                    asc(webapps.id),
                )
                .limit(limit)
                .all();
            return rows.map((row) => this.toWebAppDto(row));
        });
    }

    async getWebAppById(userId: string, id: string): Promise<WebAppDto> {
        return await this.store.run(async (db) =>
            this.toWebAppDto(await this.requireWebApp(db, userId, id))
        );
    }

    async createWebApp(
        userId: string,
        input: CreateWebAppInput,
    ): Promise<WebAppDto> {
        const normalizedUrl = normalizeWebAppUrl(input.url);
        const currentTime = this.now();
        const row = {
            id: crypto.randomUUID(),
            userId,
            name: input.name.trim(),
            url: normalizedUrl,
            groupId: input.groupId ?? null,
            iconAssetId: input.iconAssetId ?? null,
            iconSource: input.iconSource ?? "website",
            sortOrder: input.sortOrder ?? 0,
            isHomeFixed: input.isHomeFixed ?? false,
            openMode: input.openMode ?? "global",
            deletedAt: null,
            createdAt: currentTime,
            updatedAt: currentTime,
        };

        return await this.store.run(async (db) => {
            await db.insert(webapps).values(row).run();
            return this.toWebAppDto(row);
        });
    }

    async updateWebApp(
        userId: string,
        id: string,
        input: UpdateWebAppInput,
    ): Promise<WebAppDto> {
        const currentTime = this.now();
        return await this.store.run(async (db) => {
            const current = await this.requireWebApp(db, userId, id);
            const nextGroupId = input.groupId !== undefined
                ? input.groupId
                : current.groupId;

            let nextIsHomeFixed = input.isHomeFixed ?? current.isHomeFixed;
            // A released member inherits the folder's pin state: it was on the
            // home grid as part of the folder, so it stays there on its own.
            if (
                current.groupId !== null && nextGroupId === null &&
                input.isHomeFixed === undefined
            ) {
                const [releasedFrom] = await db
                    .select({ isHomeFixed: webappGroups.isHomeFixed })
                    .from(webappGroups)
                    .where(eq(webappGroups.id, current.groupId))
                    .limit(1)
                    .all();
                nextIsHomeFixed = releasedFrom?.isHomeFixed ?? nextIsHomeFixed;
            }

            let nextSortOrder = input.sortOrder ?? current.sortOrder;
            if (
                input.sortOrder === undefined &&
                current.groupId !== null &&
                input.groupId !== undefined &&
                nextGroupId !== current.groupId
            ) {
                nextSortOrder = await this.nextWebAppSortOrder(db, userId);
            }

            const patch = {
                name: input.name !== undefined
                    ? input.name.trim()
                    : current.name,
                url: input.url !== undefined
                    ? normalizeWebAppUrl(input.url)
                    : current.url,
                groupId: nextGroupId,
                iconAssetId: input.iconAssetId !== undefined
                    ? input.iconAssetId
                    : current.iconAssetId,
                iconSource: input.iconSource ?? current.iconSource,
                sortOrder: nextSortOrder,
                isHomeFixed: nextIsHomeFixed,
                openMode: input.openMode ?? current.openMode,
                updatedAt: currentTime,
            };

            await db.update(webapps)
                .set(patch)
                .where(and(eq(webapps.id, id), eq(webapps.userId, userId)))
                .run();
            return this.toWebAppDto({ ...current, ...patch });
        });
    }

    async applyFetchedIcon(
        userId: string,
        snapshot: WebAppDto,
        iconAssetId: string,
    ): Promise<WebAppDto> {
        return await this.store.run(async (db) => {
            const current = await this.requireWebApp(db, userId, snapshot.id);
            // Compare the icon and URL after the external request, within the queue.
            if (
                current.url !== snapshot.url ||
                current.iconAssetId !== snapshot.iconAssetId ||
                current.iconSource !== snapshot.iconSource
            ) {
                return this.toWebAppDto(current);
            }
            const patch = {
                iconAssetId,
                iconSource: "website" as const,
                updatedAt: this.now(),
            };
            await db.update(webapps)
                .set(patch)
                .where(
                    and(
                        eq(webapps.id, snapshot.id),
                        eq(webapps.userId, userId),
                    ),
                )
                .run();
            return this.toWebAppDto({ ...current, ...patch });
        });
    }

    async softDeleteWebApp(userId: string, id: string): Promise<void> {
        await this.withImmediateTx(async (db) => {
            await this.requireWebApp(db, userId, id);
            await db.update(webapps)
                .set({ deletedAt: this.now() })
                .where(and(eq(webapps.id, id), eq(webapps.userId, userId)))
                .run();
            await unpinWebAppFromDock(db, userId, id);
        });
    }

    async restoreWebApp(userId: string, id: string): Promise<WebAppDto> {
        return await this.store.run(async (db) => {
            const current = await this.requireWebApp(db, userId, id, false);
            await db.update(webapps)
                .set({ deletedAt: null })
                .where(and(eq(webapps.id, id), eq(webapps.userId, userId)))
                .run();
            return this.toWebAppDto({ ...current, deletedAt: null });
        });
    }

    async permanentDeleteWebApp(userId: string, id: string): Promise<void> {
        await this.withImmediateTx(async (db) => {
            await this.requireWebApp(db, userId, id, false);
            await db.delete(webapps)
                .where(and(eq(webapps.id, id), eq(webapps.userId, userId)))
                .run();
            await unpinWebAppFromDock(db, userId, id);
        });
    }

    async listTrashWebApps(userId: string): Promise<WebAppDto[]> {
        const list = await this.listWebApps(userId, { includeDeleted: true });
        return list.filter((w) => w.deletedAt !== null);
    }

    async reorderWebApps(
        userId: string,
        items: Array<{ id: string; sortOrder?: number }>,
        groups: Array<{ id: string; sortOrder: number }> = [],
    ): Promise<void> {
        await this.store.run((db) =>
            db.transaction(async (tx) => {
                const currentTime = this.now();
                for (const item of items) {
                    const updated = await tx.update(webapps).set({
                        ...(item.sortOrder !== undefined
                            ? { sortOrder: item.sortOrder }
                            : {}),
                        updatedAt: currentTime,
                    }).where(and(
                        eq(webapps.id, item.id),
                        eq(webapps.userId, userId),
                        isNull(webapps.deletedAt),
                    )).returning({ id: webapps.id }).all();
                    if (updated.length === 0) throw new WebAppNotFoundError();
                }
                for (const group of groups) {
                    const updated = await tx.update(webappGroups).set({
                        sortOrder: group.sortOrder,
                        updatedAt: currentTime,
                    }).where(and(
                        eq(webappGroups.id, group.id),
                        eq(webappGroups.userId, userId),
                    )).returning({ id: webappGroups.id }).all();
                    if (updated.length === 0) {
                        throw new WebAppGroupNotFoundError();
                    }
                }
            })
        );
    }

    // --- WebApp Groups ---

    async listGroups(userId: string): Promise<WebAppGroupDto[]> {
        return await this.store.run(async (db) =>
            await db
                .select()
                .from(webappGroups)
                .where(eq(webappGroups.userId, userId))
                .orderBy(
                    desc(webappGroups.sortOrder),
                    desc(webappGroups.createdAt),
                )
                .all()
        );
    }

    async createGroup(
        userId: string,
        name: string,
        sortOrder = 0,
        folderSize: WebAppFolderSize = "small",
        isHomeFixed = false,
        memberIds: readonly string[] = [],
    ): Promise<WebAppGroupDto> {
        const id = crypto.randomUUID();
        const currentTime = this.now();

        return await this.store.run((db) =>
            db.transaction(async (tx) => {
                const row = {
                    id,
                    userId,
                    name: name.trim(),
                    sortOrder,
                    isHomeFixed,
                    folderSize,
                    createdAt: currentTime,
                    updatedAt: currentTime,
                };

                await tx.insert(webappGroups).values(row).run();
                // A folder created by dropping one app onto another owns both
                // apps atomically; a failed move leaves no empty shell.
                for (let index = 0; index < memberIds.length; index++) {
                    const updated = await tx.update(webapps).set({
                        groupId: id,
                        sortOrder: index,
                        updatedAt: currentTime,
                    }).where(and(
                        eq(webapps.id, memberIds[index]),
                        eq(webapps.userId, userId),
                        isNull(webapps.deletedAt),
                    )).returning({ id: webapps.id }).all();
                    if (updated.length === 0) throw new WebAppNotFoundError();
                }

                return row;
            })
        );
    }

    async updateGroup(
        userId: string,
        id: string,
        name?: string,
        sortOrder?: number,
        folderSize?: WebAppFolderSize,
        isHomeFixed?: boolean,
    ): Promise<WebAppGroupDto> {
        const currentTime = this.now();
        return await this.store.run(async (db) => {
            const existing = await this.requireGroup(db, userId, id);
            const patch = {
                name: name !== undefined ? name.trim() : existing.name,
                sortOrder: sortOrder ?? existing.sortOrder,
                folderSize: folderSize ?? existing.folderSize,
                isHomeFixed: isHomeFixed ?? existing.isHomeFixed,
                updatedAt: currentTime,
            };
            await db.update(webappGroups)
                .set(patch)
                .where(
                    and(
                        eq(webappGroups.id, id),
                        eq(webappGroups.userId, userId),
                    ),
                )
                .run();
            return { ...existing, ...patch };
        });
    }

    async deleteGroup(userId: string, id: string): Promise<void> {
        await this.store.run(async (db) => {
            const existing = await this.requireGroup(db, userId, id);
            let baseSortOrder = await this.nextWebAppSortOrder(db, userId);

            const groupApps = await db
                .select({ id: webapps.id })
                .from(webapps)
                .where(and(
                    eq(webapps.groupId, id),
                    eq(webapps.userId, userId),
                    isNull(webapps.deletedAt),
                ))
                .orderBy(webapps.sortOrder, webapps.createdAt)
                .all();

            for (const app of groupApps) {
                await db.update(webapps)
                    .set({
                        groupId: null,
                        sortOrder: baseSortOrder++,
                        isHomeFixed: existing.isHomeFixed,
                    })
                    .where(
                        and(eq(webapps.id, app.id), eq(webapps.userId, userId)),
                    )
                    .run();
            }
            await db.delete(webappGroups)
                .where(
                    and(
                        eq(webappGroups.id, id),
                        eq(webappGroups.userId, userId),
                    ),
                )
                .run();
        });
    }
}
