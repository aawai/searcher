import {
    type MutableRefObject,
    type ReactNode,
    type RefObject,
    useContext,
    useEffect,
    useId,
    useMemo,
    useRef,
    useState,
} from "react";
import {
    ArrowDown,
    ArrowUp,
    Check,
    CheckSquare,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    Clock,
    FileText,
    FolderInput,
    FolderPlus,
    Lock,
    MoreHorizontal,
    PanelLeftClose,
    Pencil,
    Plus,
    Star,
    Terminal,
    Trash2,
} from "lucide-react";
import {
    DOCUMENT_PAGE_MAX_LIMIT,
    DOCUMENT_TITLE_MAX_LENGTH,
    getDocumentPosition,
    getNotebookPath,
    type DocumentDto,
    type DocumentNotebookDto,
    type DocumentPageDto,
    type DocumentSummaryDto,
    type DocumentTagCountDto,
    type DocumentTagsDto,
    type DocumentTasksSummaryDto,
} from "@shared/documents.ts";
import { api, json } from "../../lib/api.ts";
import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from "../../components/ui/tooltip.tsx";
import { useSlidingIndicator } from "../../components/ui/use-sliding-indicator.ts";
import { useScrollEdges } from "../../components/ui/use-scroll-edges.ts";
import type { DocumentEventSubscriptions } from "../documents/document-event-subscriptions.ts";
import {
    documentSelfEchoRegistry,
    type DocumentSelfEchoRegistry,
} from "../documents/document-self-echo.ts";
import {
    EXTERNAL_SSE_MAX_INCREMENTAL_DOCS,
    patchDocumentInList,
    patchDocumentInPages,
    SidebarSseCoalescer,
} from "./documents-sidebar-sync.ts";
import type { DocumentsRoute, DocumentsScope } from "./workspace-state.ts";
import { clearDocumentLocate, locateSearchResult, searchContext } from "../documents/document-locate.ts";
import { DocumentSearchScope, searchParams, type SidebarSearch } from "./DocumentSearchScope.tsx";
import { WorkspaceSearch } from "./WorkspaceSearch.tsx";
import {
    EmptyState,
    LoadingState,
    StatusBanner,
} from "../../components/searcher/semantic.tsx";
import { ChromeIcon } from "../../components/ui/retro-pixel-icons.tsx";
import { Button } from "../../components/ui/button.tsx";
import { InlineRenameInput } from "../../components/searcher/InlineRenameInput.tsx";
import {
    ContextMenu,
    ContextMenuContent,
    ContextMenuItem,
    ContextMenuSeparator,
    ContextMenuSub,
    ContextMenuSubContent,
    ContextMenuSubTrigger,
    ContextMenuTrigger,
} from "../../components/ui/context-menu.tsx";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuSub,
    DropdownMenuSubContent,
    DropdownMenuSubTrigger,
    DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu.tsx";
import { useDocumentNotebookOperations } from "./document-notebook-operations.tsx";
import {
    DocumentActionMenuItems,
    useDocumentActions,
} from "./DocumentLibraryActions.tsx";
import { documentNotebookTree } from "./document-notebooks.ts";
import { DocumentMoveDialog } from "./DocumentMoveDialog.tsx";
import { NotesTree, NotesTreeRow } from "./NotesTree.tsx";
import {
    buildTreeEntries,
    createTargetTitle,
    commitTreePage,
    indexNoteNotebooks,
    type NodePage,
    notebookKey,
    noteItemId,
    resolveCreateTarget,
    ROOT_KEY,
    type TreeEntry,
} from "./notes-tree-model.ts";
import { splitLeadingEmoji } from "./document-title-icon.ts";
import { resolveActiveId } from "./tree-keyboard.ts";
import { noteListSnippet } from "./note-list-snippet.ts";
import {
    resolveTreeDrop,
    type TreeDropResult,
    type TreeDropZone,
} from "./notes-tree-drop.ts";
import { WorkspaceActivity } from "./WorkspaceActivity.ts";
import { errorText } from "./workspace-dialogs.tsx";

const TREE_PAGE_SIZE = 20;
const REVEAL_PAGE_LIMIT = 20;

export interface DocumentsSidebarProps {
    state: DocumentsRoute;
    userId: string;
    query: string;
    search: SidebarSearch;
    revealSearch: () => void;
    onQueryChange: (query: string) => void;
    scope: DocumentsScope;
    onScopeChange: (scope: DocumentsScope) => void;
    revision: number;
    eventSubscriptions?: DocumentEventSubscriptions;
    selfEchoRegistry?: DocumentSelfEchoRegistry;
    registerDocumentPatcher?: (
        patcher: ((doc: DocumentDto) => void) | null,
    ) => void;
    onOpenDocument: (id: string) => Promise<boolean>;
    onNewDocument: (
        target: { notebookId: string | null; isHomeFixed: boolean },
    ) => void;
    onDocumentTrashed: (id: string) => void;
    onOpenTrash: (origin?: HTMLElement | null) => void;
    /** Notebook of notes the sidebar has not loaded, e.g. a note just created. */
    noteNotebooks: MutableRefObject<Map<string, string | null>>;
    /** Persistent sidebars carry their own collapse button; drawers dismiss through the scrim. */
    onCollapse?: () => void;
    dragDisabled?: boolean;
    collapseRef?: RefObject<HTMLButtonElement | null>;
}

interface ListState {
    total?: number;
    loadedKey: string | null;
    items: DocumentSummaryDto[];
    nextCursor: string | null;
    loading: boolean;
    loadingMore: boolean;
    error: string | null;
    loadMoreError: string | null;
}

const INITIAL_LIST_STATE: ListState = {
    loadedKey: null,
    items: [],
    nextCursor: null,
    loading: false,
    loadingMore: false,
    error: null,
    loadMoreError: null,
};

const makeNodePage = (patch: Partial<NodePage>): NodePage => ({
    loadedCount: patch.items?.length ?? 0,
    items: [],
    nextCursor: null,
    status: "loading",
    error: null,
    loadingMore: false,
    loadMoreError: null,
    ...patch,
});

function AlertRow(p: {
    message: string;
    actionLabel?: string;
    onAction?: () => void;
}) {
    return (
        <StatusBanner tone="error" density="compact">
            {p.actionLabel && p.onAction
                ? (
                    <div className="flex w-full min-w-0 items-center justify-between gap-2">
                        <span>{p.message}</span>
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={p.onAction}
                        >
                            {p.actionLabel}
                        </Button>
                    </div>
                )
                : p.message}
        </StatusBanner>
    );
}

function SidebarIconButton(p: {
    buttonRef?: RefObject<HTMLButtonElement | null>;
    action?: string;
    label: string;
    tooltip: string;
    icon: ReactNode;
    disabled?: boolean;
    expanded?: boolean;
    controls?: string;
    onClick: () => void;
}) {
    return (
        <Tooltip>
            <TooltipTrigger
                render={
                    <Button
                        ref={p.buttonRef}
                        type="button"
                        variant="ghost"
                        size="icon"
                        data-notes-action={p.action}
                        className="documents-heading-action"
                        aria-label={p.label}
                        aria-expanded={p.expanded}
                        aria-pressed={p.expanded}
                        aria-controls={p.controls}
                        aria-disabled={p.disabled || undefined}
                        onClick={p.disabled ? undefined : p.onClick}
                    />
                }
            >
                {p.icon}
            </TooltipTrigger>
            <TooltipContent>{p.tooltip}</TooltipContent>
        </Tooltip>
    );
}

function NoteMarkers({ item }: { item: DocumentSummaryDto }) {
    if (!item.isFavorite && !item.isLocked) return null;
    return (
        <>
            {item.isLocked && (
                <Lock
                    className="icon-sm flex-none text-[var(--muted)] opacity-80"
                    data-doc-locked="true"
                    aria-label={item.locked ? "已锁定" : "已解锁私密文档"}
                />
            )}
            {item.isFavorite && (
                <ChromeIcon
                    name="star"
                    fallback={Star}
                    className="icon-sm documents-favorite-icon flex-none text-[var(--muted)] opacity-70"
                    data-favorite=""
                    aria-hidden="true"
                />
            )}
        </>
    );
}

