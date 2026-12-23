import type { DocumentDto, DocumentSummaryDto } from "@shared/documents.ts";
import type { DocumentUpdatedNotification } from "../documents/document-event-subscriptions.ts";
import type { DocumentSelfEchoRegistry } from "../documents/document-self-echo.ts";
import type { NodePage } from "./notes-tree-model.ts";

export const EXTERNAL_SSE_DEBOUNCE_MS = 500;
export const EXTERNAL_SSE_MAX_INCREMENTAL_DOCS = 5;

export function toDocumentSummaryPatch(
    existing: DocumentSummaryDto,
    doc: DocumentDto,
): DocumentSummaryDto {
    return {
        ...existing,
        title: doc.title,
        displayTitle: doc.displayTitle,
        snippet: doc.snippet,
        kind: doc.kind,
        openTaskCount: doc.openTaskCount,
        totalTaskCount: doc.totalTaskCount,
        primaryCommand: doc.primaryCommand,
        primaryCommandLang: doc.primaryCommandLang,
        notebookId: doc.notebookId,
        notebookName: doc.notebookName ?? existing.notebookName,
        isFavorite: doc.isFavorite,
        isHomeFixed: doc.isHomeFixed,
        homeSortOrder: doc.homeSortOrder,
        updatedAt: doc.updatedAt,
    };
}

function summaryEqual(a: DocumentSummaryDto, b: DocumentSummaryDto): boolean {
    return a.title === b.title &&
        a.displayTitle === b.displayTitle &&
        a.snippet === b.snippet &&
        a.kind === b.kind &&
        a.openTaskCount === b.openTaskCount &&
        a.totalTaskCount === b.totalTaskCount &&
        a.primaryCommand === b.primaryCommand &&
        a.primaryCommandLang === b.primaryCommandLang &&
        a.notebookId === b.notebookId &&
        a.notebookName === b.notebookName &&
        a.isFavorite === b.isFavorite &&
        a.isHomeFixed === b.isHomeFixed &&
        a.homeSortOrder === b.homeSortOrder &&
        a.updatedAt === b.updatedAt;
}

export function patchDocumentInPages(
    pages: ReadonlyMap<string, NodePage>,
    doc: DocumentDto,
): {
    pages: Map<string, NodePage>;
    changed: boolean;
    movedFromNotebookId: string | null | undefined;
    openTaskDelta: number;
} {
    let changed = false;
    let openTaskDelta = 0;
    let movedFromNotebookId: string | null | undefined = undefined;
    const next = new Map(pages);

    for (const [key, page] of pages) {
        const index = page.items.findIndex((item) => item.id === doc.id);
        if (index < 0) continue;
        const existing = page.items[index];
        if (existing.notebookId !== doc.notebookId) {
            movedFromNotebookId = existing.notebookId;
            return { pages: next, changed: false, movedFromNotebookId, openTaskDelta: 0 };
        }
        const patched = toDocumentSummaryPatch(existing, doc);
        if (summaryEqual(existing, patched)) continue;
        const nextItems = [...page.items];
        nextItems[index] = patched;
        next.set(key, { ...page, items: nextItems });
        openTaskDelta += patched.openTaskCount - existing.openTaskCount;
        changed = true;
    }

    return { pages: next, changed, movedFromNotebookId, openTaskDelta };
}

export function patchDocumentInList(
    items: readonly DocumentSummaryDto[],
    doc: DocumentDto,
): { items: DocumentSummaryDto[]; changed: boolean } {
    const index = items.findIndex((item) => item.id === doc.id);
    if (index < 0) return { items: items as DocumentSummaryDto[], changed: false };
    const existing = items[index];
    const patched = toDocumentSummaryPatch(existing, doc);
    if (summaryEqual(existing, patched)) {
        return { items: items as DocumentSummaryDto[], changed: false };
    }
    const next = [...items];
    next[index] = patched;
    return { items: next, changed: true };
}

export interface SidebarSseCoalescerOptions {
    readonly userId: string;
    readonly selfEcho: DocumentSelfEchoRegistry;
    readonly debounceMs?: number;
    readonly onFlush: (documentIds: string[]) => void;
}

/**
 * Filters same-tab SSE self-echoes immediately and debounces external-tab
 * updates so bursts coalesce into a single incremental refresh.
 */
export class SidebarSseCoalescer {
    private readonly userId: string;
    private readonly selfEcho: DocumentSelfEchoRegistry;
    private readonly debounceMs: number;
    private readonly onFlush: (documentIds: string[]) => void;
    private readonly pendingVersions = new Map<string, number>();
    private timer: ReturnType<typeof setTimeout> | null = null;

    constructor(options: SidebarSseCoalescerOptions) {
        this.userId = options.userId;
        this.selfEcho = options.selfEcho;
        this.debounceMs = Math.max(
            0,
            options.debounceMs ?? EXTERNAL_SSE_DEBOUNCE_MS,
        );
        this.onFlush = options.onFlush;
    }

    /** Returns `true` when queued as an external update, `false` when filtered as self-echo. */
    handleEvent(event: DocumentUpdatedNotification): boolean {
        if (this.selfEcho.has(this.userId, event.documentId, event.version)) {
            return false;
        }
        const prev = this.pendingVersions.get(event.documentId) ?? 0;
        this.pendingVersions.set(
            event.documentId,
            Math.max(prev, event.version),
        );
        if (this.timer !== null) clearTimeout(this.timer);
        this.timer = setTimeout(() => {
            this.flushNow();
        }, this.debounceMs);
        return true;
    }

    flushNow(): void {
        if (this.timer !== null) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        if (this.pendingVersions.size === 0) return;
        const ids: string[] = [];
        for (const [id, version] of this.pendingVersions) {
            // Re-check at flush time so SSE events arriving before PATCH resolves are suppressed.
            if (!this.selfEcho.has(this.userId, id, version)) {
                ids.push(id);
            }
        }
        this.pendingVersions.clear();
        if (ids.length === 0) return;
        this.onFlush(ids);
    }

    dispose(): void {
        if (this.timer !== null) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        this.pendingVersions.clear();
    }
}
