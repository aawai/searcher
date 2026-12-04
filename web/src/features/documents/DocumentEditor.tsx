import { BREAKPOINTS, MEDIA_QUERIES } from "../../design-system/breakpoints.ts";
import {
    type ChangeEvent,
    type CSSProperties,
    type FocusEvent,
    type KeyboardEvent,
    lazy,
    type ReactNode,
    type RefObject,
    Suspense,
    useCallback,
    useEffect,
    useId,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
} from "react";
import { createPortal } from "react-dom";
import type {
    DocumentAssetDto,
    DocumentDto,
    DocumentSettingsDto,
} from "@shared/documents.ts";
import { documentDisplayTitle } from "../../../../src/features/documents/markdown.ts";
import type { DocumentPagination } from "./document-pagination.ts";
import type { DocumentEventSubscriptions } from "./document-event-subscriptions.ts";
import type {
    DocumentEditorDraftSync,
    DocumentEditorTaskBridge,
    PendingTaskToggle,
} from "./document-session-types.ts";
import { DocumentPaperSettingsDialog } from "./DocumentPaperSettingsDialog.tsx";
import { prepareDocumentPrint } from "./document-print.ts";
import {
    DocumentModeSwitch,
    type DocumentViewMode,
} from "./DocumentModeSwitch.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { Button } from "../../components/ui/button.tsx";
import { useEscapeLayer } from "../../components/ui/escape-layer-stack.tsx";
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from "../../components/ui/tooltip.tsx";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu.tsx";
import { Input } from "../../components/ui/input.tsx";
import { Textarea } from "../../components/ui/textarea.tsx";
import { type EditorState, TextSelection } from "@milkdown/prose/state";
import type { Node as ProseMirrorNode } from "@milkdown/prose/model";
import {
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "../../components/ui/dialog.tsx";
import {
    LoadingState,
    StatusBanner,
} from "../../components/searcher/semantic.tsx";
import { PaneResizeHandle } from "../../components/searcher/PaneResizeHandle.tsx";
import {
    BookOpen,
    Check,
    ChevronUp,
    Copy,
    Download,
    History,
    MoreHorizontal,
    Pin,
    Printer,
    RefreshCw,
    Settings,
    Type,
} from "lucide-react";

import type {
    MarkdownEditorCommand,
    MarkdownEditorHandle,
} from "../markdown-editor/types.ts";
import { createDocumentSession } from "./document-session.ts";
import {
    createDocumentExtensions,
    insertDocumentPageBreak,
    MAX_DOCUMENT_ASSET_BYTES,
    uploadAndInsertDocumentImage,
    VALID_IMAGE_MIME_TYPES,
} from "./editor-extensions.ts";
import {
    effectivePaneWidth,
    OUTLINE_WIDTH,
    readDevicePreferences,
    readOutlineWidth,
    resolveToolbarCollapsed,
    writeOutlineOpen,
    writeOutlineWidth,
    writeToolbarCollapsed,
} from "./device-preferences.ts";

function deviceStorage(): Storage | null {
    try {
        return globalThis.localStorage;
    } catch {
        return null;
    }
}
import { useDeferredDocumentAnalysis } from "./useDeferredDocumentAnalysis.ts";
import {
    EditorAiAssistPanel,
    EditorAiAssistTrigger,
    type EditorAiContext,
} from "./EditorAiAssist.tsx";
import { DocumentToolbar } from "./DocumentToolbar.tsx";
// Outline UI is loaded only when requested; it must not inflate the editor's initial chunk.
const DocumentOutline = lazy(() =>
    import("./DocumentOutline.tsx").then((module) => ({
        default: module.DocumentOutline,
    }))
);
import { DocumentHistoryDialog } from "./DocumentHistoryDialog.tsx";
import { ConflictDialog } from "../../components/searcher/ConflictDialog.tsx";

// Exception (Bundler-only asset):
// CSS module import is bundled by Vite for browsers but not supported in Deno test runner.
if (typeof Deno === "undefined") {
    void import("./document-editor.css");
}

type DocumentToolbarActiveCommands = Partial<
    Record<MarkdownEditorCommand, boolean | "mixed">
>;

interface DocumentTextBlock {
    node: ProseMirrorNode;
    position: number;
}

function summarizeToolbarState(states: boolean[]): boolean | "mixed" {
    if (states.length === 0) return false;
    const activeCount = states.filter(Boolean).length;
    return activeCount === 0
        ? false
        : activeCount === states.length
        ? true
        : "mixed";
}

function selectedTextBlocks(state: EditorState): DocumentTextBlock[] {
    const { selection } = state;
    if (selection.empty) {
        const { $from } = selection;
        return $from.parent.isTextblock
            ? [{ node: $from.parent, position: $from.before($from.depth) }]
            : [];
    }

    const blocks: DocumentTextBlock[] = [];
    state.doc.nodesBetween(selection.from, selection.to, (node, position) => {
        if (node.isTextblock) blocks.push({ node, position });
    });
    return blocks;
}

function documentMarkState(
    state: EditorState,
    markName: string,
): boolean | "mixed" {
    const markType = state.schema.marks[markName];
    if (!markType) return false;
    const { selection } = state;
    if (selection.empty) {
        const marks = state.storedMarks ?? selection.$from.marks();
        return marks.some((mark) => mark.type === markType);
    }

    const states: boolean[] = [];
    state.doc.nodesBetween(selection.from, selection.to, (node) => {
        if (node.isText) {
            states.push(node.marks.some((mark) => mark.type === markType));
        }
    });
    return summarizeToolbarState(states);
}

function documentListKind(
    state: EditorState,
    block: DocumentTextBlock,
): "bulletList" | "orderedList" | "taskList" | null {
    const position = state.doc.resolve(block.position + 1);
    for (let depth = position.depth; depth > 0; depth--) {
        const item = position.node(depth);
        if (item.type.name !== "list_item") continue;
        const list = position.node(depth - 1);
        if (list.type.name === "ordered_list") return "orderedList";
        if (list.type.name === "bullet_list") {
            return item.attrs.checked === null ||
                    item.attrs.checked === undefined
                ? "bulletList"
                : "taskList";
        }
    }
    return null;
}

function documentBlockHasAncestor(
    state: EditorState,
    block: DocumentTextBlock,
    typeName: string,
): boolean {
    const position = state.doc.resolve(block.position + 1);
    for (let depth = position.depth; depth > 0; depth--) {
        if (position.node(depth).type.name === typeName) return true;
    }
    return false;
}

function getDocumentToolbarState(
    state: EditorState,
): DocumentToolbarActiveCommands {
    const blocks = selectedTextBlocks(state);
    const blockState = (isActive: (block: DocumentTextBlock) => boolean) =>
        summarizeToolbarState(blocks.map(isActive));
    return {
        bold: documentMarkState(state, "strong"),
        italic: documentMarkState(state, "emphasis"),
        strike: documentMarkState(state, "strikethrough"),
        inlineCode: documentMarkState(state, "inlineCode"),
        link: documentMarkState(state, "link"),
        heading1: blockState(({ node }) =>
            node.type.name === "heading" && node.attrs.level === 1
        ),
        heading2: blockState(({ node }) =>
            node.type.name === "heading" && node.attrs.level === 2
        ),
        heading3: blockState(({ node }) =>
            node.type.name === "heading" && node.attrs.level === 3
        ),
        codeBlock: blockState(({ node }) => node.type.name === "code_block"),
        blockquote: blockState((block) =>
            documentBlockHasAncestor(state, block, "blockquote")
        ),
        bulletList: blockState((block) =>
            documentListKind(state, block) === "bulletList"
        ),
        orderedList: blockState((block) =>
            documentListKind(state, block) === "orderedList"
        ),
        taskList: blockState((block) =>
            documentListKind(state, block) === "taskList"
        ),
    };
}

/**
 * Resolves the live caret rect inside ProseMirror, preferring the current DOM
 * selection so viewport adjustments do not chase a stale pre-flush head.
 */
function resolveEditorCaretRect(
    view: MarkdownEditorHandle["view"],
): { top: number; bottom: number } {
    const selection = globalThis.getSelection();
    if (
        selection &&
        selection.rangeCount > 0 &&
        selection.focusNode &&
        view.dom.contains(selection.focusNode)
    ) {
        try {
            const pos = view.posAtDOM(
                selection.focusNode,
                selection.focusOffset,
            );
            return view.coordsAtPos(pos);
        } catch {
            // Fall back to ProseMirror state when DOM focus is on a transient node.
        }
    }
    return view.coordsAtPos(view.state.selection.head);
}

export interface DocumentEditorProps {
    documentId?: string;
    target?: { notebookId: string | null; isHomeFixed: boolean };
    onCreated?: (id: string) => void;
    userId: string;
    onOpenDocument?: (id: string) => void;
    onChanged?: () => void;
    onDirtyChange?: (dirty: boolean) => void;
    narrow?: boolean;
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
    outlineDrawerOpen: boolean;
    outlineDrawerMount: HTMLElement | null;
    outlineButtonRef: RefObject<HTMLButtonElement | null>;
    onOutlineDrawerChange: (open: boolean, restoreFocus?: boolean) => void;
    focusTitleSignal?: number;
    eventSubscriptions?: DocumentEventSubscriptions;
    /** Leads the header row, before the title: the host's navigation toggle. */
    leading?: ReactNode;
}

export function DocumentEditor({
    documentId: requestedDocumentId,
    target,
    onCreated,
    userId,
    onOpenDocument,
    onChanged,
    onDirtyChange,
    onDocumentUpdated,
    onDraftSync,
    onTaskBridgeChange,
    onTakePendingTasks,
    onRestorePendingTasks,
    onTaskConflict,
    narrow = false,
    outlineDrawerOpen,
    outlineDrawerMount,
    outlineButtonRef,
    onOutlineDrawerChange,
    focusTitleSignal,
    leading,
    eventSubscriptions,
}: DocumentEditorProps) {
    // 1. Session Setup & useSyncExternalStore
    const documentEditorOwner = useId();
    const createdIdRef = useRef<string | undefined>(undefined);
    const onCreatedRef = useRef(onCreated);
    onCreatedRef.current = onCreated;
    const onDocumentUpdatedRef = useRef(onDocumentUpdated);
    onDocumentUpdatedRef.current = onDocumentUpdated;
    const onDraftSyncRef = useRef(onDraftSync);
    onDraftSyncRef.current = onDraftSync;
    const onTaskBridgeChangeRef = useRef(onTaskBridgeChange);
    onTaskBridgeChangeRef.current = onTaskBridgeChange;
    const onTakePendingTasksRef = useRef(onTakePendingTasks);
    onTakePendingTasksRef.current = onTakePendingTasks;
    const onRestorePendingTasksRef = useRef(onRestorePendingTasks);
    onRestorePendingTasksRef.current = onRestorePendingTasks;
    const onTaskConflictRef = useRef(onTaskConflict);
    onTaskConflictRef.current = onTaskConflict;
    const sessionDocumentId = requestedDocumentId === createdIdRef.current
        ? undefined
        : requestedDocumentId;
    const targetRef = useRef(target);
    if (!createdIdRef.current || requestedDocumentId !== createdIdRef.current) {
        targetRef.current = target;
    }
    const notebookId = targetRef.current?.notebookId ?? null;
    const isHomeFixed = targetRef.current?.isHomeFixed ?? false;
    const session = useMemo(() =>
        createDocumentSession({
            userId,
            documentId: sessionDocumentId,
            target: { notebookId, isHomeFixed },
            onCreated: (id) => {
                createdIdRef.current = id;
                onCreatedRef.current?.(id);
            },
            onDocumentUpdated: (doc) => onDocumentUpdatedRef.current?.(doc),
            takePendingTasks: (id) =>
                onTakePendingTasksRef.current
                    ? onTakePendingTasksRef.current(id)
                    : [],
            restorePendingTasks: (id, toggles) =>
                onRestorePendingTasksRef.current?.(id, toggles),
            onTaskConflict: (doc) => onTaskConflictRef.current?.(doc),
            events: eventSubscriptions,
        }), [
        userId,
        sessionDocumentId,
        notebookId,
        isHomeFixed,
        eventSubscriptions,
    ]);

    const snapshot = useSyncExternalStore(
        session.subscribe,
        session.getSnapshot,
        session.getSnapshot,
    );
    const documentId = snapshot.document?.id ?? requestedDocumentId ?? "";
    const isNewSession = sessionDocumentId === undefined;
    const openedIdRef = useRef<string | undefined>(undefined);
    useEffect(() => {
        const id = snapshot.document?.id;
        if (!id || snapshot.loading || openedIdRef.current === id) return;
        openedIdRef.current = id;
        void api(`/api/documents/${encodeURIComponent(id)}/opened`, {
            method: "PUT",
        }).catch(() => {});
    }, [snapshot.document?.id, snapshot.loading]);

    // Defer destroy by a microtask so React StrictMode's synchronous
    // cleanup-then-remount on the memoized session cancels it instead of
    // permanently marking the live session destroyed (which would silently
    // drop edits in controlled inputs such as Markdown source mode).
    const pendingDestroyRef = useRef<
        Map<typeof session, { canceled: boolean }>
    >(new Map());
    useEffect(() => {
        const pending = pendingDestroyRef.current.get(session);
        if (pending) {
            pending.canceled = true;
            pendingDestroyRef.current.delete(session);
        }
        void session.load().catch((error: unknown) => {
            // 404 is shown from session.error as the unavailable document state.
            if (error instanceof ApiError && error.code === 404) return;
            setInitError(
                error instanceof Error ? error.message : "加载笔记失败",
            );
        });
        return () => {
            const token = { canceled: false };
            pendingDestroyRef.current.set(session, token);
            queueMicrotask(() => {
                if (pendingDestroyRef.current.get(session) === token) {
                    pendingDestroyRef.current.delete(session);
                }
                if (!token.canceled) {
                    void session.destroy();
                }
            });
        };
    }, [session]);
    useEffect(() => {
        if (!documentId) {
            onTaskBridgeChangeRef.current?.(null);
            return;
        }
        onTaskBridgeChangeRef.current?.({
            documentId,
            toggleTask: (index, checked, sourceBody) =>
                session.toggleTask(index, checked, sourceBody),
        });
        return () => {
            onTaskBridgeChangeRef.current?.(null);
        };
    }, [session, documentId]);

    useEffect(() => {
        if (snapshot.loading || !snapshot.document) return;
        onDraftSyncRef.current?.({
            document: snapshot.document,
            title: snapshot.title.trim() ? snapshot.title : null,
            displayTitle: documentDisplayTitle(snapshot.title, snapshot.body),
            body: snapshot.body,
            dirty: snapshot.saveStatus !== "saved" || snapshot.draft !== null,
        });
    }, [
        snapshot.loading,
        snapshot.document,
        snapshot.title,
        snapshot.body,
        snapshot.saveStatus,
        snapshot.draft,
    ]);

    useEffect(() => {
        return () => {
            onDraftSyncRef.current?.(null);
        };
    }, []);

    // View choice is local to this user, device and document.
    const viewStorageKey = `document:view:${userId}:${documentId}`;
    const [viewMode, setViewMode] = useState<DocumentViewMode>(
        () => {
            try {
                const saved = localStorage.getItem(viewStorageKey);
                return saved === "source" || saved === "page"
                    ? saved
                    : "continuous";
            } catch {
                return "continuous";
            }
        },
    );
    const richMode = viewMode !== "source";

    const handleViewChange = (nextMode: DocumentViewMode) => {
        if (nextMode === viewMode) return;
        // View switch flush: save current edits via autosave
        void session.save("autosave");
        setViewMode(nextMode);
        try {
            localStorage.setItem(viewStorageKey, nextMode);
        } catch {
            // Local storage access error ignored
        }
    };

    // 3. UI states (outline toggle, history dialog, copy status, errors)
    const mergeTextareaId = useId();
    const [linkOpen, setLinkOpen] = useState(false);
    const [linkHref, setLinkHref] = useState("");
    const [devicePreferences, setDevicePreferences] = useState(() =>
        readDevicePreferences(deviceStorage(), userId)
    );
    const [coarsePointer, setCoarsePointer] = useState(() =>
        globalThis.matchMedia("(pointer: coarse)").matches
    );
    const editorContainerRef = useRef<HTMLDivElement>(null);
    const titleInputRef = useRef<HTMLInputElement>(null);
    const pendingTitleFocus = useRef(false);
    const setTitleInput = useCallback((input: HTMLInputElement | null) => {
        titleInputRef.current = input;
        if (input && pendingTitleFocus.current) {
            pendingTitleFocus.current = false;
            input.focus();
        }
    }, []);
    const [outlineWidth, setOutlineWidth] = useState(() =>
        readOutlineWidth(deviceStorage(), userId)
    );
    const [editorWidth, setEditorWidth] = useState(0);
    const effectiveOutlineWidth = effectivePaneWidth(
        outlineWidth,
        editorWidth,
        BREAKPOINTS.small,
        OUTLINE_WIDTH,
    );
    const [outlineHasFocus, setOutlineHasFocus] = useState(false);
    const outlineFits =
        editorWidth >= BREAKPOINTS.small + effectiveOutlineWidth;
    const showOutline = devicePreferences.outlineOpen;
    const visibleOutline = narrow ? outlineDrawerOpen : showOutline;
    const showToolbar = !resolveToolbarCollapsed(
        devicePreferences.toolbarCollapsed,
        narrow ? 0 : BREAKPOINTS.medium,
        coarsePointer,
    );
    const formatButtonRef = useRef<HTMLButtonElement>(null);
    const toolbarCollapseRef = useRef<HTMLButtonElement>(null);
    // The collapse chevron and the header toggle replace each other; focus follows.
    const toolbarFocusTarget = useRef<"format" | "collapse" | null>(null);
    const toolbarContainerRef = useRef<HTMLDivElement>(null);
    useEffect(() => {
        const container = editorContainerRef.current;
        if (!container) return;
        const observer = new ResizeObserver((entries) => {
            const width = entries[0]?.contentRect.width;
            if (width !== undefined && width > 0) setEditorWidth(width);
        });
        observer.observe(container);
        return () => observer.disconnect();
    }, [snapshot.document?.id, isNewSession]);
    useEffect(() => {
        const media = globalThis.matchMedia("(pointer: coarse)");
        const onChange = () => {
            if (
                resolveToolbarCollapsed(
                    devicePreferences.toolbarCollapsed,
                    narrow ? 0 : BREAKPOINTS.medium,
                    media.matches,
                ) &&
                toolbarContainerRef.current?.contains(document.activeElement)
            ) toolbarFocusTarget.current = "format";
            setCoarsePointer(media.matches);
        };
        media.addEventListener("change", onChange);
        return () => media.removeEventListener("change", onChange);
    }, [devicePreferences.toolbarCollapsed, narrow]);
    useEffect(() => {
        const target = toolbarFocusTarget.current;
        toolbarFocusTarget.current = null;
        if (target === "format" && !showToolbar) {
            formatButtonRef.current?.focus();
        } else if (target === "collapse" && showToolbar) {
            toolbarCollapseRef.current?.focus();
        }
    }, [showToolbar]);
    useEffect(() => {
        if (focusTitleSignal === undefined) return;
        pendingTitleFocus.current = true;
        if (titleInputRef.current) {
            pendingTitleFocus.current = false;
            titleInputRef.current.focus();
        }
    }, [focusTitleSignal]);
    useEffect(() => {
        if (!narrow && outlineDrawerOpen) {
            writeOutlineOpen(deviceStorage(), userId, true);
            setDevicePreferences((previous) => ({
                ...previous,
                outlineOpen: true,
            }));
        }
        if (!narrow || !richMode) onOutlineDrawerChange(false);
    }, [narrow, richMode]);
    const updateOutline = (open: boolean) => {
        writeOutlineOpen(deviceStorage(), userId, open);
        setDevicePreferences((previous) => ({
            ...previous,
            outlineOpen: open,
        }));
    };
    const closeOutline = () => {
        if (narrow) {
            onOutlineDrawerChange(false);
        } else {
            updateOutline(false);
            outlineButtonRef.current?.focus();
        }
    };
    useEscapeLayer(
        !narrow && showOutline && !outlineFits && outlineHasFocus && richMode,
        closeOutline,
        "overlay",
    );
    const toggleToolbar = () => {
        const collapsed = showToolbar;
        toolbarFocusTarget.current = collapsed
            ? toolbarContainerRef.current?.contains(document.activeElement)
                ? "format"
                : null
            : "collapse";
        writeToolbarCollapsed(deviceStorage(), userId, collapsed);
        setDevicePreferences((previous) => ({
            ...previous,
            toolbarCollapsed: collapsed,
        }));
    };
    const [historyOpen, setHistoryOpen] = useState(false);
    const [aiAssistOpen, setAiAssistOpen] = useState(false);
    const aiAssistButtonRef = useRef<HTMLButtonElement>(null);
    const [aiAssistContext, setAiAssistContext] = useState<EditorAiContext>({
        selectedText: "",
        noteTitle: "",
        noteBody: "",
    });
    const aiAssistSelectionRef = useRef<
        | { mode: "rich"; from: number; to: number }
        | { mode: "source"; start: number; end: number }
        | null
    >(null);
    const [activeCommands, setActiveCommands] = useState<
        DocumentToolbarActiveCommands
    >({});
    const [copied, setCopied] = useState(false);
    const [uploadError, setUploadError] = useState<string | null>(null);
    const [initError, setInitError] = useState<string | null>(null);
    const [initKey, setInitKey] = useState(0);
    const [isUploading, setIsUploading] = useState(false);
    const [conflictDismissed, setConflictDismissed] = useState(false);
    const [mergeBody, setMergeBody] = useState("");
    const conflictVersion = snapshot.conflict?.version;
    useEffect(() => {
        // The merge box starts from the local draft; the cloud version is shown beside it and never pasted in.
        if (conflictVersion !== undefined) setMergeBody(snapshot.body);
    }, [conflictVersion]);
    const saveStatusLabel = {
        saved: "已保存",
        dirty: "未保存",
        saving: "正在保存…",
        error: "保存失败",
        conflict: "版本冲突",
    }[snapshot.saveStatus];
    const hasConflict = snapshot.saveStatus === "conflict" ||
        snapshot.conflict !== null;
    useEffect(() => {
        // 冲突解除后重置；下一次冲突应重新弹出。
        if (!hasConflict) setConflictDismissed(false);
    }, [hasConflict]);
    const [paperSettings, setPaperSettings] = useState<
        DocumentSettingsDto | null
    >(null);
    const [paperError, setPaperError] = useState<string | null>(null);
    const [paperOpen, setPaperOpen] = useState(false);
    const [pageCount, setPageCount] = useState(1);
    const [printRequested, setPrintRequested] = useState(false);
    const [editorReady, setEditorReady] = useState(0);
    const paperSettingsRef = useRef(paperSettings);
    paperSettingsRef.current = paperSettings;
    const paginationRef = useRef<DocumentPagination | null>(null);
    const paginationViewportRef = useRef<HTMLDivElement>(null);
    const loadPaper = useCallback(async () => {
        if (!documentId) return;
        try {
            const settings = await api<DocumentSettingsDto>(
                `/api/documents/${encodeURIComponent(documentId)}/settings`,
            );
            // Opening the dialog refetches; an unchanged result must keep its
            // identity, or the open form resets over the user's choices.
            setPaperSettings((previous) =>
                previous?.updatedAt === settings.updatedAt ? previous : settings
            );
            setPaperError(null);
        } catch (error) {
            setPaperError(
                error instanceof Error ? error.message : "加载纸张设置失败",
            );
        }
    }, [documentId]);
    const needsPagination = viewMode === "page" || printRequested ||
        snapshot.body.includes("<!-- pagebreak -->");
    useEffect(() => {
        if (needsPagination || paperOpen) void loadPaper();
    }, [loadPaper, needsPagination, paperOpen]);

    // 4. Refs for editor DOM and instances
    const editorRootRef = useRef<HTMLDivElement>(null);
    const editorHandleRef = useRef<MarkdownEditorHandle | null>(null);
    const lastEditorBodyRef = useRef<string>("");
    const fileInputRef = useRef<HTMLInputElement>(null);
    const sourceTextareaRef = useRef<HTMLTextAreaElement>(null);
    // Keep mobile keyboard resizes from leaving the toolbar or focused editor
    // caret outside the visual viewport.
    useEffect(() => {
        const container = editorRootRef.current?.closest<HTMLElement>(
            ".document-editor-container",
        );
        if (!container) return;

        const viewport = globalThis.visualViewport;
        let frame = 0;
        const adjustForViewport = () => {
            frame = 0;
            if (
                !container.isConnected ||
                !container.contains(document.activeElement) ||
                !(globalThis.matchMedia(MEDIA_QUERIES.touchTarget).matches ||
                    globalThis.matchMedia(MEDIA_QUERIES.belowSmall).matches)
            ) return;

            const toolbar = container.querySelector<HTMLElement>(
                ".document-editor-toolbar",
            );
            const scrollArea = container.querySelector<HTMLElement>(
                ".document-editor-scroll-area",
            );
            if (!scrollArea) return;

            const view = editorHandleRef.current?.view;
            const hasEditorFocus = Boolean(
                view?.dom.contains(document.activeElement),
            );
            const previousContainerBehavior = container.style.scrollBehavior;
            const previousAreaBehavior = scrollArea.style.scrollBehavior;
            container.style.scrollBehavior = "auto";
            scrollArea.style.scrollBehavior = "auto";
            try {
                const viewportTop = viewport?.offsetTop ?? 0;
                const viewportBottom = viewportTop +
                    (viewport?.height ?? globalThis.innerHeight);
                const containerRect = container.getBoundingClientRect();
                const toolbarRect = toolbar?.getBoundingClientRect();
                const toolbarTop = Math.max(containerRect.top, viewportTop);
                const toolbarBottom = Math.min(
                    containerRect.bottom,
                    viewportBottom,
                );
                if (
                    toolbarRect &&
                    (toolbarRect.top < toolbarTop - 1 ||
                        toolbarRect.bottom > toolbarBottom + 1)
                ) {
                    container.scrollTop += toolbarRect.top - toolbarTop;
                }

                if (!view || !hasEditorFocus) return;

                const getVisibleContentBounds = () => {
                    const rootRect = container.getBoundingClientRect();
                    const areaRect = scrollArea.getBoundingClientRect();
                    const currentToolbarRect = toolbar?.getBoundingClientRect();
                    return {
                        top: Math.max(
                            rootRect.top,
                            areaRect.top,
                            currentToolbarRect?.bottom ?? rootRect.top,
                            viewportTop,
                        ),
                        bottom: Math.min(
                            rootRect.bottom,
                            areaRect.bottom,
                            viewportBottom,
                        ),
                    };
                };

                for (let attempt = 0; attempt < 2; attempt += 1) {
                    const bounds = getVisibleContentBounds();
                    const caret = resolveEditorCaretRect(view);
                    if (caret.top < bounds.top - 1) {
                        scrollArea.scrollTop -= bounds.top - caret.top;
                    } else if (caret.bottom > bounds.bottom + 1) {
                        scrollArea.scrollTop += caret.bottom -
                            bounds.bottom;
                    }

                    const updatedBounds = getVisibleContentBounds();
                    const updatedCaret = resolveEditorCaretRect(view);
                    if (
                        updatedCaret.top >= updatedBounds.top - 1 &&
                        updatedCaret.bottom <= updatedBounds.bottom + 1
                    ) break;

                    if (
                        updatedCaret.bottom > updatedBounds.bottom + 1 &&
                        scrollArea.scrollTop >=
                            scrollArea.scrollHeight -
                                scrollArea.clientHeight - 1
                    ) {
                        container.scrollTop += updatedCaret.bottom -
                            updatedBounds.bottom;
                    } else if (
                        updatedCaret.top < updatedBounds.top - 1 &&
                        scrollArea.scrollTop <= 1
                    ) {
                        container.scrollTop = Math.max(
                            0,
                            container.scrollTop -
                                (updatedBounds.top - updatedCaret.top),
                        );
                    }
                }
            } finally {
                container.style.scrollBehavior = previousContainerBehavior;
                scrollArea.style.scrollBehavior = previousAreaBehavior;
            }
        };
        const scheduleAdjustment = () => {
            cancelAnimationFrame(frame);
            frame = requestAnimationFrame(() => {
                frame = requestAnimationFrame(adjustForViewport);
            });
        };

        const resizeObserver = typeof ResizeObserver !== "undefined"
            ? new ResizeObserver(scheduleAdjustment)
            : null;
        resizeObserver?.observe(container);
        const scrollArea = container.querySelector<HTMLElement>(
            ".document-editor-scroll-area",
        );
        if (scrollArea) resizeObserver?.observe(scrollArea);
        globalThis.addEventListener("resize", scheduleAdjustment);
        viewport?.addEventListener("resize", scheduleAdjustment);
        viewport?.addEventListener("scroll", scheduleAdjustment, {
            passive: true,
        });
        return () => {
            cancelAnimationFrame(frame);
            resizeObserver?.disconnect();
            globalThis.removeEventListener("resize", scheduleAdjustment);
            viewport?.removeEventListener("resize", scheduleAdjustment);
            viewport?.removeEventListener("scroll", scheduleAdjustment);
        };
    }, [editorReady, richMode]);

    // 5. Notify parent of save changes & dirty guard
    const prevSaveStatusRef = useRef(snapshot.saveStatus);
    useEffect(() => {
        if (prevSaveStatusRef.current !== snapshot.saveStatus) {
            if (
                snapshot.saveStatus === "saved" &&
                prevSaveStatusRef.current === "saving"
            ) {
                onChanged?.();
            }
            prevSaveStatusRef.current = snapshot.saveStatus;
        }
    }, [snapshot.saveStatus, onChanged]);

    // An uncreated note has no local draft, so a failed POST is unsafe.
    useEffect(() => {
        const isUnsaved = snapshot.saveStatus === "dirty" ||
            snapshot.saveStatus === "error" || hasConflict;
        const hasUnsafePersist = isUnsaved &&
            (Boolean(snapshot.localDraftError) ||
                (isNewSession && !snapshot.document &&
                    snapshot.saveStatus === "error"));
        onDirtyChange?.(hasUnsafePersist);
        return () => {
            onDirtyChange?.(false);
        };
    }, [
        snapshot.saveStatus,
        snapshot.localDraftError,
        snapshot.document,
        isNewSession,
        hasConflict,
        onDirtyChange,
    ]);

    // Flush/persist on beforeunload
    useEffect(() => {
        const handleBeforeUnload = (event: BeforeUnloadEvent) => {
            if (
                snapshot.saveStatus === "dirty" ||
                snapshot.saveStatus === "saving" ||
                snapshot.saveStatus === "error" ||
                hasConflict
            ) {
                if (!hasConflict) void session.save("autosave");
                if (
                    snapshot.localDraftError ||
                    (isNewSession && !snapshot.document)
                ) {
                    event.preventDefault();
                    event.returnValue = "";
                }
            }
        };
        globalThis.addEventListener("beforeunload", handleBeforeUnload);
        return () => {
            globalThis.removeEventListener("beforeunload", handleBeforeUnload);
        };
    }, [
        session,
        snapshot.saveStatus,
        snapshot.localDraftError,
        snapshot.document,
        hasConflict,
        isNewSession,
    ]);

    // 6. Asset upload handler (POST /api/documents/:id/assets multipart)
    const handleUpload = useCallback(async (file: File): Promise<string> => {
        if (!VALID_IMAGE_MIME_TYPES[file.type]) {
            throw new Error("仅支持 PNG、JPEG、WebP 格式图片");
        }
        if (file.size > MAX_DOCUMENT_ASSET_BYTES) {
            throw new Error("图片大小不能超过 10 MB");
        }
        const formData = new FormData();
        // Assets belong to a persisted document.
        const id = session.getSnapshot().document?.id;
        if (!id) throw new Error("请先输入笔记内容再上传图片");
        formData.append("file", file);
        const result = await api<DocumentAssetDto>(
            `/api/documents/${encodeURIComponent(id)}/assets`,
            {
                method: "POST",
                body: formData,
            },
        );
        return result.assetId;
    }, [session]);

    const handleUploadError = useCallback((message: string) => {
        setUploadError(message);
    }, []);

    // 7. Dynamic import and mount of Milkdown (#110 createMarkdownEditor) in continuous mode
    // Gated on isDocumentReady so it reliably mounts after initial loading finishes
    const isDocumentReady = !snapshot.loading &&
        (Boolean(snapshot.document) || isNewSession) &&
        (!needsPagination || !documentId || Boolean(paperSettings));

    useEffect(() => {
        if (
            !richMode || !isDocumentReady ||
            !editorRootRef.current
        ) {
            return;
        }

        let isMounted = true;
        let createdHandle: MarkdownEditorHandle | null = null;

        const initEditor = async () => {
            try {
                setInitError(null);
                // Exception (Issue #102 §14.3.1 lazy chunk boundary):
                // Milkdown/ProseMirror runtime must not be statically imported to protect the initial bundle.
                const { createMarkdownEditor } = await import(
                    "../markdown-editor/runtime.ts"
                );
                if (!isMounted || !editorRootRef.current) return;

                const plugins = createDocumentExtensions({
                    get documentId() {
                        return session.getSnapshot().document?.id ?? "";
                    },
                    onUpload: handleUpload,
                    onError: handleUploadError,
                    onToolbarStateChange: (view) =>
                        setActiveCommands(
                            getDocumentToolbarState(view.state),
                        ),
                });
                const paper = paperSettingsRef.current;
                if (paper && paginationViewportRef.current) {
                    // Pagination is an optional editor capability, not an initial editor dependency.
                    const { createDocumentPagination } = await import(
                        "./document-pagination.ts"
                    );
                    if (
                        !isMounted || !editorRootRef.current ||
                        !paginationViewportRef.current
                    ) return;
                    const pagination = createDocumentPagination(
                        editorRootRef.current,
                        paginationViewportRef.current,
                        {
                            paper,
                            scrollViewport:
                                paginationViewportRef.current.parentElement ??
                                    undefined,
                            onLayout: (layout) => setPageCount(layout.pages),
                        },
                    );
                    paginationRef.current = pagination;
                    plugins.push(pagination.plugin);
                }
                const initialBody = session.getSnapshot().body;
                lastEditorBodyRef.current = initialBody;
                createdHandle = await createMarkdownEditor(
                    editorRootRef.current,
                    initialBody,
                    (event) => {
                        // user-only events dirty
                        if (event.origin === "user") {
                            lastEditorBodyRef.current = event.markdown;
                            session.edit({ body: event.markdown });
                        }
                    },
                    {
                        plugins,
                        onComposition: (event) => {
                            // IME callbacks session composing
                            session.setComposing(event.type !== "end");
                        },
                    },
                );

                if (!isMounted) {
                    void createdHandle.destroy();
                } else {
                    editorHandleRef.current = createdHandle;
                    paginationRef.current?.attach(createdHandle);
                    setEditorReady((value) => value + 1);
                }
            } catch (err) {
                if (isMounted) {
                    setInitError(
                        err instanceof Error ? err.message : "请重试",
                    );
                }
            }
        };

        void initEditor();

        return () => {
            isMounted = false;
            paginationRef.current?.destroy();
            paginationRef.current = null;
            if (editorHandleRef.current) {
                const h = editorHandleRef.current;
                editorHandleRef.current = null;
                void h.destroy();
            }
        };
    }, [
        handleUpload,
        handleUploadError,
        isDocumentReady,
        session,
        richMode,
        initKey,
        needsPagination,
    ]);

    // 8. Programmatic synchronization into rich editor (draft apply, restore, source switch)
    useEffect(() => {
        if (
            richMode &&
            editorHandleRef.current &&
            snapshot.body !== lastEditorBodyRef.current
        ) {
            lastEditorBodyRef.current = snapshot.body;
            editorHandleRef.current.replaceMarkdown(snapshot.body);
        }
    }, [snapshot.body, richMode]);

    // 9. Document analysis: word count, reading minutes, outline (deferred for long docs)
    const analysis = useDeferredDocumentAnalysis(snapshot.body);

    useEffect(() => {
        if (paperSettings) paginationRef.current?.setPaper(paperSettings);
        if (richMode) paginationRef.current?.setMode(viewMode);
    }, [paperSettings, richMode, viewMode, editorReady]);

    useEffect(() => {
        if (
            !printRequested || !richMode || !paperSettings ||
            !editorHandleRef.current
        ) return;
        setPrintRequested(false);
        const body = editorRootRef.current?.querySelector<HTMLElement>(
            ".ProseMirror",
        );
        if (!body) return;
        void prepareDocumentPrint(
            body,
            documentDisplayTitle(snapshot.title, snapshot.body),
            paperSettings,
        )
            .then((prepared) => prepared.print())
            .catch((error: unknown) =>
                setUploadError(
                    error instanceof Error ? error.message : "打印失败",
                )
            );
    }, [
        printRequested,
        richMode,
        paperSettings,
        editorReady,
        snapshot.title,
        snapshot.document,
    ]);
    // 10. Toolbar action handlers
    const handleToolbarCommand = (command: MarkdownEditorCommand) => {
        if (richMode && editorHandleRef.current) {
            if (command === "link") {
                setLinkHref("");
                setLinkOpen(true);
            } else editorHandleRef.current.executeCommand(command);
        }
    };

    const handleInsertPageBreak = () => {
        if (richMode && editorHandleRef.current) {
            insertDocumentPageBreak(editorHandleRef.current);
        } else if (viewMode === "source") {
            const textarea = sourceTextareaRef.current;
            if (!textarea) return;
            const start = textarea.selectionStart;
            const end = textarea.selectionEnd;
            const current = snapshot.body;
            const insert = "\n<!-- pagebreak -->\n";
            const next = current.slice(0, start) + insert + current.slice(end);
            session.edit({ body: next });
            setTimeout(() => {
                textarea.focus();
                textarea.setSelectionRange(
                    start + insert.length,
                    start + insert.length,
                );
            }, 0);
        }
    };

    const handleUploadImageClick = () => {
        fileInputRef.current?.click();
    };

    const handleFileSelected = async (e: ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (!file || isUploading) return;

        try {
            setIsUploading(true);
            setUploadError(null);
            if (richMode && editorHandleRef.current) {
                await uploadAndInsertDocumentImage(
                    editorHandleRef.current,
                    file,
                    {
                        documentId,
                        onUpload: handleUpload,
                        onError: handleUploadError,
                    },
                );
            } else {
                const textarea = sourceTextareaRef.current;
                const start = textarea?.selectionStart ??
                    session.getSnapshot().body.length;
                const end = textarea?.selectionEnd ?? start;

                const assetId = await handleUpload(file);
                const markdownImage = `![${file.name}](asset://${assetId})\n`;

                // Preserve interim typing: read latest DOM value or session snapshot
                const currentText = textarea?.value ??
                    session.getSnapshot().body;
                const next = currentText.slice(0, start) + markdownImage +
                    currentText.slice(end);
                session.edit({ body: next });
            }
        } catch (err) {
            setUploadError(
                err instanceof Error ? err.message : "图片上传失败",
            );
        } finally {
            setIsUploading(false);
        }
    };

    // 11. Copy and Export Markdown handlers (Markdown body unchanged, no implicit H1)
    const handleCopyMarkdown = async () => {
        try {
            await navigator.clipboard.writeText(snapshot.body);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch {
            setUploadError("无法访问剪贴板，请使用导出 Markdown 保存正文。");
        }
    };

    const handleExportMarkdown = () => {
        const blob = new Blob([snapshot.body], {
            type: "text/markdown;charset=utf-8",
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        const filename = documentDisplayTitle(snapshot.title, snapshot.body)
            .replace(
                /[\\/:*?"<>|]/g,
                "_",
            );
        a.download = `${filename}.md`;
        a.click();
        URL.revokeObjectURL(url);
    };

    const handleOpenAiAssist = () => {
        if (aiAssistOpen) {
            setAiAssistOpen(false);
            return;
        }
        let selectedText = "";
        aiAssistSelectionRef.current = null;
        if (richMode && editorHandleRef.current) {
            const { state } = editorHandleRef.current.view;
            const { from, to, empty } = state.selection;
            if (!empty && from < to) {
                selectedText = state.doc.textBetween(from, to, "\n").trim();
                if (selectedText) {
                    aiAssistSelectionRef.current = { mode: "rich", from, to };
                }
            }
        } else if (viewMode === "source" && sourceTextareaRef.current) {
            const textarea = sourceTextareaRef.current;
            const start = textarea.selectionStart;
            const end = textarea.selectionEnd;
            if (end > start) {
                selectedText = textarea.value.slice(start, end).trim();
                if (selectedText) {
                    aiAssistSelectionRef.current = {
                        mode: "source",
                        start,
                        end,
                    };
                }
            }
        }
        setAiAssistContext({
            selectedText,
            noteTitle: documentDisplayTitle(snapshot.title, snapshot.body),
            noteBody: snapshot.body,
        });
        setAiAssistOpen(true);
    };

    const handleAiAppendToEnd = (text: string) => {
        const currentBody = session.getSnapshot().body;
        const nextBody = currentBody.trim().length > 0
            ? `${currentBody.replace(/\s+$/, "")}\n\n${text}`
            : text;
        session.edit({ body: nextBody });
    };

    const handleAiReplaceSelection = (text: string) => {
        const range = aiAssistSelectionRef.current;
        if (!range) {
            handleAiAppendToEnd(text);
            return;
        }
        if (range.mode === "rich" && richMode && editorHandleRef.current) {
            const { view } = editorHandleRef.current;
            if (
                range.from < range.to &&
                range.to <= view.state.doc.content.size
            ) {
                view.dispatch(
                    view.state.tr.insertText(text, range.from, range.to),
                );
                editorHandleRef.current.focus();
                return;
            }
        }
        if (range.mode === "source" && viewMode === "source") {
            const current = session.getSnapshot().body;
            if (range.start < range.end && range.end <= current.length) {
                const next = current.slice(0, range.start) + text +
                    current.slice(range.end);
                session.edit({ body: next });
                return;
            }
        }
        handleAiAppendToEnd(text);
    };

    // 12. Conflict resolution
    const handleResolveConflict = async (
        choice: "server" | "local" | "new",
    ) => {
        const newDocId = await session.resolveConflict(choice);
        if (newDocId === null) {
            throw new Error(
                session.getSnapshot().error ?? "处理冲突失败",
            );
        }
        if (choice === "new") {
            onOpenDocument?.(newDocId);
        }
        onChanged?.();
    };

    // 13. Outline click focus
    const handleOutlineSelectHeading = (index: number) => {
        if (narrow) {
            onOutlineDrawerChange(false, false);
            requestAnimationFrame(() => focusOutlineHeading(index));
            return;
        }
        focusOutlineHeading(index);
    };
    const focusOutlineHeading = (index: number) => {
        if (richMode) {
            const headings = editorRootRef.current?.querySelectorAll(
                "h1, h2, h3, h4, h5, h6",
            );
            const heading = headings?.[index];
            const handle = editorHandleRef.current;
            if (heading && handle) {
                const pos = handle.view.posAtDOM(heading, 0);
                handle.view.dispatch(handle.view.state.tr.setSelection(
                    TextSelection.near(handle.view.state.doc.resolve(pos)),
                ));
                handle.focus();
                heading.scrollIntoView({ behavior: "auto", block: "start" });
            }
        }
    };

    // 14. Composite focusout / blur check: autosave when focus leaves editor entirely
    const handleContainerBlur = (e: FocusEvent<HTMLDivElement>) => {
        const relatedTarget = e.relatedTarget;
        const belongsToDocumentMenu = relatedTarget instanceof Element &&
            relatedTarget.closest("[data-document-editor-owner]")
                    ?.getAttribute("data-document-editor-owner") ===
                documentEditorOwner;
        const belongsToSameDocumentTask = Boolean(documentId) &&
            relatedTarget instanceof Element &&
            relatedTarget.closest(".home-masthead__task")?.getAttribute(
                    "data-note-id",
                ) === documentId;
        if (
            e.currentTarget &&
            !e.currentTarget.contains(relatedTarget as Node | null) &&
            !belongsToDocumentMenu &&
            !belongsToSameDocumentTask
        ) {
            void session.save("autosave");
        }
    };

    // 15. Keydown listener for container (Ctrl/Cmd+S, shortcuts §32)
    const handleContainerKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
        const isMod = e.ctrlKey || e.metaKey;
        if (!isMod) return;

        if (e.key === "s" || e.key === "S") {
            e.preventDefault();
            void session.save("manual");
            return;
        }

        // Fresh Issue 102 §32 rich shortcuts: Ctrl+K (link), Ctrl+Shift+X (strike)
        if (richMode && editorHandleRef.current) {
            if (e.key === "k" || e.key === "K") {
                e.preventDefault();
                handleToolbarCommand("link");
            } else if (e.shiftKey && (e.key === "x" || e.key === "X")) {
                e.preventDefault();
                editorHandleRef.current.executeCommand("strike");
            }
        }
    };

    // 16. Initial Loading & Fatal Error state
    if (!isNewSession && !snapshot.document && !snapshot.error) {
        return (
            <div className="document-editor-container document-editor-state">
                {leading && (
                    <header
                        key="editor-header"
                        className="document-editor-header document-editor-header--bare"
                    >
                        {leading}
                    </header>
                )}
                <LoadingState density="default">正在加载笔记…</LoadingState>
            </div>
        );
    }

    if (!isNewSession && snapshot.error && !snapshot.document) {
        return (
            <div className="document-editor-container document-editor-state">
                {leading && (
                    <header
                        key="editor-header"
                        className="document-editor-header document-editor-header--bare"
                    >
                        {leading}
                    </header>
                )}
                <div className="document-editor-state-body">
                    <p className="document-load-error">
                        {snapshot.error}
                    </p>
                    <Button
                        type="button"
                        onClick={() => {
                            setInitError(null);
                            void session.load().catch((error: unknown) =>
                                setInitError(
                                    error instanceof Error
                                        ? error.message
                                        : "加载笔记失败",
                                )
                            );
                        }}
                    >
                        重试加载
                    </Button>
                </div>
            </div>
        );
    }

    return (
        <div
            ref={editorContainerRef}
            className="document-editor-container"
            style={{
                "--document-outline-width": `${effectiveOutlineWidth}px`,
            } as CSSProperties}
            data-workspace-editor
            onKeyDown={handleContainerKeyDown}
            onBlur={handleContainerBlur}
        >
            {/* Hidden file input for image uploads */}
            <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => void handleFileSelected(e)}
            />

            {/* Local Draft Offer Banner */}
            {snapshot.draft && (
                <div
                    className="document-draft-offer-banner"
                    role="alert"
                >
                    <span>
                        发现未同步的草稿（更新于{" "}
                        {new Date(snapshot.draft.updatedAt).toLocaleString(
                            "zh-CN",
                        )}
                        ）
                    </span>
                    <div className="document-draft-offer-actions">
                        <Button
                            type="button"
                            size="sm"
                            variant="default"
                            onClick={() => session.applyDraft()}
                        >
                            恢复草稿
                        </Button>
                        <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => void session.discardDraft()}
                        >
                            放弃草稿
                        </Button>
                    </div>
                </div>
            )}

            {/* Error banner if upload or save error */}
            {(uploadError ||
                (snapshot.error && (!hasConflict || conflictDismissed))) && (
                <StatusBanner
                    tone="error"
                    className="document-editor-alert"
                >
                    <span>
                        {uploadError || snapshot.error}
                        {!uploadError && snapshot.saveStatus === "error" &&
                            "；当前修改已保留，请重试保存"}
                    </span>
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                            setUploadError(null);
                            if (hasConflict) {
                                setConflictDismissed(false);
                            } else if (snapshot.error) {
                                void session.save("manual");
                            }
                        }}
                    >
                        {hasConflict
                            ? "查看冲突"
                            : snapshot.error
                            ? "重试保存"
                            : "关闭"}
                    </Button>
                </StatusBanner>
            )}

            {/* Init error banner with retry */}
            {initError && (
                <StatusBanner
                    tone="error"
                    className="document-editor-alert"
                >
                    <span>编辑器加载失败：{initError}</span>
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                            setInitError(null);
                            setInitKey((k) => k + 1);
                        }}
                    >
                        重试加载
                    </Button>
                </StatusBanner>
            )}

            {paperError && (
                <StatusBanner tone="error" className="document-editor-alert">
                    <span>{paperError}</span>
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={() =>
                            void loadPaper()}
                    >
                        重试
                    </Button>
                </StatusBanner>
            )}
            {/* Header & Controls */}
            <header key="editor-header" className="document-editor-header">
                {leading}
                {/* Document Title Input */}
                <div className="document-title-wrapper">
                    <input
                        ref={setTitleInput}
                        type="text"
                        className="document-title-input"
                        placeholder="无标题笔记"
                        aria-label="笔记标题"
                        value={snapshot.title}
                        onPointerDown={(e) => {
                            // A press focuses with the caret alone; the
                            // mark lasts until the title loses focus.
                            e.currentTarget.dataset.focusOrigin = "pointer";
                        }}
                        onBlur={(e) => {
                            delete e.currentTarget.dataset.focusOrigin;
                        }}
                        onChange={(e) =>
                            session.edit({ title: e.target.value })}
                        onCompositionStart={() => session.setComposing(true)}
                        onCompositionEnd={() => session.setComposing(false)}
                        onKeyDown={(e) => {
                            if (e.key === "Enter") {
                                if (
                                    e.nativeEvent.isComposing ||
                                    e.keyCode === 229
                                ) {
                                    return;
                                }
                                e.preventDefault();
                                if (richMode) editorHandleRef.current?.focus();
                            }
                        }}
                    />
                </div>
                <div className="document-editor-header-main">
                    <div className="document-editor-header-actions">
                        {!showToolbar && (
                            <Tooltip>
                                <TooltipTrigger
                                    render={
                                        <Button
                                            ref={formatButtonRef}
                                            type="button"
                                            variant="ghost"
                                            size="icon"
                                            aria-label="显示格式工具栏"
                                            aria-pressed={false}
                                            onClick={toggleToolbar}
                                        />
                                    }
                                >
                                    <Type size="1em" className="icon-sm" />
                                </TooltipTrigger>
                                <TooltipContent>显示格式工具栏</TooltipContent>
                            </Tooltip>
                        )}
                        <EditorAiAssistTrigger
                            buttonRef={aiAssistButtonRef}
                            signedIn={Boolean(userId)}
                            open={aiAssistOpen}
                            onOpen={handleOpenAiAssist}
                        />
                        <Tooltip>
                            <TooltipTrigger
                                render={
                                    <Button
                                        ref={outlineButtonRef}
                                        type="button"
                                        variant="ghost"
                                        size="icon"
                                        aria-label="大纲"
                                        aria-pressed={visibleOutline}
                                        disabled={viewMode === "source"}
                                        onClick={() => {
                                            if (narrow) {
                                                onOutlineDrawerChange(
                                                    !outlineDrawerOpen,
                                                );
                                            } else {
                                                updateOutline(!showOutline);
                                            }
                                        }}
                                    />
                                }
                            >
                                <BookOpen size="1em" className="icon-sm" />
                            </TooltipTrigger>
                            <TooltipContent>大纲</TooltipContent>
                        </Tooltip>
                        <Tooltip>
                            <TooltipTrigger
                                render={
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon"
                                        aria-label="历史版本"
                                        onClick={async () => {
                                            if (
                                                snapshot.saveStatus === "dirty"
                                            ) {
                                                await session.save("manual");
                                            }
                                            setHistoryOpen(true);
                                        }}
                                    />
                                }
                            >
                                <History size="1em" className="icon-sm" />
                            </TooltipTrigger>
                            <TooltipContent>历史版本</TooltipContent>
                        </Tooltip>
                        <DropdownMenu>
                            <Tooltip>
                                <TooltipTrigger
                                    render={
                                        <DropdownMenuTrigger
                                            render={
                                                <Button
                                                    type="button"
                                                    variant="ghost"
                                                    size="icon"
                                                    aria-label="更多操作"
                                                />
                                            }
                                        />
                                    }
                                >
                                    <MoreHorizontal
                                        size="1em"
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                </TooltipTrigger>
                                <TooltipContent>更多操作</TooltipContent>
                            </Tooltip>
                            <DropdownMenuContent
                                sideOffset={4}
                                data-document-editor-owner={documentEditorOwner}
                            >
                                <DropdownMenuItem
                                    onClick={() => {
                                        void session.updatePresentation({
                                            isHomeFixed: !snapshot.document
                                                ?.isHomeFixed,
                                        })
                                            .then((saved) => {
                                                if (saved) onChanged?.();
                                            });
                                    }}
                                >
                                    <Pin
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                    <span>
                                        {snapshot.document?.isHomeFixed
                                            ? "取消固定"
                                            : "固定到首页"}
                                    </span>
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                    disabled={snapshot.loading}
                                    onClick={() => setPaperOpen(true)}
                                >
                                    <Settings
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                    <span>纸张与打印设置</span>
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                    disabled={snapshot.loading}
                                    onClick={() => {
                                        if (!richMode) {
                                            handleViewChange("continuous");
                                        }
                                        setPrintRequested(true);
                                    }}
                                >
                                    <Printer
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                    <span>打印或另存为 PDF</span>
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                    onClick={() => void handleCopyMarkdown()}
                                >
                                    {copied
                                        ? (
                                            <Check
                                                className="icon-sm"
                                                aria-hidden="true"
                                            />
                                        )
                                        : (
                                            <Copy
                                                className="icon-sm"
                                                aria-hidden="true"
                                            />
                                        )}
                                    <span>复制 Markdown</span>
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                    onClick={handleExportMarkdown}
                                >
                                    <Download
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                    <span>导出 Markdown</span>
                                </DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                        {copied && (
                            <span
                                className="document-copy-status"
                                role="status"
                            >
                                已复制
                            </span>
                        )}
                    </div>
                </div>
            </header>

            {/* Toolbar: Formatting disabled in source mode per §32 */}
            {showToolbar && (
                <div
                    ref={toolbarContainerRef}
                    className="document-toolbar-container"
                >
                    <DocumentToolbar
                        disabled={viewMode === "source" || isUploading}
                        activeCommands={viewMode === "source"
                            ? undefined
                            : activeCommands}
                        onUndo={() => {
                            if (richMode && editorHandleRef.current) {
                                editorHandleRef.current.undo();
                            }
                        }}
                        onRedo={() => {
                            if (richMode && editorHandleRef.current) {
                                editorHandleRef.current.redo();
                            }
                        }}
                        onCommand={handleToolbarCommand}
                        onInsertPageBreak={handleInsertPageBreak}
                        onUploadImage={handleUploadImageClick}
                    />
                    <Tooltip>
                        <TooltipTrigger
                            render={
                                <Button
                                    ref={toolbarCollapseRef}
                                    type="button"
                                    variant="ghost"
                                    size="icon"
                                    className="document-toolbar-collapse"
                                    aria-label="隐藏格式工具栏"
                                    aria-pressed
                                    onClick={toggleToolbar}
                                />
                            }
                        >
                            <ChevronUp size="1em" className="icon-md" />
                        </TooltipTrigger>
                        <TooltipContent>隐藏格式工具栏</TooltipContent>
                    </Tooltip>
                </div>
            )}

            {/* Workspace Content Area: Editor + Outline */}
            <div className="document-editor-content-layout">
                <div
                    className="document-editor-scroll-area"
                    tabIndex={0}
                    role="region"
                    aria-label="笔记内容"
                >
                    <div
                        ref={paginationViewportRef}
                        className="document-editor-readable-wrapper"
                        tabIndex={viewMode === "page" ? 0 : undefined}
                        role={viewMode === "page" ? "region" : undefined}
                        aria-label={viewMode === "page"
                            ? "分页预览"
                            : undefined}
                    >
                        {/* Continuous Mode Container */}
                        <div
                            ref={editorRootRef}
                            className={`document-continuous-editor ${
                                richMode ? "block" : "hidden"
                            }`}
                        />

                        {/* Source Mode Container */}
                        {viewMode === "source" && (
                            <div className="document-source-editor">
                                <Textarea
                                    ref={sourceTextareaRef}
                                    className="document-source-textarea"
                                    placeholder="输入 Markdown 正文…"
                                    aria-label="Markdown 源码正文"
                                    value={snapshot.body}
                                    onChange={(e) =>
                                        session.edit({ body: e.target.value })}
                                    onCompositionStart={() =>
                                        session.setComposing(true)}
                                    onCompositionEnd={() =>
                                        session.setComposing(false)}
                                />
                            </div>
                        )}
                    </div>
                </div>

                {!narrow && showOutline && richMode && (
                    <div
                        className={outlineFits
                            ? "document-outline-panel"
                            : "document-outline-panel document-outline-panel--overlay"}
                        onFocus={() => setOutlineHasFocus(true)}
                        onBlur={(event) => {
                            if (
                                !event.currentTarget.contains(
                                    event.relatedTarget,
                                )
                            ) {
                                setOutlineHasFocus(false);
                            }
                        }}
                    >
                        <PaneResizeHandle
                            className="document-outline-resize"
                            label="调整大纲宽度"
                            value={effectiveOutlineWidth}
                            min={OUTLINE_WIDTH.min}
                            max={editorWidth > 0
                                ? Math.max(
                                    OUTLINE_WIDTH.min,
                                    Math.min(
                                        OUTLINE_WIDTH.max,
                                        editorWidth - BREAKPOINTS.small,
                                    ),
                                )
                                : OUTLINE_WIDTH.max}
                            defaultValue={OUTLINE_WIDTH.default}
                            presets={{
                                narrow: OUTLINE_WIDTH.min,
                                default: OUTLINE_WIDTH.default,
                                wide: OUTLINE_WIDTH.max,
                            }}
                            savedValue={outlineWidth}
                            direction={-1}
                            onChange={setOutlineWidth}
                            onCommit={(value) =>
                                writeOutlineWidth(
                                    deviceStorage(),
                                    userId,
                                    value,
                                )}
                        />
                        <Suspense
                            fallback={
                                <LoadingState density="compact">
                                    正在加载大纲…
                                </LoadingState>
                            }
                        >
                            <DocumentOutline
                                outline={analysis.outline}
                                onSelectHeading={handleOutlineSelectHeading}
                                onClose={closeOutline}
                            />
                        </Suspense>
                    </div>
                )}
            </div>
            <div className="document-editor-status-bar">
                <DocumentModeSwitch
                    mode={viewMode}
                    pageDisabled={snapshot.loading}
                    editorOwner={documentEditorOwner}
                    hasRichEditorFocus={() =>
                        editorHandleRef.current?.view.hasFocus() ?? false}
                    getRichEditorElement={() =>
                        editorHandleRef.current?.view.dom ?? null}
                    onChange={handleViewChange}
                />
                <div className="document-metadata-bar">
                    <span>
                        {analysis.wordCount > 0
                            ? `${analysis.wordCount} 字 · 约 ${analysis.readingMinutes} 分钟`
                            : "0 字"}
                    </span>
                    {viewMode === "page" && <span>{pageCount} 页</span>}
                    <span
                        className="document-save-status"
                        data-status={snapshot.saveStatus}
                        role="status"
                    >
                        {snapshot.saveStatus === "saving" && (
                            <RefreshCw
                                size="1em"
                                className="icon-sm animate-spin"
                            />
                        )}
                        {saveStatusLabel}
                    </span>
                </div>
            </div>
            {narrow && outlineDrawerOpen && richMode && outlineDrawerMount &&
                createPortal(
                    <Suspense
                        fallback={
                            <LoadingState density="compact">
                                正在加载大纲…
                            </LoadingState>
                        }
                    >
                        <DocumentOutline
                            outline={analysis.outline}
                            onSelectHeading={handleOutlineSelectHeading}
                            onClose={closeOutline}
                        />
                    </Suspense>,
                    outlineDrawerMount,
                )}

            <DocumentPaperSettingsDialog
                documentId={documentId}
                settings={paperSettings}
                open={paperOpen}
                onOpenChange={setPaperOpen}
                onSaved={setPaperSettings}
            />
            <EditorAiAssistPanel
                open={aiAssistOpen}
                anchorRef={aiAssistButtonRef}
                onClose={() => setAiAssistOpen(false)}
                context={aiAssistContext}
                editorOwner={documentEditorOwner}
                signedIn={Boolean(userId)}
                onAppendToEnd={handleAiAppendToEnd}
                onReplaceSelection={handleAiReplaceSelection}
            />
            <Dialog open={linkOpen} onOpenChange={setLinkOpen}>
                <DialogContent aria-describedby={undefined}>
                    <DialogHeader>
                        <DialogTitle>插入链接</DialogTitle>
                    </DialogHeader>
                    <form
                        onSubmit={(event) => {
                            event.preventDefault();
                            editorHandleRef.current?.executeCommand("link", {
                                href: linkHref.trim(),
                            });
                            setLinkOpen(false);
                            editorHandleRef.current?.focus();
                        }}
                    >
                        <label
                            className="sr-only"
                            htmlFor={`document-link-${documentId}`}
                        >
                            链接地址
                        </label>
                        <Input
                            id={`document-link-${documentId}`}
                            autoFocus
                            type="url"
                            required
                            value={linkHref}
                            onChange={(event) =>
                                setLinkHref(event.target.value)}
                            placeholder="https://example.com"
                        />
                        <DialogFooter>
                            <Button
                                type="button"
                                variant="outline"
                                onClick={() => setLinkOpen(false)}
                            >
                                取消
                            </Button>
                            <Button type="submit" variant="default">
                                插入
                            </Button>
                        </DialogFooter>
                    </form>
                </DialogContent>
            </Dialog>
            {/* History Dialog */}
            <DocumentHistoryDialog
                open={historyOpen}
                onOpenChange={setHistoryOpen}
                onLoadVersions={() => session.listVersions()}
                onRestoreVersion={async (version) => {
                    const ok = await session.restoreVersion(version);
                    if (ok) onChanged?.();
                    return ok;
                }}
                isDirty={snapshot.saveStatus === "dirty"}
                onSaveDirtyFirst={() => session.save("manual")}
            />

            {/* Conflict Dialog */}
            <ConflictDialog
                open={hasConflict && !conflictDismissed}
                serverVersion={snapshot.conflict}
                localTitle={snapshot.title}
                localBody={snapshot.body}
                onResolve={handleResolveConflict}
                onDismiss={() => setConflictDismissed(true)}
                mergeContent={
                    <div className="conflict-field">
                        <label
                            className="conflict-label"
                            htmlFor={mergeTextareaId}
                        >
                            合并内容
                        </label>
                        <Textarea
                            id={mergeTextareaId}
                            value={mergeBody}
                            onChange={(event) =>
                                setMergeBody(event.target.value)}
                        />
                    </div>
                }
                onMerge={async () => {
                    session.edit({ body: mergeBody });
                    await handleResolveConflict("local");
                }}
            />
        </div>
    );
}

export default DocumentEditor;