function DocumentSummaryRow(p: {
    item: DocumentSummaryDto;
    notebooks: DocumentNotebookDto[];
    onChanged: () => void;
    onOpenDocument: (id: string) => void;
    selected: boolean;
    onTrashed: (id: string) => void;
    onActionError?: (message: string) => void;
    renaming: boolean;
    onStartRename: () => void;
    onStopRename: () => void;
}) {
    const { item } = p;
    const titleButtonRef = useRef<HTMLButtonElement>(null);
    const [contextMenuOpen, setContextMenuOpen] = useState(false);
    const [dropdownMenuOpen, setDropdownMenuOpen] = useState(false);
    const menuOpen = contextMenuOpen || dropdownMenuOpen;
    const actions = useDocumentActions({
        item,
        notebooks: p.notebooks,
        onChanged: p.onChanged,
        onTrashed: p.onTrashed,
        onError: p.onActionError,
        onStartRename: p.onStartRename,
    });
    const actionLabel = `文档操作：${item.displayTitle}`;
    const snippet = item.match ? searchContext(item) : noteListSnippet(item);
    const ts = item.updatedAt || item.createdAt;
    const formattedDate = ts && !isNaN(ts)
        ? new Date(ts).toLocaleDateString("zh-CN", {
            year: "numeric",
            month: "2-digit",
            day: "2-digit",
        })
        : "";
    const renameCommit = async (rawTitle: string) => {
        await actions.renameCommit(rawTitle);
        p.onStopRename();
    };
    return (
        <>
            <ContextMenu
                open={contextMenuOpen}
                onOpenChange={(open) => {
                    setContextMenuOpen(open);
                    if (open) setDropdownMenuOpen(false);
                }}
            >
                <ContextMenuTrigger
                    render={
                        <article
                            className="documents-summary-row flex min-w-0 flex-col gap-1 px-[var(--space-3)] py-[var(--space-2)] select-none"
                            data-document-id={item.id}
                            data-menu-open={menuOpen ? "true" : undefined}
                            onClick={(event) => {
                                if (p.renaming || event.defaultPrevented) {
                                    return;
                                }
                                const target = event.target as
                                    | HTMLElement
                                    | null;
                                if (
                                    !target ||
                                    !event.currentTarget.contains(target)
                                ) {
                                    return;
                                }
                                if (
                                    target.closest(
                                        "button, a, input, textarea, [role='menuitem']",
                                    )
                                ) {
                                    return;
                                }
                                p.onOpenDocument(item.id);
                            }}
                        />
                    }
                >
                    <div className="flex min-w-0 items-center gap-[var(--space-control-gap)]">
                        <h4 className="m-0 min-w-0 flex-1 text-[length:var(--font-body-size)] leading-[var(--font-body-line-height)] font-medium text-[var(--foreground)]">
                            {p.renaming
                                ? (
                                    <InlineRenameInput
                                        initialValue={item.title ?? ""}
                                        ariaLabel="文档标题"
                                        placeholder="无标题文档"
                                        maxLength={DOCUMENT_TITLE_MAX_LENGTH}
                                        allowEmpty
                                        variant="row"
                                        onCommit={renameCommit}
                                        onCancel={p.onStopRename}
                                        onError={p.onActionError}
                                        restoreFocusRef={titleButtonRef}
                                    />
                                )
                                : (
                                    <Button
                                        ref={titleButtonRef}
                                        variant="ghost"
                                        className="documents-summary-open"
                                        onClick={() => p.onOpenDocument(item.id)}
                                        aria-label={`打开文档：${item.displayTitle}`}
                                        aria-current={p.selected
                                            ? "page"
                                            : undefined}
                                    >
                                        <span className="documents-summary-title-text min-w-0 truncate">
                                            {item.displayTitle}
                                        </span>
                                        <NoteMarkers item={item} />
                                    </Button>
                                )}
                        </h4>
                        <DropdownMenu
                            open={dropdownMenuOpen}
                            onOpenChange={(open) => {
                                setDropdownMenuOpen(open);
                                if (open) setContextMenuOpen(false);
                            }}
                        >
                            <DropdownMenuTrigger
                                render={
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon"
                                        className="documents-row-action"
                                        aria-label={actionLabel}
                                        title={actionLabel}
                                        onClick={(e) => e.stopPropagation()}
                                        onContextMenu={(e) =>
                                            e.stopPropagation()}
                                    >
                                        <ChromeIcon name="more-horizontal" fallback={MoreHorizontal} className="icon-md" />
                                    </Button>
                                }
                                aria-label={actionLabel}
                            />
                            <DropdownMenuContent
                                sideOffset={4}
                                aria-label={actionLabel}
                            >
                                <DocumentActionMenuItems
                                    actions={actions}
                                    menu="dropdown"
                                />
                            </DropdownMenuContent>
                        </DropdownMenu>
                    </div>
                    {item.match && (
                        <span className="line-clamp-2 min-w-0 break-all text-[length:var(--font-metadata-size)] text-[var(--muted)]">
                            {snippet}
                        </span>
                    )}
                    <div className="documents-summary-line flex min-w-0 items-baseline gap-1 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]">
                        {item.notebookName && (
                            <span className="max-w-[35%] flex-none truncate">
                                {item.notebookName}
                            </span>
                        )}
                        {!item.match && !item.isLocked && snippet && (
                            <span className="min-w-0 flex-auto truncate">
                                {snippet}
                            </span>
                        )}
                        {formattedDate && (
                            <time
                                className="documents-summary-date ms-auto flex-none ps-2 tabular-nums"
                                dateTime={new Date(ts).toISOString()}
                            >
                                {formattedDate}
                            </time>
                        )}
                    </div>
                </ContextMenuTrigger>
                <ContextMenuContent aria-label={actionLabel}>
                    <DocumentActionMenuItems
                        actions={actions}
                        menu="context"
                    />
                </ContextMenuContent>
            </ContextMenu>
            {actions.dialogs}
        </>
    );
}

