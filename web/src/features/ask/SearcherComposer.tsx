import { useAiAccess } from "./ai-access.tsx";
import { textFieldAdapter, type TextEditorAdapter } from "@ui-sdk/react/trigger-menu";
import { useComposerAddAttachment } from "@assistant-ui/core/react";
import { ComposerCommands } from "./ComposerCommands.tsx";
import { AskComposerTools, SessionContext, SessionToolActions, SessionToolPanel, type SessionTool } from "./AskComposerTools.tsx";
import type { AskSession } from "./useAskSession.ts";
import {
    createContext,
    memo,
    useCallback,
    useContext,
    useEffect,
    useId,
    useLayoutEffect,
    useEffectEvent,
    useMemo,
    useRef,
    useState,
} from "react";
import {
    AttachmentPrimitive,
    ComposerPrimitive,
    ThreadPrimitive,
    useAui,
    useAuiState,
} from "@assistant-ui/react";
import {
    AlertCircle,
    ArrowUp,
    ChevronDown,
    FileText,
    Globe,
    Loader2,
    Paperclip,
    SlidersHorizontal,
    Sparkles,
    Square,
    X,
} from "lucide-react";
import {
    type ModelOption,
    ModelSelector,
} from "../../components/searcher/ModelSelector.tsx";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuRadioGroup,
    DropdownMenuRadioItem,
    DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu.tsx";
import {
    Popover,
    PopoverContent,
    PopoverClose,
    PopoverTrigger,
} from "../../components/ui/popover.tsx";
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from "../../components/ui/tooltip.tsx";
import { Switch } from "../../components/ui/switch.tsx";
import { Button } from "../../components/ui/button.tsx";
import { ChromeIcon } from "../../components/ui/retro-pixel-icons.tsx";
import { effectiveCapability } from "@shared/ai/capability.ts";
import type { AiModelDto } from "@shared/ai/types.ts";
import {
    type AiCapabilitiesDto,
    type GenerationConfig,
    REASONING_EFFORT_LABELS,
    type ToolsConfig,
} from "./types.ts";
import { ReasoningSelector } from "./ReasoningSelector.tsx";
import { GenerationSettings } from "./GenerationSettings.tsx";
import { useAttachmentError } from "./assistant-runtime.tsx";
import {
    MAX_MENTIONED_NOTES,
    type MentionedNoteItem,
    NoteMentionPicker,
} from "./NoteMentionPicker.tsx";
import {
    type ComposerLayoutMode,
    detectMultilineByHeight,
    resolveNextWrapSticky,
    shouldExpandComposer,
} from "./composer-layout.ts";
import {
    ImagePreviewDialog,
    type ImagePreviewItem,
} from "./ImagePreviewDialog.tsx";
import { preloadDocumentParser } from "../../lib/document-parser.ts";

const ComposerAttachmentPreviewContext = createContext<
    ((attachmentId: string) => void) | null
>(null);
export interface SearcherComposerProps {
    models: AiModelDto[];
    modelOptions: ModelOption[];
    selectedModelId: string | null;
    supportsVision?: boolean;
    supportsTools?: boolean;
    supportsNativeSearch?: boolean;
    reasoningModel?: AiModelDto | null;
    onSelectModel: (id: string) => void;
    generationConfig: GenerationConfig;
    onChangeGenerationConfig: (cfg: GenerationConfig) => void;
    toolsConfig: ToolsConfig;
    onChangeToolsConfig: (cfg: ToolsConfig) => void;
    capabilities: AiCapabilitiesDto | null;
    onSaveDefaultGenerationConfig?: (
        config: GenerationConfig,
    ) => Promise<void> | void;
    onResetDefaultGenerationConfig?: () => Promise<void> | void;
    isDefaultGenerationConfig?: boolean;
    layoutMode?: ComposerLayoutMode;
    draftKey?: number;
    mentions?: readonly MentionedNoteItem[];
    onMentionsChange?: (items: MentionedNoteItem[]) => void;
    session?: AskSession;
    savingDefaults?: boolean;
    sendDisabled?: boolean;
    sendLabel?: string;
}

const TOOL_OPTIONS: readonly {
    key: keyof ToolsConfig;
    id: string;
    label: string;
    capability?: "documents" | "apps" | "webSearch";
}[] = [
    {
        key: "documents",
        id: "tool-documents",
        label: "搜索文档",
        capability: "documents",
    },
    { key: "apps", id: "tool-apps", label: "搜索应用", capability: "apps" },
    { key: "images", id: "tool-images", label: "生成图片" },
    {
        key: "webSearch",
        id: "tool-web",
        label: "联网搜索",
        capability: "webSearch",
    },
];

function ComposerAttachmentChip() {
    const onPreviewImage = useContext(ComposerAttachmentPreviewContext);
    const attachmentId = useAuiState((s) => s.attachment.id);
    const attachmentName = useAuiState((s) => s.attachment.name);
    const image = useAuiState((s) =>
        s.attachment.content?.find((part) => part.type === "image"),
    );
    const status = useAuiState((s) => s.attachment.status);
    const isError = status?.type === "incomplete";
    const isPreviewableImage = image?.type === "image" && !isError;

    return (
        <AttachmentPrimitive.Root
            className={`ask-composer__attachment-chip inline-flex min-h-[30px] max-w-full items-center gap-1.5 rounded-[10px] py-[3px] pr-1 pl-2 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] ${
                isError ? "is-error" : ""
            }`}
        >
            {isPreviewableImage ? (
                <button
                    type="button"
                    className="ask-composer__attachment-preview-btn inline-flex min-w-0 cursor-zoom-in items-center gap-1.5 rounded-[7px] border-0 bg-transparent p-0 font-[inherit] text-inherit"
                    aria-label={`预览图片：${attachmentName}`}
                    onClick={() => onPreviewImage?.(attachmentId)}
                >
                    <img
                        src={image.image}
                        alt={attachmentName || "图片附件预览"}
                        width={28}
                        height={28}
                        className="ask-attachment-preview h-7 w-7 shrink-0 rounded-[7px] object-cover"
                    />
                    <span className="ask-composer__attachment-name min-w-0 truncate">
                        <AttachmentPrimitive.Name />
                    </span>
                </button>
            ) : (
                <>
                    {image?.type === "image" && (
                        <img
                            src={image.image}
                            alt={attachmentName || "图片附件预览"}
                            width={28}
                            height={28}
                            className="ask-attachment-preview h-7 w-7 shrink-0 rounded-[7px] object-cover"
                        />
                    )}
                    {isError && (
                        <ChromeIcon
                            name="alert-circle"
                            fallback={AlertCircle}
                            size="1em"
                            className="icon-sm shrink-0"
                            aria-hidden="true"
                        />
                    )}
                    <span className="ask-composer__attachment-name min-w-0 truncate">
                        <AttachmentPrimitive.Name />
                    </span>
                </>
            )}
            <AttachmentPrimitive.Remove asChild>
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="ask-composer__attachment-remove shrink-0 text-inherit"
                    aria-label="移除附件"
                >
                    <ChromeIcon
                        name="close"
                        fallback={X}
                        size="1em"
                        className="icon-sm"
                        aria-hidden="true"
                    />
                </Button>
            </AttachmentPrimitive.Remove>
        </AttachmentPrimitive.Root>
    );
}

