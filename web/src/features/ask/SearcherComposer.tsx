import { useRef, useState } from "react";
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
import type { AiModelDto } from "../../../../src/features/ai/types.ts";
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
interface SearcherComposerProps {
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
}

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
}: SearcherComposerProps) {
    const activeModel = models.find((m) => m.id === selectedModelId);
    const supportsVision = activeModel?.supportsVision ?? false;
    const supportsTools = activeModel?.supportsTools ?? false;
    const availableReasoningLevels = activeModel?.supportsReasoning
        ? (activeModel.reasoningEfforts ?? [])
        : [];

    const aui = useAui();
    const { attachmentError, clearAttachmentError } = useAttachmentError();
    const [isDraggingFiles, setIsDraggingFiles] = useState(false);
    const dragDepthRef = useRef(0);
    const [mentionedNotes, setMentionedNotes] = useState<MentionedNoteItem[]>(
        [],
    );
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
                err instanceof Error
                    ? err.message
                    : "读取引用笔记失败，请重试",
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

    const activeTools: Array<{
        key: "documents" | "apps" | "webSearch";
        label: string;
    }> = [];
    if (
        supportsTools && toolsConfig.documents &&
        capabilities?.tools.documents !== false
    ) {
        activeTools.push({ key: "documents", label: "搜索笔记" });
    }
    if (supportsTools && toolsConfig.apps) {
        activeTools.push({ key: "apps", label: "搜索应用" });
    }
    if (
        supportsTools && toolsConfig.webSearch &&
        capabilities?.tools.webSearch !== false
    ) {
        activeTools.push({ key: "webSearch", label: "联网搜索" });
    }
    return (
        <div className="ask-composer-container">
            <ComposerPrimitive.Root
                className="ask-composer-surface"
                data-dragging={isDraggingFiles ? "true" : undefined}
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
                {activeTools.length > 0 && (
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
                    placeholder="输入问题…"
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
                                    ? "添加图片或文件（支持拖拽）"
                                    : "添加文件（支持拖拽）"}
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
                                                    aria-label="更多设置（推理、搜索与生成）"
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
                                </TooltipTrigger>
                                <TooltipContent>更多设置</TooltipContent>
                            </Tooltip>
                            <PopoverContent
                                side="top"
                                align="start"
                                sideOffset={8}
                                className="ask-composer__settings-panel"
                                aria-label="问答设置"
                            >
                                <section className="ask-composer__tools-panel">
                                    <h3>扩展检索</h3>
                                    {!supportsTools && (
                                        <p
                                            className="ask-composer__tools-unavailable"
                                            role="status"
                                        >
                                            当前模型不支持检索工具，切换模型后可用。
                                        </p>
                                    )}
                                    <div className="ask-composer__tool-options">
                                        <div className="ask-composer__tool-option">
                                            <div className="ask-composer__tool-label">
                                                <label htmlFor="tool-documents">
                                                    搜索笔记
                                                </label>
                                                {capabilities?.tools
                                                            .documents ===
                                                        false && (
                                                    <span className="ask-composer__tool-note">
                                                        未配置
                                                    </span>
                                                )}
                                            </div>
                                            <Switch
                                                id="tool-documents"
                                                aria-label="搜索笔记"
                                                size="sm"
                                                disabled={!supportsTools ||
                                                    capabilities?.tools
                                                            .documents ===
                                                        false}
                                                checked={Boolean(
                                                    toolsConfig.documents,
                                                )}
                                                onCheckedChange={(checked) =>
                                                    onChangeToolsConfig({
                                                        ...toolsConfig,
                                                        documents: checked,
                                                    })}
                                            />
                                        </div>

                                        <div className="ask-composer__tool-option">
                                            <label htmlFor="tool-apps">
                                                搜索应用
                                            </label>
                                            <Switch
                                                id="tool-apps"
                                                aria-label="搜索应用"
                                                size="sm"
                                                disabled={!supportsTools}
                                                checked={Boolean(
                                                    toolsConfig.apps,
                                                )}
                                                onCheckedChange={(checked) =>
                                                    onChangeToolsConfig({
                                                        ...toolsConfig,
                                                        apps: checked,
                                                    })}
                                            />
                                        </div>

                                        <div className="ask-composer__tool-option">
                                            <div className="ask-composer__tool-label">
                                                <label htmlFor="tool-web">
                                                    联网搜索
                                                </label>
                                                {capabilities?.tools
                                                            .webSearch ===
                                                        false && (
                                                    <span className="ask-composer__tool-note">
                                                        未配置
                                                    </span>
                                                )}
                                            </div>
                                            <Switch
                                                id="tool-web"
                                                aria-label="联网搜索"
                                                size="sm"
                                                disabled={!supportsTools ||
                                                    capabilities?.tools
                                                            .webSearch ===
                                                        false}
                                                checked={Boolean(
                                                    toolsConfig.webSearch,
                                                )}
                                                onCheckedChange={(checked) =>
                                                    onChangeToolsConfig({
                                                        ...toolsConfig,
                                                        webSearch: checked,
                                                    })}
                                            />
                                        </div>
                                    </div>
                                </section>

                                <ReasoningSelector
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
                                    title="切换推理强度"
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
                                    ? (
                                        <TooltipTrigger
                                            render={
                                                <Button
                                                    type="button"
                                                    variant="default"
                                                    size="icon"
                                                    disabled={isResolvingMentions ||
                                                        isComposerEmpty}
                                                    className="ask-composer__send-btn"
                                                    data-empty={isComposerEmpty
                                                        ? "true"
                                                        : undefined}
                                                    aria-label={isResolvingMentions
                                                        ? "正在读取引用笔记…"
                                                        : "发送（Enter）"}
                                                    onClick={() =>
                                                        void handleSendWithMentions()}
                                                />
                                            }
                                        >
                                            <ArrowUp
                                                size="1em"
                                                className="icon-md"
                                                aria-hidden="true"
                                            />
                                        </TooltipTrigger>
                                    )
                                    : (
                                        <ComposerPrimitive.Send asChild>
                                            <TooltipTrigger
                                                render={
                                                    <Button
                                                        variant="default"
                                                        size="icon"
                                                        className="ask-composer__send-btn"
                                                        data-empty={isComposerEmpty
                                                            ? "true"
                                                            : undefined}
                                                        aria-label="发送（Enter）"
                                                    />
                                                }
                                            >
                                                <ArrowUp
                                                    size="1em"
                                                    className="icon-md"
                                                    aria-hidden="true"
                                                />
                                            </TooltipTrigger>
                                        </ComposerPrimitive.Send>
                                    )}
                                <TooltipContent>
                                    {isResolvingMentions
                                        ? "正在读取引用笔记…"
                                        : "发送（Enter）"}
                                </TooltipContent>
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
