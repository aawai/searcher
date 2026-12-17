import { useCallback, useEffect, useRef, useState } from "react";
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
    shouldExpandComposer,
} from "./composer-layout.ts";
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
        label: "搜索笔记",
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
    const image = useAuiState((s) =>
        s.attachment.content?.find((part) => part.type === "image")
    );
    const status = useAuiState((s) => s.attachment.status);
    const isError = status?.type === "incomplete";

    return (
        <AttachmentPrimitive.Root
            className={`ask-composer__attachment-chip ${
                isError ? "is-error" : ""
            }`}
        >
            {image?.type === "image" && (
                <img
                    src={image.image}
                    alt="图片附件预览"
                    width={20}
                    height={20}
                    className="ask-attachment-preview"
                />
            )}
            {isError && (
                <AlertCircle
                    size="1em"
                    className="icon-sm"
                    aria-hidden="true"
                />
            )}
            <span className="ask-composer__attachment-name">
                <AttachmentPrimitive.Name />
            </span>
            <AttachmentPrimitive.Remove asChild>
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="ask-composer__attachment-remove"
                    aria-label="移除附件"
                >
                    <X size="1em" className="icon-sm" aria-hidden="true" />
                </Button>
            </AttachmentPrimitive.Remove>
        </AttachmentPrimitive.Root>
    );
}

