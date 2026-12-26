import {
    type CSSProperties,
    lazy,
    type ReactNode,
    type RefObject,
    Suspense,
    useCallback,
    useContext,
    useEffect,
    useRef,
    useState,
} from "react";
import { createPortal } from "react-dom";
import type { DocumentsRoute, DocumentsScope } from "./workspace-state.ts";
import type { DocumentDto } from "@shared/documents.ts";
import { ChromeIcon } from "../../components/ui/retro-pixel-icons.tsx";
import { PanelLeftClose, PanelLeftOpen } from "lucide-react";
import {
    EmptyState,
    LoadingState,
} from "../../components/searcher/semantic.tsx";
import { Button } from "../../components/ui/button.tsx";
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from "../../components/ui/tooltip.tsx";
import { DocumentsSidebar } from "./DocumentsSidebar.tsx";
import { WindowDrawer } from "../../components/ui/window-drawer.tsx";
import { WindowOverlay } from "../../components/ui/window-overlay.tsx";
import { PaneResizeHandle } from "../../components/searcher/PaneResizeHandle.tsx";
import {
    deviceStorage,
    effectivePaneWidth,
    maxPaneWidth,
    readSidebarWidth,
    SIDEBAR_WIDTH,
    writeSidebarWidth,
} from "../documents/device-preferences.ts";
import { BREAKPOINTS } from "../../design-system/breakpoints.ts";
import type { MentionedNoteItem } from "../ask/NoteMentionPicker.tsx";
import type { DocumentEventSubscriptions } from "../documents/document-event-subscriptions.ts";
import { clearDocumentAssetCache } from "../documents/document-attachments-api.ts";
import { documentLruCache } from "../documents/document-cache.ts";
import {
    clearCachedDocumentLockStatus,
    fetchDocumentLockStatus,
    getCachedDocumentLockStatus,
    relockDocumentLockKeepalive,
    relockDocumentLockSession,
} from "../documents/document-lock-api.ts";
import { documentSelfEchoRegistry } from "../documents/document-self-echo.ts";
import { MilkdownEnginePool } from "../documents/milkdown-engine-pool.ts";
import type {
    DocumentEditorDraftSync,
    DocumentEditorTaskBridge,
    PendingTaskToggle,
} from "../documents/document-session-types.ts";
import { WorkspaceActivity } from "./WorkspaceActivity.ts";

/** A wider sidebar never leaves the editor narrower than at the persistent threshold. */
const MIN_EDITOR_WIDTH = BREAKPOINTS.notesSidebar - SIDEBAR_WIDTH.default;

/**
 * The drawer opens on the navigation, not in its search field: the current
 * note (the tree's roving stop or the open list row), else the tree, else the
 * drawer itself. Search stays one Tab away.
 */
function drawerInitialFocus(overlay: HTMLElement): HTMLElement {
    return overlay.querySelector<HTMLElement>(
        '[role="treeitem"][tabindex="0"]',
    ) ??
        overlay.querySelector<HTMLElement>('[aria-current="page"]') ??
        overlay.querySelector<HTMLElement>('[role="tree"]') ??
        overlay;
}

const DocumentEditor = lazy(() => import("../documents/DocumentEditor.tsx"));
const DocumentTasksView = lazy(() =>
    import("../documents/DocumentTasksView.tsx")
);
const DocumentSnippetsView = lazy(() => import("./DocumentSnippetsView.tsx"));

