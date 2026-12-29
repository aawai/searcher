import {
    DOCUMENT_PAGE_MAX_LIMIT,
    type DocumentDto,
    type DocumentSummaryDto,
    type DocumentTasksOverviewDto,
    type HomeOrderDto,
    type QuickAddTaskInput,
    type QuickAddTaskResultDto,
    type UpdateDocumentInput,
} from "@shared/documents.ts";
import { api, ApiError, json } from "../../lib/api.ts";
import {
    OFFLINE_SNAPSHOT_KEYS,
    readSnapshot,
    removeHomeNoteSnapshot,
    writeSnapshot,
} from "../../lib/offline-snapshot.ts";
import { type HomeNoteItem, sortNotes } from "./home-notes.ts";
const DOCUMENTS = "/api/documents";

type HomeSummaryItem = DocumentSummaryDto & {
    body?: unknown;
    version?: unknown;
};

interface HomeDocumentPageDto {
    items: HomeSummaryItem[];
    nextCursor: string | null;
}

function isFullHomeNote(item: HomeSummaryItem): item is DocumentDto {
    return typeof item.body === "string" &&
        typeof item.version === "number" &&
        Number.isFinite(item.version);
}

function documentPath(id: string, suffix = ""): string {
    return `${DOCUMENTS}/${encodeURIComponent(id)}${suffix}`;
}

async function fetchHomeSummaries(): Promise<HomeSummaryItem[]> {
    const items: HomeSummaryItem[] = [];
    let cursor: string | null = null;
    do {
        const query = new URLSearchParams({
            scope: "home",
            limit: String(DOCUMENT_PAGE_MAX_LIMIT),
            includeBody: "1",
        });
        if (cursor) query.set("cursor", cursor);
        const page = await api<HomeDocumentPageDto>(`${DOCUMENTS}?${query}`);
        items.push(...page.items);
        cursor = page.nextCursor;
    } while (cursor);
    return items;
}

/** Returns null when the document is gone or no longer pinned to home. */
export async function fetchHomeNote(
    id: string,
    access?: HomeNotesFetchOptions["access"],
): Promise<HomeNoteItem | null> {
    try {
        const document = await api<DocumentDto>(documentPath(id));
        if (access && !access.acceptVersion(document)) return null;
        return document.isHomeFixed ? document : null;
    } catch (cause) {
        if (cause instanceof ApiError && cause.code === 404) return null;
        throw cause;
    }
}

// A restricted version invalidates earlier GETs, cached copies and optimistic
// rollbacks. Only a newer, public version can appear on home again.
export function createHomeNoteAccess(
    userId: string | undefined,
    onRestrict: (id: string, version: number) => void,
) {
    const restricted = new Map<string, number>();
    const allows = (item: HomeNoteItem) =>
        !item.isLocked && item.version > (restricted.get(item.id) ?? 0);
    function restrict(id: string, version: number) {
        if (version <= (restricted.get(id) ?? 0)) return;
        restricted.set(id, version);
        onRestrict(id, version);
        if (userId) return removeHomeNoteSnapshot(userId, id, version);
    }
    return {
        restrict,
        acceptVersion(item: HomeNoteItem) {
            if (item.isLocked) void restrict(item.id, item.version);
            return allows(item);
        },
        filter(items: HomeNoteItem[]) {
            return items.every(allows) ? items : items.filter(allows);
        },
    };
}

export interface HomeNotesFetchOptions {
    access?: ReturnType<typeof createHomeNoteAccess>;
    userId?: string | null;
}

export interface HomeNotesSnapshotResult {
    items: HomeNoteItem[];
    fromSnapshot: boolean;
}