export function SearcherComposer({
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
    const { attachmentError, clearAttachmentError } = useAttachmentError();
    const [isDraggingFiles, setIsDraggingFiles] = useState(false);
    const dragDepthRef = useRef(0);
    const textareaRef = useRef<HTMLTextAreaElement | null>(null);
    const [isFocused, setIsFocused] = useState(false);
    const [isMultiline, setIsMultiline] = useState(false);
    const [stickyExpanded, setStickyExpanded] = useState(false);
    const [mentionedNotes, setMentionedNotes] = useState<MentionedNoteItem[]>(
        [],
    );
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
    const [isResolvingMentions, setIsResolvingMentions] = useState(false);
    const [mentionError, setMentionError] = useState<string | null>(null);
    const isThreadRunning = useAuiState((s) => s.thread.isRunning);
    const composerText = useAuiState((s) => s.composer.text);
    const composerAttachmentCount = useAuiState((s) =>
        s.composer.attachments.length
    );
    const isComposerEmpty = composerText.trim().length === 0 &&
        composerAttachmentCount === 0;

    const handleToggleMentionedNote = (note: MentionedNoteItem) => {
        setMentionError(null);
        setMentionedNotes((prev) => {
            if (prev.some((item) => item.id === note.id)) {
                return prev.filter((item) => item.id !== note.id);
            }
            if (prev.length >= MAX_MENTIONED_NOTES) return prev;
            return [...prev, note];
        });
    };

    const handleRemoveMentionedNote = (id: string) => {
        setMentionError(null);
        setMentionedNotes((prev) => prev.filter((item) => item.id !== id));
    };

    const handleSendWithMentions = async () => {
        if (
            mentionedNotes.length === 0 || isResolvingMentions ||
            isThreadRunning || isComposerEmpty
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
                err instanceof Error ? err.message : "读取笔记失败，请重试",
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
        for (const file of files) {
            try {
                await aui.composer.addAttachment(file);
            } catch {
                // Handled via adapter onError
            }
        }
    };

    const activeTools = TOOL_OPTIONS.filter((opt) => {
        if (!toolsConfig[opt.key]) return false;
        if (opt.key === "webSearch") return webSearchAvailable;
        return supportsTools &&
            (!opt.capability || capabilities?.tools[opt.capability] !== false);
    });
    const hasError = Boolean(attachmentError || mentionError);

    const measureMultiline = useCallback(() => {
        if (layoutMode !== "adaptive") return;
        const el = textareaRef.current;
        if (!el || composerText.length === 0) {
            setIsMultiline(false);
            return;
        }
        const style = globalThis.getComputedStyle?.(el);
        const lineHeight = style ? parseFloat(style.lineHeight) || 24 : 24;
        const paddingY = style
            ? (parseFloat(style.paddingTop) || 0) +
                (parseFloat(style.paddingBottom) || 0)
            : 8;
        const singleLineHeight = lineHeight + paddingY;
        setIsMultiline((prev) =>
            detectMultilineByHeight({
                scrollHeight: el.scrollHeight,
                singleLineHeight,
                wasMultiline: prev,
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

    const expandedWithoutSticky = shouldExpandComposer({
        layoutMode,
        text: composerText,
        isMultiline,
        attachmentCount: composerAttachmentCount,
        mentionedNoteCount: mentionedNotes.length,
        activeToolCount: activeTools.length,
        isDraggingFiles,
        hasError,
        stickyExpanded: false,
    });

    useEffect(() => {
        if (layoutMode !== "adaptive") {
            setStickyExpanded(false);
            return;
        }
        if (expandedWithoutSticky && isFocused && !isComposerEmpty) {
            setStickyExpanded(true);
            return;
        }
        if (isComposerEmpty && (!isFocused || isThreadRunning)) {
            setStickyExpanded(false);
            setIsMultiline(false);
        }
    }, [
        layoutMode,
        expandedWithoutSticky,
        isFocused,
        isComposerEmpty,
        isThreadRunning,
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
    const sendTooltip = isResolvingMentions ? "读取笔记中…" : "发送（Enter）";
    const sendTrigger = (
        <TooltipTrigger
            render={
                <Button
                    type={mentionedNotes.length > 0 ? "button" : undefined}
                    variant="default"
                    size="icon"
                    disabled={mentionedNotes.length > 0
                        ? isResolvingMentions || isComposerEmpty
                        : undefined}
                    className="ask-composer__send-btn"
                    data-empty={isComposerEmpty ? "true" : undefined}
                    aria-label={mentionedNotes.length > 0
                        ? sendTooltip
                        : "发送（Enter）"}
                    onClick={mentionedNotes.length > 0
                        ? () => void handleSendWithMentions()
                        : undefined}
                />
            }
        >
            <ArrowUp size="1em" className="icon-md" aria-hidden="true" />
        </TooltipTrigger>
    );
    return (
        <div className="ask-composer-container">
            <ComposerPrimitive.Root
                className="ask-composer-surface"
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
                    if (mentionedNotes.length > 0) {
                        e.preventDefault();
                        e.stopPropagation();
                        void handleSendWithMentions();
                    }
                }}
            >
                {isDraggingFiles && (
                    <div
                        className="ask-composer__drop-hint"
                        aria-hidden="true"
                    >
                        释放以添加附件
                    </div>
                )}
                {/* Assistant-UI Attachments Preview */}
                <div className="ask-composer__attachments-bar">
                    <ComposerPrimitive.Attachments
                        components={{
                            Attachment: ComposerAttachmentChip,
                        }}
                    />
                </div>
                {mentionedNotes.length > 0 && (
                    <div
                        className="ask-composer__mentioned-notes"
                        role="group"
                        aria-label="已引用的笔记"
                    >
                        {mentionedNotes.map((note) => (
                            <span
                                key={note.id}
                                className="ask-composer__note-chip"
                            >
                                <FileText
                                    size="1em"
                                    className="icon-sm"
                                    aria-hidden="true"
                                />
                                <span className="ask-composer__note-chip-title">
                                    {note.displayTitle}
                                </span>
                                <button
                                    type="button"
                                    className="ask-composer__note-chip-remove"
                                    aria-label={`移除引用笔记：${note.displayTitle}`}
                                    disabled={isResolvingMentions}
                                    onClick={() =>
                                        handleRemoveMentionedNote(note.id)}
                                >
                                    <X
                                        size="1em"
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                </button>
                            </span>
                        ))}
                    </div>
                )}
                {!isCompact && activeTools.length > 0 && (
                    <div
                        className="ask-composer__active-tools"
                        role="group"
                        aria-label="已启用的检索工具"
                    >
                        {activeTools.map((tool) => (
                            <button
                                key={tool.key}
                                type="button"
                                className="ask-composer__tool-chip"
                                aria-label={`关闭${tool.label}`}
                                onClick={() =>
                                    onChangeToolsConfig({
                                        ...toolsConfig,
                                        [tool.key]: false,
                                    })}
                            >
                                <span>{tool.label}</span>
                                <X
                                    size="1em"
                                    className="icon-sm"
                                    aria-hidden="true"
                                />
                            </button>
                        ))}
                    </div>
                )}

                {/* User-Visible Attachment / Mention Error Banner */}
                {(attachmentError || mentionError) && (
                    <div
                        role="alert"
                        className="ask-composer__attachment-error"
                    >
                        <AlertCircle
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                        <span className="ask-composer__attachment-error-msg">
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
                            className="ask-composer__attachment-error-close"
                            aria-label="关闭错误提示"
                        >
                            <X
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
                    className="ask-composer__textarea"
                    rows={1}
                    autoFocus
                    aria-label="向 AI 提问"
                    onKeyDownCapture={(e) => {
                        if (
                            mentionedNotes.length > 0 &&
                            e.key === "Enter" &&
                            !e.shiftKey &&
                            !e.nativeEvent.isComposing &&
                            e.keyCode !== 229
                        ) {
                            e.preventDefault();
                            e.stopPropagation();
                            void handleSendWithMentions();
                        }
                    }}
                />

                {/* Bottom Controls Bar */}
                <div className="ask-composer__toolbar">
                    <div className="ask-composer__tools-left">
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
                                            aria-label={supportsVision
                                                ? "添加图片或文件"
                                                : "添加文件"}
                                        />
                                    }
                                >
                                    <Paperclip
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
                                    <SlidersHorizontal
                                        size="1em"
                                        className="icon-md"
                                        aria-hidden="true"
                                    />
                                    {isCompact && activeTools.length > 0 && (
                                        <span
                                            className="ask-composer__tools-dot"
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
                                className="ask-composer__settings-panel"
                                data-compact-composer={isCompact
                                    ? "true"
                                    : undefined}
                                aria-label="问答设置"
                            >
                                <section className="ask-composer__tools-panel">
                                    <h3>扩展检索</h3>
                                    {!supportsTools && !hasNativeWebSearch && (
                                        <p
                                            className="ask-composer__tools-unavailable"
                                            role="status"
                                        >
                                            当前模型不支持工具
                                        </p>
                                    )}
                                    <div className="ask-composer__tool-options">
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
                                                    className="ask-composer__tool-option"
                                                >
                                                    {opt.capability
                                                        ? (
                                                            <div className="ask-composer__tool-label">
                                                                <label
                                                                    htmlFor={opt
                                                                        .id}
                                                                >
                                                                    {opt.label}
                                                                </label>
                                                                {toolNote &&
                                                                    (
                                                                        <span className="ask-composer__tool-note">
                                                                            {toolNote}
                                                                        </span>
                                                                    )}
                                                            </div>
                                                        )
                                                        : (
                                                            <label
                                                                htmlFor={opt.id}
                                                            >
                                                                {opt.label}
                                                            </label>
                                                        )}
                                                    <Switch
                                                        id={opt.id}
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
                                            className="ask-composer__tools-unavailable"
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
                    </div>
                    <div className="ask-composer__tools-right">
                        {/* Quick reasoning effort switcher (desktop/tablet) */}
                        {availableReasoningLevels.length > 0 && (
                            <DropdownMenu>
                                <DropdownMenuTrigger
                                    className="model-pill model-trigger ask-composer__reasoning-trigger"
                                    aria-label="切换推理强度"
                                    title="推理强度"
                                >
                                    <Sparkles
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
                                    <ChevronDown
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
                            className="ask-composer__toolbar-divider"
                            aria-hidden="true"
                        />
                        <ThreadPrimitive.If running={false}>
                            <Tooltip>
                                {mentionedNotes.length > 0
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
                                                className="ask-composer__send-btn ask-composer__stop-btn"
                                                aria-label="停止生成"
                                            />
                                        }
                                    >
                                        <Square
                                            size="1em"
                                            fill="currentColor"
                                            className="ask-composer__stop-icon"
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
        </div>
    );
}
