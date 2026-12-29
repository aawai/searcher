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
import {
    DOCUMENT_ATTACHMENT_ACCEPT,
    buildAttachmentMarkdown,
} from "@shared/document-attachments.ts";
import {
    documentAssetReferences,
    documentDisplayTitle,
} from "@shared/markdown.ts";
import type { DocumentPagination } from "./document-pagination.ts";
import type { DocumentEventSubscriptions } from "./document-event-subscriptions.ts";
import type {
    DocumentEditorDraftSync,
    DocumentEditorTaskBridge,
    PendingTaskToggle,
} from "./document-session-types.ts";
import { DocumentPaperSettingsDialog } from "./DocumentPaperSettingsDialog.tsx";
import {
    DEFAULT_PAPER_SETTINGS,
    type UpdateDocumentSettingsInput,
} from "./paper.ts";
import { prepareDocumentPrint } from "./document-print.ts";
import {
    DocumentModeSwitch,
    type DocumentViewMode,
} from "./DocumentModeSwitch.tsx";
import { api, ApiError } from "../../lib/api.ts";
import { Button } from "../../components/ui/button.tsx";
import {
    useEscapeLayer,
    useOptionalEscapeLayerStack,
} from "../../components/ui/escape-layer-stack.tsx";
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
import { Textarea } from "../../components/ui/textarea.tsx";
import {
    type EditorState,
    NodeSelection,
    TextSelection,
} from "@milkdown/prose/state";
import type { EditorView } from "@milkdown/prose/view";
import type { Node as ProseMirrorNode } from "@milkdown/prose/model";
import {
    LoadingState,
    StatusBanner,
} from "../../components/searcher/semantic.tsx";
import { PaneResizeHandle } from "../../components/searcher/PaneResizeHandle.tsx";
import { ChromeIcon } from "../../components/ui/retro-pixel-icons.tsx";
import {
    BookOpen,
    Check,
    ChevronUp,
    Copy,
    Download,
    History,
    Link2,
    Lock,
    MoreHorizontal,
    Paperclip,
    Pin,
    Printer,
    RefreshCw,
    Settings,
    Star,
    Terminal,
    Trash2,
    Type,
    Unlock,
} from "lucide-react";
import type {
    MarkdownEditorCommand,
    MarkdownEditorHandle,
    TableCommand,
} from "../markdown-editor/types.ts";
import {
    activateEditorTrailingLine,
    type ActiveTableInfo,
    type ActiveTextStyle,
    applyLinkAtRange,
    getActiveLinkInfo,
    getActiveTableInfo,
    getActiveTextStyle,
    isCellSelection,
    removeLinkAtRange,
} from "../markdown-editor/commands.ts";
import { createDocumentSession } from "./document-session.ts";
import { documentLruCache } from "./document-cache.ts";
import { documentSelfEchoRegistry } from "./document-self-echo.ts";
import {
    MilkdownEnginePool,
    type PooledEngineBinding,
    type PooledEngineHandle,
} from "./milkdown-engine-pool.ts";
import {
    appendMarkdownToEnd,
    findDocumentAttachmentPosByAssetId,
    insertDocumentPageBreak,
    insertExistingDocumentAttachment,
    insertMarkdownAfterBlock,
    insertMarkdownAtPosition,
    insertMarkdownBlockAfterPos,
    MAX_DOCUMENT_ASSET_BYTES,
    renameDocumentAttachmentNode,
    replaceImageWithFile,
    replaceSelectionWithMarkdown,
    setAiSelectionHighlight,
    updateImageNodeAttrs,
    uploadAndInsertDocumentAttachment,
    uploadAndInsertDocumentImage,
    VALID_IMAGE_MIME_TYPES,
} from "./editor-extensions.ts";
import {
    EditorAttachmentPopover,
    type SelectedAttachmentState,
} from "./EditorAttachmentPopover.tsx";
import {
    buildDocumentAssetUrl,
    deleteDocumentAsset,
    getCachedDocumentAsset,
    listDocumentAssets,
    triggerDocumentAssetDownload,
    uploadDocumentAsset,
} from "./document-attachments-api.ts";
import type { UploadingAttachmentItem } from "./DocumentAttachmentsPanel.tsx";
import { EditorSelectionToolbar } from "./EditorSelectionToolbar.tsx";
import { EditorLinkPopover } from "./EditorLinkPopover.tsx";
import { EditorTableToolbar } from "./EditorTableToolbar.tsx";
import type { ViewportAnchorRect } from "./editor-overlay-position.ts";
import {
    EditorImagePopover,
    type SelectedImageState,
} from "./EditorImagePopover.tsx";
import { EditorSlashMenu } from "./EditorSlashMenu.tsx";
import {
    detectSlashQuery,
    filterSlashMenuItems,
    type SlashMenuItem,
    type SlashQueryMatch,
} from "./slash-menu.ts";
import { EditorBlockHandle } from "./EditorBlockHandle.tsx";
import { useWindowManager } from "../windowing/window-context.tsx";
import { plainParagraphRange, sourceAiRange } from "./editor-ai-range.ts";
import { SELECTION_SURROUNDING_CHARS } from "./editor-ai-helpers.ts";
import { useAiModels } from "../omnibox/useAiModels.ts";
import { matchesShortcut, SHORTCUTS } from "../shortcuts/shortcut-catalog.ts";
import type { MentionedNoteItem } from "../ask/NoteMentionPicker.tsx";
import {
    deviceStorage,
    effectivePaneWidth,
    maxPaneWidth,
    OUTLINE_WIDTH,
    readDevicePreferences,
    readOutlineWidth,
    resolveToolbarCollapsed,
    writeOutlineOpen,
    writeOutlineWidth,
    writeToolbarCollapsed,
} from "./device-preferences.ts";
import { useDeferredDocumentAnalysis } from "./useDeferredDocumentAnalysis.ts";
import {
    EditorAiAssistPanel,
    EditorAiAssistTrigger,
    type EditorAiContext,
} from "./EditorAiAssist.tsx";
import { DocumentToolbar } from "./DocumentToolbar.tsx";
import { DocumentHistoryDialog } from "./DocumentHistoryDialog.tsx";
import { DocumentLockGate } from "./DocumentLockGate.tsx";
import {
    DocumentLockDialog,
    type DocumentLockDialogMode,
} from "./DocumentLockDialog.tsx";
import {
    fetchDocumentLockStatus,
    relockDocumentLockSession,
    subscribeDocumentLockStatus,
} from "./document-lock-api.ts";
import { clearDocumentAssetCache } from "./document-attachments-api.ts";
import type { DocumentLockStatusDto } from "@shared/documents.ts";
import { ConflictDialog } from "../../components/searcher/ConflictDialog.tsx";
import { WorkspaceConfirmDialog } from "../workspace/workspace-dialogs.tsx";
import { notifyTrashChange } from "../../app/trash-events.ts";

// Outline and attachments UI are loaded only when requested; they must not inflate the editor's initial chunk.
const DocumentOutline = lazy(() =>
    import("./DocumentOutline.tsx").then((m) => ({
        default: m.DocumentOutline,
    }))
);
const DocumentAttachmentsPanel = lazy(() =>
    import("./DocumentAttachmentsPanel.tsx").then((m) => ({
        default: m.DocumentAttachmentsPanel,
    }))
);
const DocumentArtifacts = lazy(() =>
    import("../ask/ArtifactPanel.tsx").then((m) => ({
        default: m.DocumentArtifacts,
    })),
);
const DocumentAttachmentPreviewDialog = lazy(() =>
    import("./DocumentAttachmentPreviewDialog.tsx").then((m) => ({
        default: m.DocumentAttachmentPreviewDialog,
    }))
);

// Exception (Bundler-only asset):
void import("./document-editor.css");

type ToolbarCommandState = Partial<
    Record<MarkdownEditorCommand, boolean | "mixed">
>;

interface DocumentTextBlock {
    node: ProseMirrorNode;
    position: number;
}

const SAVE_STATUS_LABELS = {
    saved: "已保存",
    dirty: "未保存",
    saving: "保存中…",
    error: "保存失败",
    conflict: "版本冲突",
} as const;

function summarizeState(states: boolean[]): boolean | "mixed" {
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
        return (state.storedMarks ?? selection.$from.marks()).some((m) =>
            m.type === markType
        );
    }
    const states: boolean[] = [];
    state.doc.nodesBetween(selection.from, selection.to, (node) => {
        if (node.isText) {
            states.push(node.marks.some((m) => m.type === markType));
        }
    });
    return summarizeState(states);
}

function inspectBlockAncestors(state: EditorState, block: DocumentTextBlock) {
    let listKind: "bulletList" | "orderedList" | "taskList" | null = null;
    let inBlockquote = false;
    const $pos = state.doc.resolve(block.position + 1);
    for (let depth = $pos.depth; depth > 0; depth--) {
        const node = $pos.node(depth);
        if (node.type.name === "blockquote") inBlockquote = true;
        if (listKind === null && node.type.name === "list_item") {
            const list = $pos.node(depth - 1);
            if (list.type.name === "ordered_list") listKind = "orderedList";
            else if (list.type.name === "bullet_list") {
                listKind = node.attrs.checked == null
                    ? "bulletList"
                    : "taskList";
            }
        }
    }
    return { listKind, inBlockquote };
}

function getDocumentToolbarState(state: EditorState): ToolbarCommandState {
    const blocks = selectedTextBlocks(state).map((block) => ({
        node: block.node,
        ...inspectBlockAncestors(state, block),
    }));
    const blockState = (
        pred: (item: (typeof blocks)[number]) => boolean,
    ) => summarizeState(blocks.map(pred));
    const heading = (level: number) =>
        blockState(({ node }) =>
            node.type.name === "heading" && node.attrs.level === level
        );
    return {
        bold: documentMarkState(state, "strong"),
        italic: documentMarkState(state, "emphasis"),
        strike: documentMarkState(state, "strikethrough"),
        inlineCode: documentMarkState(state, "inlineCode"),
        link: documentMarkState(state, "link"),
        heading1: heading(1),
        heading2: heading(2),
        heading3: heading(3),
        codeBlock: blockState(({ node }) => node.type.name === "code_block"),
        blockquote: blockState((b) => b.inBlockquote),
        bulletList: blockState((b) => b.listKind === "bulletList"),
        orderedList: blockState((b) => b.listKind === "orderedList"),
        taskList: blockState((b) => b.listKind === "taskList"),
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
        selection && selection.rangeCount > 0 && selection.focusNode &&
        view.dom.contains(selection.focusNode)
    ) {
        try {
            return view.coordsAtPos(
                view.posAtDOM(selection.focusNode, selection.focusOffset),
            );
        } catch {
            // Fall back to ProseMirror state when DOM focus is on a transient node.
        }
    }
    return view.coordsAtPos(view.state.selection.head);
}

function EditorIconButton(p: {
    buttonRef?: RefObject<HTMLButtonElement | null>;
    label: string;
    pressed?: boolean;
    disabled?: boolean;
    className?: string;
    dataAction?: string;
    icon: ReactNode;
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
                        className={p.className}
                        data-notes-action={p.dataAction}
                        aria-label={p.label}
                        aria-pressed={p.pressed}
                        disabled={p.disabled}
                        onClick={p.onClick}
                    />
                }
            >
                {p.icon}
            </TooltipTrigger>
            <TooltipContent>{p.label}</TooltipContent>
        </Tooltip>
    );
}

function EditorErrorBanner(p: {
    message: ReactNode;
    actionLabel: string;
    onAction: () => void;
}) {
    return (
        <StatusBanner tone="error" className="document-editor-alert">
            <span>{p.message}</span>
            <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={p.onAction}
            >
                {p.actionLabel}
            </Button>
        </StatusBanner>
    );
}

export interface DocumentEditorProps {
    documentId?: string;
    target?: {
        notebookId: string | null;
        isHomeFixed: boolean;
        kind?: "doc" | "snippet";
    };
    onCreated?: (id: string) => void;
    userId: string;
    onOpenDocument?: (id: string) => void;
    onDocumentTrashed?: (id: string) => void;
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
    attachmentsDrawerOpen?: boolean;
    attachmentsDrawerMount?: HTMLElement | null;
    attachmentsButtonRef?: RefObject<HTMLButtonElement | null>;
    onAttachmentsDrawerChange?: (open: boolean, restoreFocus?: boolean) => void;
    focusTitleSignal?: number;
    eventSubscriptions?: DocumentEventSubscriptions;
    enginePool?: MilkdownEnginePool;
    registerBeforeLeaveFlush?: (flush: (() => Promise<void>) | null) => void;
    /** Leads the header row, before the title: the host's navigation toggle. */
    leading?: ReactNode;
    onAskWithNote?: (payload: {
        note: MentionedNoteItem;
        draft?: string;
        origin?: HTMLElement | null;
    }) => void;
}