export function DocumentsSidebar({
    state,
    userId,
    query,
    search,
    revealSearch,
    onQueryChange,
    scope,
    onScopeChange,
    revision,
    eventSubscriptions,
    selfEchoRegistry = documentSelfEchoRegistry,
    registerDocumentPatcher,
    onOpenDocument,
    onNewDocument,
    onDocumentTrashed,
    onOpenTrash,
    noteNotebooks,
    onCollapse,
    collapseRef,
    dragDisabled = false,
}: DocumentsSidebarProps) {
    const listHeadingId = useId();
    const fixedEntriesRef = useRef<HTMLDivElement>(null);
    const trimmedQuery = query.trim();
    const isSearching = trimmedQuery.length > 0;
    const isOverviewScope = scope.type === "tasks" || scope.type === "snippets";
    const treeMode = !isSearching && (scope.type === "tree" || isOverviewScope);
    const routeNoteId = state.view === "documents/edit" ? state.id : null;
    const currentNote = useCommittedRef(routeNoteId);
    const [revealRevision, setRevealRevision] = useState(0);
    useSlidingIndicator(
        fixedEntriesRef,
        '.documents-entry[aria-pressed="true"]',
        true,
        [isSearching, scope.type, state.view],
    );

    const [retryCount, setRetryCount] = useState(0);
    const [listRefreshCount, setListRefreshCount] = useState(0);
    const refresh = () => setRetryCount((count) => count + 1);
    const [notebooks, setNotebooks] = useState<DocumentNotebookDto[]>([]);
    const [notebooksLoaded, setNotebooksLoaded] = useState(false);
    const [notebookError, setNotebookError] = useState<string | null>(null);
    const [tags, setTags] = useState<DocumentTagCountDto[]>([]);
    const summaryRequest = useRef<AbortController | null>(null);
    const [totalOpenTasks, setTotalOpenTasks] = useState(0);
    const [renamingDocId, setRenamingDocId] = useState<string | null>(null);
    const [renamingNotebookId, setRenamingNotebookId] = useState<string | null>(
        null,
    );

    const active = useContext(WorkspaceActivity);
    const wasActive = useRef(active);
    useEffect(() => {
        if (active && !wasActive.current) refresh();
        wasActive.current = active;
    }, [active]);
    useEffect(refresh, [revision]);

    useEffect(() => {
        const controller = new AbortController();
        summaryRequest.current = controller;
        setNotebookError(null);
        api<DocumentNotebookDto[]>("/api/document-notebooks", {
            signal: controller.signal,
        })
            .then((data) => {
                if (controller.signal.aborted) return;
                setNotebooks(data);
                setNotebooksLoaded(true);
            })
            .catch((cause: unknown) => {
                if (!controller.signal.aborted) {
                    setNotebookError(errorText(cause, "加载文件夹失败"));
                }
            });
        api<DocumentTagsDto>("/api/documents/tags", {
            signal: controller.signal,
        })
            .then((data) => {
                if (!controller.signal.aborted) setTags(data.items ?? []);
            })
            .catch(() => {});
        api<DocumentTasksSummaryDto>("/api/documents/tasks/summary", {
            signal: controller.signal,
        })
            .then((data) => {
                if (controller.signal.aborted) return;
                setTotalOpenTasks(data.totalOpenCount);
            })
            .catch(() => {});
        return () => controller.abort();
    }, [userId, retryCount]);

    const tree = useMemo(() => documentNotebookTree(notebooks), [notebooks]);

    // ---- Tree data: lazily loaded pages per notebook, kept beside the expansion set.
    const [pages, setPages] = useState<Map<string, NodePage>>(() => new Map());
    const pagesRef = useRef(pages);
    const positionFloors = useRef(new Map<string, number>());
    const [expanded, setExpandedState] = useState<Set<string>>(() => new Set());
    const expandedRef = useRef(expanded);
    const alive = useRef(true);
    useEffect(() => {
        alive.current = true;
        return () => {
            alive.current = false;
        };
    }, []);
    const commitPage = (key: string, page: NodePage | null) => {
        const next = commitTreePage(pagesRef.current, key, page, positionFloors.current);
        pagesRef.current = next;
        if (alive.current) setPages(next);
    };
    const commitExpanded = (next: Set<string>) => {
        expandedRef.current = next;
        setExpandedState(next);
    };
    const treeRequest = useRef<AbortController | null>(null);
    const queues = useRef(new Map<string, Promise<unknown>>());
    const enqueue = (key: string, operation: () => Promise<void>) => {
        const next = (queues.current.get(key) ?? Promise.resolve())
            .then(operation)
            .catch(() => {});
        queues.current.set(key, next);
        return next;
    };
    const fetchPage = (key: string, cursor: string | null, limit: number, signal: AbortSignal) => {
        const params = new URLSearchParams({ limit: String(limit) });
        if (key === ROOT_KEY) params.set("scope", "uncategorized");
        else {
            params.set("scope", "notebook");
            params.set("notebookId", key.slice("nb:".length));
        }
        if (cursor) params.set("cursor", cursor);
        return api<DocumentPageDto>(`/api/documents?${params}`, { signal });
    };
    const loadNode = (key: string) =>
        enqueue(key, async () => {
            const existing = pagesRef.current.get(key);
            const refreshing = existing?.status === "loaded";
            const wanted = refreshing ? existing.loadedCount : 0;
            if (!refreshing) {
                commitPage(key, makeNodePage({ status: "loading" }));
            }
            const { signal } = treeRequest.current ??= new AbortController();
            try {
                const loaded: DocumentSummaryDto[] = [];
                let cursor: string | null = null;
                do {
                    const limit = Math.min(
                        Math.max(wanted - loaded.length, TREE_PAGE_SIZE),
                        DOCUMENT_PAGE_MAX_LIMIT,
                    );
                    const data = await fetchPage(key, cursor, limit, signal);
                    if (signal.aborted) return;
                    loaded.push(...data.items);
                    cursor = data.nextCursor;
                } while (cursor && loaded.length < wanted);
                commitPage(
                    key,
                    makeNodePage({
                        items: loaded,
                        nextCursor: cursor,
                        status: "loaded",
                    }),
                );
            } catch (cause) {
                if (signal.aborted) return;
                if (!refreshing) {
                    commitPage(
                        key,
                        makeNodePage({
                            status: "error",
                            error: errorText(cause, "加载文档失败"),
                        }),
                    );
                }
            }
        });
    const loadMoreNode = (key: string) =>
        enqueue(key, async () => {
            const page = pagesRef.current.get(key);
            if (!page || page.status !== "loaded" || page.nextCursor === null) {
                return;
            }
            commitPage(key, {
                ...page,
                loadingMore: true,
                loadMoreError: null,
            });
            const { signal } = treeRequest.current ??= new AbortController();
            try {
                const data = await fetchPage(key, page.nextCursor, TREE_PAGE_SIZE, signal);
                if (signal.aborted) return;
                const cur = pagesRef.current.get(key) ?? page;
                commitPage(key, {
                    ...cur,
                    loadedCount: cur.loadedCount + data.items.length,
                    items: [...cur.items, ...data.items],
                    nextCursor: data.nextCursor,
                    loadingMore: false,
                });
            } catch (cause) {
                if (signal.aborted) return;
                const cur = pagesRef.current.get(key) ?? page;
                commitPage(key, {
                    ...cur,
                    loadingMore: false,
                    loadMoreError: errorText(cause, "加载更多失败"),
                });
            }
        });
    const setExpanded = (key: string, open: boolean) => {
        const next = new Set(expandedRef.current);
        if (open) next.add(key);
        else next.delete(key);
        commitExpanded(next);
        if (open) void loadNode(key);
    };
    const patchDocumentRef = useRef<(doc: DocumentDto) => void>(() => {});
    const handleExternalSseFlushRef = useRef<(ids: string[]) => void>(() => {});
    useEffect(() => {
        if (!eventSubscriptions) return;
        const coalescer = new SidebarSseCoalescer({
            userId,
            selfEcho: selfEchoRegistry,
            onFlush: (ids, positions) => {
                if (!positions) return handleExternalSseFlushRef.current(ids);
                // Evict stale placements, not the whole tree: an echo for a move
                // already rendered must not unmount the next drag's source or target.
                // Let queued pagination finish. Its response is checked against
                // these same floors even if the old row is already gone.
                let relocate = false;
                for (const [id, revision] of positions) {
                    if ((positionFloors.current.get(id) ?? 0) >= revision) continue;
                    positionFloors.current.set(id, revision);
                    noteNotebooks.current.delete(id);
                    if (id === currentNote.current) relocate = true;
                }
                for (const [key, page] of pagesRef.current) {
                    if (relocate && page.items.some((item) =>
                        item.id === currentNote.current && item.positionRevision >= positions.get(item.id)!
                    )) relocate = false;
                    const stale = (item: DocumentSummaryDto) =>
                        (positions.get(item.id) ?? 0) > item.positionRevision;
                    if (page.items.some(stale)) {
                        commitPage(key, { ...page, items: page.items.filter((item) => !stale(item)) });
                    }
                }
                if (relocate) setRevealRevision((n) => n + 1);
                refresh();
            },
        });
        const invalidate = (id?: string) => {
            summaryRequest.current?.abort();
            setTags([]);
            setTotalOpenTasks(0);
            activeRequestRef.current?.abort();
            setList(INITIAL_LIST_STATE);
            treeRequest.current?.abort();
            treeRequest.current = null;
            for (const [key, page] of pagesRef.current) {
                const items = page.items.filter((item) => id ? item.id !== id : !item.isLocked);
                if (items.length !== page.items.length || page.loadingMore) {
                    commitPage(key, { ...page, items, loadingMore: false });
                }
            }
            setBatch(null);
            setRenamingDocId((current) => !id || current === id ? null : current);
            refresh();
        };
        const unsubscribe = eventSubscriptions.subscribeAll((event) => {
            if (event.restricted) invalidate(event.documentId);
            else coalescer.handleEvent(event);
        });
        const stopLock = eventSubscriptions.subscribeLock(() => invalidate());
        return () => {
            unsubscribe();
            stopLock();
            coalescer.dispose();
        };
    }, [eventSubscriptions, userId, selfEchoRegistry, noteNotebooks, currentNote]);
    useEffect(() => {
        if (!registerDocumentPatcher) return;
        registerDocumentPatcher((doc) => patchDocumentRef.current(doc));
        return () => registerDocumentPatcher(null);
    }, [registerDocumentPatcher]);

    useEffect(() => {
        void loadNode(ROOT_KEY);
        for (const key of expandedRef.current) void loadNode(key);
    }, [retryCount]);

    // ---- Reveal: opening a note expands its notebook, selects it and scrolls it into view.
    const [scrollTarget, setScrollTarget] = useState<string | null>(null);
    const noteIndex = useMemo(() => indexNoteNotebooks(pages), [pages]);
    const noteNotebookId = (id: string) =>
        noteIndex.has(id) ? noteIndex.get(id) : noteNotebooks.current.get(id);
    useEffect(() => {
        if (!treeMode || !notebooksLoaded || routeNoteId === null) return;
        let cancelled = false;
        const floor = positionFloors.current.get(routeNoteId);
        void (async () => {
            let notebookId = noteNotebookId(routeNoteId);
            if (notebookId === undefined) {
                try {
                    const doc = await api<DocumentDto>(`/api/documents/${routeNoteId}`);
                    if (cancelled || positionFloors.current.get(routeNoteId) !== floor ||
                        doc.positionRevision < (floor ?? 0)) return;
                    notebookId = doc.notebookId;
                    noteNotebooks.current.set(routeNoteId, notebookId);
                } catch {
                    return;
                }
            }
            if (cancelled) return;
            const key = notebookId === null
                ? ROOT_KEY
                : notebookKey(notebookId);
            const parentId = notebooks.find((item) => item.id === notebookId)
                ?.parentId;
            for (
                const open of notebookId === null
                    ? []
                    : parentId
                    ? [notebookKey(parentId), key]
                    : [key]
            ) {
                if (!expandedRef.current.has(open)) setExpanded(open, true);
            }
            await loadNode(key);
            let refreshed = false;
            for (
                let attempt = 0;
                attempt < REVEAL_PAGE_LIMIT && !cancelled;
                attempt++
            ) {
                const page = pagesRef.current.get(key);
                if (
                    !page ||
                    page.items.some((item) => item.id === routeNoteId)
                ) break;
                if (page.nextCursor !== null) await loadMoreNode(key);
                else if (!refreshed) {
                    refreshed = true;
                    await loadNode(key);
                } else break;
            }
            if (!cancelled) setScrollTarget(noteItemId(routeNoteId));
        })();
        return () => {
            cancelled = true;
        };
    }, [treeMode, notebooksLoaded, routeNoteId, revealRevision]);

    // ---- List mode: flat list of a fixed entry, tag filter, or search results.
    const parameters = isSearching ? searchParams(search.filters, trimmedQuery) : "";
    const listKey = isSearching
        ? `search:${parameters}`
        : scope.type === "tag"
        ? `tag:${scope.tag}`
        : scope.type;
    const activeListKey = `${userId}/${listKey}`;
    const [list, setList] = useState<ListState>(INITIAL_LIST_STATE);
    const activeRequestRef = useRef<AbortController | null>(null);

    const buildListUrl = (cursor?: string) => {
        const params = new URLSearchParams(parameters);
        if (cursor) params.set("cursor", cursor);
        if (isSearching) {
            return `/api/documents/search?${params}`;
        }
        params.set("scope", scope.type);
        if (scope.type === "tag") params.set("tag", scope.tag);
        return `/api/documents?${params}`;
    };

    useEffect(() => {
        if (treeMode) {
            activeRequestRef.current?.abort();
            setList((cur) => ({ ...cur, loadedKey: null }));
            return;
        }
        let cancelled = false;
        const controller = new AbortController();
        activeRequestRef.current = controller;
        setList((cur) => {
            const changed = cur.loadedKey !== activeListKey;
            return {
                ...cur,
                loading: changed,
                loadingMore: false,
                error: null,
                loadMoreError: null,
                items: changed ? [] : cur.items,
                nextCursor: null,
            };
        });
        const wanted = (isSearching ? search.restore : search.prior)?.count ??
            (list.loadedKey === activeListKey ? list.items.length : 0);
        const fetchList = async () => {
            const signal = controller.signal;
            const data = await api<DocumentPageDto>(buildListUrl(), { signal });
            while (!signal.aborted && data.nextCursor && data.items.length < wanted) {
                const page = await api<DocumentPageDto>(buildListUrl(data.nextCursor), { signal });
                data.items.push(...page.items);
                data.nextCursor = page.nextCursor;
            }
            return data;
        };
        fetchList().then((data) => {
                if (cancelled || controller.signal.aborted) return;
                setList((cur) => ({
                    ...cur,
                    loadedKey: activeListKey,
                    total: data.total,
                    items: data.items ?? [],
                    nextCursor: data.nextCursor ?? null,
                    loading: false,
                }));
            })
            .catch((cause: unknown) => {
                if (
                    cancelled || controller.signal.aborted ||
                    (cause instanceof DOMException &&
                        cause.name === "AbortError")
                ) return;
                setList((cur) => ({
                    ...cur,
                    error: errorText(cause, "加载文档失败"),
                    loading: false,
                }));
            });
        return () => {
            cancelled = true;
            controller.abort();
        };
    }, [userId, treeMode, listKey, retryCount, listRefreshCount]);

    const applyDocumentPatch = (doc: DocumentDto) => {
        if (!alive.current || doc.positionRevision < (positionFloors.current.get(doc.id) ?? 0)) return;
        noteNotebooks.current.set(doc.id, doc.notebookId);
        const pageResult = patchDocumentInPages(pagesRef.current, doc);
        if (pageResult.movedFromNotebookId !== undefined) {
            const oldKey = pageResult.movedFromNotebookId === null
                ? ROOT_KEY
                : notebookKey(pageResult.movedFromNotebookId);
            const newKey = doc.notebookId === null
                ? ROOT_KEY
                : notebookKey(doc.notebookId);
            if (pagesRef.current.has(oldKey)) void loadNode(oldKey);
            if (
                newKey !== oldKey && (newKey === ROOT_KEY || expandedRef.current.has(newKey) ||
                    pagesRef.current.has(newKey))
            ) {
                void loadNode(newKey);
            }
        } else if (pageResult.changed) {
            pagesRef.current = pageResult.pages;
            setPages(pageResult.pages);
            if (pageResult.openTaskDelta !== 0) {
                setTotalOpenTasks((cur) =>
                    Math.max(0, cur + pageResult.openTaskDelta)
                );
            }
        }
        if (isSearching) {
            setListRefreshCount((count) => count + 1);
            return;
        }
        setList((cur) => {
            if (cur.items.length === 0) return cur;
            const listResult = patchDocumentInList(cur.items, doc);
            return listResult.changed ? { ...cur, items: listResult.items } : cur;
        });
    };
    patchDocumentRef.current = applyDocumentPatch;

    const handleExternalSseFlush = async (ids: string[]) => {
        if (!alive.current || ids.length === 0) return;
        if (ids.length > EXTERNAL_SSE_MAX_INCREMENTAL_DOCS) {
            refresh();
            return;
        }
        if (!treeMode) {
            setListRefreshCount((count) => count + 1);
            return;
        }
        const affectedNodeKeys = new Set<string>();
        await Promise.all(ids.map(async (id) => {
            const knownNbId = noteNotebookId(id);
            try {
                const doc = await api<DocumentDto>(
                    `/api/documents/${encodeURIComponent(id)}`,
                );
                if (!alive.current || doc.positionRevision < (positionFloors.current.get(id) ?? 0)) return;
                if (knownNbId === undefined) {
                    const key = doc.notebookId === null
                        ? ROOT_KEY
                        : notebookKey(doc.notebookId);
                    if (
                        key === ROOT_KEY || expandedRef.current.has(key) ||
                        pagesRef.current.has(key)
                    ) {
                        affectedNodeKeys.add(key);
                    }
                    noteNotebooks.current.set(doc.id, doc.notebookId);
                    return;
                }
                if (knownNbId !== doc.notebookId) {
                    affectedNodeKeys.add(
                        knownNbId === null ? ROOT_KEY : notebookKey(knownNbId),
                    );
                    const nextKey = doc.notebookId === null
                        ? ROOT_KEY
                        : notebookKey(doc.notebookId);
                    if (
                        nextKey === ROOT_KEY ||
                        expandedRef.current.has(nextKey) ||
                        pagesRef.current.has(nextKey)
                    ) {
                        affectedNodeKeys.add(nextKey);
                    }
                    noteNotebooks.current.set(doc.id, doc.notebookId);
                    return;
                }
                applyDocumentPatch(doc);
            } catch {
                if (!alive.current) return;
                affectedNodeKeys.add(
                    knownNbId === null || knownNbId === undefined
                        ? ROOT_KEY
                        : notebookKey(knownNbId),
                );
            }
        }));
        if (!alive.current) return;
        for (const key of affectedNodeKeys) {
            if (pagesRef.current.has(key) || key === ROOT_KEY) {
                void loadNode(key);
            }
        }
    };
    handleExternalSseFlushRef.current = (ids) => {
        void handleExternalSseFlush(ids);
    };

    const listLoading = list.loading ||
        (!treeMode && !list.error && list.loadedKey !== activeListKey);

    const handleLoadMore = async () => {
        const controller = activeRequestRef.current;
        if (
            !list.nextCursor || list.loadingMore || !controller ||
            controller.signal.aborted
        ) return;
        setList((cur) => ({ ...cur, loadingMore: true, loadMoreError: null }));
        try {
            const data = await api<DocumentPageDto>(
                buildListUrl(list.nextCursor),
                { signal: controller.signal },
            );
            if (controller.signal.aborted) return;
            setList((cur) => ({
                ...cur,
                items: [...cur.items, ...data.items],
                nextCursor: data.nextCursor,
                loadingMore: false,
            }));
        } catch (cause: unknown) {
            if (!controller.signal.aborted) {
                setList((cur) => ({
                    ...cur,
                    loadingMore: false,
                    loadMoreError: errorText(cause, "加载更多失败"),
                }));
            }
        }
    };

    // ---- Commands
    const createTarget = resolveCreateTarget({
        activeNoteId: routeNoteId,
        treeMode,
        notebooks,
        noteNotebookId,
    });
    const ops = useDocumentNotebookOperations({
        notebooks,
        onChanged: refresh,
        onNotebookDeleted: (id) => {
            const next = new Set(expandedRef.current);
            next.delete(notebookKey(id));
            commitExpanded(next);
            commitPage(notebookKey(id), null);
        },
        onNotebookCreated: (parentId) => {
            if (parentId !== null) setExpanded(notebookKey(parentId), true);
        },
    });
    const newNote = (notebookId: string | null) =>
        onNewDocument({ notebookId, isHomeFixed: false });
    const openNote = async (id: string) => {
        if (await onOpenDocument(id)) {
            if (treeMode) setScrollTarget(noteItemId(id));
        }
    };
    const openResult = async (item: DocumentSummaryDto) => {
        if (!isSearching) return openNote(item.id);
        const id = item.id;
        const top = sidebarScrollRef.current?.scrollTop ?? 0;
        const count = list.items.length;
        const { filters, setFilters, setRestore } = search;
        const nonce = locateSearchResult(userId, item, trimmedQuery, "sidebar", () => {
            setFilters(filters);
            onQueryChange(query);
            setRestore({ id, top, count });
            revealSearch();
        });
        if (!await onOpenDocument(id) && nonce) clearDocumentLocate(userId, id, nonce);
    };
    const selectScope = (next: DocumentsScope) => {
        onScopeChange(next);
        if (isSearching) {
            search.setPrior(null);
            onQueryChange("");
        }
    };
    const showTag = (tag: string) => {
        if (!isSearching && scope.type === "tag" && scope.tag === tag) {
            onScopeChange({ type: "tree" });
            return;
        }
        selectScope({ type: "tag", tag });
    };
    const handleTrashed = (id: string) => {
        if (routeNoteId === id) onDocumentTrashed(id);
    };

    // ---- Tree rendering state
    const entries = useMemo(() => buildTreeEntries(tree, expanded, pages), [
        tree,
        expanded,
        pages,
    ]);
    const [moveError, setMoveError] = useState<string | null>(null);
    const [actionError, setActionError] = useState<string | null>(null);
    const [batch, setBatch] = useState<{
        key: string;
        items: DocumentSummaryDto[];
        notebooks: DocumentNotebookDto[];
    } | null>(null);
    const batchKey = JSON.stringify([activeListKey, treeMode, scope, query]);
    useEffect(() => { setBatch(null); }, [batchKey]);
    const moveTreeItem = async (
        move: Extract<TreeDropResult, { valid: true }>,
        target?: TreeEntry,
    ) => {
        setMoveError(null);
        try {
            const anchor = move.beforeId ?? move.afterId;
            const relative = { beforeId: move.beforeId, afterId: move.afterId };
            if (move.kind === "note") {
                const findNote = (id: string) => entries.find((row) => row.kind === "note" && row.note.id === id);
                const entry = findNote(move.id);
                const sibling = target ?? (anchor ? findNote(anchor) : undefined);
                if (entry?.kind !== "note") throw new Error("文档已变化，请刷新后重试");
                await api(`/api/documents/${move.id}/position`, json("POST", {
                    ...relative,
                    source: getDocumentPosition(entry.note, notebooks),
                    notebookId: move.notebookId,
                    targetPath: getNotebookPath(notebooks, move.notebookId),
                    anchorRevision: sibling?.kind === "note" ? sibling.note.positionRevision : undefined,
                }));
                if (alive.current) noteNotebooks.current.set(move.id, move.notebookId);
            } else {
                await api(`/api/document-notebooks/${move.id}/move`, json("POST", {
                    ...relative,
                    sourcePath: getNotebookPath(notebooks, move.id),
                    parentId: move.parentId,
                    targetPath: getNotebookPath(notebooks, move.parentId),
                    anchorRevision: anchor && target?.kind === "notebook" ? target.node.notebook.hierarchyRevision : undefined,
                }));
            }
        } catch (cause) {
            if (alive.current) setMoveError(errorText(cause, "移动失败"));
        } finally {
            if (alive.current) refresh();
        }
    };
    const resolveDrop = (
        source: TreeEntry,
        target: TreeEntry,
        zone: TreeDropZone,
    ) => resolveTreeDrop({
        active: source,
        over: target,
        zone,
        entries,
        notebooks,
    });
    const currentTreeId = routeNoteId === null ||
            (isOverviewScope && state.view === "documents/root")
        ? null
        : noteItemId(routeNoteId);
    const [activeId, setActiveId] = useState<string | null>(null);
    const rovingId = resolveActiveId(entries, activeId, currentTreeId);
    const treeRoot = useRef<HTMLDivElement>(null);
    const sidebarScrollRef = useRef<HTMLDivElement>(null);
    const { restore, setRestore, setFilters, prior, setPrior } = search;
    useEffect(() => {
        if (!isSearching) setFilters(null);
    }, [isSearching, setFilters]);
    useEffect(() => {
        if (!prior || isSearching || listLoading) return;
        const panel = sidebarScrollRef.current;
        if (panel) panel.scrollTop = prior.top;
        setPrior(null);
    }, [prior, isSearching, listLoading, setPrior]);
    useEffect(() => {
        if (!restore || listLoading || !isSearching) return;
        const frame = requestAnimationFrame(() => {
            const panel = sidebarScrollRef.current;
            if (!panel) return;
            panel.scrollTop = restore.top;
            const row = panel.querySelector<HTMLElement>(
                `[data-document-id="${CSS.escape(restore.id)}"] .documents-summary-open`,
            );
            const input = panel.closest(".documents-workspace")?.querySelector<HTMLElement>("[data-workspace-search]");
            (row ?? input)?.focus({ preventScroll: true });
            setRestore(null);
        });
        return () => cancelAnimationFrame(frame);
    }, [restore, listLoading, isSearching, setRestore]);
    const changeQuery = (value: string) => {
        if (!isSearching && value.trim()) {
            setPrior({ top: sidebarScrollRef.current?.scrollTop ?? 0, count: treeMode ? 0 : list.items.length });
        }
        if (!isSearching && value.trim() && scope.type === "tree" && activeId) {
            const entry = entries.find((node) => node.id === activeId);
            if (entry?.kind === "notebook") setFilters({ notebookId: entry.node.notebook.id });
        }
        onQueryChange(value);
    };
    useScrollEdges(sidebarScrollRef, [
        entries.length,
        list.items.length,
        treeMode,
    ]);
    useEffect(() => {
        if (scrollTarget === null) return;
        const element = treeRoot.current?.querySelector<HTMLElement>(
            `[data-tree-id="${CSS.escape(scrollTarget)}"]`,
        );
        if (!element) return;
        element.scrollIntoView({ block: "nearest" });
        setScrollTarget(null);
    }, [scrollTarget, entries]);

    const activateEntry = (entry: TreeEntry) => {
        if (entry.kind === "notebook") {
            setExpanded(entry.nodeKey, !expandedRef.current.has(entry.nodeKey));
        } else if (entry.kind === "note") void openNote(entry.note.id);
        else if (entry.kind === "more") void loadMoreNode(entry.nodeKey);
        else if (entry.retry) void loadNode(entry.nodeKey);
    };

    const renderEntry = (entry: TreeEntry) => {
        switch (entry.kind) {
            case "notebook": {
                const { notebook, depth, hasChildren, siblingIndex, siblings } =
                    entry.node;
                const isRenaming = renamingNotebookId === notebook.id;
                const isActive = rovingId === entry.id;
                const moveParents = hasChildren
                    ? []
                    : ops.rootNotebooks.filter((r) => r.id !== notebook.id);
                const currentParentId = notebook.parentId ?? null;
                return (
                    <NotesTreeRow
                        key={entry.id}
                        entry={entry}
                        label={notebook.name}
                        actionLabel={`文件夹操作：${notebook.name}`}
                        disableDrag={isRenaming}
                        extraActions={
                            <Tooltip>
                                <TooltipTrigger
                                    render={
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon"
                                            className="documents-row-action documents-tree-action"
                                            data-tree-action=""
                                            data-notes-action="create-in-notebook"
                                            tabIndex={isActive ? 0 : -1}
                                            aria-label={`在“${notebook.name}”中新建文档`}
                                            onClick={(event) => {
                                                event.stopPropagation();
                                                newNote(notebook.id);
                                            }}
                                            onContextMenu={(event) =>
                                                event.stopPropagation()}
                                        />
                                    }
                                >
                                    <ChromeIcon
                                        name="plus"
                                        fallback={Plus}
                                        className="icon-sm"
                                    />
                                </TooltipTrigger>
                                <TooltipContent>新建文档</TooltipContent>
                            </Tooltip>
                        }
                        onRenameShortcut={() => {
                            setRenamingDocId(null);
                            setRenamingNotebookId(notebook.id);
                        }}
                        menu={(kind) => {
                            const isContext = kind === "context";
                            const Item = isContext
                                ? ContextMenuItem
                                : DropdownMenuItem;
                            const Separator = isContext
                                ? ContextMenuSeparator
                                : DropdownMenuSeparator;
                            const Sub = isContext
                                ? ContextMenuSub
                                : DropdownMenuSub;
                            const SubTrigger = isContext
                                ? ContextMenuSubTrigger
                                : DropdownMenuSubTrigger;
                            const SubContent = isContext
                                ? ContextMenuSubContent
                                : DropdownMenuSubContent;
                            return (
                                <>
                                    <Item onClick={() => newNote(notebook.id)}>
                                        <ChromeIcon name="plus" fallback={Plus} className="icon-md" />
                                        <span>新建文档</span>
                                    </Item>
                                    {depth === 0 && (
                                        <Item
                                            onClick={() =>
                                                ops.createNotebook(notebook.id)}
                                        >
                                            <ChromeIcon name="folder-plus" fallback={FolderPlus} className="icon-md" />
                                            <span>新建子文件夹</span>
                                        </Item>
                                    )}
                                    <Separator />
                                    <Item
                                        data-notes-action="rename"
                                        onClick={() => {
                                            setRenamingDocId(null);
                                            setRenamingNotebookId(notebook.id);
                                        }}
                                    >
                                        <ChromeIcon name="pencil" fallback={Pencil} className="icon-md" />
                                        <span>重命名</span>
                                    </Item>
                                    {hasChildren
                                        ? (
                                            <Item
                                                data-notes-action="move"
                                                disabled
                                                title="含子文件夹，无法移动"
                                            >
                                                <FolderInput className="icon-md" />
                                                <span>移动</span>
                                            </Item>
                                        )
                                        : (
                                            <Sub>
                                                <SubTrigger data-notes-action="move">
                                                    <FolderInput className="icon-md" />
                                                    <span>移动到</span>
                                                </SubTrigger>
                                                <SubContent
                                                    aria-label="移动到上级文件夹"
                                                    className="max-h-[280px] overflow-y-auto"
                                                >
                                                    <Item
                                                        disabled={currentParentId ===
                                                            null ||
                                                            ops.isPending}
                                                        onClick={() =>
                                                            void ops.moveTo(
                                                                notebook,
                                                                null,
                                                            )}
                                                    >
                                                        {currentParentId ===
                                                                null && (
                                                            <ChromeIcon
                                                                name="check"
                                                                fallback={Check}
                                                                className="icon-sm"
                                                                aria-hidden="true"
                                                            />
                                                        )}
                                                        <span>顶层</span>
                                                    </Item>
                                                    {moveParents.map((r) => {
                                                        const isCurrent =
                                                            currentParentId ===
                                                                r.id;
                                                        return (
                                                            <Item
                                                                key={r.id}
                                                                disabled={isCurrent ||
                                                                    ops
                                                                        .isPending}
                                                                onClick={() =>
                                                                    void ops
                                                                        .moveTo(
                                                                            notebook,
                                                                            r.id,
                                                                        )}
                                                            >
                                                                {isCurrent && (
                                                                    <ChromeIcon
                                                                        name="check"
                                                                        fallback={Check}
                                                                        className="icon-sm"
                                                                        aria-hidden="true"
                                                                    />
                                                                )}
                                                                <span>
                                                                    {r.name}
                                                                </span>
                                                            </Item>
                                                        );
                                                    })}
                                                </SubContent>
                                            </Sub>
                                        )}
                                    <Item
                                        data-notes-action="move-up"
                                        disabled={siblingIndex === 0}
                                        onClick={() =>
                                            ops.reorder(entry.node, "up")}
                                    >
                                        <ChromeIcon name="arrow-up" fallback={ArrowUp} className="icon-md" />
                                        <span>上移</span>
                                    </Item>
                                    <Item
                                        data-notes-action="move-down"
                                        disabled={siblingIndex ===
                                            siblings.length - 1}
                                        onClick={() =>
                                            ops.reorder(entry.node, "down")}
                                    >
                                        <ChromeIcon name="arrow-down" fallback={ArrowDown} className="icon-md" />
                                        <span>下移</span>
                                    </Item>
                                    <Separator />
                                    <Item
                                        variant="destructive"
                                        onClick={() => ops.remove(notebook)}
                                    >
                                        <ChromeIcon name="trash" fallback={Trash2} className="icon-md" />
                                        <span>删除</span>
                                    </Item>
                                </>
                            );
                        }}
                    >
                        <span
                            className="documents-tree-lead-slot flex-none"
                            aria-hidden="true"
                        >
                            <ChromeIcon
                                name={entry.expanded
                                    ? "chevron-down"
                                    : "chevron-right"}
                                fallback={entry.expanded
                                    ? ChevronDown
                                    : ChevronRight}
                                className="icon-sm text-[var(--muted)]"
                            />
                        </span>
                        {isRenaming
                            ? (
                                <InlineRenameInput
                                    initialValue={notebook.name}
                                    ariaLabel="文件夹名称"
                                    maxLength={100}
                                    variant="row"
                                    onCommit={async (nextName) => {
                                        await ops.renameCommit(
                                            notebook,
                                            nextName,
                                        );
                                        setRenamingNotebookId(null);
                                    }}
                                    onCancel={() => setRenamingNotebookId(null)}
                                    onError={setActionError}
                                />
                            )
                            : (
                                <span className="min-w-0 flex-1 truncate text-[length:var(--font-body-size)] leading-[var(--font-body-line-height)]">
                                    {notebook.name}
                                </span>
                            )}
                    </NotesTreeRow>
                );
            }
            case "note": {
                const key = entry.note.notebookId === null
                    ? ROOT_KEY
                    : notebookKey(entry.note.notebookId);
                const siblings = pages.get(key)?.items ?? [];
                const index = siblings.findIndex((item) =>
                    item.id === entry.note.id
                );
                const up = index > 0 ? siblings[index - 1] : undefined;
                const down = index >= 0 ? siblings[index + 1] : undefined;
                const moveNote = (
                    anchor: { beforeId: string } | { afterId: string },
                ) => void moveTreeItem({
                    valid: true,
                    kind: "note",
                    id: entry.note.id,
                    notebookId: entry.note.notebookId,
                    ...anchor,
                });
                return (
                    <TreeNoteRow
                        key={entry.id}
                        entry={entry}
                        notebooks={notebooks}
                        renaming={renamingDocId === entry.note.id}
                        onStartRename={() => {
                            setRenamingNotebookId(null);
                            setRenamingDocId(entry.note.id);
                        }}
                        onStopRename={() => setRenamingDocId(null)}
                        onMoveUp={up
                            ? () => moveNote({ beforeId: up.id })
                            : undefined}
                        onMoveDown={down
                            ? () => moveNote({ afterId: down.id })
                            : undefined}
                        onChanged={refresh}
                        onActionError={setActionError}
                        onTrashed={handleTrashed}
                    />
                );
            }
            case "more":
                return (
                    <NotesTreeRow key={entry.id} entry={entry} label="加载更多">
                        <span
                            className="documents-tree-lead-slot flex-none"
                            aria-hidden="true"
                        />
                        <span className="min-w-0 flex-1 truncate text-[length:var(--font-body-size)] leading-[var(--font-body-line-height)] text-[var(--muted)]">
                            {entry.loading
                                ? "加载中…"
                                : entry.error
                                ? `${entry.error}，重试`
                                : "加载更多"}
                        </span>
                    </NotesTreeRow>
                );
            case "status":
                return (
                    <NotesTreeRow
                        key={entry.id}
                        entry={entry}
                        label={entry.text}
                    >
                        <span
                            className="documents-tree-lead-slot flex-none"
                            aria-hidden="true"
                        />
                        <span className="min-w-0 flex-1 truncate text-[length:var(--font-body-size)] leading-[var(--font-body-line-height)] text-[var(--muted)]">
                            {entry.text}
                        </span>
                    </NotesTreeRow>
                );
        }
    };

    const [listLabel, scopeName] = isSearching
        ? ["搜索结果", !listLoading && !list.error && list.total !== undefined ? `搜索结果 · ${list.total}` : "搜索结果"]
        : scope.type === "recent"
        ? ["最近文档", "最近"]
        : scope.type === "favorite"
        ? ["收藏文档", "收藏"]
        : scope.type === "tag"
        ? [`标签：#${scope.tag}`, `#${scope.tag}`]
        : ["文档列表", "全部"];

    const listView = (
        <section
            className="flex min-w-0 flex-col gap-[var(--space-row-gap)]"
            aria-labelledby={listHeadingId}
        >
            <h3 id={listHeadingId} className="sr-only">{listLabel}</h3>
            {listLoading && (
                <LoadingState density="compact">加载中…</LoadingState>
            )}
            {list.error && (
                <AlertRow
                    message={list.error}
                    actionLabel="重试"
                    onAction={refresh}
                />
            )}
            {!listLoading && !list.error && list.items.length === 0 && (
                isSearching
                    ? (
                        <EmptyState
                            headingLevel={3}
                            density="inline"
                            title="无匹配结果"
                            action={
                                <Button
                                    variant="outline"
                                    size="sm"
                                    data-notes-action="clear-empty-query"
                                    onClick={() => onQueryChange("")}
                                >
                                    清空搜索
                                </Button>
                            }
                        />
                    )
                    : (
                        <EmptyState
                            headingLevel={3}
                            density="inline"
                            title="暂无文档"
                        />
                    )
            )}
            {!listLoading && list.items.length > 0 && (
                <div className="documents-workspace-list flex w-full min-w-0 flex-col gap-1">
                    {list.items.map((item) => (
                        <DocumentSummaryRow
                            key={item.id}
                            item={item}
                            selected={routeNoteId === item.id}
                            notebooks={notebooks}
                            onChanged={refresh}
                            onActionError={setActionError}
                            onOpenDocument={() => void openResult(item)}
                            onTrashed={handleTrashed}
                            renaming={renamingDocId === item.id}
                            onStartRename={() => {
                                setRenamingNotebookId(null);
                                setRenamingDocId(item.id);
                            }}
                            onStopRename={() => setRenamingDocId(null)}
                        />
                    ))}
                </div>
            )}
            {list.loadMoreError && (
                <AlertRow
                    message={list.loadMoreError}
                    actionLabel="重试"
                    onAction={() => void handleLoadMore()}
                />
            )}
            {list.loadingMore && (
                <LoadingState density="compact">加载中…</LoadingState>
            )}
            {!list.loading && !list.loadingMore && list.nextCursor && (
                <div className="flex justify-center pt-2">
                    <Button
                        variant="outline"
                        size="sm"
                        onClick={() => void handleLoadMore()}
                    >
                        加载更多
                    </Button>
                </div>
            )}
        </section>
    );

    return (
        <div
            className="workspace-root documents-workspace box-border flex h-full min-h-0 w-full min-w-0 flex-col gap-2 overflow-hidden pt-[var(--space-3)]"
            data-workspace-content="documents"
            data-sidebar-mode={treeMode ? "tree" : "list"}
        >
            <div className="documents-sidebar-header flex w-full min-w-0 flex-none items-center gap-[var(--space-1-5)] px-[var(--space-3)]">
                <div className="min-w-0 flex-1">
                    <WorkspaceSearch
                        ariaLabel="搜索文档"
                        placeholder="搜索"
                        value={query}
                        onChange={changeQuery}
                    />
                </div>
                {onCollapse && (
                    <div className="flex-none">
                        <SidebarIconButton
                            buttonRef={collapseRef}
                            label="文档侧栏"
                            tooltip="收起侧栏"
                            icon={<ChromeIcon name="panel-left-close" fallback={PanelLeftClose} className="icon-md" />}
                            expanded
                            controls="notes-sidebar"
                            onClick={onCollapse}
                        />
                    </div>
                )}
            </div>
            {(notebookError || moveError || actionError) && (
                <div className="documents-sidebar-alerts flex min-w-0 flex-none flex-col gap-2 px-[var(--space-3)]">
                    {notebookError && (
                        <AlertRow
                            message={notebookError}
                            actionLabel="重试"
                            onAction={refresh}
                        />
                    )}
                    {moveError && <AlertRow message={moveError} />}
                    {actionError && (
                        <AlertRow
                            message={actionError}
                            actionLabel="关闭"
                            onAction={() => setActionError(null)}
                        />
                    )}
                </div>
            )}
            {isSearching ? (
                <DocumentSearchScope search={search} notebooks={tree.nodes} tags={tags} />
            ) : <div
                ref={fixedEntriesRef}
                className="documents-fixed-entries sliding-indicator flex min-w-0 flex-none flex-col gap-1 px-[var(--space-3)]"
                role="group"
                aria-label="快捷视图"
            >
                {(
                    [
                        {
                            type: "tasks",
                            label: "待办",
                            iconName: "check-square",
                            Icon: CheckSquare,
                            count: totalOpenTasks > 0
                                ? totalOpenTasks
                                : undefined,
                        },
                        { type: "snippets", label: "片段", iconName: "terminal", Icon: Terminal },
                        { type: "recent", label: "最近", iconName: "clock", Icon: Clock },
                        { type: "favorite", label: "收藏", iconName: "star", Icon: Star },
                    ] as const
                ).map(({ type, label, iconName, Icon, ...rest }) => {
                    const count = "count" in rest ? rest.count : undefined;
                    const pressed = !isSearching && (
                        type === "tasks" || type === "snippets"
                            ? state.view === "documents/root" &&
                                scope.type === type
                            : scope.type === type
                    );
                    return (
                        <Button
                            key={type}
                            variant="ghost"
                            data-notes-view={type}
                            className="documents-entry"
                            aria-pressed={pressed}
                            onClick={() => {
                                if (
                                    !isSearching &&
                                    (type === "recent" ||
                                        type === "favorite") &&
                                    scope.type === type
                                ) {
                                    selectScope({ type: "tree" });
                                } else {
                                    selectScope({ type });
                                }
                            }}
                        >
                            <ChromeIcon name={iconName} fallback={Icon} className="icon-md" aria-hidden="true" />
                            <span className="min-w-0 flex-1 truncate text-start">
                                {label}
                            </span>
                            {count !== undefined && (
                                <span className="documents-entry-count flex-none text-[length:var(--font-metadata-size)] leading-none text-[var(--muted)] tabular-nums">
                                    {count}
                                </span>
                            )}
                        </Button>
                    );
                })}
            </div>}
            {!isSearching && tags.length > 0 && (
                <div
                    className="documents-tags-section flex min-w-0 flex-none flex-wrap gap-1 overflow-y-auto px-[var(--space-3)]"
                    role="group"
                    aria-label="标签筛选"
                >
                    {tags.map((item) => (
                        <Button
                            key={item.tag}
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="documents-tag-chip inline-flex h-auto max-w-full items-center gap-1"
                            aria-pressed={!isSearching &&
                                scope.type === "tag" &&
                                scope.tag === item.tag}
                            onClick={() => showTag(item.tag)}
                        >
                            <span className="truncate">
                                #{item.tag}
                            </span>
                            <span className="flex-none tabular-nums opacity-72">
                                {item.count}
                            </span>
                        </Button>
                    ))}
                </div>
            )}
            <section
                className="documents-notebook-area flex min-h-0 min-w-0 flex-1 flex-col gap-1 overflow-hidden pt-2"
                aria-label="文档目录"
            >
                <div className="documents-notebooks-row flex min-w-0 flex-none items-center gap-0 px-[var(--space-3)]">
                    <div className="documents-notebooks-heading flex m-0 min-w-0 flex-1 items-center">
                        {treeMode
                            ? (
                                <span className="documents-section-label min-w-0 flex-1 truncate text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] font-medium text-[var(--muted)]">
                                    目录
                                </span>
                            )
                            : (
                                <Button
                                    variant="ghost"
                                    data-notes-view="tree"
                                    className="documents-entry"
                                    aria-label={`返回目录，当前：${scopeName}`}
                                    title="返回目录"
                                    onClick={() => selectScope({ type: "tree" })}
                                >
                                    <ChromeIcon
                                        name="chevron-left"
                                        fallback={ChevronLeft}
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                    <span>{scopeName}</span>
                                </Button>
                            )}
                    </div>
                    <SidebarIconButton
                        action="batch-move"
                        label="批量移动"
                        tooltip="批量移动"
                        icon={<FolderInput className="icon-md" />}
                        disabled={!notebooksLoaded || (treeMode
                            ? !entries.some((entry) => entry.kind === "note")
                            : listLoading || !!list.error || list.loadedKey !== activeListKey || list.items.length === 0)}
                        onClick={() => setBatch({
                            key: batchKey,
                            items: treeMode ? entries.flatMap((row) => row.kind === "note" ? [row.note] : []) : list.items,
                            notebooks,
                        })}
                    />
                    <SidebarIconButton
                        action="create"
                        label="新建文档"
                        tooltip={createTargetTitle(createTarget)}
                        icon={
                            <ChromeIcon
                                name="plus"
                                fallback={Plus}
                                className="icon-md"
                            />
                        }
                        onClick={() => newNote(createTarget.notebookId)}
                    />
                    <SidebarIconButton
                        action="create-notebook"
                        label="新建文件夹"
                        tooltip="新建文件夹"
                        icon={<ChromeIcon name="folder-plus" fallback={FolderPlus} className="icon-md" />}
                        disabled={ops.isPending}
                        onClick={() => ops.createNotebook("")}
                    />
                </div>
                <div
                    ref={sidebarScrollRef}
                    className="documents-sidebar-scroll flex min-h-0 flex-1 flex-col gap-2 overflow-x-hidden overflow-y-auto overscroll-contain px-[var(--space-3)] pb-2"
                >
                    {treeMode
                        ? (
                            <div ref={treeRoot}>
                                <NotesTree
                                    label="文档目录"
                                    entries={entries}
                                    activeId={rovingId}
                                    currentId={currentTreeId}
                                    onActiveChange={setActiveId}
                                    onToggle={setExpanded}
                                    onActivate={activateEntry}
                                    resolveDrop={resolveDrop}
                                    disabled={dragDisabled}
                                    onDrop={(source, target, zone) => {
                                        const result = resolveDrop(
                                            source,
                                            target,
                                            zone,
                                        );
                                        if (!result.valid) return;
                                        const destination =
                                            result.kind === "note"
                                                ? result.notebookId
                                                : result.parentId;
                                        if (destination !== null) {
                                            setExpanded(
                                                notebookKey(destination),
                                                true,
                                            );
                                        }
                                        void moveTreeItem(result, target);
                                    }}
                                    onDragHoverExpand={(entry) => {
                                        if (
                                            entry.kind === "notebook" &&
                                            !entry.expanded
                                        ) setExpanded(entry.nodeKey, true);
                                    }}
                                >
                                    {renderEntry}
                                </NotesTree>
                            </div>
                        )
                        : listView}
                </div>
            </section>
            {batch?.key === batchKey && (
                <DocumentMoveDialog
                    items={batch.items}
                    notebooks={batch.notebooks}
                    onClose={() => setBatch(null)}
                    onChanged={refresh}
                />
            )}
            <div className="documents-sidebar-footer flex-none px-[var(--space-3)] py-2">
                <Button
                    variant="ghost"
                    className="documents-entry"
                    onClick={(event) => onOpenTrash(event.currentTarget)}
                >
                    <ChromeIcon name="trash" fallback={Trash2} className="icon-md" aria-hidden="true" />
                    <span>回收站</span>
                </Button>
            </div>
            {ops.dialogs}
        </div>
    );
}