export async function fetchHomeNotes(
    options?: HomeNotesFetchOptions,
): Promise<HomeNoteItem[]> {
    const summaries = await fetchHomeSummaries();
    const notes = await Promise.all(
        summaries.map((summary) => {
            if (isFullHomeNote(summary)) {
                if (options?.access && !options.access.acceptVersion(summary)) return null;
                return Promise.resolve(summary.isHomeFixed ? summary : null);
            }
            return fetchHomeNote(summary.id, options?.access);
        }),
    );
    const pinned = sortNotes(
        notes.filter((note): note is HomeNoteItem => note !== null),
    );
    const sorted = options?.access?.filter(pinned) ?? pinned;
    if (options?.userId) {
        void writeSnapshot(
            options.userId,
            OFFLINE_SNAPSHOT_KEYS.HOME_NOTES,
            sorted,
        );
    }
    return sorted;
}

/**
 * Fetches pinned home notes online and asynchronously refreshes the user's
 * offline snapshot. On network/offline failures (never on API errors like 401),
 * falls back to the account-isolated snapshot and marks `fromSnapshot: true`.
 */
export async function fetchHomeNotesWithFallback(
    userId: string | null | undefined,
    access?: HomeNotesFetchOptions["access"],
): Promise<HomeNotesSnapshotResult> {
    try {
        const items = await fetchHomeNotes({ userId, access });
        return { items, fromSnapshot: false };
    } catch (cause) {
        if (userId && !(cause instanceof ApiError)) {
            const cached = await readSnapshot<HomeNoteItem[]>(
                userId,
                OFFLINE_SNAPSHOT_KEYS.HOME_NOTES,
            );
            if (Array.isArray(cached)) {
                return { items: access?.filter(cached) ?? cached, fromSnapshot: true };
            }
        }
        throw cause;
    }
}

export function patchNote(
    note: Pick<DocumentDto, "id" | "version">,
    patch: Omit<UpdateDocumentInput, "version">,
): Promise<DocumentDto> {
    return api<DocumentDto>(
        documentPath(note.id),
        json("PATCH", { ...patch, version: note.version }),
    );
}

/**
 * Atomically reorders all pinned home notes for the current user.
 */
export async function reorderHomeNotes(
    ids: readonly string[],
): Promise<Array<{ id: string; homeSortOrder: number }>> {
    const response = await api<HomeOrderDto>(
        `${DOCUMENTS}/home-order`,
        json("PATCH", { ids }),
    );
    return response.items;
}

export async function trashNote(
    note: Pick<DocumentDto, "id" | "version">,
): Promise<void> {
    await api(
        `${documentPath(note.id)}?version=${note.version}`,
        { method: "DELETE" },
    );
}

/** Restores a trashed document; null when it is no longer pinned to home. */
export async function restoreNote(
    id: string,
    access: HomeNotesFetchOptions["access"],
): Promise<HomeNoteItem | null> {
    await api(documentPath(id, "/restore"), { method: "POST" });
    return fetchHomeNote(id, access);
}

/** Returns the current user's live inbox document, or null when not yet created. */
export function fetchInboxNote(): Promise<DocumentDto | null> {
    return api<DocumentDto | null>(`${DOCUMENTS}/inbox`);
}

/** Idempotently fetches or creates the current user's protected inbox document. */
export function ensureInboxNote(userId: string): Promise<DocumentDto> {
    return api<DocumentDto>(`${DOCUMENTS}/inbox/ensure`, {
        method: "POST",
        expectedUserId: userId,
    });
}

/** Adds a task item into the inbox (default) or the specified document. */
export async function quickAddTask(
    userId: string,
    input: QuickAddTaskInput,
): Promise<DocumentDto> {
    const res = await api<QuickAddTaskResultDto>(
        `${DOCUMENTS}/tasks/quick-add`,
        { ...json("POST", input), expectedUserId: userId },
    );
    return res.document;
}

/** Fetches the inbox and all documents containing task items. */
export function fetchTasksOverview(): Promise<DocumentTasksOverviewDto> {
    return api<DocumentTasksOverviewDto>(`${DOCUMENTS}/tasks/overview`);
}

/** Removes completed `- [x]` task items from the inbox document. */
export function clearCompletedInboxTasks(
    version: number,
): Promise<DocumentDto> {
    return api<DocumentDto>(
        `${DOCUMENTS}/inbox/clear-completed`,
        json("POST", { version }),
    );
}