export function DocumentEditor({
    documentId: requestedDocumentId,
    target,
    onCreated,
    userId,
    onOpenDocument,
    onDocumentTrashed,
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
    attachmentsDrawerOpen = false,
    attachmentsDrawerMount = null,
    attachmentsButtonRef: externalAttachmentsButtonRef,
    onAttachmentsDrawerChange,
    focusTitleSignal,
    leading,
    eventSubscriptions,
    enginePool,
    registerBeforeLeaveFlush,
    onAskWithNote,
}: DocumentEditorProps) {
    // 1. Session Setup & useSyncExternalStore
    const documentEditorOwner = useId();
    const createdIdRef = useRef<string | undefined>(undefined);
    const callbacksRef = useRef({
        onCreated,
        onChanged,
        onDocumentUpdated,
        onDraftSync,
        onTaskBridgeChange,
        onTakePendingTasks,
        onRestorePendingTasks,
        onTaskConflict,
    });
    callbacksRef.current = {
        onCreated,
        onChanged,
        onDocumentUpdated,
        onDraftSync,
        onTaskBridgeChange,
        onTakePendingTasks,
        onRestorePendingTasks,
        onTaskConflict,
    };

    const sessionDocumentId = requestedDocumentId === createdIdRef.current
        ? undefined
        : requestedDocumentId;
    const targetRef = useRef(target);
    if (!createdIdRef.current || requestedDocumentId !== createdIdRef.current) {
        targetRef.current = target;
    }
    const notebookId = targetRef.current?.notebookId ?? null;
    const isHomeFixed = targetRef.current?.isHomeFixed ?? false;
    const kind = targetRef.current?.kind;
    const session = useMemo(() =>
        createDocumentSession({
            userId,
            documentId: sessionDocumentId,
            target: { notebookId, isHomeFixed, ...(kind ? { kind } : {}) },
            onCreated: (id) => {
                createdIdRef.current = id;
                callbacksRef.current.onCreated?.(id);
            },
            onDocumentUpdated: (doc) =>
                callbacksRef.current.onDocumentUpdated?.(doc),
            takePendingTasks: (id) =>
                callbacksRef.current.onTakePendingTasks?.(id) ?? [],
            restorePendingTasks: (id, toggles) =>
                callbacksRef.current.onRestorePendingTasks?.(id, toggles),
            onTaskConflict: (doc) => callbacksRef.current.onTaskConflict?.(doc),
            onSessionLocked: () => {
                enginePool?.purgeIdle();
                clearDocumentAssetCache();
                callbacksRef.current.onChanged?.();
            },
            events: eventSubscriptions,
            cache: documentLruCache,
            selfEcho: documentSelfEchoRegistry,
        }), [
        userId,
        sessionDocumentId,
        notebookId,
        isHomeFixed,
        kind,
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
    // permanently marking the live session destroyed.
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
            if (error instanceof ApiError && error.code === 404) return;
            setInitError(
                error instanceof Error ? error.message : "加载文档失败",
            );
        });
        return () => {
            const token = { canceled: false };
            pendingDestroyRef.current.set(session, token);
            queueMicrotask(() => {
                if (pendingDestroyRef.current.get(session) === token) {
                    pendingDestroyRef.current.delete(session);
                }
                if (!token.canceled) void session.destroy();
            });
        };
    }, [session]);

    useEffect(() => {
        if (!documentId) {
            callbacksRef.current.onTaskBridgeChange?.(null);
            return;
        }
        callbacksRef.current.onTaskBridgeChange?.({
            documentId,
            toggleTask: (index, checked, sourceBody) =>
                session.toggleTask(index, checked, sourceBody),
        });
        return () => {
            callbacksRef.current.onTaskBridgeChange?.(null);
        };
    }, [session, documentId]);

    useEffect(() => {
        if (!registerBeforeLeaveFlush) return;
        const flush = async () => {
            if (session.getSnapshot().saveStatus === "dirty") {
                await session.save("manual");
            }
        };
        registerBeforeLeaveFlush(flush);
        return () => registerBeforeLeaveFlush(null);
    }, [registerBeforeLeaveFlush, session]);

    useEffect(() => {
        if (snapshot.loading || !snapshot.document) return;
        // Do not leak encrypted document plaintext into outer shell refs.
        if (snapshot.document.isLocked) {
            callbacksRef.current.onDraftSync?.(null);
            return;
        }
        callbacksRef.current.onDraftSync?.({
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
    useEffect(() => () => callbacksRef.current.onDraftSync?.(null), []);

    // View choice is local to this user, device and document.
    const viewStorageKey = `document:view:${userId}:${documentId}`;
    const [viewMode, setViewMode] = useState<DocumentViewMode>(() => {
        const saved = deviceStorage()?.getItem(viewStorageKey);
        return saved === "source" || saved === "page" ? saved : "continuous";
    });
    const richMode = viewMode !== "source";
    const pendingModeAnchorRef = useRef<
        {
            targetMode: "continuous" | "page";
            pos: number;
            viewportOffset: number;
            scrollRatio: number;
        } | null
    >(null);

    const captureModeScrollAnchor = (targetMode: "continuous" | "page") => {
        const scrollArea = paginationViewportRef.current?.closest<HTMLElement>(
            ".document-editor-scroll-area",
        );
        if (!scrollArea) return;
        const areaRect = scrollArea.getBoundingClientRect();
        const maxScroll = Math.max(
            0,
            scrollArea.scrollHeight - scrollArea.clientHeight,
        );
        const scrollRatio = maxScroll > 0
            ? scrollArea.scrollTop / maxScroll
            : 0;
        let pos = 0;
        let viewportOffset = areaRect.height * 0.28;
        const view = editorHandleRef.current?.view;
        if (view) {
            pos = view.state.selection.from;
            try {
                const coords = view.coordsAtPos(pos);
                const offset = coords.top - areaRect.top;
                if (offset >= 0 && offset <= areaRect.height) {
                    viewportOffset = offset;
                }
            } catch {
                // Headless DOMs may not expose selection coordinates.
            }
        }
        pendingModeAnchorRef.current = {
            targetMode,
            pos,
            viewportOffset,
            scrollRatio,
        };
    };

    const restoreModeScrollAnchor = useCallback(
        (settledMode: "continuous" | "page") => {
            const anchor = pendingModeAnchorRef.current;
            if (!anchor || anchor.targetMode !== settledMode) return;
            pendingModeAnchorRef.current = null;
            const scrollArea = paginationViewportRef.current?.closest<
                HTMLElement
            >(".document-editor-scroll-area");
            if (!scrollArea) return;
            const prevBehavior = scrollArea.style.scrollBehavior;
            scrollArea.style.scrollBehavior = "auto";
            try {
                const view = editorHandleRef.current?.view;
                if (view && anchor.pos > 0) {
                    const pos = Math.min(
                        anchor.pos,
                        view.state.doc.content.size,
                    );
                    const areaRect = scrollArea.getBoundingClientRect();
                    const coords = view.coordsAtPos(pos);
                    const targetOffset = Math.max(
                        24,
                        Math.min(
                            Math.max(24, areaRect.height - 24),
                            anchor.viewportOffset,
                        ),
                    );
                    scrollArea.scrollTop = Math.max(
                        0,
                        scrollArea.scrollTop +
                            (coords.top - areaRect.top - targetOffset),
                    );
                    return;
                }
            } catch {
                // Fall back to proportional scroll ratio below.
            } finally {
                scrollArea.style.scrollBehavior = prevBehavior;
            }
            const maxScroll = Math.max(
                0,
                scrollArea.scrollHeight - scrollArea.clientHeight,
            );
            scrollArea.scrollTop = Math.round(anchor.scrollRatio * maxScroll);
        },
        [],
    );

    const handleViewChange = (nextMode: DocumentViewMode) => {
        if (nextMode === viewMode) return;
        if (
            (viewMode === "continuous" && nextMode === "page") ||
            (viewMode === "page" && nextMode === "continuous")
        ) {
            captureModeScrollAnchor(nextMode);
        }
        void session.save("autosave");
        setViewMode(nextMode);
        try {
            deviceStorage()?.setItem(viewStorageKey, nextMode);
        } catch { /* ignore storage errors */ }
    };

    // 3. UI states (outline, toolbar, dialogs, errors, paper/pagination)
    const mergeTextareaId = useId();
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
    const showOutline = devicePreferences.outlineOpen;
    const visibleOutline = narrow ? outlineDrawerOpen : showOutline;
    const [showAttachments, setShowAttachments] = useState(false);
    const activeSidePanelWidth = showAttachments
        ? Math.max(effectiveOutlineWidth, 268)
        : effectiveOutlineWidth;
    const outlineFits =
        editorWidth >= BREAKPOINTS.small + activeSidePanelWidth;
    const localAttachmentsButtonRef = useRef<HTMLButtonElement>(null);
    const attachmentsButtonRef = externalAttachmentsButtonRef ??
        localAttachmentsButtonRef;
    const visibleAttachments = narrow
        ? attachmentsDrawerOpen
        : showAttachments;
    const [attachments, setAttachments] = useState<DocumentAssetDto[]>(() =>
        requestedDocumentId
            ? documentLruCache.getAttachments(userId, requestedDocumentId) ?? []
            : []
    );
    const [attachmentsLoading, setAttachmentsLoading] = useState(false);
    const [attachmentsError, setAttachmentsError] = useState<string | null>(
        null,
    );
    const [uploadingAttachments, setUploadingAttachments] = useState<
        UploadingAttachmentItem[]
    >([]);
    const [trashOpen, setTrashOpen] = useState(false);
    const [trashPending, setTrashPending] = useState(false);
    const [trashError, setTrashError] = useState<string | null>(null);
    const [previewAsset, setPreviewAsset] = useState<DocumentAssetDto | null>(
        null,
    );
    const [extractingAssetId, setExtractingAssetId] = useState<string | null>(
        null,
    );
    const [selectedAttachment, setSelectedAttachment] = useState<
        SelectedAttachmentState | null
    >(null);
    const selectedAttachmentRef = useRef(selectedAttachment);
    selectedAttachmentRef.current = selectedAttachment;
    const attachmentInputRef = useRef<HTMLInputElement>(null);
    const showToolbar = !resolveToolbarCollapsed(
        devicePreferences.toolbarCollapsed,
        narrow ? 0 : BREAKPOINTS.medium,
        coarsePointer,
    );
    const formatButtonRef = useRef<HTMLButtonElement>(null);
    const toolbarCollapseRef = useRef<HTMLButtonElement>(null);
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
        const targetFocus = toolbarFocusTarget.current;
        toolbarFocusTarget.current = null;
        if (targetFocus === "format" && !showToolbar) {
            formatButtonRef.current?.focus();
        } else if (targetFocus === "collapse" && showToolbar) {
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

    const updateOutline = (open: boolean) => {
        if (open) setShowAttachments(false);
        writeOutlineOpen(deviceStorage(), userId, open);
        setDevicePreferences((prev) => ({ ...prev, outlineOpen: open }));
    };
    const updateAttachments = (open: boolean) => {
        if (open) updateOutline(false);
        setShowAttachments(open);
    };
    useEffect(() => {
        if (!narrow && outlineDrawerOpen) updateOutline(true);
        if (!narrow && attachmentsDrawerOpen) updateAttachments(true);
        if (!narrow || !richMode) onOutlineDrawerChange(false);
        if (!narrow) onAttachmentsDrawerChange?.(false);
    }, [narrow, richMode]);

    const closeOutline = () => {
        if (narrow) onOutlineDrawerChange(false);
        else {
            updateOutline(false);
            outlineButtonRef.current?.focus();
        }
    };
    const closeAttachments = () => {
        if (narrow) onAttachmentsDrawerChange?.(false);
        else {
            updateAttachments(false);
            attachmentsButtonRef.current?.focus();
        }
    };
    const escapeStack = useOptionalEscapeLayerStack();
    useEscapeLayer(
        !narrow && showOutline && !outlineFits && outlineHasFocus && richMode,
        closeOutline,
        "overlay",
    );
    useEscapeLayer(
        !narrow && showAttachments && !outlineFits && outlineHasFocus,
        closeAttachments,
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
        setDevicePreferences((prev) => ({
            ...prev,
            toolbarCollapsed: collapsed,
        }));
    };

    const aiModels = useAiModels(Boolean(userId));
    const [historyOpen, setHistoryOpen] = useState(false);
    const [artifactsOpen, setArtifactsOpen] = useState(false);
    const artifactsRef = useRef<HTMLButtonElement>(null);
    const [lockDialogMode, setLockDialogMode] = useState<
        DocumentLockDialogMode | null
    >(null);
    const [lockStatus, setLockStatus] = useState<DocumentLockStatusDto | null>(
        null,
    );
    const [relocking, setRelocking] = useState(false);
    const relockingRef = useRef(false);
    const isLockedDocRef = useRef(false);
    isLockedDocRef.current = Boolean(snapshot.document?.isLocked);

    useEffect(() => {
        const unsub = subscribeDocumentLockStatus((next) => {
            setLockStatus(next);
        });
        return unsub;
    }, []);

    useEffect(() => {
        if (!snapshot.document?.isLocked) return;
        void fetchDocumentLockStatus().catch(() => {});
    }, [snapshot.document?.id, snapshot.document?.isLocked]);

    const purgeUnlockedEditorState = useCallback(() => {
        pooledEngineRef.current?.release({ purge: true });
        pooledEngineRef.current = null;
        paginationRef.current = null;
        editorHandleRef.current = null;
        enginePool?.purgeIdle();
        clearDocumentAssetCache();
        const id = snapshot.document?.id ?? documentId;
        if (id) {
            documentLruCache.deleteDocument(userId, id);
        }
    }, [enginePool, snapshot.document?.id, documentId, userId]);

    const handleRelockNow = useCallback(async () => {
        if (relockingRef.current) return;
        relockingRef.current = true;
        setRelocking(true);
        try {
            if (session.getSnapshot().saveStatus === "dirty") {
                await session.save("manual");
            }
            await relockDocumentLockSession();
            purgeUnlockedEditorState();
            await session.load({ force: true }).catch(() => {});
            onChanged?.();
        } finally {
            relockingRef.current = false;
            setRelocking(false);
        }
    }, [session, purgeUnlockedEditorState, onChanged]);

    useEffect(() => {
        if (!eventSubscriptions) return;
        return eventSubscriptions.subscribeLock(() => {
            if (!isLockedDocRef.current || relockingRef.current) return;
            purgeUnlockedEditorState();
            void session.load({ force: true }).catch(() => {});
            onChanged?.();
        });
    }, [eventSubscriptions, purgeUnlockedEditorState, session, onChanged]);

    useEffect(() => {
        if (
            !snapshot.document?.isLocked ||
            snapshot.document.locked ||
            !lockStatus?.unlocked ||
            !lockStatus.expiresAt ||
            lockStatus.autoLockPolicy === "on_leave"
        ) {
            return;
        }
        let cancelled = false;
        const delay = Math.max(0, lockStatus.expiresAt - Date.now());
        const timer = window.setTimeout(() => {
            void (async () => {
                try {
                    const latest = await fetchDocumentLockStatus({
                        force: true,
                    });
                    if (cancelled) return;
                    // Active typing extends server TTL via touch; only lock if truly expired.
                    if (
                        latest.unlocked &&
                        latest.expiresAt &&
                        latest.expiresAt > Date.now()
                    ) {
                        return;
                    }
                    purgeUnlockedEditorState();
                    await session.load({ force: true }).catch(() => {});
                    onChanged?.();
                } catch {
                    // Ignore transient network errors; server enforces TTL hard boundary.
                }
            })();
        }, delay + 50);
        return () => {
            cancelled = true;
            window.clearTimeout(timer);
        };
    }, [
        snapshot.document?.isLocked,
        snapshot.document?.locked,
        lockStatus?.unlocked,
        lockStatus?.expiresAt,
        lockStatus?.autoLockPolicy,
        purgeUnlockedEditorState,
        session,
        onChanged,
    ]);

    const [aiAssistOpen, setAiAssistOpen] = useState(false);
    const aiAssistButtonRef = useRef<HTMLButtonElement>(null);
    const aiSelectionAnchorRef = useRef<HTMLDivElement>(null);
    const [aiSelectionBox, setAiSelectionBox] = useState<
        { top: number; left: number; width: number; height: number } | null
    >(null);
    const [aiAssistContext, setAiAssistContext] = useState<EditorAiContext>({
        selectedText: "",
        noteTitle: "",
        noteBody: "",
    });
    const [aiAssistTarget, setAiAssistTarget] = useState<
        | {
            mode: "rich";
            from: number;
            to: number;
            hasSelection: boolean;
            docRef: ProseMirrorNode;
        }
        | {
            mode: "source";
            start: number;
            end: number;
            hasSelection: boolean;
            bodySnapshot: string;
        }
        | null
    >(null);
    const [overlayHost, setOverlayHost] = useState<HTMLDivElement | null>(null);
    const windowManager = useWindowManager();
    const notesWindowHiddenOrInactive = Boolean(
        windowManager &&
            (windowManager.activeId !== "notes" ||
                windowManager.windows.find((w) => w.id === "notes")?.status ===
                    "minimized"),
    );

    const [selectionTriggerPos, setSelectionTriggerPos] = useState<
        { top: number; left: number } | null
    >(null);
    const [activeTextStyle, setActiveTextStyle] = useState<ActiveTextStyle>({
        color: "",
        backgroundColor: "",
    });
    const scrollAreaRef = useRef<HTMLDivElement>(null);
    const tableToolbarRef = useRef<HTMLDivElement>(null);
    const [activeTableUi, setActiveTableUi] = useState<
        {
            anchorRect: ViewportAnchorRect;
            info: ActiveTableInfo;
        } | null
    >(null);
    const [linkPopover, setLinkPopover] = useState<
        {
            mode: "preview" | "edit";
            href: string;
            from: number;
            to: number;
            hasExistingLink: boolean;
            position: { top: number; left: number };
        } | null
    >(null);
    const [selectedImage, setSelectedImage] = useState<
        SelectedImageState | null
    >(null);
    const hasVisibleOverlayRef = useRef(false);
    hasVisibleOverlayRef.current = Boolean(
        activeTableUi || selectedImage || selectedAttachment || linkPopover,
    );
    const [slashState, setSlashState] = useState<
        {
            match: SlashQueryMatch;
            position: { top: number; bottom: number; left: number };
        } | null
    >(null);
    const [slashActiveIndex, setSlashActiveIndex] = useState(0);
    const slashStateRef = useRef(slashState);
    slashStateRef.current = slashState;
    const slashActiveIndexRef = useRef(slashActiveIndex);
    slashActiveIndexRef.current = slashActiveIndex;
    const slashDismissedFromRef = useRef<number | null>(null);
    const [activeCommands, setActiveCommands] = useState<ToolbarCommandState>(
        {},
    );
    const [copied, setCopied] = useState(false);
    const [uploadError, setUploadError] = useState<string | null>(null);
    const [initError, setInitError] = useState<string | null>(null);
    const [initKey, setInitKey] = useState(0);
    const [isUploading, setIsUploading] = useState(false);
    const [conflictDismissed, setConflictDismissed] = useState(false);
    const [mergeBody, setMergeBody] = useState("");
    const conflictVersion = snapshot.conflict?.version;
    useEffect(() => {
        if (conflictVersion !== undefined) setMergeBody(snapshot.body);
    }, [conflictVersion]);

    const hasConflict = snapshot.saveStatus === "conflict" ||
        snapshot.conflict !== null;
    useEffect(() => {
        if (!hasConflict) setConflictDismissed(false);
    }, [hasConflict]);

    const [paperSettings, setPaperSettings] = useState<
        DocumentSettingsDto | null
    >(null);
    const [paperPreview, setPaperPreview] = useState<
        UpdateDocumentSettingsInput | null
    >(null);
    const [paperError, setPaperError] = useState<string | null>(null);
    const [paperOpen, setPaperOpen] = useState(false);
    const [pageCount, setPageCount] = useState(1);
    const [printRequested, setPrintRequested] = useState(false);
    const [editorReady, setEditorReady] = useState(0);
    const paperSettingsRef = useRef(paperSettings);
    paperSettingsRef.current = paperSettings;
    const loadedPaperDocIdRef = useRef<string | null>(null);
    const paperLoadSeqRef = useRef(0);
    const paginationRef = useRef<DocumentPagination | null>(null);
    const paginationViewportRef = useRef<HTMLDivElement>(null);
    const viewModeRef = useRef(viewMode);
    viewModeRef.current = viewMode;
    const localEnginePoolRef = useRef<MilkdownEnginePool | null>(null);
    const pooledEngineRef = useRef<PooledEngineHandle | null>(null);

    const loadPaper = useCallback(async (targetId: string) => {
        if (!targetId) return;
        const seq = ++paperLoadSeqRef.current;
        try {
            const settings = await api<DocumentSettingsDto>(
                `/api/documents/${encodeURIComponent(targetId)}/settings`,
            );
            if (seq !== paperLoadSeqRef.current) return;
            loadedPaperDocIdRef.current = targetId;
            // Keep identity when unchanged so an open form does not reset over user edits.
            setPaperSettings((prev) =>
                prev?.updatedAt === settings.updatedAt ? prev : settings
            );
            setPaperError(null);
        } catch (error) {
            if (seq !== paperLoadSeqRef.current) return;
            setPaperError(
                error instanceof Error ? error.message : "加载纸张设置失败",
            );
        }
    }, []);

    const needsPagination = viewMode === "page" || printRequested ||
        snapshot.body.includes("<!-- pagebreak -->");
    useEffect(() => {
        setPaperPreview(null);
        loadedPaperDocIdRef.current = null;
    }, [documentId]);
    useEffect(() => {
        if (!paperOpen) setPaperPreview(null);
    }, [paperOpen]);
    useEffect(() => {
        if (
            (needsPagination || paperOpen) &&
            documentId &&
            !snapshot.document?.locked &&
            loadedPaperDocIdRef.current !== documentId
        ) {
            void loadPaper(documentId);
        }
    }, [documentId, loadPaper, needsPagination, paperOpen, snapshot.document?.locked]);

    // 4. Refs for editor DOM and instances
    const editorRootRef = useRef<HTMLDivElement>(null);
    const editorHandleRef = useRef<MarkdownEditorHandle | null>(null);
    const lastEditorBodyRef = useRef("");
    const fileInputRef = useRef<HTMLInputElement>(null);
    const sourceTextareaRef = useRef<HTMLTextAreaElement>(null);

    // Keep mobile keyboard resizes from leaving the toolbar or focused caret outside the visual viewport.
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
            const prevContainerBehavior = container.style.scrollBehavior;
            const prevAreaBehavior = scrollArea.style.scrollBehavior;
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

                if (!view || !view.dom.contains(document.activeElement)) return;

                const visibleBounds = () => {
                    const rootRect = container.getBoundingClientRect();
                    const areaRect = scrollArea.getBoundingClientRect();
                    return {
                        top: Math.max(
                            rootRect.top,
                            areaRect.top,
                            toolbar?.getBoundingClientRect().bottom ??
                                rootRect.top,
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
                    const bounds = visibleBounds();
                    const caret = resolveEditorCaretRect(view);
                    if (caret.top < bounds.top - 1) {
                        scrollArea.scrollTop -= bounds.top - caret.top;
                    } else if (caret.bottom > bounds.bottom + 1) {
                        scrollArea.scrollTop += caret.bottom - bounds.bottom;
                    }

                    const nextBounds = visibleBounds();
                    const nextCaret = resolveEditorCaretRect(view);
                    if (
                        nextCaret.top >= nextBounds.top - 1 &&
                        nextCaret.bottom <= nextBounds.bottom + 1
                    ) break;

                    if (
                        nextCaret.bottom > nextBounds.bottom + 1 &&
                        scrollArea.scrollTop >=
                            scrollArea.scrollHeight - scrollArea.clientHeight -
                                1
                    ) {
                        container.scrollTop += nextCaret.bottom -
                            nextBounds.bottom;
                    } else if (
                        nextCaret.top < nextBounds.top - 1 &&
                        scrollArea.scrollTop <= 1
                    ) {
                        container.scrollTop = Math.max(
                            0,
                            container.scrollTop -
                                (nextBounds.top - nextCaret.top),
                        );
                    }
                }
            } finally {
                container.style.scrollBehavior = prevContainerBehavior;
                scrollArea.style.scrollBehavior = prevAreaBehavior;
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

    // 5. Notify parent of dirty guard & beforeunload (content saves patch sidebar in place via onDocumentUpdated).
    useEffect(() => {
        const isUnsaved = snapshot.saveStatus === "dirty" ||
            snapshot.saveStatus === "error" || hasConflict;
        const hasUnsafePersist = isUnsaved &&
            (Boolean(snapshot.localDraftError) ||
                (isNewSession && !snapshot.document &&
                    snapshot.saveStatus === "error"));
        onDirtyChange?.(hasUnsafePersist);
        return () => onDirtyChange?.(false);
    }, [
        snapshot.saveStatus,
        snapshot.localDraftError,
        snapshot.document,
        isNewSession,
        hasConflict,
        onDirtyChange,
    ]);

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
        return () =>
            globalThis.removeEventListener("beforeunload", handleBeforeUnload);
    }, [
        session,
        snapshot.saveStatus,
        snapshot.localDraftError,
        snapshot.document,
        hasConflict,
        isNewSession,
    ]);

    // 6. Asset upload handler
    const handleUpload = useCallback(async (file: File): Promise<string> => {
        if (!VALID_IMAGE_MIME_TYPES[file.type]) {
            throw new Error("仅支持 PNG、JPEG、WebP 图片");
        }
        if (file.size > MAX_DOCUMENT_ASSET_BYTES) {
            throw new Error("图片不能超过 10 MB");
        }
        const id = session.getSnapshot().document?.id;
        if (!id) throw new Error("请先输入文档内容再上传图片");
        const result = await uploadDocumentAsset(id, file, "image");
        return result.assetId;
    }, [session]);

    const attachmentsLoadSeqRef = useRef(0);
    const loadAttachments = useCallback(
        async (targetId: string, isLockedDoc = false) => {
            const seq = ++attachmentsLoadSeqRef.current;
            if (!targetId) {
                setAttachments([]);
                setAttachmentsError(null);
                setAttachmentsLoading(false);
                return;
            }
            setAttachmentsLoading(true);
            setAttachmentsError(null);
            try {
                const items = await listDocumentAssets(targetId, "file");
                if (seq !== attachmentsLoadSeqRef.current) return;
                setAttachments(items);
                if (isLockedDoc) {
                    documentLruCache.deleteDocument(userId, targetId);
                } else {
                    documentLruCache.setAttachments(userId, targetId, items);
                }
            } catch (error) {
                if (seq !== attachmentsLoadSeqRef.current) return;
                setAttachmentsError(
                    error instanceof Error ? error.message : "加载失败",
                );
            } finally {
                if (seq === attachmentsLoadSeqRef.current) {
                    setAttachmentsLoading(false);
                }
            }
        },
        [],
    );

    useEffect(() => {
        const currentId = snapshot.document?.id ?? "";
        if (!currentId || snapshot.document?.locked) {
            attachmentsLoadSeqRef.current++;
            setAttachments([]);
            setAttachmentsError(null);
            setAttachmentsLoading(false);
            return;
        }
        void loadAttachments(currentId, Boolean(snapshot.document?.isLocked));
    }, [
        snapshot.document?.id,
        snapshot.document?.locked,
        snapshot.document?.isLocked,
        loadAttachments,
    ]);

    const referencedAssetIds = useMemo(
        () => documentAssetReferences(snapshot.body),
        [snapshot.body],
    );
    const attachmentsWithRef = useMemo(
        () =>
            attachments.map((item) => ({
                ...item,
                referencedInBody: referencedAssetIds.has(item.assetId),
            })),
        [attachments, referencedAssetIds],
    );

    const handleUploadAttachment = useCallback(
        async (file: File): Promise<DocumentAssetDto> => {
            const id = session.getSnapshot().document?.id;
            if (!id) throw new Error("请先输入文档内容再上传附件");
            const queueId = `q_${Date.now()}_${
                Math.random().toString(36).slice(2, 7)
            }`;
            setUploadingAttachments((prev) => [
                ...prev,
                { id: queueId, name: file.name || "附件", size: file.size },
            ]);
            try {
                const uploaded = await uploadDocumentAsset(id, file, "file");
                setAttachments((prev) => [
                    uploaded,
                    ...prev.filter((a) => a.assetId !== uploaded.assetId),
                ]);
                if (!session.getSnapshot().document?.isLocked) {
                    documentLruCache.upsertAttachment(userId, id, uploaded);
                }
                return uploaded;
            } finally {
                setUploadingAttachments((prev) =>
                    prev.filter((item) => item.id !== queueId)
                );
            }
        },
        [session],
    );

    const handleUploadError = useCallback((message: string) => {
        setUploadError(message);
    }, []);

    // 7. Reusable pooled Milkdown mount in rich modes (decoupled from needsPagination).
    const isDocumentReady = !snapshot.loading &&
        !snapshot.document?.locked &&
        (Boolean(snapshot.document) || isNewSession);

    const pooledBindingRef = useRef<PooledEngineBinding>({
        getDocumentId: () => "",
        onChange: () => {},
        onComposition: () => {},
        onUpload: () => Promise.reject(new Error("编辑器未就绪")),
        onUploadAttachment: () => Promise.reject(new Error("编辑器未就绪")),
        getAssetMeta: () => undefined,
        onError: () => {},
        onToolbarStateChange: () => {},
        onKeyDown: () => false,
        onPaginationLayout: () => {},
    });
    pooledBindingRef.current = {
        getDocumentId: () => session.getSnapshot().document?.id ?? "",
        onChange: (event) => {
            if (event.origin === "user") {
                lastEditorBodyRef.current = event.markdown;
                session.edit({ body: event.markdown });
            }
        },
        onComposition: (event) => session.setComposing(event.type !== "end"),
        onUpload: handleUpload,
        onUploadAttachment: handleUploadAttachment,
        getAssetMeta: (assetId) =>
            getCachedDocumentAsset(
                session.getSnapshot().document?.id ?? "",
                assetId,
            ),
        onError: handleUploadError,
        onToolbarStateChange: (view) => {
            setActiveCommands(getDocumentToolbarState(view.state));
            setActiveTextStyle(getActiveTextStyle(view.state));
            syncContextualOverlaysRef.current(view);
        },
        onKeyDown: (view, event) => handleEditorKeyDownRef.current(view, event),
        onPaginationLayout: (layout) => {
            setPageCount(layout.pages);
            restoreModeScrollAnchor(layout.mode);
        },
    };

    useEffect(() => () => {
        localEnginePoolRef.current?.destroyAll();
        localEnginePoolRef.current = null;
    }, []);

    useEffect(() => {
        if (
            !richMode || !isDocumentReady || !editorRootRef.current ||
            !paginationViewportRef.current
        ) return;

        const mountPoint = editorRootRef.current;
        const viewport = paginationViewportRef.current;
        const scrollViewport = viewport.parentElement ?? undefined;
        const pool = enginePool ??
            (localEnginePoolRef.current ??= new MilkdownEnginePool({
                maxIdle: 0,
            }));
        const binding: PooledEngineBinding = {
            getDocumentId: () => pooledBindingRef.current.getDocumentId(),
            onChange: (event) => pooledBindingRef.current.onChange(event),
            onComposition: (event) =>
                pooledBindingRef.current.onComposition(event),
            onUpload: (file) => pooledBindingRef.current.onUpload(file),
            onUploadAttachment: (file) =>
                pooledBindingRef.current.onUploadAttachment(file),
            getAssetMeta: (assetId) =>
                pooledBindingRef.current.getAssetMeta(assetId),
            onError: (message) => pooledBindingRef.current.onError(message),
            onToolbarStateChange: (view) =>
                pooledBindingRef.current.onToolbarStateChange(view),
            onKeyDown: (view, event) =>
                pooledBindingRef.current.onKeyDown(view, event),
            onPaginationLayout: (layout) =>
                pooledBindingRef.current.onPaginationLayout(layout),
        };
        const initialBody = session.getSnapshot().body;
        const initialMode = viewModeRef.current === "page"
            ? "page"
            : "continuous";
        const initialPaper = paperSettingsRef.current ?? DEFAULT_PAPER_SETTINGS;
        lastEditorBodyRef.current = initialBody;
        setInitError(null);

        const attachHandle = (handle: PooledEngineHandle) => {
            pooledEngineRef.current = handle;
            editorHandleRef.current = handle.editor;
            paginationRef.current = handle.pagination;
            setEditorReady((value) => value + 1);
        };

        const reusedHandle = pool.acquireSync({
            userId,
            mountPoint,
            viewport,
            scrollViewport,
            markdown: initialBody,
            mode: initialMode,
            paper: initialPaper,
            binding,
        });
        if (reusedHandle) {
            attachHandle(reusedHandle);
            return () => {
                pooledEngineRef.current = null;
                paginationRef.current = null;
                editorHandleRef.current = null;
                reusedHandle.release({ purge: isLockedDocRef.current });
            };
        }

        let isMounted = true;
        void pool.createAndAcquire(
            {
                userId,
                mountPoint,
                viewport,
                scrollViewport,
                markdown: initialBody,
                mode: initialMode,
                paper: initialPaper,
                binding,
            },
            () => !isMounted,
        ).then((handle) => {
            if (!handle) return;
            if (!isMounted) {
                handle.release({ purge: isLockedDocRef.current });
                return;
            }
            attachHandle(handle);
        }).catch((err: unknown) => {
            if (isMounted) {
                setInitError(err instanceof Error ? err.message : "请重试");
            }
        });

        return () => {
            isMounted = false;
            const handle = pooledEngineRef.current;
            pooledEngineRef.current = null;
            paginationRef.current = null;
            editorHandleRef.current = null;
            handle?.release({ purge: isLockedDocRef.current });
        };
    }, [
        enginePool,
        userId,
        isDocumentReady,
        session,
        richMode,
        initKey,
    ]);

    // 8. Programmatic synchronization into rich editor
    useEffect(() => {
        if (
            richMode && editorHandleRef.current &&
            snapshot.body !== lastEditorBodyRef.current
        ) {
            lastEditorBodyRef.current = snapshot.body;
            editorHandleRef.current.replaceMarkdown(snapshot.body);
        }
    }, [snapshot.body, richMode]);

    // 9. Document analysis, pagination sync & print
    const analysis = useDeferredDocumentAnalysis(snapshot.body);

    useEffect(() => {
        const activePaper = paperPreview ?? paperSettings ??
            DEFAULT_PAPER_SETTINGS;
        paginationRef.current?.setPaper(activePaper);
        if (richMode) {
            paginationRef.current?.setMode(
                viewMode === "page" ? "page" : "continuous",
            );
        }
        if (viewMode === "continuous" && !paginationRef.current) {
            const raf = requestAnimationFrame(() =>
                restoreModeScrollAnchor("continuous")
            );
            return () => cancelAnimationFrame(raf);
        }
    }, [
        paperPreview,
        paperSettings,
        richMode,
        viewMode,
        editorReady,
        restoreModeScrollAnchor,
    ]);

    useEffect(() => {
        if (
            !printRequested || !richMode || !paperSettings ||
            !editorHandleRef.current
        ) return;
        setPrintRequested(false);
        paginationRef.current?.flush();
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

    // 10. Toolbar, source splicing, upload, copy/export & AI handlers
    const spliceSource = (
        start: number,
        end: number,
        insert: string,
        sourceText: string,
        focusAfter?: HTMLTextAreaElement,
    ) => {
        session.edit({
            body: sourceText.slice(0, start) + insert + sourceText.slice(end),
        });
        if (focusAfter) {
            setTimeout(() => {
                focusAfter.focus();
                focusAfter.setSelectionRange(
                    start + insert.length,
                    start + insert.length,
                );
            }, 0);
        }
    };

    const openLinkPopoverForCurrentSelection = () => {
        const handle = editorHandleRef.current;
        if (!richMode || !handle) return;
        const { view } = handle;
        const activeLink = getActiveLinkInfo(view.state);
        const from = activeLink ? activeLink.from : view.state.selection.from;
        const to = activeLink ? activeLink.to : view.state.selection.to;
        try {
            const coords = view.coordsAtPos(from);
            setSelectionTriggerPos(null);
            setLinkPopover({
                mode: "edit",
                href: activeLink?.href ?? "",
                from,
                to,
                hasExistingLink: Boolean(activeLink),
                position: {
                    top: Math.min(
                        (globalThis.innerHeight || 800) - 64,
                        coords.bottom + 8,
                    ),
                    left: coords.left,
                },
            });
        } catch {
            const fallbackRect = editorContainerRef.current
                ?.getBoundingClientRect();
            setSelectionTriggerPos(null);
            setLinkPopover({
                mode: "edit",
                href: activeLink?.href ?? "",
                from,
                to,
                hasExistingLink: Boolean(activeLink),
                position: {
                    top: fallbackRect ? fallbackRect.top + 80 : 120,
                    left: fallbackRect ? fallbackRect.left + 24 : 24,
                },
            });
        }
    };

    const handleToolbarCommand = (command: MarkdownEditorCommand) => {
        if (!richMode || !editorHandleRef.current) return;
        if (command === "link") {
            openLinkPopoverForCurrentSelection();
        } else {
            editorHandleRef.current.executeCommand(command);
        }
    };

    const handleTableCommand = (command: TableCommand): boolean => {
        const handle = editorHandleRef.current;
        if (!richMode || !handle) return false;
        const ok = handle.executeTableCommand(command);
        handle.focus();
        return ok;
    };

    const executeSlashItem = (item: SlashMenuItem) => {
        const handle = editorHandleRef.current;
        const currentSlash = slashStateRef.current;
        if (!handle || !currentSlash) return;
        const { view } = handle;
        const { from, to } = currentSlash.match;
        if (from >= 0 && to <= view.state.doc.content.size && to >= from) {
            view.dispatch(view.state.tr.delete(from, to));
        }
        setSlashState(null);
        setSlashActiveIndex(0);
        slashDismissedFromRef.current = null;

        switch (item.action.kind) {
            case "paragraph":
                break;
            case "command":
                handle.executeCommand(item.action.command);
                break;
            case "uploadImage":
                fileInputRef.current?.click();
                break;
            case "uploadAttachment":
                attachmentInputRef.current?.click();
                break;
            case "pagebreak":
                insertDocumentPageBreak(handle);
                break;
        }
        handle.focus();
    };

    const syncContextualOverlays = (view: EditorView) => {
        if (view.isDestroyed) return;
        const { state } = view;

        // 1. Slash menu detection
        const slashMatch = !view.composing ? detectSlashQuery(state) : null;
        if (
            slashMatch &&
            slashDismissedFromRef.current !== slashMatch.from
        ) {
            try {
                const coords = view.coordsAtPos(slashMatch.to);
                setSlashState((prev) => {
                    if (
                        !prev ||
                        prev.match.query !== slashMatch.query ||
                        prev.match.from !== slashMatch.from
                    ) {
                        setSlashActiveIndex(0);
                    }
                    return {
                        match: slashMatch,
                        position: {
                            top: coords.top,
                            bottom: coords.bottom + 6,
                            left: coords.left,
                        },
                    };
                });
            } catch {
                setSlashState(null);
            }
        } else {
            if (!slashMatch) slashDismissedFromRef.current = null;
            setSlashState(null);
        }

        // 2. Selected image detection
        if (
            state.selection instanceof NodeSelection &&
            state.selection.node.type.name === "image"
        ) {
            const imgNode = state.selection.node;
            const pos = state.selection.from;
            const dom = view.nodeDOM(pos);
            if (dom instanceof HTMLElement) {
                const rect = dom.getBoundingClientRect();
                const clipRect = scrollAreaRef.current?.getBoundingClientRect();
                const clipTop = clipRect ? clipRect.top + 8 : 12;
                const clipBottom = clipRect
                    ? clipRect.bottom - 56
                    : (globalThis.innerHeight || 800) - 56;
                const maxTop = Math.max(clipTop, clipBottom);
                const containerWidth = view.dom.getBoundingClientRect().width;
                const rawTop = rect.top - 48;
                const top = rawTop < clipTop
                    ? Math.max(clipTop, Math.min(maxTop, rect.bottom + 8))
                    : Math.min(maxTop, rawTop);
                setSelectedImage({
                    pos,
                    src: String(imgNode.attrs.src ?? ""),
                    alt: String(imgNode.attrs.alt ?? ""),
                    title: String(imgNode.attrs.title ?? ""),
                    width: String(imgNode.attrs.width ?? ""),
                    containerWidth,
                    position: { top, left: rect.left },
                });
            } else {
                setSelectedImage(null);
            }
        } else {
            setSelectedImage(null);
        }

        // 2b. Selected attachment card detection
        if (
            state.selection instanceof NodeSelection &&
            state.selection.node.type.name === "document_attachment"
        ) {
            const attNode = state.selection.node;
            const pos = state.selection.from;
            const dom = view.nodeDOM(pos);
            if (dom instanceof HTMLElement) {
                const rect = dom.getBoundingClientRect();
                const clipRect = scrollAreaRef.current?.getBoundingClientRect();
                const clipTop = clipRect ? clipRect.top + 8 : 12;
                const clipBottom = clipRect
                    ? clipRect.bottom - 56
                    : (globalThis.innerHeight || 800) - 56;
                const maxTop = Math.max(clipTop, clipBottom);
                const rawTop = rect.top - 48;
                const top = rawTop < clipTop
                    ? Math.max(clipTop, Math.min(maxTop, rect.bottom + 8))
                    : Math.min(maxTop, rawTop);
                const assetId = String(attNode.attrs.assetId ?? "");
                const meta = getCachedDocumentAsset(documentId, assetId);
                setSelectedAttachment({
                    pos,
                    assetId,
                    name: String(attNode.attrs.name ?? "未命名附件"),
                    mimeType: meta?.mimeType ?? "",
                    originalName: meta?.originalName ??
                        String(attNode.attrs.name ?? ""),
                    position: { top, left: rect.left },
                });
            } else {
                setSelectedAttachment(null);
            }
        } else {
            setSelectedAttachment(null);
        }

        // 3. Active table detection (hide floating bar during active column resize drag)
        const tableInfo = getActiveTableInfo(state);
        if (tableInfo?.isCellSelection) {
            setSelectionTriggerPos(null);
        }
        if (tableInfo && !tableInfo.isResizing) {
            const dom = view.nodeDOM(tableInfo.tablePos);
            if (dom instanceof HTMLElement) {
                const rect = dom.getBoundingClientRect();
                setActiveTableUi({
                    anchorRect: {
                        top: rect.top,
                        bottom: rect.bottom,
                        left: rect.left,
                        right: rect.right,
                    },
                    info: tableInfo,
                });
            } else {
                setActiveTableUi(null);
            }
        } else {
            setActiveTableUi(null);
        }

        // 4. Active link preview detection (do not override an open edit popover)
        setLinkPopover((prev) => {
            if (prev?.mode === "edit") return prev;
            if (!state.selection.empty) return null;
            const activeLink = getActiveLinkInfo(state);
            if (!activeLink) return null;
            try {
                const coords = view.coordsAtPos(activeLink.from);
                return {
                    mode: "preview",
                    href: activeLink.href,
                    from: activeLink.from,
                    to: activeLink.to,
                    hasExistingLink: true,
                    position: {
                        top: Math.min(
                            (globalThis.innerHeight || 800) - 52,
                            coords.bottom + 8,
                        ),
                        left: coords.left,
                    },
                };
            } catch {
                return null;
            }
        });
    };

    const syncContextualOverlaysRef = useRef(syncContextualOverlays);
    syncContextualOverlaysRef.current = syncContextualOverlays;

    useEffect(() => {
        if (
            !richMode || aiAssistOpen || notesWindowHiddenOrInactive ||
            !hasVisibleOverlayRef.current
        ) {
            return;
        }
        const view = editorHandleRef.current?.view;
        if (!view || view.isDestroyed) return;
        syncContextualOverlaysRef.current(view);
    }, [
        showToolbar,
        editorWidth,
        richMode,
        aiAssistOpen,
        notesWindowHiddenOrInactive,
    ]);

    const handleEditorKeyDown = (
        _view: EditorView,
        event: globalThis.KeyboardEvent,
    ): boolean => {
        if (event.isComposing) return false;
        const currentSlash = slashStateRef.current;
        if (!currentSlash) {
            if (event.key === "Escape" && selectedAttachmentRef.current) {
                event.preventDefault();
                setSelectedAttachment(null);
                return true;
            }
            return false;
        }
        const items = filterSlashMenuItems(currentSlash.match.query);

        if (event.key === "ArrowDown") {
            event.preventDefault();
            if (items.length > 0) {
                setSlashActiveIndex((idx) => (idx + 1) % items.length);
            }
            return true;
        }
        if (event.key === "ArrowUp") {
            event.preventDefault();
            if (items.length > 0) {
                setSlashActiveIndex(
                    (idx) => (idx - 1 + items.length) % items.length,
                );
            }
            return true;
        }
        if (event.key === "Enter") {
            if (items.length === 0) return false;
            event.preventDefault();
            const chosen = items[slashActiveIndexRef.current] ?? items[0];
            if (chosen) executeSlashItem(chosen);
            return true;
        }
        if (event.key === "Escape") {
            event.preventDefault();
            slashDismissedFromRef.current = currentSlash.match.from;
            setSlashState(null);
            return true;
        }
        return false;
    };

    const handleEditorKeyDownRef = useRef(handleEditorKeyDown);
    handleEditorKeyDownRef.current = handleEditorKeyDown;

    const handleInsertPageBreak = () => {
        if (richMode && editorHandleRef.current) {
            insertDocumentPageBreak(editorHandleRef.current);
        } else if (viewMode === "source" && sourceTextareaRef.current) {
            const ta = sourceTextareaRef.current;
            spliceSource(
                ta.selectionStart,
                ta.selectionEnd,
                "\n<!-- pagebreak -->\n",
                snapshot.body,
                ta,
            );
        }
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
                const ta = sourceTextareaRef.current;
                const start = ta?.selectionStart ??
                    session.getSnapshot().body.length;
                const end = ta?.selectionEnd ?? start;
                const assetId = await handleUpload(file);
                spliceSource(
                    start,
                    end,
                    `![${file.name}](asset://${assetId})\n`,
                    ta?.value ?? session.getSnapshot().body,
                );
            }
        } catch (err) {
            setUploadError(
                err instanceof Error ? err.message : "图片上传失败",
            );
        } finally {
            setIsUploading(false);
        }
    };

    const handleUploadAttachmentFiles = async (files: File[]) => {
        if (files.length === 0) return;
        setUploadError(null);
        for (const file of files) {
            if (richMode && editorHandleRef.current) {
                await uploadAndInsertDocumentAttachment(
                    editorHandleRef.current.view,
                    file,
                    editorHandleRef.current.view.state.selection.to,
                    {
                        documentId,
                        onUploadAttachment: handleUploadAttachment,
                        onError: handleUploadError,
                    },
                );
            } else {
                try {
                    const asset = await handleUploadAttachment(file);
                    const ta = sourceTextareaRef.current;
                    const start = ta?.selectionStart ??
                        session.getSnapshot().body.length;
                    const end = ta?.selectionEnd ?? start;
                    spliceSource(
                        start,
                        end,
                        `${buildAttachmentMarkdown(asset.assetId, asset.originalName)}\n`,
                        ta?.value ?? session.getSnapshot().body,
                    );
                } catch (err) {
                    setUploadError(
                        err instanceof Error ? err.message : "附件上传失败",
                    );
                }
            }
        }
    };

    const handleInsertAttachmentFromPanel = (asset: DocumentAssetDto) => {
        if (richMode && editorHandleRef.current) {
            insertExistingDocumentAttachment(editorHandleRef.current, asset);
            editorHandleRef.current.focus();
            return;
        }
        const ta = sourceTextareaRef.current;
        const body = ta?.value ?? session.getSnapshot().body;
        const start = ta?.selectionStart ?? body.length;
        const end = ta?.selectionEnd ?? start;
        const snippet = `\n${buildAttachmentMarkdown(asset.assetId, asset.originalName)}\n`;
        spliceSource(start, end, snippet, body, ta ?? undefined);
    };

    const handleDeleteAttachment = async (
        asset: DocumentAssetDto,
    ): Promise<boolean> => {
        if (!documentId) return false;
        try {
            await deleteDocumentAsset(documentId, asset.assetId);
            setAttachments((prev) =>
                prev.filter((item) => item.assetId !== asset.assetId)
            );
            documentLruCache.removeAttachment(
                userId,
                documentId,
                asset.assetId,
            );
            setSelectedAttachment((prev) =>
                prev?.assetId === asset.assetId ? null : prev
            );
            return true;
        } catch (err) {
            setUploadError(
                err instanceof Error ? err.message : "删除附件失败",
            );
            return false;
        }
    };

    const handleExtractAttachmentToBody = async (
        asset: { assetId: string; originalName: string },
        afterCardPos?: number,
    ) => {
        const targetDocId = documentId;
        if (!targetDocId || extractingAssetId) return;
        setExtractingAssetId(asset.assetId);
        setUploadError(null);
        try {
            const res = await fetch(
                buildDocumentAssetUrl(targetDocId, asset.assetId),
            );
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const bytes = new Uint8Array(await res.arrayBuffer());
            const { parseDocumentBytesToMarkdown } = await import(
                "../../lib/document-parser.ts"
            );
            const extracted = (
                await parseDocumentBytesToMarkdown(bytes, asset.originalName)
            ).trim();
            if (session.getSnapshot().document?.id !== targetDocId) return;
            if (!extracted) {
                setUploadError("未能从该附件中提取出有效正文内容");
                return;
            }
            if (richMode && editorHandleRef.current) {
                const handle = editorHandleRef.current;
                if (typeof afterCardPos === "number") {
                    const currentCardPos = findDocumentAttachmentPosByAssetId(
                        handle.view.state.doc,
                        asset.assetId,
                    );
                    if (currentCardPos !== null) {
                        insertMarkdownBlockAfterPos(
                            handle,
                            currentCardPos,
                            extracted,
                        );
                    } else {
                        appendMarkdownToEnd(handle, extracted);
                    }
                } else {
                    appendMarkdownToEnd(handle, extracted);
                }
                handle.focus();
            } else {
                const body = session.getSnapshot().body;
                session.edit({
                    body: body.length > 0
                        ? `${body}\n\n${extracted}`
                        : extracted,
                });
            }
        } catch (err) {
            setUploadError(
                err instanceof Error ? err.message : "提取正文失败",
            );
        } finally {
            setExtractingAssetId(null);
        }
    };

    const handleCopyMarkdown = async () => {
        try {
            await navigator.clipboard.writeText(snapshot.body);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch {
            setUploadError("无法访问剪贴板，请改用导出 Markdown。");
        }
    };

    const handleExportMarkdown = () => {
        const url = URL.createObjectURL(
            new Blob([snapshot.body], { type: "text/markdown;charset=utf-8" }),
        );
        const a = document.createElement("a");
        a.href = url;
        a.download = `${
            documentDisplayTitle(snapshot.title, snapshot.body).replace(
                /[\\/:*?"<>|]/g,
                "_",
            )
        }.md`;
        a.click();
        URL.revokeObjectURL(url);
    };

    const isAiTargetStale = Boolean(
        aiAssistOpen &&
            aiAssistTarget &&
            (aiAssistTarget.mode === "rich"
                ? !richMode ||
                    editorHandleRef.current?.view.state.doc !==
                        aiAssistTarget.docRef
                : viewMode !== "source" ||
                    snapshot.body !== aiAssistTarget.bodySnapshot),
    );

    useEffect(() => {
        const handle = editorHandleRef.current;
        if (
            aiAssistOpen &&
            !isAiTargetStale &&
            aiAssistTarget?.mode === "rich" &&
            aiAssistTarget.hasSelection
        ) {
            setAiSelectionHighlight(handle, {
                from: aiAssistTarget.from,
                to: aiAssistTarget.to,
            });
        } else {
            setAiSelectionHighlight(handle, null);
        }
    }, [aiAssistOpen, isAiTargetStale, aiAssistTarget]);

    useEffect(() => {
        if (aiAssistOpen || !richMode || notesWindowHiddenOrInactive) {
            setSelectionTriggerPos(null);
            setSlashState(null);
            setActiveTableUi(null);
            setSelectedImage(null);
            setLinkPopover(null);
        }
    }, [aiAssistOpen, richMode, notesWindowHiddenOrInactive]);

    const updateSelectionTrigger = useCallback(() => {
        if (
            !richMode ||
            aiAssistOpen ||
            typeof globalThis.matchMedia !== "function" ||
            !globalThis.matchMedia("(hover: hover) and (pointer: fine)").matches
        ) {
            setSelectionTriggerPos(null);
            return;
        }
        const handle = editorHandleRef.current;
        if (!handle?.view) {
            setSelectionTriggerPos(null);
            return;
        }
        const { state } = handle.view;
        const { from, to, empty, $from } = state.selection;
        if (
            empty || from >= to ||
            state.selection instanceof NodeSelection ||
            isCellSelection(state.selection) ||
            $from.parent.type.name === "code_block"
        ) {
            setSelectionTriggerPos(null);
            return;
        }
        const text = state.doc.textBetween(from, to, "\n").trim();
        if (!text) {
            setSelectionTriggerPos(null);
            return;
        }
        try {
            const startCoords = handle.view.coordsAtPos(from);
            const endCoords = handle.view.coordsAtPos(to);
            const clipRect = scrollAreaRef.current?.getBoundingClientRect();
            const safeTop = (clipRect?.top ?? 0) + 8;
            const safeBottom =
                (clipRect?.bottom ?? (globalThis.innerHeight || 800)) - 48;
            const maxTop = Math.max(safeTop, safeBottom);
            const rawTop = Math.min(startCoords.top, endCoords.top) - 42;
            const top = rawTop < safeTop
                ? Math.max(
                    safeTop,
                    Math.min(
                        maxTop,
                        Math.max(startCoords.bottom, endCoords.bottom) + 8,
                    ),
                )
                : Math.min(maxTop, rawTop);
            const midLeft = (startCoords.left + endCoords.right) / 2 - 110;
            const left = Math.max(
                12,
                Math.min(globalThis.innerWidth - 260, midLeft),
            );
            setSelectionTriggerPos({ top, left });
        } catch {
            setSelectionTriggerPos(null);
        }
    }, [richMode, aiAssistOpen]);

    const handleOpenAiAssist = () => {
        if (aiAssistOpen) {
            setAiAssistOpen(false);
            return;
        }
        setSelectionTriggerPos(null);
        let selectedText = "";
        let beforeSelection: string | undefined;
        let afterSelection: string | undefined;
        let cursorOffset: number | undefined;
        let nextTarget: typeof aiAssistTarget = null;

        if (richMode && editorHandleRef.current) {
            const { state } = editorHandleRef.current.view;
            const { from, to, empty } = state.selection;
            const docSize = state.doc.content.size;
            const hasSelection = !empty && from < to;
            if (hasSelection) {
                selectedText = state.doc.textBetween(from, to, "\n").trim();
                const beforeText = state.doc.textBetween(
                    Math.max(0, from - SELECTION_SURROUNDING_CHARS * 2),
                    from,
                    "\n",
                ).trim();
                const afterText = state.doc.textBetween(
                    to,
                    Math.min(docSize, to + SELECTION_SURROUNDING_CHARS * 2),
                    "\n",
                ).trim();
                beforeSelection = beforeText.slice(
                    -SELECTION_SURROUNDING_CHARS,
                );
                afterSelection = afterText.slice(
                    0,
                    SELECTION_SURROUNDING_CHARS,
                );
                try {
                    const startCoords = editorHandleRef.current.view
                        .coordsAtPos(
                            from,
                        );
                    const endCoords = editorHandleRef.current.view.coordsAtPos(
                        to,
                    );
                    const hostRect = overlayHost?.getBoundingClientRect();
                    if (hostRect) {
                        const top = Math.min(startCoords.top, endCoords.top) -
                            hostRect.top;
                        const bottom = Math.max(
                            startCoords.bottom,
                            endCoords.bottom,
                        ) - hostRect.top;
                        const left = Math.min(
                            startCoords.left,
                            endCoords.left,
                        ) - hostRect.left;
                        const right = Math.max(
                            startCoords.right,
                            endCoords.right,
                        ) - hostRect.left;
                        setAiSelectionBox({
                            top: Math.max(0, top),
                            left: Math.max(0, left),
                            width: Math.max(1, right - left),
                            height: Math.max(1, bottom - top),
                        });
                    } else {
                        setAiSelectionBox(null);
                    }
                } catch {
                    setAiSelectionBox(null);
                }
            } else {
                setAiSelectionBox(null);
                cursorOffset = state.doc.textBetween(0, from, "\n").length;
            }
            nextTarget = {
                mode: "rich",
                from,
                to,
                hasSelection: Boolean(selectedText),
                docRef: state.doc,
            };
        } else if (viewMode === "source" && sourceTextareaRef.current) {
            const { selectionStart, selectionEnd } = sourceTextareaRef.current;
            const value = snapshot.body;
            const range = sourceAiRange(value, selectionStart, selectionEnd);
            const { start, end } = range;
            const hasSelection = end > start;
            if (hasSelection) {
                selectedText = value.slice(start, end).trim();
                beforeSelection = value.slice(
                    Math.max(0, start - SELECTION_SURROUNDING_CHARS),
                    start,
                );
                afterSelection = value.slice(
                    end,
                    end + SELECTION_SURROUNDING_CHARS,
                );
            } else {
                cursorOffset = start;
            }
            nextTarget = {
                mode: "source",
                ...range,
                hasSelection: Boolean(selectedText),
            };
        }

        setAiAssistTarget(nextTarget);
        setAiAssistContext({
            selectedText,
            noteTitle: documentDisplayTitle(snapshot.title, snapshot.body),
            noteBody: snapshot.body,
            beforeSelection,
            afterSelection,
            outline: analysis.outline,
            cursorOffset,
            documentId,
        });
        setAiAssistOpen(true);
    };

    const handleAiAppendToEnd = (text: string) => {
        if (richMode && editorHandleRef.current) {
            if (appendMarkdownToEnd(editorHandleRef.current, text)) {
                editorHandleRef.current.focus();
                return;
            }
        }
        const currentBody = session.getSnapshot().body;
        session.edit({
            body: currentBody.trim().length > 0
                ? `${currentBody.replace(/\s+$/, "")}\n\n${text}`
                : text,
        });
    };

    const handleAiReplaceSelection = (text: string) => {
        if (isAiTargetStale) return;
        const range = aiAssistTarget;
        if (
            range?.mode === "rich" &&
            range.hasSelection &&
            richMode &&
            editorHandleRef.current
        ) {
            if (
                replaceSelectionWithMarkdown(
                    editorHandleRef.current,
                    range.from,
                    range.to,
                    text,
                )
            ) {
                editorHandleRef.current.focus();
                return;
            }
        } else if (
            range?.mode === "source" &&
            range.hasSelection &&
            viewMode === "source"
        ) {
            const current = session.getSnapshot().body;
            if (range.start < range.end && range.end <= current.length) {
                spliceSource(range.start, range.end, text, current);
                return;
            }
        }
        handleAiAppendToEnd(text);
    };

    const handleAiInsertBelow = (text: string) => {
        if (isAiTargetStale) return;
        const range = aiAssistTarget;
        if (range?.mode === "rich" && richMode && editorHandleRef.current) {
            if (
                insertMarkdownAfterBlock(
                    editorHandleRef.current,
                    range.to,
                    text,
                )
            ) {
                editorHandleRef.current.focus();
                return;
            }
        } else if (range?.mode === "source" && viewMode === "source") {
            const current = session.getSnapshot().body;
            const lineEnd = /[\r\n]/g;
            lineEnd.lastIndex = range.end;
            const insertAt = lineEnd.exec(current)?.index ?? current.length;
            spliceSource(insertAt, insertAt, `\n\n${text}`, current);
            return;
        }
        handleAiAppendToEnd(text);
    };

    const handleAiInsertAtCursor = (text: string) => {
        if (isAiTargetStale) return;
        const range = aiAssistTarget;
        if (range?.mode === "rich" && richMode && editorHandleRef.current) {
            if (
                insertMarkdownAtPosition(
                    editorHandleRef.current,
                    range.from,
                    text,
                )
            ) {
                editorHandleRef.current.focus();
                return;
            }
        } else if (range?.mode === "source" && viewMode === "source") {
            const current = session.getSnapshot().body;
            const pos = Math.max(0, Math.min(range.start, current.length));
            spliceSource(pos, pos, text, current);
            return;
        }
        handleAiAppendToEnd(text);
    };

    const handleAiApplyTitle = (title: string) => {
        session.edit({ title });
    };

    const handleAiAskWithNote = async (
        draft?: string,
        origin?: HTMLElement | null,
    ) => {
        if (!onAskWithNote) return;
        let latest = session.getSnapshot();
        if (isAiTargetStale || latest.document?.isLocked) return;
        if (
            !latest.document?.id ||
            latest.saveStatus === "dirty" ||
            latest.saveStatus === "saving"
        ) {
            await session.save("manual");
            latest = session.getSnapshot();
        }
        if (
            !latest.document ||
            latest.saveStatus !== "saved" ||
            latest.document.isLocked ||
            latest.body !== aiAssistContext.noteBody
        ) {
            setUploadError("文档已变动或保存失败，请先核对正文再提问。");
            return;
        }
        const { id, version } = latest.document;
        const selected = aiAssistContext.selectedText;
        let range: { start: number; end: number } | undefined;
        if (aiAssistTarget?.hasSelection) {
            if (aiAssistTarget.mode === "source") {
                const { start, end } = aiAssistTarget;
                if (latest.body.slice(start, end).trim() === selected) {
                    range = { start, end };
                }
            } else {
                const { docRef, from, to } = aiAssistTarget;
                range = plainParagraphRange(docRef, from, to, latest.body);
            }
        }
        if (selected && !range) {
            setUploadError("选区无法唯一定位，请切换到源码模式后重新选择。");
            return;
        }
        setAiAssistOpen(false);
        onAskWithNote({
            note: {
                id,
                version,
                ...range,
                displayTitle: documentDisplayTitle(latest.title, latest.body),
            },
            draft,
            origin,
        });
    };

    const handleResolveConflict = async (
        choice: "server" | "local" | "new",
    ) => {
        const newDocId = await session.resolveConflict(choice);
        if (newDocId === null) {
            throw new Error(session.getSnapshot().error ?? "处理冲突失败");
        }
        if (choice === "new") onOpenDocument?.(newDocId);
        onChanged?.();
    };

    const focusOutlineHeading = (index: number) => {
        if (!richMode) return;
        const heading = editorRootRef.current?.querySelectorAll(
            "h1, h2, h3, h4, h5, h6",
        )?.[index];
        const handle = editorHandleRef.current;
        if (!heading || !handle) return;
        const pos = handle.view.posAtDOM(heading, 0);
        handle.view.dispatch(
            handle.view.state.tr.setSelection(
                TextSelection.near(handle.view.state.doc.resolve(pos)),
            ),
        );
        handle.focus();
        heading.scrollIntoView({ behavior: "auto", block: "start" });
    };

    const handleOutlineSelectHeading = (index: number) => {
        if (narrow) {
            onOutlineDrawerChange(false, false);
            requestAnimationFrame(() => focusOutlineHeading(index));
        } else {
            focusOutlineHeading(index);
        }
    };

    // Autosave when focus leaves editor, its portalled menus, and same-doc masthead tasks.
    const handleContainerBlur = (e: FocusEvent<HTMLDivElement>) => {
        const related = e.relatedTarget;
        const belongsToMenu = related instanceof Element &&
            related.closest("[data-document-editor-owner]")
                    ?.getAttribute("data-document-editor-owner") ===
                documentEditorOwner;
        const belongsToTask = Boolean(documentId) &&
            related instanceof Element &&
            related.closest(".home-masthead__task")
                    ?.getAttribute("data-note-id") === documentId;
        if (
            e.currentTarget &&
            !e.currentTarget.contains(related as Node | null) &&
            !belongsToMenu && !belongsToTask
        ) {
            void session.save("autosave");
        }
    };

    const handleContainerKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
        if (
            matchesShortcut(e.nativeEvent, SHORTCUTS.noteTableToolbar.binding)
        ) {
            const firstBtn = tableToolbarRef.current?.querySelector<
                HTMLButtonElement
            >("button:not(:disabled)");
            if (firstBtn) {
                e.preventDefault();
                firstBtn.focus();
                return;
            }
        }
        if (
            aiModels.length > 0 &&
            matchesShortcut(e.nativeEvent, SHORTCUTS.noteAiAssist.binding)
        ) {
            e.preventDefault();
            handleOpenAiAssist();
            return;
        }
        if (!e.ctrlKey && !e.metaKey) return;
        const key = e.key.toLowerCase();
        if (key === "s") {
            e.preventDefault();
            void session.save("manual");
        } else if (richMode && editorHandleRef.current) {
            if (key === "k") {
                e.preventDefault();
                handleToolbarCommand("link");
            } else if (e.shiftKey && key === "x") {
                e.preventDefault();
                editorHandleRef.current.executeCommand("strike");
            }
        }
    };

    // 16. Initial Loading & Fatal Error state
    if (!isNewSession && !snapshot.document) {
        return (
            <div className="document-editor-container document-editor-state relative isolate box-border flex h-full min-h-0 w-full flex-col items-center justify-center overflow-hidden bg-transparent px-[var(--space-4)] py-[var(--space-7)] text-[var(--foreground)]">
                {leading && (
                    <header
                        key="editor-header"
                        className="document-editor-header document-editor-header--bare flex items-center gap-[var(--space-control-gap)]"
                    >
                        {leading}
                    </header>
                )}
                {snapshot.error
                    ? (
                        <div className="flex max-w-[360px] flex-col items-center gap-[var(--space-3)] text-center">
                            <p className="m-0 text-[length:var(--font-body-size)] leading-[var(--font-body-line-height)] text-[var(--danger)]">
                                {snapshot.error}
                            </p>
                            <Button
                                type="button"
                                onClick={() => {
                                    setInitError(null);
                                    void session.load().catch((err: unknown) =>
                                        setInitError(
                                            err instanceof Error
                                                ? err.message
                                                : "加载文档失败",
                                        )
                                    );
                                }}
                            >
                                重试
                            </Button>
                        </div>
                    )
                    : (
                        <LoadingState density="default">
                            加载中…
                        </LoadingState>
                    )}
            </div>
        );
    }

    if (snapshot.document?.locked) {
        return (
            <div
                className="document-editor-container relative isolate box-border flex h-full min-h-0 w-full flex-col overflow-hidden bg-transparent text-[var(--foreground)]"
                data-workspace-editor
            >
                {leading && (
                    <header
                        key="editor-header"
                        className="document-editor-header document-editor-header--bare flex items-center gap-[var(--space-control-gap)]"
                    >
                        {leading}
                    </header>
                )}
                <DocumentLockGate
                    documentId={snapshot.document.id}
                    displayTitle={snapshot.document.displayTitle}
                    onUnlocked={() => {
                        void fetchDocumentLockStatus({ force: true }).catch(
                            () => {},
                        );
                        void session.load({ force: true }).catch(() => {});
                        onChanged?.();
                    }}
                />
            </div>
        );
    }

    const outlineView = (
        <Suspense
            fallback={<LoadingState density="compact">加载中…</LoadingState>}
        >
            <DocumentOutline
                outline={analysis.outline}
                onSelectHeading={handleOutlineSelectHeading}
                onClose={closeOutline}
            />
        </Suspense>
    );

    const attachmentsView = (
        <Suspense
            fallback={<LoadingState density="compact">加载中…</LoadingState>}
        >
            <DocumentAttachmentsPanel
                assets={attachmentsWithRef}
                uploading={uploadingAttachments}
                loading={attachmentsLoading}
                error={attachmentsError}
                disabled={!documentId}
                extractingId={extractingAssetId}
                onUploadFiles={(files) =>
                    void handleUploadAttachmentFiles(files)}
                onDownload={(asset) =>
                    triggerDocumentAssetDownload(
                        asset.documentId,
                        asset.assetId,
                        asset.originalName,
                    )}
                onInsert={handleInsertAttachmentFromPanel}
                onPreview={(asset) => setPreviewAsset(asset)}
                onExtract={(asset) =>
                    void handleExtractAttachmentToBody(asset)}
                onDelete={(asset) => handleDeleteAttachment(asset)}
                onRetryLoad={() => void loadAttachments(documentId)}
                onClose={closeAttachments}
            />
        </Suspense>
    );

    const CopyIcon = copied ? Check : Copy;

    return (
        <div
            ref={editorContainerRef}
            className="document-editor-container relative isolate box-border flex h-full min-h-0 w-full flex-col overflow-hidden bg-transparent text-[var(--foreground)]"
            style={{
                "--document-outline-width": `${effectiveOutlineWidth}px`,
            } as CSSProperties}
            data-workspace-editor
            onKeyDown={handleContainerKeyDown}
            onBlur={handleContainerBlur}
        >
            <input
                ref={fileInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="hidden"
                onChange={(e) => void handleFileSelected(e)}
            />
            <input
                ref={attachmentInputRef}
                type="file"
                multiple
                accept={DOCUMENT_ATTACHMENT_ACCEPT}
                className="hidden"
                onChange={(e) => {
                    const files = Array.from(e.target.files ?? []);
                    e.target.value = "";
                    if (files.length > 0) {
                        void handleUploadAttachmentFiles(files);
                    }
                }}
            />

            {snapshot.draft && (
                <div
                    className="document-draft-offer-banner flex shrink-0 items-center justify-between gap-[var(--space-3)] bg-[var(--warning-soft)] px-[var(--space-4)] py-2 text-[length:var(--font-body-size)] leading-[var(--font-body-line-height)] text-[var(--foreground)]"
                    role="alert"
                >
                    <span>
                        有未同步草稿（
                        {new Date(snapshot.draft.updatedAt).toLocaleString(
                            "zh-CN",
                        )}
                        ）
                    </span>
                    <div className="flex shrink-0 items-center gap-[var(--space-control-gap)]">
                        <Button
                            type="button"
                            size="sm"
                            variant="default"
                            onClick={() => session.applyDraft()}
                        >
                            恢复
                        </Button>
                        <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            onClick={() => void session.discardDraft()}
                        >
                            放弃
                        </Button>
                    </div>
                </div>
            )}

            {(uploadError ||
                (snapshot.error && (!hasConflict || conflictDismissed))) && (
                <EditorErrorBanner
                    message={uploadError || snapshot.error}
                    actionLabel={hasConflict
                        ? "查看冲突"
                        : snapshot.error
                        ? "重试"
                        : "关闭"}
                    onAction={() => {
                        setUploadError(null);
                        if (hasConflict) setConflictDismissed(false);
                        else if (snapshot.error) void session.save("manual");
                    }}
                />
            )}

            {initError && (
                <EditorErrorBanner
                    message={`编辑器加载失败：${initError}`}
                    actionLabel="重试"
                    onAction={() => {
                        setInitError(null);
                        setInitKey((k) => k + 1);
                    }}
                />
            )}

            {paperError && (
                <EditorErrorBanner
                    message={paperError}
                    actionLabel="重试"
                    onAction={() => void loadPaper(documentId)}
                />
            )}

            <header
                key="editor-header"
                className="document-editor-header flex shrink-0 flex-row flex-wrap items-center gap-[var(--space-control-gap)] bg-transparent"
            >
                {leading}
                <div className="document-title-wrapper flex min-w-0 max-w-[var(--editor-readable-width)] items-center gap-[var(--space-2)]">
                    <input
                        ref={setTitleInput}
                        type="text"
                        className="document-title-input"
                        data-notes-field="title"
                        placeholder="无标题文档"
                        aria-label="文档标题"
                        value={snapshot.title}
                        onPointerDown={(e) => {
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
                            if (
                                e.key === "Enter" &&
                                !e.nativeEvent.isComposing &&
                                e.keyCode !== 229
                            ) {
                                e.preventDefault();
                                if (richMode) editorHandleRef.current?.focus();
                            }
                        }}
                    />
                    {snapshot.document?.kind === "snippet" && (
                        <span className="shrink-0 rounded-[var(--radius-sm)] bg-[var(--surface-chip)] px-[var(--space-1-5)] py-[2px] text-[length:var(--font-metadata-size)] leading-none text-[var(--muted)]">
                            片段
                        </span>
                    )}
                </div>
                <div className="document-editor-header-main flex min-w-0 items-center gap-[var(--space-control-gap)]">
                    <div className="document-editor-header-actions flex flex-wrap items-center gap-[var(--space-control-gap)]">
                        {!showToolbar && (
                            <EditorIconButton
                                buttonRef={formatButtonRef}
                                label="显示工具栏"
                                pressed={false}
                                icon={<Type size="1em" className="icon-sm" />}
                                onClick={toggleToolbar}
                            />
                        )}
                        {snapshot.document?.isLocked &&
                            !snapshot.document.locked && (
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={relocking}
                                data-doc-action="relock"
                                onClick={() => void handleRelockNow()}
                            >
                                <Lock
                                    className="icon-sm"
                                    aria-hidden="true"
                                />
                                <span>立即锁定</span>
                            </Button>
                        )}
                        {userId &&
                            snapshot.document &&
                            snapshot.document.kind !== "inbox" &&
                            !snapshot.document.isLocked && (
                                <EditorIconButton
                                    buttonRef={artifactsRef}
                                    label="成果与对话"
                                    pressed={artifactsOpen}
                                    icon={<Link2 size="1em" className="icon-sm" />}
                                    onClick={() => setArtifactsOpen(true)}
                                />
                            )}
                        {!snapshot.document?.isLocked && (
                            <EditorAiAssistTrigger
                                buttonRef={aiAssistButtonRef}
                                signedIn={Boolean(userId)}
                                open={aiAssistOpen}
                                onOpen={handleOpenAiAssist}
                                modelsOverride={aiModels}
                            />
                        )}
                        <EditorIconButton
                            buttonRef={outlineButtonRef}
                            label="大纲"
                            pressed={visibleOutline}
                            disabled={viewMode === "source"}
                            icon={<ChromeIcon name="book-open" fallback={BookOpen} size="1em" className="icon-sm" />}
                            onClick={() => {
                                if (narrow) {
                                    if (!outlineDrawerOpen) setPaperOpen(false);
                                    onOutlineDrawerChange(!outlineDrawerOpen);
                                } else {
                                    updateOutline(!showOutline);
                                }
                            }}
                        />
                        <EditorIconButton
                            buttonRef={attachmentsButtonRef}
                            label="附件"
                            pressed={visibleAttachments}
                            icon={
                                <span className="relative inline-flex items-center justify-center">
                                    <ChromeIcon
                                        name="paperclip"
                                        fallback={Paperclip}
                                        size="1em"
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                    {attachments.length > 0 && (
                                        <span
                                            className="document-attachments-count tabular-nums"
                                            aria-hidden="true"
                                        >
                                            {attachments.length > 99
                                                ? "99+"
                                                : attachments.length}
                                        </span>
                                    )}
                                </span>
                            }
                            dataAction="toggle-attachments"
                            onClick={() => {
                                if (narrow) {
                                    if (!attachmentsDrawerOpen) {
                                        setPaperOpen(false);
                                    }
                                    onAttachmentsDrawerChange?.(
                                        !attachmentsDrawerOpen,
                                    );
                                } else {
                                    updateAttachments(!showAttachments);
                                }
                            }}
                        />
                        <EditorIconButton
                            label="历史版本"
                            icon={<ChromeIcon name="clock" fallback={History} size="1em" className="icon-sm" />}
                            onClick={async () => {
                                if (snapshot.saveStatus === "dirty") {
                                    await session.save("manual");
                                }
                                setHistoryOpen(true);
                            }}
                        />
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
                                                    data-notes-action="more"
                                                    aria-label="更多操作"
                                                />
                                            }
                                        />
                                    }
                                >
                                    <ChromeIcon
                                        name="more-horizontal"
                                        fallback={MoreHorizontal}
                                        size="1em"
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                </TooltipTrigger>
                                <TooltipContent>更多</TooltipContent>
                            </Tooltip>
                            <DropdownMenuContent
                                sideOffset={4}
                                data-document-editor-owner={documentEditorOwner}
                            >
                                {snapshot.document && (
                                    <DropdownMenuItem
                                        data-notes-action="toggle-favorite"
                                        onClick={() => {
                                            void session.updatePresentation({
                                                isFavorite: !snapshot.document
                                                    ?.isFavorite,
                                            }).then((saved) => {
                                                if (saved) onChanged?.();
                                            });
                                        }}
                                    >
                                        <ChromeIcon
                                            name="star"
                                            fallback={Star}
                                            className={`icon-sm${
                                                snapshot.document.isFavorite
                                                    ? " documents-favorite-icon"
                                                    : ""
                                            }`}
                                            aria-hidden="true"
                                        />
                                        <span>
                                            {snapshot.document.isFavorite
                                                ? "取消收藏"
                                                : "收藏"}
                                        </span>
                                    </DropdownMenuItem>
                                )}
                                {!snapshot.document?.isLocked && (
                                    <DropdownMenuItem
                                        onClick={() => {
                                            void session.updatePresentation({
                                                isHomeFixed: !snapshot.document
                                                    ?.isHomeFixed,
                                            }).then((saved) => {
                                                if (saved) onChanged?.();
                                            });
                                        }}
                                    >
                                        <ChromeIcon
                                            name="pin"
                                            fallback={Pin}
                                            className="icon-sm"
                                            aria-hidden="true"
                                        />
                                        <span>
                                            {snapshot.document?.isHomeFixed
                                                ? "取消固定"
                                                : "固定到首页"}
                                        </span>
                                    </DropdownMenuItem>
                                )}
                                {snapshot.document &&
                                    snapshot.document.kind !== "inbox" && (
                                    <DropdownMenuItem
                                        data-doc-action={snapshot.document
                                                .isLocked
                                            ? "unlock-permanent"
                                            : "lock"}
                                        onClick={async () => {
                                            if (
                                                snapshot.saveStatus === "dirty"
                                            ) {
                                                await session.save("manual");
                                            }
                                            setLockDialogMode(
                                                snapshot.document?.isLocked
                                                    ? "unlock-permanent"
                                                    : "lock",
                                            );
                                        }}
                                    >
                                        {snapshot.document.isLocked
                                            ? (
                                                <Unlock
                                                    className="icon-sm"
                                                    aria-hidden="true"
                                                />
                                            )
                                            : (
                                                <Lock
                                                    className="icon-sm"
                                                    aria-hidden="true"
                                                />
                                            )}
                                        <span>
                                            {snapshot.document.isLocked
                                                ? "取消锁定"
                                                : "锁定文档"}
                                        </span>
                                    </DropdownMenuItem>
                                )}
                                {snapshot.document?.kind !== "inbox" && (
                                    <DropdownMenuItem
                                        data-notes-action="toggle-snippet"
                                        onClick={() => {
                                            const nextKind =
                                                snapshot.document?.kind ===
                                                        "snippet"
                                                    ? "doc"
                                                    : "snippet";
                                            void session.updatePresentation({
                                                kind: nextKind,
                                            }).then((saved) => {
                                                if (saved) onChanged?.();
                                            });
                                        }}
                                    >
                                        <ChromeIcon
                                            name="terminal"
                                            fallback={Terminal}
                                            className="icon-sm"
                                            aria-hidden="true"
                                        />
                                        <span>
                                            {snapshot.document?.kind ===
                                                    "snippet"
                                                ? "转为普通文档"
                                                : "设为片段"}
                                        </span>
                                    </DropdownMenuItem>
                                )}
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                    onClick={() => void handleCopyMarkdown()}
                                >
                                    <ChromeIcon
                                        name={copied ? "check" : "copy"}
                                        fallback={CopyIcon}
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                    <span>复制 Markdown</span>
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                    onClick={handleExportMarkdown}
                                >
                                    <ChromeIcon
                                        name="download"
                                        fallback={Download}
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                    <span>导出 Markdown</span>
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem
                                    data-notes-action="print"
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
                                    <span>打印 / PDF</span>
                                </DropdownMenuItem>
                                <DropdownMenuItem
                                    data-notes-action="page-setup"
                                    disabled={snapshot.loading}
                                    onClick={() => {
                                        if (narrow && outlineDrawerOpen) {
                                            onOutlineDrawerChange(false);
                                        }
                                        if (narrow && attachmentsDrawerOpen) {
                                            onAttachmentsDrawerChange?.(false);
                                        }
                                        setPaperOpen(true);
                                    }}
                                >
                                    <ChromeIcon
                                        name="settings"
                                        fallback={Settings}
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                    <span>页面设置</span>
                                </DropdownMenuItem>
                                {snapshot.document &&
                                    snapshot.document.kind !== "inbox" && (
                                    <>
                                        <DropdownMenuSeparator />
                                        <DropdownMenuItem
                                            variant="destructive"
                                            data-notes-action="trash"
                                            onClick={() => {
                                                setTrashError(null);
                                                setTrashPending(false);
                                                setTrashOpen(true);
                                            }}
                                        >
                                            <ChromeIcon
                                                name="trash"
                                                fallback={Trash2}
                                                className="icon-sm"
                                                aria-hidden="true"
                                            />
                                            <span>移至回收站</span>
                                        </DropdownMenuItem>
                                    </>
                                )}
                            </DropdownMenuContent>
                        </DropdownMenu>
                        {copied && (
                            <span
                                className="whitespace-nowrap text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]"
                                role="status"
                            >
                                已复制
                            </span>
                        )}
                    </div>
                </div>
            </header>

            {showToolbar && (
                <div
                    ref={toolbarContainerRef}
                    className="document-toolbar-container z-[var(--elevation-local-5)] flex shrink-0 items-start bg-[var(--surface)]"
                >
                    <DocumentToolbar
                        disabled={viewMode === "source" || isUploading ||
                            notesWindowHiddenOrInactive}
                        portalContainer={overlayHost}
                        activeCommands={viewMode === "source"
                            ? undefined
                            : activeCommands}
                        activeTextStyle={viewMode === "source"
                            ? undefined
                            : activeTextStyle}
                        onUndo={() =>
                            richMode && editorHandleRef.current?.undo()}
                        onRedo={() =>
                            richMode && editorHandleRef.current?.redo()}
                        onCommand={handleToolbarCommand}
                        onTextColor={(color) => {
                            if (!richMode || !editorHandleRef.current) return;
                            editorHandleRef.current.executeCommand(
                                "textColor",
                                { color },
                            );
                            editorHandleRef.current.focus();
                        }}
                        onTextBackground={(color) => {
                            if (!richMode || !editorHandleRef.current) return;
                            editorHandleRef.current.executeCommand(
                                "textBackground",
                                { color },
                            );
                            editorHandleRef.current.focus();
                        }}
                        onInsertPageBreak={handleInsertPageBreak}
                        onUploadImage={() => fileInputRef.current?.click()}
                        onUploadAttachment={() =>
                            attachmentInputRef.current?.click()}
                    />
                    <EditorIconButton
                        buttonRef={toolbarCollapseRef}
                        label="隐藏工具栏"
                        pressed
                        className="document-toolbar-collapse"
                        icon={<ChromeIcon name="chevron-up" fallback={ChevronUp} size="1em" className="icon-md" />}
                        onClick={toggleToolbar}
                    />
                </div>
            )}

            <div className="document-editor-content-layout relative flex min-h-[var(--editor-min-content-height)] flex-1 overflow-hidden">
                <div
                    ref={scrollAreaRef}
                    className="document-editor-scroll-area flex min-h-0 flex-1 flex-col overflow-y-auto scroll-smooth"
                    tabIndex={0}
                    role="region"
                    aria-label="文档内容"
                    onScroll={() => {
                        setSelectionTriggerPos(null);
                        setActiveTableUi(null);
                        setSelectedImage(null);
                        setSelectedAttachment(null);
                        setLinkPopover((prev) =>
                            prev?.mode === "edit" ? prev : null
                        );
                    }}
                    onMouseDown={(event) => {
                        if (
                            !richMode ||
                            viewMode === "page" ||
                            event.button !== 0 ||
                            event.defaultPrevented
                        ) {
                            return;
                        }
                        if (
                            event.target !== scrollAreaRef.current &&
                            event.target !== paginationViewportRef.current &&
                            event.target !== editorRootRef.current &&
                            event.target !== pooledEngineRef.current?.hostElement
                        ) {
                            return;
                        }
                        if (
                            event.target === scrollAreaRef.current &&
                            scrollAreaRef.current
                        ) {
                            const areaRect = scrollAreaRef.current
                                .getBoundingClientRect();
                            if (
                                event.clientX >
                                    areaRect.left +
                                        scrollAreaRef.current.clientWidth ||
                                event.clientY >
                                    areaRect.top +
                                        scrollAreaRef.current.clientHeight
                            ) {
                                return;
                            }
                        }
                        const view = editorHandleRef.current?.view;
                        if (!view || view.isDestroyed) return;
                        const { doc } = view.state;
                        const lastChild = doc.lastChild;
                        if (!lastChild) return;
                        const lastDom = view.nodeDOM(
                            doc.content.size - lastChild.nodeSize,
                        );
                        if (
                            lastDom instanceof HTMLElement &&
                            event.clientY >
                                lastDom.getBoundingClientRect().bottom
                        ) {
                            event.preventDefault();
                            activateEditorTrailingLine(view);
                        }
                    }}
                >
                    <div
                        ref={paginationViewportRef}
                        className="document-editor-readable-wrapper mx-auto flex w-full max-w-[var(--editor-readable-width)] flex-[1_0_auto] flex-col"
                        tabIndex={viewMode === "page" ? 0 : undefined}
                        role={viewMode === "page" ? "region" : undefined}
                        aria-label={viewMode === "page"
                            ? "分页预览"
                            : undefined}
                    >
                        <div
                            ref={editorRootRef}
                            className={`flex-[1_0_auto] cursor-text flex-col ${
                                richMode ? "flex" : "hidden"
                            }`}
                            onMouseUp={updateSelectionTrigger}
                            onKeyUp={updateSelectionTrigger}
                            onKeyDown={(event) => {
                                if (
                                    event.key !== "Escape" ||
                                    event.nativeEvent.isComposing ||
                                    escapeStack?.hasLayer("overlay") ||
                                    escapeStack?.hasLayer("window-overlay")
                                ) {
                                    return;
                                }
                                const active = document.activeElement;
                                if (
                                    active instanceof HTMLElement &&
                                    active.closest(".ProseMirror")
                                ) {
                                    event.preventDefault();
                                    active.blur();
                                }
                            }}
                        />
                        {viewMode === "source" && (
                            <div className="flex min-h-[400px] w-full flex-1 flex-col">
                                <Textarea
                                    ref={sourceTextareaRef}
                                    className="document-source-textarea box-border min-h-[400px] w-full flex-1 resize-y rounded-[var(--multiline-radius)] border border-[var(--border-subtle)] bg-[var(--surface-code-well)] p-[var(--space-4)] font-[family-name:var(--font-mono)] text-[length:var(--font-code-size)] leading-[var(--font-code-line-height)] text-[var(--foreground)]"
                                    data-notes-field="source"
                                    spellCheck={false}
                                    placeholder="输入 Markdown…"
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

                {!narrow && ((showOutline && richMode) || showAttachments) && (
                    <div
                        className={outlineFits
                            ? "document-outline-panel"
                            : "document-outline-panel document-outline-panel--overlay"}
                        style={showAttachments
                            ? {
                                "--document-outline-width": `${activeSidePanelWidth}px`,
                            } as CSSProperties
                            : undefined}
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
                            label={showAttachments
                                ? "调整附件栏宽度"
                                : "调整大纲宽度"}
                            value={activeSidePanelWidth}
                            min={showAttachments ? 268 : OUTLINE_WIDTH.min}
                            max={maxPaneWidth(
                                editorWidth,
                                BREAKPOINTS.small,
                                OUTLINE_WIDTH,
                            )}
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
                        {showAttachments ? attachmentsView : outlineView}
                    </div>
                )}
            </div>

            <div className="document-editor-status-bar relative z-[var(--elevation-local-10)] flex shrink-0 items-center justify-between gap-[var(--space-control-gap)] bg-[var(--surface-l3)] px-[var(--space-4)] py-2">
                <DocumentModeSwitch
                    mode={viewMode}
                    pageDisabled={snapshot.loading}
                    compact={editorWidth > 0 && editorWidth < 480}
                    editorOwner={documentEditorOwner}
                    hasRichEditorFocus={() =>
                        editorHandleRef.current?.view.hasFocus() ?? false}
                    getRichEditorElement={() =>
                        editorHandleRef.current?.view.dom ?? null}
                    onChange={handleViewChange}
                />
                <div className="document-metadata-bar flex min-h-[var(--control-compact-height)] min-w-0 items-center gap-[var(--space-3)] text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)] tabular-nums select-none">
                    <span>{`${analysis.wordCount} 字`}</span>
                    {viewMode === "page" && <span>{pageCount} 页</span>}
                    <span
                        className="document-save-status inline-flex items-center gap-1 whitespace-nowrap text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] font-medium select-none"
                        data-status={snapshot.saveStatus}
                        role="status"
                    >
                        {snapshot.saveStatus === "saving" && (
                            <ChromeIcon
                                name="refresh"
                                fallback={RefreshCw}
                                size="1em"
                                className="icon-sm animate-spin"
                            />
                        )}
                        {SAVE_STATUS_LABELS[snapshot.saveStatus]}
                    </span>
                </div>
            </div>

            {narrow && outlineDrawerOpen && richMode && outlineDrawerMount &&
                createPortal(outlineView, outlineDrawerMount)}
            {narrow && attachmentsDrawerOpen && attachmentsDrawerMount &&
                createPortal(attachmentsView, attachmentsDrawerMount)}

            <DocumentPaperSettingsDialog
                documentId={documentId}
                settings={paperSettings}
                open={paperOpen}
                onOpenChange={setPaperOpen}
                onSaved={(saved) => {
                    setPaperSettings(saved);
                    setPaperPreview(null);
                }}
                onPreview={setPaperPreview}
            />
            {richMode && !aiAssistOpen && !slashState &&
                !notesWindowHiddenOrInactive &&
                !activeTableUi?.info.isCellSelection &&
                selectionTriggerPos && linkPopover?.mode !== "edit" && (
                <EditorSelectionToolbar
                    position={selectionTriggerPos}
                    portalContainer={overlayHost}
                    showAi={aiModels.length > 0}
                    activeCommands={activeCommands}
                    activeTextStyle={activeTextStyle}
                    onOpenAi={handleOpenAiAssist}
                    onCommand={handleToolbarCommand}
                    onTextColor={(color) => {
                        if (!richMode || !editorHandleRef.current) return;
                        editorHandleRef.current.executeCommand("textColor", {
                            color,
                        });
                        editorHandleRef.current.focus();
                    }}
                    onTextBackground={(color) => {
                        if (!richMode || !editorHandleRef.current) return;
                        editorHandleRef.current.executeCommand(
                            "textBackground",
                            { color },
                        );
                        editorHandleRef.current.focus();
                    }}
                />
            )}
            {richMode && !aiAssistOpen && !slashState &&
                !notesWindowHiddenOrInactive && linkPopover && (
                <EditorLinkPopover
                    mode={linkPopover.mode}
                    href={linkPopover.href}
                    hasExistingLink={linkPopover.hasExistingLink}
                    position={linkPopover.position}
                    portalContainer={overlayHost}
                    onSwitchToEdit={() =>
                        setLinkPopover((prev) =>
                            prev ? { ...prev, mode: "edit" } : null
                        )}
                    onSave={(nextHref) => {
                        const handle = editorHandleRef.current;
                        if (handle) {
                            applyLinkAtRange(
                                handle.view,
                                linkPopover.from,
                                linkPopover.to,
                                nextHref,
                            );
                            handle.focus();
                        }
                        setLinkPopover(null);
                    }}
                    onRemove={() => {
                        const handle = editorHandleRef.current;
                        if (handle) {
                            removeLinkAtRange(
                                handle.view,
                                linkPopover.from,
                                linkPopover.to,
                            );
                            handle.focus();
                        }
                        setLinkPopover(null);
                    }}
                    onClose={() => {
                        setLinkPopover(null);
                        editorHandleRef.current?.focus();
                    }}
                />
            )}
            {richMode && !aiAssistOpen && !slashState &&
                !notesWindowHiddenOrInactive &&
                activeTableUi &&
                (!selectionTriggerPos || activeTableUi.info.isCellSelection) && (
                <EditorTableToolbar
                    anchorRect={activeTableUi.anchorRect}
                    portalContainer={overlayHost}
                    clipContainer={scrollAreaRef.current}
                    editorOwner={documentEditorOwner}
                    tableInfo={activeTableUi.info}
                    toolbarRef={tableToolbarRef}
                    onCommand={handleTableCommand}
                    onDismissToEditor={() => editorHandleRef.current?.focus()}
                />
            )}
            {richMode && !aiAssistOpen && !slashState &&
                !notesWindowHiddenOrInactive && selectedImage && (
                <EditorImagePopover
                    image={selectedImage}
                    portalContainer={overlayHost}
                    onUpdateAttrs={(attrs) => {
                        const handle = editorHandleRef.current;
                        if (!handle) return;
                        updateImageNodeAttrs(
                            handle.view,
                            selectedImage.pos,
                            attrs,
                        );
                    }}
                    onReplaceFile={(file) => {
                        const handle = editorHandleRef.current;
                        if (!handle) return;
                        void replaceImageWithFile(
                            handle.view,
                            selectedImage.pos,
                            file,
                            {
                                documentId:
                                    session.getSnapshot().document?.id ??
                                        "",
                                onUpload: handleUpload,
                                onError: handleUploadError,
                            },
                        );
                    }}
                    onDelete={() => {
                        const handle = editorHandleRef.current;
                        if (!handle) return;
                        const { state, dispatch } = handle.view;
                        const node = state.doc.nodeAt(selectedImage.pos);
                        if (node && node.type.name === "image") {
                            dispatch(
                                state.tr.delete(
                                    selectedImage.pos,
                                    selectedImage.pos + node.nodeSize,
                                ),
                            );
                            handle.focus();
                        }
                        setSelectedImage(null);
                    }}
                    onClose={() => {
                        setSelectedImage(null);
                        editorHandleRef.current?.focus();
                    }}
                />
            )}
            {richMode && !aiAssistOpen && !slashState &&
                !notesWindowHiddenOrInactive && selectedAttachment && (() => {
                const liveMeta = getCachedDocumentAsset(
                    documentId,
                    selectedAttachment.assetId,
                ) ?? attachments.find((a) =>
                    a.assetId === selectedAttachment.assetId
                );
                const resolvedAttachment: SelectedAttachmentState = liveMeta
                    ? {
                        ...selectedAttachment,
                        mimeType: liveMeta.mimeType,
                        originalName: liveMeta.originalName,
                    }
                    : selectedAttachment;
                return (
                    <EditorAttachmentPopover
                        attachment={resolvedAttachment}
                        portalContainer={overlayHost}
                        extracting={extractingAssetId ===
                            resolvedAttachment.assetId}
                        onDownload={() =>
                            triggerDocumentAssetDownload(
                                documentId,
                                resolvedAttachment.assetId,
                                resolvedAttachment.originalName ||
                                    resolvedAttachment.name,
                            )}
                        onPreview={() => {
                            if (liveMeta) setPreviewAsset(liveMeta);
                        }}
                        onExtract={() =>
                            void handleExtractAttachmentToBody(
                                {
                                    assetId: resolvedAttachment.assetId,
                                    originalName:
                                        resolvedAttachment.originalName ||
                                        resolvedAttachment.name,
                                },
                                resolvedAttachment.pos,
                            )}
                        onRename={(nextName) => {
                            const handle = editorHandleRef.current;
                            if (!handle) return;
                            renameDocumentAttachmentNode(
                                handle.view,
                                resolvedAttachment.pos,
                                nextName,
                            );
                            setSelectedAttachment((prev) =>
                                prev ? { ...prev, name: nextName } : null
                            );
                        }}
                        onRemoveFromBody={() => {
                            const handle = editorHandleRef.current;
                            if (!handle) return;
                            const { state, dispatch } = handle.view;
                            const node = state.doc.nodeAt(
                                resolvedAttachment.pos,
                            );
                            if (
                                node && node.type.name === "document_attachment"
                            ) {
                                dispatch(
                                    state.tr.delete(
                                        resolvedAttachment.pos,
                                        resolvedAttachment.pos + node.nodeSize,
                                    ),
                                );
                                handle.focus();
                            }
                            setSelectedAttachment(null);
                        }}
                        onClose={() => {
                            setSelectedAttachment(null);
                            editorHandleRef.current?.focus();
                        }}
                    />
                );
            })()}
            {previewAsset && (
                <Suspense fallback={null}>
                    <DocumentAttachmentPreviewDialog
                        asset={previewAsset}
                        open={Boolean(previewAsset)}
                        onOpenChange={(open) => {
                            if (!open) setPreviewAsset(null);
                        }}
                    />
                </Suspense>
            )}
            {richMode && !aiAssistOpen && !notesWindowHiddenOrInactive &&
                slashState && (
                <EditorSlashMenu
                    items={filterSlashMenuItems(slashState.match.query)}
                    activeIndex={slashActiveIndex}
                    position={slashState.position}
                    portalContainer={overlayHost}
                    onHoverIndex={setSlashActiveIndex}
                    onSelect={executeSlashItem}
                />
            )}
            <EditorBlockHandle
                enabled={richMode && editorReady > 0 && !aiAssistOpen &&
                    !slashState && !notesWindowHiddenOrInactive}
                editorRootRef={editorRootRef}
                portalContainer={overlayHost}
                getView={() => editorHandleRef.current?.view ?? null}
            />
            <div
                ref={setOverlayHost}
                className="document-editor-overlay-host pointer-events-none absolute inset-0 overflow-hidden"
            >
                {aiSelectionBox && (
                    <div
                        ref={aiSelectionAnchorRef}
                        aria-hidden="true"
                        style={{
                            position: "absolute",
                            top: `${aiSelectionBox.top}px`,
                            left: `${aiSelectionBox.left}px`,
                            width: `${aiSelectionBox.width}px`,
                            height: `${aiSelectionBox.height}px`,
                            pointerEvents: "none",
                        }}
                    />
                )}
            </div>
            <EditorAiAssistPanel
                open={aiAssistOpen}
                anchorRef={aiAssistButtonRef}
                selectionAnchorRef={aiSelectionBox
                    ? aiSelectionAnchorRef
                    : undefined}
                dragBoundsRef={editorContainerRef}
                onClose={() => {
                    setAiAssistOpen(false);
                    setAiSelectionBox(null);
                }}
                context={aiAssistContext}
                editorOwner={documentEditorOwner}
                signedIn={Boolean(userId)}
                userId={userId}
                modelsOverride={aiModels}
                hasCursor={Boolean(
                    aiAssistTarget && !aiAssistTarget.hasSelection,
                )}
                targetStale={isAiTargetStale}
                onAppendToEnd={handleAiAppendToEnd}
                onReplaceSelection={handleAiReplaceSelection}
                onInsertAtCursor={handleAiInsertAtCursor}
                onInsertBelow={handleAiInsertBelow}
                onApplyTitle={handleAiApplyTitle}
                onAskWithNote={onAskWithNote ? handleAiAskWithNote : undefined}
            />
            {artifactsOpen && snapshot.document && !snapshot.document.isLocked && (
                <Suspense fallback={null}>
                    <DocumentArtifacts
                        document={snapshot.document}
                        onClose={() => setArtifactsOpen(false)}
                    />
                </Suspense>
            )}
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
                            className="sr-only"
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
            <WorkspaceConfirmDialog
                open={trashOpen}
                onOpenChange={(open) => {
                    if (!open && !trashPending) setTrashOpen(false);
                }}
                title="移至回收站"
                description={`“${
                    documentDisplayTitle(
                        snapshot.document?.title ?? null,
                        snapshot.document?.body ?? snapshot.body,
                    )
                }”可在回收站中恢复。`}
                error={trashError}
                pending={trashPending}
                confirmLabel="移至回收站"
                pendingLabel="移入中…"
                agentConfirm="将该文档移入回收站"
                onConfirm={async () => {
                    const docId = snapshot.document?.id;
                    if (!docId || trashPending) return;
                    setTrashPending(true);
                    setTrashError(null);
                    try {
                        if (!await session.trash()) return;
                        notifyTrashChange({
                            userId,
                            domain: "documents",
                            source: "desktop",
                        });
                        setTrashOpen(false);
                        onChanged?.();
                        onDocumentTrashed?.(docId);
                    } catch (err) {
                        setTrashError(
                            err instanceof Error ? err.message : String(err),
                        );
                    } finally {
                        setTrashPending(false);
                    }
                }}
            />
            {snapshot.document && lockDialogMode && (
                <DocumentLockDialog
                    open={lockDialogMode !== null}
                    onOpenChange={(open) => {
                        if (!open) setLockDialogMode(null);
                    }}
                    mode={lockDialogMode}
                    documentId={snapshot.document.id}
                    currentTitle={snapshot.document.title}
                    onCompleted={() => {
                        void fetchDocumentLockStatus({ force: true }).catch(
                            () => {},
                        );
                        void session.load({ force: true }).catch(() => {});
                        onChanged?.();
                    }}
                />
            )}
        </div>
    );
}

export default DocumentEditor;