/** A note node: its own row, the shared note menu and the dialogs those actions open. */
function TreeNoteRow(p: {
    entry: Extract<TreeEntry, { kind: "note" }>;
    notebooks: DocumentNotebookDto[];
    onChanged: () => void;
    onTrashed: (id: string) => void;
    onActionError?: (message: string) => void;
    onMoveUp?: () => void;
    onMoveDown?: () => void;
    renaming: boolean;
    onStartRename: () => void;
    onStopRename: () => void;
}) {
    const item = p.entry.note;
    const actions = useDocumentActions({
        item,
        notebooks: p.notebooks,
        onChanged: p.onChanged,
        onTrashed: p.onTrashed,
        onError: p.onActionError,
        onStartRename: p.onStartRename,
        showReorderActions: true,
        onMoveUp: p.onMoveUp,
        onMoveDown: p.onMoveDown,
    });
    const { emoji, text } = splitLeadingEmoji(item.displayTitle);
    return (
        <NotesTreeRow
            entry={p.entry}
            label={`${item.displayTitle}${item.isFavorite ? "，已收藏" : ""}`}
            actionLabel={`文档操作：${item.displayTitle}`}
            disableDrag={p.renaming || item.kind === "inbox" || item.locked}
            onRenameShortcut={actions.canRename ? actions.rename : undefined}
            menu={(kind) => (
                <DocumentActionMenuItems actions={actions} menu={kind} />
            )}
            after={actions.dialogs}
        >
            <span
                className="documents-tree-lead-slot flex-none"
                aria-hidden="true"
            >
                {emoji
                    ? <span className="documents-tree-emoji">{emoji}</span>
                    : (
                        <ChromeIcon name="file-text" fallback={FileText} className="icon-sm documents-tree-file-icon" />
                    )}
            </span>
            {p.renaming
                ? (
                    <InlineRenameInput
                        initialValue={item.title ?? ""}
                        ariaLabel="文档标题"
                        placeholder="无标题文档"
                        maxLength={DOCUMENT_TITLE_MAX_LENGTH}
                        allowEmpty
                        variant="row"
                        onCommit={async (nextTitle) => {
                            await actions.renameCommit(nextTitle);
                            p.onStopRename();
                        }}
                        onCancel={p.onStopRename}
                        onError={p.onActionError}
                    />
                )
                : (
                    <>
                        <span className="min-w-0 flex-1 truncate text-[length:var(--font-body-size)] leading-[var(--font-body-line-height)]">
                            {text}
                        </span>
                        <NoteMarkers item={item} />
                    </>
                )}
        </NotesTreeRow>
    );
}