const COMPOSER_ATTACHMENT_COMPONENTS = {
    Attachment: ComposerAttachmentChip,
} as const;

export const SearcherComposer = memo(function SearcherComposer({
    models,
    modelOptions,
    selectedModelId,
    supportsVision: _vision,
    supportsTools: tools,
    supportsNativeSearch,
    reasoningModel,
    onSelectModel,
    generationConfig,
    onChangeGenerationConfig,
    toolsConfig,
    onChangeToolsConfig,
    capabilities,
    onSaveDefaultGenerationConfig,
    onResetDefaultGenerationConfig,
    isDefaultGenerationConfig,
    layoutMode = "full",
    draftKey,
    mentions: mentionedNotes = [],
    onMentionsChange,
    session,
    savingDefaults,
    sendDisabled = false,
    sendLabel,
}: SearcherComposerProps) {
    const can = useAiAccess();
    const activeModel = models.find((m) => m.id === selectedModelId);
    const supportsTools = tools ?? activeModel?.supportsTools ?? false;
    const nativeWebSearchMode = activeModel?.nativeWebSearchMode ?? "disabled";
    const hasNativeWebSearch = supportsNativeSearch ?? nativeWebSearchMode !== "disabled";
    const hasExternalWebSearch = Boolean(
        capabilities?.webSearch?.externalConfigured ?? capabilities?.tools.webSearch,
    );
    const activeCanChat = Boolean(activeModel && effectiveCapability(activeModel, "chat"));
    const webSearchAvailable =
        (activeCanChat && hasExternalWebSearch) || hasNativeWebSearch;
    // P2-12: allow toggling web search on a fixed non-search model when any other usable model supports it,
    // so useAskSession can surface the capability-gap one-click switch prompt.
    const anyModelSupportsWebSearch = models.some(
        (m) =>
            m.enabled &&
            m.visibleToUsers &&
            m.providerEnabled !== false &&
            (effectiveCapability(m, "nativeWebSearch") ||
                (hasExternalWebSearch && effectiveCapability(m, "chat"))),
    );
    const canToggleWebSearch =
        webSearchAvailable || anyModelSupportsWebSearch || Boolean(toolsConfig.webSearch);
    const webSearchNote = !canToggleWebSearch
        ? "暂未配置联网搜索"
        : webSearchAvailable
          ? null
          : anyModelSupportsWebSearch
            ? "联网搜索需切换模型"
            : "联网搜索不可用，请关闭";
    const showGeminiConflictHint =
        nativeWebSearchMode === "gemini_native" &&
        !hasExternalWebSearch &&
        Boolean(toolsConfig.webSearch) &&
        Boolean(
            toolsConfig.documents || toolsConfig.apps || toolsConfig.images,
        );
    const reasoning = reasoningModel === undefined ? activeModel : reasoningModel;
    const availableReasoningLevels =
        reasoning && effectiveCapability(reasoning, "reasoning")
            ? (reasoning.reasoningEfforts ?? [])
            : [];

    const aui = useAui();
    const fileInput = useRef<HTMLInputElement>(null);
    const attachmentErrorId = useId();
    const composing = useRef(false);
    const [narrow, setNarrow] = useState(false);
    const { addAttachment, disabled: attachmentsDisabled } = useComposerAddAttachment();
    const { attachmentError, clearAttachmentError, pendingAttachments, restoringAttachments } =
        useAttachmentError();
    const [isDraggingFiles, setIsDraggingFiles] = useState(false);
    const dragDepthRef = useRef(0);
    const containerRef = useRef<HTMLDivElement | null>(null);
    const [composerAnchorEl, setComposerAnchorEl] =
        useState<HTMLDivElement | null>(null);
    const setComposerContainerRef = useCallback(
        (node: HTMLDivElement | null) => {
            containerRef.current = node;
            setComposerAnchorEl(node);
        },
        [],
    );
    const textareaRef = useRef<HTMLTextAreaElement | null>(null);
    const editingImage = !!session?.studio.editing;
    const textSelection = useRef<{ start: number; end: number; direction: HTMLTextAreaElement["selectionDirection"]; key: number | undefined } | null>(null);
    const returnToText = useCallback(() => {
        const field = textareaRef.current;
        if (!field || field.closest("[inert]")) return;
        field.focus({ preventScroll: true });
        const saved = textSelection.current;
        if (saved && saved.key === draftKey) field.setSelectionRange(saved.start, saved.end, saved.direction);
    }, [draftKey]);
    const [editor, setEditor] = useState<TextEditorAdapter>();
    const bindInput = useCallback((field: HTMLTextAreaElement | null) => {
        textareaRef.current = field;
        if (!field) return;
        setEditor(textFieldAdapter(field));
        const start = () => { composing.current = true; };
        const end = () => { composing.current = false; };
        field.addEventListener("compositionstart", start);
        field.addEventListener("compositionend", end);
        field.addEventListener("blur", end);
        return () => {
            field.removeEventListener("compositionstart", start);
            field.removeEventListener("compositionend", end);
            field.removeEventListener("blur", end);
            composing.current = false;
            textareaRef.current = null;
        };
    }, []);
    const [toolsOpen, setToolsOpen] = useState(false);
    const [panel, setPanel] = useState<SessionTool | null>(null);
    const toolsTrigger = useRef<HTMLButtonElement>(null);
    const [mentionAt, setMentionAt] = useState<number>();
    useLayoutEffect(() => {
        const field = textareaRef.current;
        if (!editingImage || !field) return;
        textSelection.current = { start: field.selectionStart, end: field.selectionEnd,
            direction: field.selectionDirection, key: draftKey };
        setToolsOpen(false);
        setMentionAt(undefined);
        setPanel(null);
        dragDepthRef.current = 0;
        setIsDraggingFiles(false);
    }, [editingImage, draftKey]);
    // Focus once on mount. Toggling primitive autoFocus on exit from the
    // studio would steal focus back from the originating answer action.
    useEffect(() => {
        const el = textareaRef.current;
        if (!el || el.disabled || el.closest("[inert]")) return;
        const active = document.activeElement;
        const ownTitlebar = el
            .closest(".window-frame")
            ?.querySelector(".window-frame__titlebar");
        if (
            !active ||
            active === document.body ||
            active === document.documentElement ||
            (ownTitlebar && active === ownTitlebar)
        ) {
            el.focus({ preventScroll: true });
            el.setSelectionRange(el.value.length, el.value.length);
        }
    }, []);
    const compactContentWidthRef = useRef<number | null>(null);
    const measureCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const [isFocused, setIsFocused] = useState(false);
    const [isMultiline, setIsMultiline] = useState(false);
    const [stickyExpanded, setStickyExpanded] = useState(false);
    const [previewImageId, setPreviewImageId] = useState<string | null>(null);
    const [readingBatches, setReadingBatches] = useState(0);
    const lastDraftKeyRef = useRef(draftKey);
    useLayoutEffect(() => {
        if (draftKey === lastDraftKeyRef.current) return;
        lastDraftKeyRef.current = draftKey;
        composing.current = false;
        setReadingBatches(0);
        dragDepthRef.current = 0;
        setIsDraggingFiles(false);
        setStickyExpanded(false);
        setIsMultiline(false);
        setPreviewImageId(null);
        setToolsOpen(false);
        setPanel(null);
        setMentionAt(undefined);
    }, [draftKey]);

    const composerText = useAuiState((s) => s.composer.text);
    const composerAttachments = useAuiState((s) => s.composer.attachments);
    const hasPendingAttachments = restoringAttachments || readingBatches > 0 || pendingAttachments.length > 0;
    const composerAttachmentCount =
        composerAttachments.length + pendingAttachments.length;
    const isComposerEmpty =
        composerText.trim().length === 0 && composerAttachments.length === 0;

    const previewableImages = useMemo<ImagePreviewItem[]>(
        () =>
            composerAttachments.flatMap((att) => {
                if (att.status?.type === "incomplete") return [];
                const imgPart = att.content?.find(
                    (part) => part.type === "image",
                );
                if (!imgPart || imgPart.type !== "image" || !imgPart.image) {
                    return [];
                }
                return [
                    {
                        id: att.id,
                        src: imgPart.image,
                        name: att.name || "图片",
                    },
                ];
            }),
        [composerAttachments],
    );
    const previewInitialIndex = previewImageId
        ? previewableImages.findIndex((item) => item.id === previewImageId)
        : -1;

    const handleRemoveMentionedNote = (id: string) =>
        onMentionsChange?.(mentionedNotes.filter((item) => item.id !== id));
    const handleToggleMentionedNote = (note: MentionedNoteItem) => {
        if (mentionedNotes.some((item) => item.id === note.id))
            handleRemoveMentionedNote(note.id);
        else if (mentionedNotes.length < MAX_MENTIONED_NOTES)
            onMentionsChange?.([...mentionedNotes, note]);
    };

    const hasFileTransfer = (e: React.DragEvent) =>
        Boolean(
            e.dataTransfer &&
            (e.dataTransfer.types?.includes("Files") ||
                (e.dataTransfer.files && e.dataTransfer.files.length > 0)),
        );

    const handleDragEnter = (e: React.DragEvent) => {
        if (!hasFileTransfer(e)) return;
        e.preventDefault();
        preloadDocumentParser();
        dragDepthRef.current += 1;
        setIsDraggingFiles(true);
    };

    const handleDragOver = (e: React.DragEvent) => {
        if (hasFileTransfer(e)) {
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
        }
    };

    const handleDragLeave = (e: React.DragEvent) => {
        if (!hasFileTransfer(e)) return;
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) {
            setIsDraggingFiles(false);
        }
    };

    const handleDrop = (e: React.DragEvent) => {
        dragDepthRef.current = 0;
        setIsDraggingFiles(false);
        const files = e.dataTransfer?.files
            ? Array.from(e.dataTransfer.files)
            : [];
        if (files.length === 0) return;
        e.preventDefault();
        preloadDocumentParser();
        void attachFiles(files);
    };

    async function attachFiles(files: File[]) {
        if (editingImage || attachmentsDisabled || !files.length) return;
        // A batch can outlive this editor, or overlap a second picker/drop.
        // Hold send between files as well as during each asynchronous read.
        const isCurrent = () => containerRef.current && lastDraftKeyRef.current === draftKey;
        setReadingBatches((n) => n + 1);
        try {
            for (const file of files) {
                if (!isCurrent()) break;
                try {
                    await addAttachment(file);
                } catch {
                    // Handled via adapter onError
                }
            }
        } finally {
            if (isCurrent()) setReadingBatches((n) => n - 1);
        }
    }

    useEffect(() => {
        if (!isDraggingFiles) return;
        const resetDrag = () => {
            dragDepthRef.current = 0;
            setIsDraggingFiles(false);
        };
        globalThis.addEventListener("dragend", resetDrag);
        globalThis.addEventListener("drop", resetDrag);
        return () => {
            globalThis.removeEventListener("dragend", resetDrag);
            globalThis.removeEventListener("drop", resetDrag);
        };
    }, [isDraggingFiles]);

    const activeTools = TOOL_OPTIONS.filter((opt) => toolsConfig[opt.key]);
    const hasError = Boolean(attachmentError);

    const canFitInCompactSingleLine = useCallback(
        (text: string): boolean | null => {
            if (text.length === 0) return true;
            if (text.includes("\n")) return false;
            const compactWidth = compactContentWidthRef.current;
            const el = textareaRef.current;
            if (compactWidth === null || compactWidth <= 0 || !el) return null;
            try {
                if (
                    !measureCanvasRef.current &&
                    typeof document !== "undefined"
                ) {
                    measureCanvasRef.current = document.createElement("canvas");
                }
                const ctx = measureCanvasRef.current?.getContext?.("2d");
                if (!ctx) return null;
                const style = globalThis.getComputedStyle?.(el);
                if (!style?.fontSize) return null;
                const font =
                    style.font && style.font.trim().length > 0
                        ? style.font
                        : `${style?.fontWeight || "400"} ${
                              style.fontSize
                          } ${style?.fontFamily || "sans-serif"}`;
                ctx.font = font;
                const measuredWidth = ctx.measureText(text).width;
                return measuredWidth <= Math.max(0, compactWidth - 16);
            } catch {
                return null;
            }
        },
        [],
    );

    const measureMultiline = useCallback(() => {
        if (layoutMode !== "adaptive") return;
        const el = textareaRef.current;
        if (!el) {
            setIsMultiline(false);
            return;
        }
        const style = globalThis.getComputedStyle?.(el);
        const paddingX = style
            ? (parseFloat(style.paddingLeft) || 0) +
              (parseFloat(style.paddingRight) || 0)
            : 12;
        const isSurfaceCompact =
            el
                .closest(".ask-composer-surface")
                ?.getAttribute("data-composer-compact") === "true";
        if (isSurfaceCompact && el.clientWidth > 0) {
            compactContentWidthRef.current = Math.max(
                0,
                el.clientWidth - paddingX,
            );
        }
        if (composerText.length === 0) {
            setIsMultiline(false);
            return;
        }
        const lineHeight = style ? parseFloat(style.lineHeight) || 24 : 24;
        const paddingY = style
            ? (parseFloat(style.paddingTop) || 0) +
              (parseFloat(style.paddingBottom) || 0)
            : 8;
        const minHeight = style ? parseFloat(style.minHeight) || 0 : 0;
        const singleLineHeight = lineHeight + paddingY;
        const scrollHeight = el.scrollHeight;
        setIsMultiline((prev) =>
            detectMultilineByHeight({
                scrollHeight,
                singleLineHeight,
                wasMultiline: prev,
                minHeight,
                lineHeight,
            }),
        );
    }, [layoutMode, composerText]);

    useEffect(() => {
        measureMultiline();
    }, [measureMultiline]);

    const measureOnResize = useEffectEvent(measureMultiline);
    useEffect(() => {
        const container = containerRef.current;
        const field = textareaRef.current;
        if (!container || typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver((entries) => {
            for (const entry of entries) {
                if (entry.target === container) setNarrow(entry.contentRect.width <= 520);
                else measureOnResize();
            }
        });
        observer.observe(container);
        if (field && layoutMode === "adaptive") observer.observe(field);
        return () => observer.disconnect();
    }, [layoutMode]);

    useEffect(() => {
        if (
            isFocused &&
            containerRef.current &&
            typeof document !== "undefined" &&
            !containerRef.current.contains(document.activeElement)
        ) {
            setIsFocused(false);
        }
    }, [isFocused, composerAttachmentCount, mentionedNotes.length, hasError]);

    useEffect(() => {
        if (composerText.length === 0) {
            setIsMultiline(false);
        }
        const fitsCompactSingleLine =
            layoutMode === "adaptive" && !isFocused && !isMultiline && stickyExpanded
                ? canFitInCompactSingleLine(composerText)
                : null;
        setStickyExpanded((prev) =>
            resolveNextWrapSticky({
                layoutMode,
                text: composerText,
                isMultiline,
                isFocused,
                fitsCompactSingleLine,
                wasSticky: prev,
            }),
        );
    }, [
        layoutMode,
        composerText,
        isMultiline,
        isFocused,
        stickyExpanded,
        canFitInCompactSingleLine,
    ]);

    const isExpanded = shouldExpandComposer({
        layoutMode,
        text: composerText,
        isMultiline,
        attachmentCount: composerAttachmentCount,
        mentionedNoteCount: mentionedNotes.length,
        activeToolCount: activeTools.length,
        isDraggingFiles,
        hasError,
        stickyExpanded,
    });
    const isCompact = layoutMode === "adaptive" && !isExpanded;
    const sendTooltip = hasPendingAttachments
        ? "附件处理中…"
        : (sendLabel ?? "发送（Enter）");
    const sendTrigger = (
        <TooltipTrigger
            render={
                <Button
                    type={
                        hasPendingAttachments || sendDisabled
                            ? "button"
                            : undefined
                    }
                    variant="default"
                    size="icon"
                    focusableWhenDisabled
                    disabled={
                        hasPendingAttachments || sendDisabled || isComposerEmpty
                    }
                    className="ask-composer__send-btn"
                    data-ask-action="send"
                    data-empty={isComposerEmpty ? "true" : undefined}
                    aria-label={sendTooltip}
                />
            }
        >
            <ChromeIcon
                name="send"
                fallback={ArrowUp}
                size="1em"
                className="icon-md"
                aria-hidden="true"
            />
        </TooltipTrigger>
    );
    return (
        <div
            ref={setComposerContainerRef}
            className="ask-composer-container mx-auto w-full"
        >
            {session && <AskComposerTools session={session} onReturn={returnToText} onReview={() => setPanel("context")} />}
            <ComposerPrimitive.Root
                hidden={editingImage}
                inert={editingImage}
                onPasteCapture={editingImage ? (event) => { event.preventDefault(); event.stopPropagation(); } : undefined}
                className="ask-composer-surface relative flex flex-col gap-1"
                data-composer-compact={isCompact ? "true" : undefined}
                data-dragging={isDraggingFiles ? "true" : undefined}
                onFocus={() => setIsFocused(true)}
                onBlur={(e) => {
                    if (
                        !e.currentTarget.contains(
                            e.relatedTarget as Node | null,
                        )
                    ) {
                        setIsFocused(false);
                    }
                }}
                onDragEnter={editingImage ? undefined : handleDragEnter}
                onDragOver={editingImage ? undefined : handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={editingImage ? undefined : handleDrop}
                onSubmitCapture={(e) => {
                    if (editingImage || hasPendingAttachments || sendDisabled) {
                        e.preventDefault();
                        e.stopPropagation();
                    }
                }}
            >
                {isDraggingFiles && (
                    <div
                        className="ask-composer__drop-hint pointer-events-none absolute inset-0 flex items-center justify-center rounded-[inherit] font-medium text-[var(--accent)]"
                        aria-hidden="true"
                    >
                        释放以添加附件
                    </div>
                )}
                {/* Unified Context Tray: Attachments + @Note Mentions */}
                <div
                    className="ask-composer__context-tray flex flex-wrap items-center gap-1.5 px-1 pb-1.5"
                    role="group"
                    aria-label="已添加的附件与引用文档"
                >
                    {session && <SessionContext session={session} open={panel === "context"}
                        readingAttachments={hasPendingAttachments}
                        onOpenChange={(open) => setPanel(open ? "context" : null)} fallbackFocus={toolsTrigger} />}
                    <ComposerAttachmentPreviewContext.Provider
                        value={setPreviewImageId}
                    >
                        <ComposerPrimitive.Attachments
                            components={COMPOSER_ATTACHMENT_COMPONENTS}
                        />
                    </ComposerAttachmentPreviewContext.Provider>
                    {pendingAttachments.map((pending) => (
                        <span
                            key={pending.id}
                            className="ask-composer__attachment-chip is-processing inline-flex min-h-[30px] max-w-full items-center gap-1.5 rounded-[10px] py-[3px] pr-2.5 pl-2 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]"
                            role="status"
                            aria-live="polite"
                        >
                            <Loader2
                                size="1em"
                                className="icon-sm ask-composer__attachment-spinner shrink-0"
                                aria-hidden="true"
                            />
                            <span className="ask-composer__attachment-name min-w-0 truncate">
                                {pending.name}
                            </span>
                            <span className="ask-composer__attachment-status shrink-0 text-[length:var(--font-metadata-size)] whitespace-nowrap text-[var(--muted)]">
                                解析中…
                            </span>
                        </span>
                    ))}
                    {mentionedNotes.map((note) => (
                        <span
                            key={note.id}
                            className="ask-composer__note-chip inline-flex min-h-[30px] max-w-[220px] items-center gap-1 rounded-[10px] pr-[5px] pl-[9px] text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] font-medium"
                        >
                            <ChromeIcon
                                name="file-text"
                                fallback={FileText}
                                size="1em"
                                className="icon-sm shrink-0"
                                aria-hidden="true"
                            />
                            <span className="ask-composer__note-chip-title min-w-0 truncate">
                                {note.start !== undefined && note.end !== undefined
                                    ? `选区 ${note.start + 1}–${note.end}`
                                    : "全文"}
                                {note.version !== undefined && ` · v${note.version}`}
                                {" · "}
                                {note.displayTitle}
                            </span>
                            <button
                                type="button"
                                className="ask-composer__note-chip-remove inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-pill)] border-0 bg-transparent p-0 text-inherit"
                                aria-label={`移除引用文档：${note.displayTitle}`}

                                onClick={() =>
                                    handleRemoveMentionedNote(note.id)
                                }
                            >
                                <ChromeIcon
                                    name="close"
                                    fallback={X}
                                    size="1em"
                                    className="icon-sm"
                                    aria-hidden="true"
                                />
                            </button>
                        </span>
                    ))}
                </div>

                {/* User-Visible Attachment / Mention Error Banner */}
                {attachmentError && (
                    <div
                        role="alert"
                        className="ask-composer__attachment-error mx-1 mb-1 flex items-center gap-2 rounded-[12px] py-1.5 pr-1.5 pl-3 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)]"
                    >
                        <ChromeIcon
                            name="alert-circle"
                            fallback={AlertCircle}
                            size="1em"
                            className="icon-sm shrink-0"
                            aria-hidden="true"
                        />
                        <span id={attachmentErrorId} className="ask-composer__attachment-error-msg max-h-24 min-w-0 flex-1 overflow-y-auto [overflow-wrap:anywhere]">
                            {attachmentError}
                        </span>
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            onClick={() => {
                                clearAttachmentError();
                                textareaRef.current?.focus();
                            }}
                            className="ask-composer__attachment-error-close shrink-0 text-inherit"
                            aria-label="关闭错误提示"
                        >
                            <ChromeIcon
                                name="close"
                                fallback={X}
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                        </Button>
                    </div>
                )}

                {/* Assistant-UI Auto-Growing Accessible Input */}
                <ComposerPrimitive.Input
                    ref={bindInput}
                    onInput={(event) => {
                        const field = event.currentTarget;
                        const native = event.nativeEvent as InputEvent;
                        if (native.isComposing || native.data !== "@" || !onMentionsChange) return;
                        const start = field.selectionStart - 1;
                        if (!start || /\s/u.test(field.value[start - 1])) setMentionAt(start);
                    }}
                    placeholder={isCompact ? "继续提问…" : "输入问题…"}
                    className="ask-composer__textarea m-0 block max-h-[200px] min-h-12 w-full resize-none overflow-y-auto border-0 bg-transparent px-1.5 pt-1 pb-2 font-[inherit] text-[length:var(--font-body-size)] leading-[1.55] text-[var(--foreground)] caret-[var(--accent)] outline-none placeholder:text-[var(--muted)]"
                    rows={1}
                    autoFocus={false}
                    readOnly={editingImage}
                    aria-label="向 AI 提问"
                    data-ask-field="question"
                    aria-describedby={attachmentError ? attachmentErrorId : undefined}
                    onKeyDownCapture={(e) => {
                        if (editingImage) { e.preventDefault(); e.stopPropagation(); return; }
                        if (e.key !== "Enter") return;
                        // Leave candidate selection to the IME, not the composer's Enter handler.
                        if (composing.current || e.nativeEvent.isComposing || e.keyCode === 229) {
                            e.stopPropagation();
                            return;
                        }
                        if ((hasPendingAttachments || sendDisabled) && !e.shiftKey) {
                            e.preventDefault();
                            e.stopPropagation();
                        }
                    }}
                />

                {/* Bottom Controls Bar */}
                <div className="ask-composer__toolbar flex items-center justify-between gap-2 pt-0.5">
                    <div className="ask-composer__tools-left flex shrink-0 items-center gap-1">
                        <Tooltip>
                            <TooltipTrigger
                                render={
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon"
                                        className="ask-composer__icon-btn"
                                        data-ask-action="web-search-toggle"
                                        data-tools-active={toolsConfig.webSearch ? "true" : undefined}
                                        aria-pressed={Boolean(toolsConfig.webSearch)}
                                        focusableWhenDisabled
                                        disabled={session?.choice.saving || !!session?.toolsBlocked}
                                        aria-disabled={!canToggleWebSearch || undefined}
                                        aria-label={
                                            !canToggleWebSearch
                                                ? "联网搜索（暂未配置）"
                                                : toolsConfig.webSearch
                                                  ? "关闭联网搜索"
                                                  : "开启联网搜索"
                                        }
                                        onClick={() => {
                                            if (!canToggleWebSearch) return;
                                            onChangeToolsConfig({
                                                ...toolsConfig,
                                                webSearch: !toolsConfig.webSearch,
                                            });
                                        }}
                                    />
                                }
                            >
                                <Globe
                                    size="1em"
                                    className="icon-md"
                                    aria-hidden="true"
                                />
                            </TooltipTrigger>
                            <TooltipContent>
                                {webSearchNote ?? (toolsConfig.webSearch
                                    ? "联网搜索已开启"
                                    : "联网搜索")}
                            </TooltipContent>
                        </Tooltip>

                        {/* The menu closes before a native file chooser returns. Only a draft switch invalidates it. */}
                        <input
                            type="file" multiple hidden key={draftKey} ref={fileInput}
                            disabled={editingImage || attachmentsDisabled}
                            aria-describedby={attachmentError ? attachmentErrorId : undefined}
                            onChange={(event) => {
                                const files = Array.from(event.currentTarget.files ?? []);
                                event.currentTarget.value = "";
                                void attachFiles(files);
                            }}
                        />
                        <NoteMentionPicker
                            selectedNotes={mentionedNotes}
                            onToggleNote={handleToggleMentionedNote}
                            popoverAnchor={composerAnchorEl}
                            mentionAt={mentionAt}
                            onFinishMention={(selected) => {
                                if (mentionAt === undefined) return;
                                setMentionAt(undefined);
                                if (selected && composerText[mentionAt] === "@") {
                                    aui.composer.setText(composerText.slice(0, mentionAt) + composerText.slice(mentionAt + 1));
                                    const field = textareaRef.current;
                                    requestAnimationFrame(() => {
                                        if (!field?.isConnected) return;
                                        field.focus();
                                        field.setSelectionRange(mentionAt, mentionAt);
                                    });
                                }
                            }}
                            attachment={
                                <PopoverClose render={<Button type="button" variant="ghost" className="justify-start"
                                    data-ask-action="attach" disabled={attachmentsDisabled}
                                    aria-describedby={attachmentError ? attachmentErrorId : undefined} onClick={() => {
                                        preloadDocumentParser();
                                        fileInput.current?.click();
                                    }} />}>
                                    <Paperclip aria-hidden="true" />
                                    添加图片或文件
                                </PopoverClose>
                            }
                        />
                        <Popover open={toolsOpen} onOpenChange={setToolsOpen}>
                            <Tooltip>
                                <TooltipTrigger
                                    render={
                                        <PopoverTrigger
                                            render={
                                                <Button
                                                    type="button"
                                                    variant="ghost"
                                                    size="icon"
                                                    className="ask-composer__icon-btn"
                                                    ref={toolsTrigger}
                                                    data-ask-action="settings"
                                                    data-tools-active={
                                                        activeTools.length > 0
                                                            ? "true"
                                                            : undefined
                                                    }
                                                    aria-label={
                                                        activeTools.length > 0
                                                            ? `工具（已启用：${activeTools
                                                                  .map(
                                                                      (t) =>
                                                                          t.label,
                                                                  )
                                                                  .join(
                                                                      "、",
                                                                  )}）`
                                                            : "工具（搜索、图片与生成设置）"
                                                    }
                                                />
                                            }
                                        />
                                    }
                                >
                                    <ChromeIcon
                                        name="sliders"
                                        fallback={SlidersHorizontal}
                                        size="1em"
                                        className="icon-md"
                                        aria-hidden="true"
                                    />
                                    {activeTools.length > 0 && (
                                        <span
                                            className="ask-composer__tools-dot pointer-events-none absolute top-1 right-1 h-1.5 w-1.5 rounded-[var(--radius-pill)] bg-[var(--accent)]"
                                            aria-hidden="true"
                                        />
                                    )}
                                </TooltipTrigger>
                                <TooltipContent>
                                    {activeTools.length > 0
                                        ? `工具 · 已启用：${activeTools
                                              .map((t) => t.label)
                                              .join("、")}`
                                        : "工具"}
                                </TooltipContent>
                            </Tooltip>
                            <PopoverContent
                                side="top"
                                align="start"
                                sideOffset={8}
                                collisionPadding={12}
                                anchor={composerAnchorEl ?? undefined}
                                className="ask-composer__settings-panel flex flex-col gap-3 overflow-y-auto overscroll-contain"
                                data-compact-composer={
                                    isCompact || narrow ? "true" : undefined
                                }
                                aria-label="对话工具"
                            >
                                {session && <SessionToolActions session={session} select={(tool) => {
                                    setToolsOpen(false);
                                    setPanel(tool);
                                }} text={composerText} />}
                                <section className="ask-composer__tools-panel">
                                    <h3 className="m-0 mb-1 text-[length:var(--font-body-size)] leading-[var(--font-body-line-height)] font-semibold">
                                        允许本对话使用
                                    </h3>
                                    {session?.toolsBlocked && <p role="status">{session.toolsBlocked}</p>}
                                    {!supportsTools && !hasNativeWebSearch && (
                                        <p
                                            className="ask-composer__tools-unavailable m-0 mb-2 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]"
                                            role="status"
                                        >
                                            {webSearchAvailable
                                                ? "当前模型不支持文档、应用等工具"
                                                : "当前模型不支持工具"}
                                        </p>
                                    )}
                                    <div className="ask-composer__tool-options flex flex-col">
                                        {TOOL_OPTIONS.map((opt) => {
                                            if (
                                                opt.key === "images" &&
                                                !toolsConfig.images &&
                                                !can("images", "send")
                                            )
                                                return null;
                                            const isWebSearch =
                                                opt.key === "webSearch";
                                            const unconfigured =
                                                opt.capability !== undefined &&
                                                capabilities?.tools[opt.capability] === false;
                                            const optionDisabled = isWebSearch
                                                ? !canToggleWebSearch
                                                : (!supportsTools || unconfigured) && !toolsConfig[opt.key];
                                            const toolNote = isWebSearch
                                                ? webSearchNote
                                                : unconfigured ? "未配置" : null;
                                            return (
                                                <div
                                                    key={opt.key}
                                                    className="ask-composer__tool-option flex min-h-[var(--control-height)] items-center justify-between gap-3"
                                                >
                                                    {opt.capability ? (
                                                        <div className="ask-composer__tool-label flex min-w-0 flex-1 flex-col">
                                                            <label
                                                                htmlFor={opt.id}
                                                            >
                                                                {opt.label}
                                                            </label>
                                                            {toolNote && (
                                                                <span className="ask-composer__tool-note text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]">
                                                                    {toolNote}
                                                                </span>
                                                            )}
                                                        </div>
                                                    ) : (
                                                        <label
                                                            htmlFor={opt.id}
                                                            className="min-w-0 flex-1"
                                                        >
                                                            {opt.label}
                                                        </label>
                                                    )}
                                                    <Switch
                                                        id={opt.id}
                                                        data-ask-tool={opt.key}
                                                        aria-label={opt.label}
                                                        size="sm"
                                                        disabled={session?.choice.saving || !!session?.toolsBlocked || optionDisabled}
                                                        checked={
                                                            Boolean(
                                                                toolsConfig[
                                                                    opt.key
                                                                ],
                                                            )
                                                        }
                                                        onCheckedChange={(
                                                            checked,
                                                        ) =>
                                                            onChangeToolsConfig(
                                                                {
                                                                    ...toolsConfig,
                                                                    [opt.key]:
                                                                        checked,
                                                                },
                                                            )
                                                        }
                                                    />
                                                </div>
                                            );
                                        })}
                                    </div>
                                    {session && !session.toolsBlocked && (
                                        <div className="ask-tool-scope">
                                            <span>{!session.historyEnabled ? "仅临时对话有效" : !session.can("chat", "write") ? "仅在当前窗口有效" : session.choice.value.tools ? "本对话已单独设置" : "跟随个人检索默认值"}</span>
                                            {session.choice.value.tools && <Button type="button" variant="link" size="sm"
                                                data-ask-action="inherit-tools" disabled={session.choice.saving} onClick={session.choice.inherit}>跟随默认</Button>}
                                            {session.historyEnabled && session.can("chat", "write") && (
                                                <Button type="button" variant="ghost" size="sm" disabled={session.choice.saving || savingDefaults}
                                                    title="将文档、应用和联网开关用于首页及跟随默认的对话，不包括生成图片"
                                                    data-ask-action="save-tool-defaults" data-agent-confirm="更改首页及跟随默认的对话使用的检索设置"
                                                    onClick={() => void session.saveDefaults()}>设为默认</Button>
                                            )}
                                        </div>
                                    )}
                                    {showGeminiConflictHint && (
                                        <p
                                            className="ask-composer__tools-unavailable m-0 mb-2 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]"
                                            role="status"
                                        >
                                            Gemini
                                            原生联网不能与其他工具同时使用，请关闭其中一项。
                                        </p>
                                    )}
                                </section>

                                <ReasoningSelector
                                    className="ask-composer__popover-reasoning"
                                    model={reasoning ?? undefined}
                                    value={generationConfig.reasoningEffort}
                                    onChange={(reasoningEffort) =>
                                        onChangeGenerationConfig({
                                            ...generationConfig,
                                            reasoningEffort,
                                        })
                                    }
                                />
                                <GenerationSettings
                                    config={generationConfig}
                                    onChange={onChangeGenerationConfig}
                                    model={activeModel}
                                    isReasoningStrict={
                                        activeModel?.isReasoningStrict
                                    }
                                    onSaveDefault={
                                        onSaveDefaultGenerationConfig
                                    }
                                    onResetDefault={
                                        onResetDefaultGenerationConfig
                                    }
                                    isDefault={isDefaultGenerationConfig}
                                />
                            </PopoverContent>
                        </Popover>
                        {!isCompact && activeTools.length > 0 && (
                            <div
                                className="ask-composer__inline-tools min-w-0 flex-nowrap items-center gap-1"
                                role="group"
                                aria-label="已启用的检索工具"
                            >
                                {activeTools.map((tool) => (
                                    <button
                                        key={tool.key}
                                        type="button"
                                        className="ask-composer__tool-chip inline-flex min-h-6 cursor-pointer items-center gap-1 rounded-[var(--radius-pill)] border-0 bg-[var(--accent-soft)] pr-[7px] pl-[9px] text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] font-medium whitespace-nowrap text-[var(--accent)]"
                                        disabled={session?.choice.saving || !!session?.toolsBlocked}
                                        aria-label={`关闭${tool.label}`}
                                        onClick={() =>
                                            onChangeToolsConfig({
                                                ...toolsConfig,
                                                [tool.key]: false,
                                            })
                                        }
                                    >
                                        <span>{tool.label}</span>
                                        <ChromeIcon
                                            name="close"
                                            fallback={X}
                                            size="1em"
                                            className="icon-sm"
                                            aria-hidden="true"
                                        />
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>
                    <div className="ask-composer__tools-right ml-auto flex min-w-0 flex-1 items-center justify-end gap-1">
                        {/* Quick reasoning effort switcher (desktop/tablet) */}
                        {availableReasoningLevels.length > 0 && (
                            <DropdownMenu>
                                <DropdownMenuTrigger
                                    className="model-pill model-trigger ask-composer__reasoning-trigger"
                                    aria-label="切换推理强度"
                                    title="推理强度"
                                >
                                    <ChromeIcon
                                        name="sparkles"
                                        fallback={Sparkles}
                                        size="1em"
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                    <span className="model-pill-label">
                                        {generationConfig.reasoningEffort
                                            ? (REASONING_EFFORT_LABELS[
                                                  generationConfig
                                                      .reasoningEffort
                                              ] ??
                                              generationConfig.reasoningEffort)
                                            : "模型默认"}
                                    </span>
                                    <ChromeIcon
                                        name="chevron-down"
                                        fallback={ChevronDown}
                                        size="1em"
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                </DropdownMenuTrigger>
                                <DropdownMenuContent
                                    className="ask-reasoning-menu"
                                    side="top"
                                    align="end"
                                    sideOffset={8}
                                    aria-label="推理强度"
                                >
                                    <DropdownMenuRadioGroup
                                        aria-label="推理强度"
                                        value={
                                            generationConfig.reasoningEffort ??
                                            "default"
                                        }
                                        onValueChange={(next) =>
                                            onChangeGenerationConfig({
                                                ...generationConfig,
                                                reasoningEffort:
                                                    availableReasoningLevels.find(
                                                        (level) =>
                                                            level === next,
                                                    ),
                                            })
                                        }
                                    >
                                        <DropdownMenuRadioItem
                                            value="default"
                                            closeOnClick
                                        >
                                            模型默认
                                        </DropdownMenuRadioItem>
                                        {availableReasoningLevels.map(
                                            (level) => (
                                                <DropdownMenuRadioItem
                                                    key={level}
                                                    value={level}
                                                    closeOnClick
                                                >
                                                    {REASONING_EFFORT_LABELS[
                                                        level
                                                    ] ?? level}
                                                </DropdownMenuRadioItem>
                                            ),
                                        )}
                                    </DropdownMenuRadioGroup>
                                </DropdownMenuContent>
                            </DropdownMenu>
                        )}

                        {/* Model Selector */}
                        <ModelSelector
                            models={modelOptions}
                            selected={selectedModelId}
                            onChange={onSelectModel}
                            source={session?.source}
                            automatic={session && session.automatic && session.choice.value.modelPk === null}
                            disabled={session?.choice.saving}
                            onAutomatic={session && (() => void session.choice.change({ ...session.choice.value, modelPk: null }))}
                            onManage={session?.manageModels}
                            align="end"
                        />
                        <span
                            className="ask-composer__toolbar-divider mx-1 h-3.5 w-px shrink-0 rounded-[var(--radius-pill)] bg-[var(--border)]"
                            aria-hidden="true"
                        />
                        <ThreadPrimitive.If running={false}>
                            <Tooltip>
                                {sendDisabled || hasPendingAttachments ? (
                                    sendTrigger
                                ) : (
                                    <ComposerPrimitive.Send asChild>
                                        {sendTrigger}
                                    </ComposerPrimitive.Send>
                                )}
                                <TooltipContent>{sendTooltip}</TooltipContent>
                            </Tooltip>
                        </ThreadPrimitive.If>

                        <ThreadPrimitive.If running>
                            <Tooltip>
                                <ComposerPrimitive.Cancel asChild>
                                    <TooltipTrigger
                                        render={
                                            <Button
                                                variant="default"
                                                size="icon"
                                                focusableWhenDisabled
                                                data-ask-action="stop"
                                                className="ask-composer__send-btn ask-composer__stop-btn"
                                                aria-label="停止生成"
                                            />
                                        }
                                    >
                                        <Square
                                            size="1em"
                                            fill="currentColor"
                                            className="ask-composer__stop-icon h-[11px] w-[11px]"
                                            aria-hidden="true"
                                        />
                                    </TooltipTrigger>
                                </ComposerPrimitive.Cancel>
                                <TooltipContent>停止生成</TooltipContent>
                            </Tooltip>
                        </ThreadPrimitive.If>
                    </div>
                </div>
            </ComposerPrimitive.Root>
            {session && <SessionToolPanel key={session.conversation?.id ?? "new"} session={session}
                active={panel} text={composerText} returnFocus={textareaRef} close={(toComposer) => {
                    setPanel(null);
                    if (!toComposer) toolsTrigger.current?.focus();
                }} />}
            {editor && session && !editingImage && <ComposerCommands editor={editor}
                onImage={!session.view.side && can("images", "send") ? (prompt) => session.openImage("generate", prompt) : undefined} />}
            {previewableImages.length > 0 && (
                <ImagePreviewDialog
                    open={previewInitialIndex >= 0}
                    onOpenChange={(nextOpen) => {
                        if (!nextOpen) setPreviewImageId(null);
                    }}
                    images={previewableImages}
                    initialIndex={Math.max(0, previewInitialIndex)}
                />
            )}
        </div>
    );
});
