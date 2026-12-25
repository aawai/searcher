import {
    createContext,
    memo,
    useCallback,
    useContext,
    useEffect,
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
    fetchMentionedNoteBodies,
    formatMentionedNotesMessage,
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
    mentionCommand?: { note: MentionedNoteItem; version: number };
}

const TOOL_OPTIONS: readonly {
    key: keyof ToolsConfig;
    id: string;
    label: string;
    capability?: "documents" | "webSearch";
}[] = [
    {
        key: "documents",
        id: "tool-documents",
        label: "搜索文档",
        capability: "documents",
    },
    { key: "apps", id: "tool-apps", label: "搜索应用" },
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
        s.attachment.content?.find((part) => part.type === "image")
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
            {isPreviewableImage
                ? (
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
                )
                : (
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
                    <ChromeIcon name="close" fallback={X} size="1em" className="icon-sm" aria-hidden="true" />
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
    mentionCommand,
}: SearcherComposerProps) {
    const activeModel = models.find((m) => m.id === selectedModelId);
    const supportsVision = activeModel?.supportsVision ?? false;
    const supportsTools = activeModel?.supportsTools ?? false;
    const nativeWebSearchMode = activeModel?.nativeWebSearchMode ?? "disabled";
    const hasNativeWebSearch = nativeWebSearchMode !== "disabled";
    const hasExternalWebSearch = capabilities?.tools.webSearch === true;
    const webSearchAvailable = (supportsTools && hasExternalWebSearch) ||
        hasNativeWebSearch;
    const showGeminiConflictHint = nativeWebSearchMode === "gemini_native" &&
        !hasExternalWebSearch &&
        Boolean(toolsConfig.webSearch) &&
        Boolean(toolsConfig.documents || toolsConfig.apps);
    const availableReasoningLevels = activeModel?.supportsReasoning
        ? (activeModel.reasoningEfforts ?? [])
        : [];

    const aui = useAui();
    const { attachmentError, clearAttachmentError, pendingAttachments } =
        useAttachmentError();
    const [isDraggingFiles, setIsDraggingFiles] = useState(false);
    const dragDepthRef = useRef(0);
    const containerRef = useRef<HTMLDivElement | null>(null);
    const [composerAnchorEl, setComposerAnchorEl] = useState<
        HTMLDivElement | null
    >(null);
    const setComposerContainerRef = useCallback(
        (node: HTMLDivElement | null) => {
            containerRef.current = node;
            setComposerAnchorEl(node);
        },
        [],
    );
    const textareaRef = useRef<HTMLTextAreaElement | null>(null);
    // @assistant-ui/react 0.15.45 gates mount autoFocus via
    // canTakeFocusOnRunStart, which skips focusing if WindowFrame landed on
    // its titlebar while the lazy Ask chunk was still suspended.
    useEffect(() => {
        const el = textareaRef.current;
        if (!el || el.disabled) return;
        const active = document.activeElement;
        const ownTitlebar = el.closest(".window-frame")?.querySelector(
            ".window-frame__titlebar",
        );
        if (
            !active || active === document.body ||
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
    const [mentionedNotes, setMentionedNotes] = useState<MentionedNoteItem[]>(
        [],
    );
    const [isResolvingMentions, setIsResolvingMentions] = useState(false);
    const [mentionError, setMentionError] = useState<string | null>(null);

    const lastDraftKeyRef = useRef(draftKey);
    useEffect(() => {
        if (draftKey === lastDraftKeyRef.current) return;
        lastDraftKeyRef.current = draftKey;
        dragDepthRef.current = 0;
        setIsDraggingFiles(false);
        setStickyExpanded(false);
        setIsMultiline(false);
        setMentionedNotes([]);
        setMentionError(null);
        setPreviewImageId(null);
    }, [draftKey]);

    const lastMentionVersionRef = useRef(0);
    useEffect(() => {
        if (
            !mentionCommand ||
            mentionCommand.version === lastMentionVersionRef.current
        ) return;
        lastMentionVersionRef.current = mentionCommand.version;
        setMentionError(null);
        setMentionedNotes((prev) => {
            if (prev.some((item) => item.id === mentionCommand.note.id)) {
                return prev;
            }
            if (prev.length >= MAX_MENTIONED_NOTES) return prev;
            return [...prev, mentionCommand.note];
        });
    }, [mentionCommand]);

    const isThreadRunning = useAuiState((s) => s.thread.isRunning);
    const composerText = useAuiState((s) => s.composer.text);
    const composerAttachments = useAuiState((s) => s.composer.attachments);
    const hasPendingAttachments = pendingAttachments.length > 0;
    const composerAttachmentCount = composerAttachments.length +
        pendingAttachments.length;
    const isComposerEmpty = composerText.trim().length === 0 &&
        composerAttachments.length === 0;

    const previewableImages = useMemo<ImagePreviewItem[]>(
        () =>
            composerAttachments.flatMap((att) => {
                if (att.status?.type === "incomplete") return [];
                const imgPart = att.content?.find((part) =>
                    part.type === "image"
                );
                if (!imgPart || imgPart.type !== "image" || !imgPart.image) {
                    return [];
                }
                return [{
                    id: att.id,
                    src: imgPart.image,
                    name: att.name || "图片",
                }];
            }),
        [composerAttachments],
    );
    const previewInitialIndex = previewImageId
        ? previewableImages.findIndex((item) => item.id === previewImageId)
        : -1;

    const handleToggleMentionedNote = useCallback((note: MentionedNoteItem) => {
        setMentionError(null);
        setMentionedNotes((prev) => {
            if (prev.some((item) => item.id === note.id)) {
                return prev.filter((item) => item.id !== note.id);
            }
            if (prev.length >= MAX_MENTIONED_NOTES) return prev;
            return [...prev, note];
        });
    }, []);

    const handleRemoveMentionedNote = useCallback((id: string) => {
        setMentionError(null);
        setMentionedNotes((prev) => prev.filter((item) => item.id !== id));
    }, []);

    const handleSendWithMentions = async () => {
        if (
            mentionedNotes.length === 0 || isResolvingMentions ||
            hasPendingAttachments || isThreadRunning || isComposerEmpty
        ) {
            return;
        }
        setIsResolvingMentions(true);
        setMentionError(null);
        try {
            const resolved = await fetchMentionedNoteBodies(mentionedNotes);
            const enriched = formatMentionedNotesMessage(
                resolved,
                composerText,
            );
            setMentionedNotes([]);
            aui.composer.setText(enriched);
            aui.composer.send();
        } catch (err: unknown) {
            setMentionError(
                err instanceof Error ? err.message : "读取文档失败，请重试",
            );
        } finally {
            setIsResolvingMentions(false);
        }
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

    const handleDrop = async (e: React.DragEvent) => {
        dragDepthRef.current = 0;
        setIsDraggingFiles(false);
        const files = e.dataTransfer?.files
            ? Array.from(e.dataTransfer.files)
            : [];
        if (files.length === 0) return;
        e.preventDefault();
        preloadDocumentParser();
        for (const file of files) {
            try {
                await aui.composer.addAttachment(file);
            } catch {
                // Handled via adapter onError
            }
        }
    };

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

    const activeTools = TOOL_OPTIONS.filter((opt) => {
        if (!toolsConfig[opt.key]) return false;
        if (opt.key === "webSearch") return webSearchAvailable;
        return supportsTools &&
            (!opt.capability || capabilities?.tools[opt.capability] !== false);
    });
    const hasError = Boolean(attachmentError || mentionError);

    const canFitInCompactSingleLine = useCallback((text: string): boolean | null => {
        if (text.length === 0) return true;
        if (text.includes("\n")) return false;
        const compactWidth = compactContentWidthRef.current;
        const el = textareaRef.current;
        if (compactWidth === null || compactWidth <= 0 || !el) return null;
        try {
            if (!measureCanvasRef.current && typeof document !== "undefined") {
                measureCanvasRef.current = document.createElement("canvas");
            }
            const ctx = measureCanvasRef.current?.getContext?.("2d");
            if (!ctx) return null;
            const style = globalThis.getComputedStyle?.(el);
            const font = style?.font && style.font.trim().length > 0
                ? style.font
                : `${style?.fontWeight || "400"} ${
                    style?.fontSize || "15px"
                } ${style?.fontFamily || "sans-serif"}`;
            ctx.font = font;
            const measuredWidth = ctx.measureText(text).width;
            return measuredWidth <= Math.max(0, compactWidth - 16);
        } catch {
            return null;
        }
    }, []);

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
            el.closest(".ask-composer-surface")?.getAttribute(
                "data-composer-compact",
            ) === "true";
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
        setIsMultiline((prev) =>
            detectMultilineByHeight({
                scrollHeight: el.scrollHeight,
                singleLineHeight,
                wasMultiline: prev,
                minHeight,
                lineHeight,
            })
        );
    }, [layoutMode, composerText]);

    useEffect(() => {
        measureMultiline();
    }, [measureMultiline]);

    useEffect(() => {
        const el = textareaRef.current;
        if (
            layoutMode !== "adaptive" || !el ||
            typeof ResizeObserver === "undefined"
        ) {
            return;
        }
        const observer = new ResizeObserver(() => measureMultiline());
        observer.observe(el);
        return () => observer.disconnect();
    }, [layoutMode, measureMultiline]);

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
        setStickyExpanded((prev) =>
            resolveNextWrapSticky({
                layoutMode,
                text: composerText,
                isMultiline,
                isFocused,
                fitsCompactSingleLine: !isFocused && prev
                    ? canFitInCompactSingleLine(composerText)
                    : null,
                wasSticky: prev,
            })
        );
    }, [
        layoutMode,
        composerText,
        isMultiline,
        isFocused,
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
        ? "文档解析中…"
        : isResolvingMentions
        ? "读取文档中…"
        : "发送（Enter）";
    const sendTrigger = (
        <TooltipTrigger
            render={
                <Button
                    type={mentionedNotes.length > 0 || hasPendingAttachments
                        ? "button"
                        : undefined}
                    variant="default"
                    size="icon"
                    focusableWhenDisabled
                    disabled={hasPendingAttachments
                        ? true
                        : mentionedNotes.length > 0
                        ? isResolvingMentions || isComposerEmpty
                        : undefined}
                    className="ask-composer__send-btn"
                    data-ask-action="send"
                    data-empty={isComposerEmpty ? "true" : undefined}
                    aria-label={sendTooltip}
                    onClick={mentionedNotes.length > 0 && !hasPendingAttachments
                        ? () => void handleSendWithMentions()
                        : undefined}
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
            <ComposerPrimitive.Root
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
                onDragEnter={handleDragEnter}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
                onSubmitCapture={(e) => {
                    if (hasPendingAttachments) {
                        e.preventDefault();
                        e.stopPropagation();
                        return;
                    }
                    if (mentionedNotes.length > 0) {
                        e.preventDefault();
                        e.stopPropagation();
                        void handleSendWithMentions();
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
                                {note.displayTitle}
                            </span>
                            <button
                                type="button"
                                className="ask-composer__note-chip-remove inline-flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-pill)] border-0 bg-transparent p-0 text-inherit"
                                aria-label={`移除引用文档：${note.displayTitle}`}
                                disabled={isResolvingMentions}
                                onClick={() =>
                                    handleRemoveMentionedNote(note.id)}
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
                {(attachmentError || mentionError) && (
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
                        <span className="ask-composer__attachment-error-msg min-w-0 flex-1 [overflow-wrap:anywhere]">
                            {attachmentError || mentionError}
                        </span>
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            onClick={() => {
                                clearAttachmentError();
                                setMentionError(null);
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
                    ref={textareaRef}
                    placeholder={isCompact ? "继续提问…" : "输入问题…"}
                    className="ask-composer__textarea m-0 block max-h-[200px] min-h-12 w-full resize-none overflow-y-auto border-0 bg-transparent px-1.5 pt-1 pb-2 font-[inherit] text-[0.9375rem] leading-[1.55] text-[var(--foreground)] caret-[var(--accent)] outline-none placeholder:text-[var(--muted)]"
                    rows={1}
                    autoFocus
                    aria-label="向 AI 提问"
                    onKeyDownCapture={(e) => {
                        if (
                            (hasPendingAttachments || mentionedNotes.length > 0) &&
                            e.key === "Enter" &&
                            !e.shiftKey &&
                            !e.nativeEvent.isComposing &&
                            e.keyCode !== 229
                        ) {
                            e.preventDefault();
                            e.stopPropagation();
                            if (!hasPendingAttachments) {
                                void handleSendWithMentions();
                            }
                        }
                    }}
                />

                {/* Bottom Controls Bar */}
                <div className="ask-composer__toolbar flex items-center justify-between gap-2 pt-0.5">
                    <div className="ask-composer__tools-left flex shrink-0 items-center gap-1">
                        {/* Assistant-UI Add Attachment Button */}
                        <Tooltip>
                            <ComposerPrimitive.AddAttachment asChild>
                                <TooltipTrigger
                                    render={
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon"
                                            className="ask-composer__icon-btn"
                                            onClick={() =>
                                                preloadDocumentParser()}
                                            aria-label={supportsVision
                                                ? "添加图片或文件"
                                                : "添加文件"}
                                        />
                                    }
                                >
                                    <ChromeIcon
                                        name="paperclip"
                                        fallback={Paperclip}
                                        size="1em"
                                        className="icon-md"
                                        aria-hidden="true"
                                    />
                                </TooltipTrigger>
                            </ComposerPrimitive.AddAttachment>
                            <TooltipContent>
                                {supportsVision
                                    ? "添加图片或文件"
                                    : "添加文件"}
                            </TooltipContent>
                        </Tooltip>

                        {/* Explicit @Note Mention Picker */}
                        <NoteMentionPicker
                            selectedNotes={mentionedNotes}
                            onToggleNote={handleToggleMentionedNote}
                            disabled={isResolvingMentions}
                            popoverAnchor={composerAnchorEl}
                        />

                        {/* Low-frequency controls in one shared settings panel */}
                        <Popover>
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
                                                    data-ask-action="settings"
                                                    data-tools-active={activeTools
                                                            .length > 0
                                                        ? "true"
                                                        : undefined}
                                                    aria-label={activeTools
                                                            .length > 0
                                                        ? `更多设置（已启用：${
                                                            activeTools.map((
                                                                t,
                                                            ) => t.label).join(
                                                                "、",
                                                            )
                                                        }）`
                                                        : "更多设置（推理、搜索与生成）"}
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
                                        ? `更多设置 · 已启用：${
                                            activeTools.map((t) => t.label)
                                                .join("、")
                                        }`
                                        : "更多设置"}
                                </TooltipContent>
                            </Tooltip>
                            <PopoverContent
                                side="top"
                                align="start"
                                sideOffset={8}
                                collisionPadding={12}
                                anchor={composerAnchorEl ?? undefined}
                                className="ask-composer__settings-panel flex flex-col gap-3 overflow-y-auto overscroll-contain"
                                data-compact-composer={isCompact
                                    ? "true"
                                    : undefined}
                                aria-label="问答设置"
                            >
                                <section className="ask-composer__tools-panel">
                                    <h3 className="m-0 mb-1 text-[length:var(--font-body-size)] leading-[var(--font-body-line-height)] font-semibold">
                                        扩展检索
                                    </h3>
                                    {!supportsTools && !hasNativeWebSearch && (
                                        <p
                                            className="ask-composer__tools-unavailable m-0 mb-2 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]"
                                            role="status"
                                        >
                                            当前模型不支持工具
                                        </p>
                                    )}
                                    <div className="ask-composer__tool-options flex flex-col">
                                        {TOOL_OPTIONS.map((opt) => {
                                            const isWebSearch = opt.key ===
                                                "webSearch";
                                            const unconfigured = isWebSearch
                                                ? !webSearchAvailable
                                                : opt.capability !==
                                                        undefined &&
                                                    capabilities?.tools[
                                                            opt.capability
                                                        ] === false;
                                            const optionDisabled = isWebSearch
                                                ? !webSearchAvailable
                                                : !supportsTools ||
                                                    unconfigured;
                                            const toolNote = isWebSearch
                                                ? !webSearchAvailable
                                                    ? "未配置"
                                                    : null
                                                : unconfigured
                                                ? "未配置"
                                                : null;
                                            return (
                                                <div
                                                    key={opt.key}
                                                    className="ask-composer__tool-option flex min-h-[var(--control-height)] items-center justify-between gap-3"
                                                >
                                                    {opt.capability
                                                        ? (
                                                            <div className="ask-composer__tool-label flex min-w-0 flex-1 flex-col">
                                                                <label
                                                                    htmlFor={opt
                                                                        .id}
                                                                >
                                                                    {opt.label}
                                                                </label>
                                                                {toolNote &&
                                                                    (
                                                                        <span className="ask-composer__tool-note text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]">
                                                                            {toolNote}
                                                                        </span>
                                                                    )}
                                                            </div>
                                                        )
                                                        : (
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
                                                        disabled={optionDisabled}
                                                        checked={!optionDisabled &&
                                                            Boolean(
                                                                toolsConfig[
                                                                    opt.key
                                                                ],
                                                            )}
                                                        onCheckedChange={(
                                                            checked,
                                                        ) => onChangeToolsConfig(
                                                            {
                                                                ...toolsConfig,
                                                                [opt.key]:
                                                                    checked,
                                                            },
                                                        )}
                                                    />
                                                </div>
                                            );
                                        })}
                                    </div>
                                    {showGeminiConflictHint && (
                                        <p
                                            className="ask-composer__tools-unavailable m-0 mb-2 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]"
                                            role="status"
                                        >
                                            Gemini 原生联网与本地工具冲突，本次仅联网搜索
                                        </p>
                                    )}
                                </section>

                                <ReasoningSelector
                                    className="ask-composer__popover-reasoning"
                                    model={activeModel}
                                    value={generationConfig.reasoningEffort}
                                    onChange={(reasoningEffort) =>
                                        onChangeGenerationConfig({
                                            ...generationConfig,
                                            reasoningEffort,
                                        })}
                                />
                                <GenerationSettings
                                    config={generationConfig}
                                    onChange={onChangeGenerationConfig}
                                    model={activeModel}
                                    isReasoningStrict={activeModel
                                        ?.isReasoningStrict}
                                    onSaveDefault={onSaveDefaultGenerationConfig}
                                    onResetDefault={onResetDefaultGenerationConfig}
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
                                        aria-label={`关闭${tool.label}`}
                                        onClick={() =>
                                            onChangeToolsConfig({
                                                ...toolsConfig,
                                                [tool.key]: false,
                                            })}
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
                                                generationConfig
                                                    .reasoningEffort)
                                            : "默认"}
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
                                    side="top"
                                    align="end"
                                    sideOffset={8}
                                    aria-label="推理强度"
                                >
                                    <DropdownMenuRadioGroup
                                        aria-label="推理强度"
                                        value={generationConfig
                                            .reasoningEffort ?? "default"}
                                        onValueChange={(next) =>
                                            onChangeGenerationConfig({
                                                ...generationConfig,
                                                reasoningEffort:
                                                    availableReasoningLevels
                                                        .find(
                                                            (level) =>
                                                                level === next,
                                                        ),
                                            })}
                                    >
                                        <DropdownMenuRadioItem
                                            value="default"
                                            closeOnClick
                                        >
                                            默认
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
                            align="end"
                        />
                        <span
                            className="ask-composer__toolbar-divider mx-1 h-3.5 w-px shrink-0 rounded-[var(--radius-pill)] bg-[var(--border)]"
                            aria-hidden="true"
                        />
                        <ThreadPrimitive.If running={false}>
                            <Tooltip>
                                {mentionedNotes.length > 0 ||
                                        hasPendingAttachments
                                    ? sendTrigger
                                    : (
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