export interface DocumentsWorkspaceProps {
    state: DocumentsRoute;
    userId: string;
    query: string;
    onQueryChange: (query: string) => void;
    scope: DocumentsScope;
    onScopeChange: (scope: DocumentsScope) => void;
    onDocumentTrashed: (id: string) => void;
    onOpenDocument: (id: string) => Promise<boolean>;
    onNewDocument: (
        target: {
            notebookId: string | null;
            isHomeFixed: boolean;
            kind?: "doc" | "snippet";
        },
    ) => Promise<boolean>;
    onNavigateRoot?: () => Promise<boolean>;
    onCreated: (id: string) => void;
    sidebarPersistent: boolean;
    sidebarOpen: boolean;
    onSidebarOpenChange: (open: boolean) => void;
    sidebarTriggerRef: RefObject<HTMLButtonElement | null>;
    /** Leading titlebar mount point for the unified sidebar toggle. */
    windowLeading?: HTMLElement | null;
    /** Full screen presents the sidebar as a floating drawer toggled from the titlebar. */
    fullScreen?: boolean;
    /** True while the notes window is still resolving its initial note (e.g. last-opened). */
    restoring?: boolean;
    onOpenTrash: (origin?: HTMLElement | null) => void;
    narrow: boolean;
    onDirtyChange?: (dirty: boolean) => void;
    eventSubscriptions?: DocumentEventSubscriptions;
    onDocumentUpdated?: (document: DocumentDto) => void;
    onDraftSync?: (draft: DocumentEditorDraftSync | null) => void;
    onTaskBridgeChange?: (bridge: DocumentEditorTaskBridge | null) => void;
    onTakePendingTasks?: (
        documentId: string,
    ) => Promise<readonly PendingTaskToggle[]>;
    onRestorePendingTasks?: (
        documentId: string,
        toggles: readonly PendingTaskToggle[],
    ) => void;
    onTaskConflict?: (document: DocumentDto) => void;
    onAskWithNote?: (payload: {
        note: MentionedNoteItem;
        draft?: string;
        origin?: HTMLElement | null;
    }) => void;
}

function EditorPanePlaceholder({
    leading,
    children,
}: {
    leading: ReactNode;
    children: ReactNode;
}) {
    return (
        <div className="documents-editor-empty relative flex min-h-0 min-w-0 flex-1 flex-col items-center justify-center">
            {leading && (
                <div className="document-editor-header document-editor-header--bare absolute top-0 left-0 flex items-center gap-[var(--space-control-gap)]">
                    {leading}
                </div>
            )}
            {children}
        </div>
    );
}

export function DocumentsWorkspace(props: DocumentsWorkspaceProps) {
    const active = useContext(WorkspaceActivity);
    const [revision, setRevision] = useState(0);
    const [focusTitleSignal, setFocusTitleSignal] = useState<number>();
    const [sidebarWidth, setSidebarWidth] = useState(() =>
        readSidebarWidth(deviceStorage(), props.userId)
    );
    const [hostWidth, setHostWidth] = useState(0);
    const layoutRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const host = layoutRef.current;
        if (!host) return;
        const observer = new ResizeObserver((entries) =>
            setHostWidth(entries[0]?.contentRect.width ?? 0)
        );
        observer.observe(host);
        return () => observer.disconnect();
    }, []);
    const effectiveSidebarWidth = effectivePaneWidth(
        sidebarWidth,
        hostWidth,
        MIN_EDITOR_WIDTH,
        SIDEBAR_WIDTH,
    );
    const [restoreDrawerFocus, setRestoreDrawerFocus] = useState(true);
    const [outlineOpen, setOutlineOpen] = useState(false);
    const [outlineRestoreFocus, setOutlineRestoreFocus] = useState(true);
    const [outlineMount, setOutlineMount] = useState<HTMLDivElement | null>(
        null,
    );
    const outlineTriggerRef = useRef<HTMLButtonElement>(null);
    const [attachmentsOpen, setAttachmentsOpen] = useState(false);
    const [attachmentsRestoreFocus, setAttachmentsRestoreFocus] = useState(
        true,
    );
    const [attachmentsMount, setAttachmentsMount] = useState<
        HTMLDivElement | null
    >(null);
    const attachmentsTriggerRef = useRef<HTMLButtonElement>(null);
    const [newSession, setNewSession] = useState(0);
    const createdId = useRef<string | null>(null);
    // Where notes the sidebar has not loaded live; a new note's notebook is known here.
    const noteNotebooks = useRef(new Map<string, string | null>());
    const sidebarPatcherRef = useRef<((doc: DocumentDto) => void) | null>(null);
    const registerDocumentPatcher = useCallback(
        (patcher: ((doc: DocumentDto) => void) | null) => {
            sidebarPatcherRef.current = patcher;
        },
        [],
    );
    const activeLockedDocIdRef = useRef<string | null>(null);
    const flushBeforeLeaveRef = useRef<(() => Promise<void>) | null>(null);
    const relockChainRef = useRef<Promise<void>>(Promise.resolve());
    const registerBeforeLeaveFlush = useCallback(
        (flush: (() => Promise<void>) | null) => {
            flushBeforeLeaveRef.current = flush;
        },
        [],
    );
    const handleEditorDocumentUpdated = useCallback((doc: DocumentDto) => {
        if (doc.notebookId !== undefined) {
            noteNotebooks.current.set(doc.id, doc.notebookId);
        }
        if (doc.isLocked && !doc.locked) {
            activeLockedDocIdRef.current = doc.id;
        } else if (activeLockedDocIdRef.current === doc.id) {
            activeLockedDocIdRef.current = null;
        }
        sidebarPatcherRef.current?.(doc);
        props.onDocumentUpdated?.(doc);
    }, [props.onDocumentUpdated]);
    const relockOnLeaveIfNeeded = useCallback(
        async (nextDocId?: string | null) => {
            const status = getCachedDocumentLockStatus();
            const currentLocked = activeLockedDocIdRef.current;
            if (
                status?.autoLockPolicy !== "on_leave" ||
                !currentLocked ||
                (nextDocId && currentLocked === nextDocId)
            ) {
                await relockChainRef.current;
                return;
            }
            activeLockedDocIdRef.current = null;
            const flush = flushBeforeLeaveRef.current;
            const run = relockChainRef.current.then(async () => {
                // Flush pending edits before revoking the grant so debounced changes are not dropped with 423.
                await flush?.().catch(() => {});
                enginePoolRef.current?.purgeIdle();
                clearDocumentAssetCache();
                await relockDocumentLockSession().catch(() => {});
                setRevision((value) => value + 1);
            });
            relockChainRef.current = run;
            await run;
        },
        [],
    );
    const enginePoolRef = useRef<MilkdownEnginePool | null>(null);
    if (!enginePoolRef.current) {
        enginePoolRef.current = new MilkdownEnginePool({ maxIdle: 1 });
    }
    const previousUserIdRef = useRef(props.userId);
    useEffect(() => {
        if (previousUserIdRef.current !== props.userId) {
            const prevUserId = previousUserIdRef.current;
            previousUserIdRef.current = props.userId;
            enginePoolRef.current?.clearUser(prevUserId);
            documentLruCache.clearUser(prevUserId);
            documentSelfEchoRegistry.clearUser(prevUserId);
            clearDocumentAssetCache();
            clearCachedDocumentLockStatus();
        }
    }, [props.userId]);
    useEffect(() => () => {
        enginePoolRef.current?.destroyAll();
        documentLruCache.clear();
        documentSelfEchoRegistry.clear();
        clearDocumentAssetCache();
        clearCachedDocumentLockStatus();
    }, []);
    const currentDocId = props.state.view === "documents/edit"
        ? props.state.id
        : null;
    useEffect(() => {
        if (!props.eventSubscriptions) return;
        return props.eventSubscriptions.subscribeLock(() => {
            enginePoolRef.current?.purgeIdle();
            clearDocumentAssetCache();
            void fetchDocumentLockStatus({ force: true }).catch(() => {});
            setRevision((value) => value + 1);
        });
    }, [props.eventSubscriptions]);
    useEffect(() => {
        const handlePageHide = () => {
            const status = getCachedDocumentLockStatus();
            if (
                status?.autoLockPolicy === "on_leave" &&
                activeLockedDocIdRef.current
            ) {
                activeLockedDocIdRef.current = null;
                enginePoolRef.current?.purgeIdle();
                clearDocumentAssetCache();
                relockDocumentLockKeepalive();
            }
        };
        window.addEventListener("pagehide", handlePageHide);
        return () => window.removeEventListener("pagehide", handlePageHide);
    }, []);
    const prevDocIdRef = useRef<string | null>(currentDocId);
    useEffect(() => {
        const prevDocId = prevDocIdRef.current;
        prevDocIdRef.current = currentDocId;
        if (prevDocId && prevDocId !== currentDocId) {
            void relockOnLeaveIfNeeded(currentDocId);
        }
    }, [currentDocId, relockOnLeaveIfNeeded]);
    useEffect(() => {
        if (!active) {
            void relockOnLeaveIfNeeded(null);
        }
    }, [active, relockOnLeaveIfNeeded]);
    const refresh = () => setRevision((value) => value + 1);
    const collapseRef = useRef<HTMLButtonElement>(null);
    // The collapse and expand buttons replace each other; focus follows the toggle.
    const toggleFocus = useRef<"expand" | "collapse" | null>(null);
    const triggerFocusPending = useRef(false);
    const setSidebarTrigger = useCallback(
        (element: HTMLButtonElement | null) => {
            if (
                !element &&
                props.sidebarTriggerRef.current === document.activeElement
            ) {
                triggerFocusPending.current = true;
                queueMicrotask(() => {
                    triggerFocusPending.current = false;
                });
            }
            props.sidebarTriggerRef.current = element;
            if (element && triggerFocusPending.current) {
                triggerFocusPending.current = false;
                const current = document.activeElement;
                if (
                    !current || current === document.body ||
                    !current.isConnected
                ) {
                    element.focus();
                }
            }
        },
        [props.sidebarTriggerRef],
    );
    const useDrawerMode = !props.sidebarPersistent || Boolean(props.fullScreen);
    const closeDrawer = (restoreFocus: boolean) => {
        if (!useDrawerMode) return;
        setRestoreDrawerFocus(restoreFocus);
        props.onSidebarOpenChange(false);
    };
    const setOutline = (open: boolean, restoreFocus = true) => {
        if (open) {
            setAttachmentsRestoreFocus(false);
            setAttachmentsOpen(false);
        }
        setOutlineRestoreFocus(restoreFocus);
        setOutlineOpen(open);
    };
    const setAttachments = (open: boolean, restoreFocus = true) => {
        if (open) {
            setOutlineRestoreFocus(false);
            setOutlineOpen(false);
        }
        setAttachmentsRestoreFocus(restoreFocus);
        setAttachmentsOpen(open);
    };

    const useLeadingToggle = Boolean(props.windowLeading);

    useEffect(() => {
        if (useDrawerMode || useLeadingToggle) return;
        const target = toggleFocus.current;
        toggleFocus.current = null;
        if (target === "expand" && props.sidebarOpen) {
            collapseRef.current?.focus();
        } else if (target === "collapse" && !props.sidebarOpen) {
            props.sidebarTriggerRef.current?.focus();
        }
    }, [
        props.sidebarOpen,
        useDrawerMode,
        props.sidebarTriggerRef,
        useLeadingToggle,
    ]);
    useEffect(() => {
        if (props.sidebarOpen) setRestoreDrawerFocus(true);
    }, [props.sidebarOpen]);
    useEffect(() => {
        if (props.sidebarOpen && useDrawerMode) {
            setOutline(false, false);
            setAttachments(false, false);
        }
    }, [props.sidebarOpen, useDrawerMode]);
    useEffect(() => {
        if (!props.narrow) {
            setOutlineOpen(false);
            setAttachmentsOpen(false);
        }
    }, [props.narrow]);

    const sidebarToggle = useLeadingToggle ||
            (!useDrawerMode && props.sidebarOpen)
        ? null
        : (
            <Tooltip>
                <TooltipTrigger
                    render={
                        <Button
                            ref={setSidebarTrigger}
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label="文档侧栏"
                            aria-expanded={props.sidebarOpen}
                            aria-pressed={props.sidebarOpen}
                            aria-controls="notes-sidebar"
                            // While the drawer is open its own collapse button is the
                            // control; this one sits on the inert card underneath.
                            aria-hidden={useDrawerMode &&
                                    props.sidebarOpen
                                ? true
                                : undefined}
                            onClick={() => {
                                setRestoreDrawerFocus(true);
                                toggleFocus.current = "expand";
                                if (!props.sidebarOpen) {
                                    setOutline(false, false);
                                }
                                props.onSidebarOpenChange(
                                    !props.sidebarOpen,
                                );
                            }}
                        />
                    }
                >
                    <ChromeIcon name="panel-left-open" fallback={PanelLeftOpen} size="1em" className="icon-md" />
                </TooltipTrigger>
                <TooltipContent>展开侧栏</TooltipContent>
            </Tooltip>
        );

    const keepDrawerOpenOnSelect = !props.narrow && Boolean(props.fullScreen);
    const pcDrawerWidth = sidebarWidth === SIDEBAR_WIDTH.default
        ? 288
        : Math.max(260, Math.min(340, sidebarWidth));
    const drawerWidth = props.narrow
        ? "min(308px, 82cqi)"
        : `min(${pcDrawerWidth}px, 82cqi)`;
    const openDocument = async (id: string) => {
        await relockOnLeaveIfNeeded(id);
        const opened = await props.onOpenDocument(id);
        if (opened) {
            if (
                props.scope.type === "tasks" || props.scope.type === "snippets"
            ) {
                props.onScopeChange({ type: "tree" });
            }
            if (!keepDrawerOpenOnSelect) closeDrawer(true);
        }
        return opened;
    };
    const newDocument = async (
        target: {
            notebookId: string | null;
            isHomeFixed: boolean;
            kind?: "doc" | "snippet";
        },
    ) => {
        if (
            props.state.view !== "documents/new" ||
            (props.state.target.kind ?? "doc") !== (target.kind ?? "doc") ||
            props.state.target.notebookId !== target.notebookId
        ) {
            await relockOnLeaveIfNeeded(null);
            if (!await props.onNewDocument(target)) return;
            setNewSession((value) => value + 1);
        }
        if (props.scope.type === "tasks" || props.scope.type === "snippets") {
            props.onScopeChange({ type: "tree" });
        }
        closeDrawer(false);
        setFocusTitleSignal((value) => (value ?? 0) + 1);
    };
    const handleScopeChange = async (nextScope: DocumentsScope) => {
        if (
            (nextScope.type === "tasks" || nextScope.type === "snippets") &&
            props.state.view !== "documents/root" &&
            props.onNavigateRoot
        ) {
            await relockOnLeaveIfNeeded(null);
            if (!await props.onNavigateRoot()) return;
        }
        props.onScopeChange(nextScope);
        if (
            (nextScope.type === "tasks" || nextScope.type === "snippets") &&
            !keepDrawerOpenOnSelect
        ) {
            closeDrawer(true);
        }
    };
    const editorKey = props.state.view === "documents/new" ||
            (props.state.view === "documents/edit" &&
                props.state.id === createdId.current)
        ? `new:${newSession}`
        : props.state.view === "documents/edit"
        ? props.state.id
        : "root";
    useEffect(() => {
        setOutlineOpen(false);
    }, [editorKey]);

    const leadingToggle = useLeadingToggle && props.windowLeading
        ? createPortal(
            <Tooltip>
                <TooltipTrigger
                    render={
                        <Button
                            ref={setSidebarTrigger}
                            type="button"
                            variant="ghost"
                            size="icon"
                            className="window-frame__button touch-target"
                            aria-label="文档侧栏"
                            aria-expanded={props.sidebarOpen}
                            aria-controls="notes-sidebar"
                            onClick={() => {
                                setRestoreDrawerFocus(true);
                                if (!props.sidebarOpen && useDrawerMode) {
                                    setOutline(false, false);
                                }
                                props.onSidebarOpenChange(!props.sidebarOpen);
                            }}
                        />
                    }
                >
                    {props.sidebarOpen
                        ? (
                            <ChromeIcon
                                name="panel-left-close"
                                fallback={PanelLeftClose}
                                size="1em"
                                className="icon-md"
                                aria-hidden="true"
                            />
                        )
                        : (
                            <ChromeIcon
                                name="panel-left-open"
                                fallback={PanelLeftOpen}
                                size="1em"
                                className="icon-md"
                                aria-hidden="true"
                            />
                        )}
                </TooltipTrigger>
                <TooltipContent>
                    {props.sidebarOpen ? "收起侧栏" : "展开侧栏"}
                </TooltipContent>
            </Tooltip>,
            props.windowLeading,
        )
        : null;

    const sidebarNav = (
        <nav
            aria-label="文档侧栏"
            id="notes-sidebar"
            data-notes-sidebar=""
        >
            <DocumentsSidebar
                state={props.state}
                dragDisabled={props.fullScreen}
                userId={props.userId}
                query={props.query}
                onQueryChange={props.onQueryChange}
                scope={props.scope}
                onScopeChange={(nextScope) => void handleScopeChange(nextScope)}
                revision={revision}
                eventSubscriptions={props.eventSubscriptions}
                registerDocumentPatcher={registerDocumentPatcher}
                onOpenDocument={openDocument}
                onNewDocument={(target) => void newDocument(target)}
                onDocumentTrashed={props.onDocumentTrashed}
                onOpenTrash={props.onOpenTrash}
                noteNotebooks={noteNotebooks}
                onCollapse={useLeadingToggle ? undefined : () => {
                    if (!useDrawerMode) {
                        toggleFocus.current = "collapse";
                        props.onSidebarOpenChange(false);
                    } else {
                        closeDrawer(true);
                    }
                }}
                collapseRef={collapseRef}
            />
        </nav>
    );

    return (
        <div
            ref={layoutRef}
            className="documents-layout relative flex min-h-0 min-w-0 flex-1 overflow-hidden"
            style={!useDrawerMode
                ? {
                    "--notes-sidebar-width": `${effectiveSidebarWidth}px`,
                } as CSSProperties
                : undefined}
            data-workspace-content="documents"
            data-drawer={useDrawerMode
                ? props.sidebarOpen ? "open" : "closed"
                : undefined}
            data-outline-drawer={props.narrow
                ? outlineOpen ? "open" : "closed"
                : undefined}
        >
            {leadingToggle}
            {useDrawerMode
                ? (
                    <WindowDrawer
                        variant="floating-sidebar"
                        keepMounted
                        transparentBackdrop={keepDrawerOpenOnSelect}
                        side="left"
                        width={drawerWidth}
                        open={props.sidebarOpen}
                        onOpenChange={(open) => {
                            setRestoreDrawerFocus(true);
                            props.onSidebarOpenChange(open);
                        }}
                        restoreFocus={restoreDrawerFocus}
                        restoreFocusRef={props.sidebarTriggerRef}
                        initialFocus={drawerInitialFocus}
                        label="文档侧栏"
                        className="documents-sidebar-drawer"
                        bodyClassName="documents-sidebar-drawer__body flex min-h-0 flex-1 flex-col p-0"
                        dataAttributes={{ "data-notes-drawer": "" }}
                        backdropAttributes={{
                            "data-notes-action": "close-sidebar",
                        }}
                    >
                        {sidebarNav}
                    </WindowDrawer>
                )
                : (
                    <WindowOverlay
                        open={props.sidebarOpen}
                        modal={false}
                        active={active}
                        role="region"
                        onOpenChange={(open) => {
                            setRestoreDrawerFocus(true);
                            props.onSidebarOpenChange(open);
                        }}
                        restoreFocus={restoreDrawerFocus}
                        initialFocus={drawerInitialFocus}
                        restoreFocusRef={props.sidebarTriggerRef}
                        label="文档侧栏"
                        className="documents-sidebar vibrancy-sidebar box-border min-h-0 min-w-0"
                    >
                        {sidebarNav}
                    </WindowOverlay>
                )}
            {!useDrawerMode && props.sidebarOpen && (
                <PaneResizeHandle
                    className="documents-sidebar-resize"
                    label="调整侧栏宽度"
                    value={effectiveSidebarWidth}
                    min={SIDEBAR_WIDTH.min}
                    max={maxPaneWidth(
                        hostWidth,
                        MIN_EDITOR_WIDTH,
                        SIDEBAR_WIDTH,
                    )}
                    defaultValue={SIDEBAR_WIDTH.default}
                    presets={{
                        narrow: SIDEBAR_WIDTH.min,
                        default: SIDEBAR_WIDTH.default,
                        wide: SIDEBAR_WIDTH.max,
                    }}
                    savedValue={sidebarWidth}
                    direction={1}
                    onChange={setSidebarWidth}
                    onCommit={(value) =>
                        writeSidebarWidth(deviceStorage(), props.userId, value)}
                />
            )}
            <WindowOverlay
                open={props.narrow && outlineOpen}
                active={active}
                onOpenChange={(open) => setOutline(open, true)}
                restoreFocus={outlineRestoreFocus}
                restoreFocusRef={outlineTriggerRef}
                label="文档大纲"
                className="documents-outline-drawer"
            >
                <button
                    type="button"
                    className="documents-drawer-dismiss flex-1 cursor-pointer border-0 bg-transparent"
                    aria-label="关闭文档大纲"
                    onClick={() => setOutline(false, true)}
                />
                <div
                    ref={setOutlineMount}
                    className="documents-outline-drawer-content min-w-0 bg-[var(--surface-grouped-canvas)]"
                />
            </WindowOverlay>
            <WindowOverlay
                open={props.narrow && attachmentsOpen}
                active={active}
                onOpenChange={(open) => setAttachments(open, true)}
                restoreFocus={attachmentsRestoreFocus}
                restoreFocusRef={attachmentsTriggerRef}
                label="文档附件"
                className="documents-outline-drawer"
            >
                <button
                    type="button"
                    className="documents-drawer-dismiss flex-1 cursor-pointer border-0 bg-transparent"
                    aria-label="关闭文档附件"
                    onClick={() => setAttachments(false, true)}
                />
                <div
                    ref={setAttachmentsMount}
                    className="documents-outline-drawer-content min-w-0 bg-[var(--surface-grouped-canvas)]"
                />
            </WindowOverlay>
            <main className="documents-editor-pane box-border flex min-h-0 min-w-0 flex-1 overflow-hidden pt-[var(--space-4)]">
                {props.state.view === "documents/root"
                    ? props.scope.type === "tasks"
                        ? (
                            <Suspense
                                fallback={
                                    <EditorPanePlaceholder
                                        leading={sidebarToggle}
                                    >
                                        <LoadingState density="compact">
                                            加载中…
                                        </LoadingState>
                                    </EditorPanePlaceholder>
                                }
                            >
                                <DocumentTasksView
                                    leading={sidebarToggle}
                                    revision={revision}
                                    eventSubscriptions={props.eventSubscriptions}
                                    onOpenDocument={(id) =>
                                        void openDocument(id)}
                                    onChanged={refresh}
                                    onDocumentUpdated={props.onDocumentUpdated}
                                />
                            </Suspense>
                        )
                        : props.scope.type === "snippets"
                        ? (
                            <Suspense
                                fallback={
                                    <EditorPanePlaceholder
                                        leading={sidebarToggle}
                                    >
                                        <LoadingState density="compact">
                                            加载中…
                                        </LoadingState>
                                    </EditorPanePlaceholder>
                                }
                            >
                                <DocumentSnippetsView
                                    leading={sidebarToggle}
                                    revision={revision}
                                    eventSubscriptions={props.eventSubscriptions}
                                    onOpenDocument={(id) =>
                                        void openDocument(id)}
                                    onNewSnippet={() =>
                                        void newDocument({
                                            notebookId: null,
                                            isHomeFixed: false,
                                            kind: "snippet",
                                        })}
                                />
                            </Suspense>
                        )
                        : (
                            <EditorPanePlaceholder leading={sidebarToggle}>
                                {props.restoring
                                    ? (
                                        <LoadingState density="compact">
                                            加载中…
                                        </LoadingState>
                                    )
                                    : (
                                        <EmptyState
                                            illustration="empty-documents"
                                            illustrationSize="md"
                                            title="选择或新建文档"
                                            headingLevel={3}
                                            density="compact"
                                            action={
                                                <Button
                                                    type="button"
                                                    variant="default"
                                                    onClick={() =>
                                                        void newDocument({
                                                            notebookId: null,
                                                            isHomeFixed: false,
                                                        })}
                                                >
                                                    新建文档
                                                </Button>
                                            }
                                        />
                                    )}
                            </EditorPanePlaceholder>
                        )
                    : (
                        <Suspense
                            fallback={
                                <EditorPanePlaceholder leading={sidebarToggle}>
                                    <LoadingState density="compact">
                                        加载中…
                                    </LoadingState>
                                </EditorPanePlaceholder>
                            }
                        >
                            <DocumentEditor
                                key={editorKey}
                                leading={sidebarToggle}
                                documentId={props.state.view ===
                                        "documents/edit"
                                    ? props.state.id
                                    : undefined}
                                target={props.state.view === "documents/new"
                                    ? props.state.target
                                    : undefined}
                                onCreated={(id) => {
                                    createdId.current = id;
                                    if (props.state.view === "documents/new") {
                                        noteNotebooks.current.set(
                                            id,
                                            props.state.target.notebookId,
                                        );
                                    }
                                    props.onCreated(id);
                                    refresh();
                                }}
                                onDocumentTrashed={props.onDocumentTrashed}
                                userId={props.userId}
                                onOpenDocument={(id) => void openDocument(id)}
                                onDirtyChange={props.onDirtyChange}
                                onChanged={refresh}
                                onDocumentUpdated={handleEditorDocumentUpdated}
                                onDraftSync={props.onDraftSync}
                                onTaskBridgeChange={props.onTaskBridgeChange}
                                onTakePendingTasks={props.onTakePendingTasks}
                                onRestorePendingTasks={props
                                    .onRestorePendingTasks}
                                onTaskConflict={props.onTaskConflict}
                                narrow={props.narrow}
                                outlineDrawerOpen={outlineOpen}
                                outlineDrawerMount={outlineMount}
                                outlineButtonRef={outlineTriggerRef}
                                onOutlineDrawerChange={(
                                    open,
                                    restoreFocus = true,
                                ) => {
                                    if (open) closeDrawer(false);
                                    setOutline(open, restoreFocus);
                                }}
                                attachmentsDrawerOpen={attachmentsOpen}
                                attachmentsDrawerMount={attachmentsMount}
                                attachmentsButtonRef={attachmentsTriggerRef}
                                onAttachmentsDrawerChange={(
                                    open,
                                    restoreFocus = true,
                                ) => {
                                    if (open) closeDrawer(false);
                                    setAttachments(open, restoreFocus);
                                }}
                                focusTitleSignal={props.state.view ===
                                        "documents/new"
                                    ? focusTitleSignal
                                    : undefined}
                                eventSubscriptions={props.eventSubscriptions}
                                enginePool={enginePoolRef.current}
                                registerBeforeLeaveFlush={registerBeforeLeaveFlush}
                                onAskWithNote={props.onAskWithNote}
                            />
                        </Suspense>
                    )}
            </main>
        </div>
    );
}
