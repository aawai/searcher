import { Popover, PopoverContent, PopoverTitle } from "@ui-sdk/react/popover";
import {
    type FormEvent,
    type RefObject,
    useCallback,
    useEffect,
    useId,
    useRef,
    useState,
} from "react";
import {
    AlertCircle,
    Check,
    Copy,
    CornerDownLeft,
    Replace,
    Sparkles,
    Square,
    X,
} from "lucide-react";
import type { AiModelDto } from "../../../../src/features/ai/types.ts";
import { Button } from "../../components/ui/button.tsx";
import { Input } from "../../components/ui/input.tsx";
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from "../../components/ui/tooltip.tsx";
import { useEscapeLayer } from "../../components/ui/escape-layer-stack.tsx";
import { parseSseBlock } from "../ask/useAskStream.ts";
import { useAiModels } from "../omnibox/useAiModels.ts";

// Exception (Bundler-only asset):
// CSS module import is bundled by Vite for browsers but not supported in Deno test runner.
if (typeof Deno === "undefined") {
    void import("./editor-ai-assist.css");
}

export type EditorAiPresetId = "summarize" | "polish" | "expand" | "translate";

export interface EditorAiPreset {
    id: EditorAiPresetId;
    label: string;
    instruction: string;
}

export const EDITOR_AI_PRESETS: readonly EditorAiPreset[] = [
    {
        id: "summarize",
        label: "总结",
        instruction: "请提炼以下内容的核心要点，输出简洁清晰的 Markdown 摘要。",
    },
    {
        id: "polish",
        label: "润色",
        instruction:
            "请在不改变原意的前提下润色以下文字，使其表达更自然、流畅、专业，直接输出修改后的正文。",
    },
    {
        id: "expand",
        label: "扩写",
        instruction:
            "请在保持原有逻辑和语气的前提下适度扩写以下内容，补充细节与清晰度，直接输出扩写后的正文。",
    },
    {
        id: "translate",
        label: "翻译",
        instruction:
            "请将以下内容在中英文之间互译（中文译为地道英文，英文或其他语言译为流畅中文），直接输出译文。",
    },
];

export const EDITOR_AI_SYSTEM_INSTRUCTION =
    "你是笔记编辑器内的写作助手。请直接输出可直接插入或替换到 Markdown 笔记中的内容，避免多余的寒暄或元解释。";

export const MAX_EDITOR_AI_CONTEXT_CHARS = 6_000;

export interface EditorAiContext {
    /** Selected text when user has an active selection; empty string otherwise. */
    selectedText: string;
    /** Display title of the current note. */
    noteTitle: string;
    /** Full Markdown body of the current note (used as fallback when no selection). */
    noteBody: string;
}

export type StreamFetchFn = (
    input: RequestInfo | URL,
    init?: RequestInit,
) => Promise<Response>;

export function pickDefaultAiModel(
    models: readonly AiModelDto[],
): AiModelDto | null {
    return models.find((m) => m.isDefault) ?? models[0] ?? null;
}

export function buildEditorAiPrompt(
    instruction: string,
    context: EditorAiContext,
    maxContextChars = MAX_EDITOR_AI_CONTEXT_CHARS,
): string {
    const cleanInstruction = instruction.trim();
    const hasSelection = context.selectedText.trim().length > 0;
    const rawSource = (hasSelection ? context.selectedText : context.noteBody)
        .trim();
    const title = context.noteTitle || "无标题笔记";
    if (!rawSource) {
        return `${cleanInstruction}\n\n（当前笔记暂无正文，标题：${title}）`;
    }
    const truncated = rawSource.length > maxContextChars;
    const source = truncated ? rawSource.slice(0, maxContextChars) : rawSource;
    const scopeLabel = hasSelection ? "选区文本" : `当前笔记「${title}」`;
    const suffix = truncated
        ? `\n[内容已截断，仅包含前 ${maxContextChars} 字符]`
        : "";
    return `${cleanInstruction}\n\n以下是${scopeLabel}：\n\n${source}${suffix}`;
}

function extractSseError(data: unknown): string {
    if (typeof data === "string") return data;
    if (data && typeof data === "object") {
        const record = data as Record<string, unknown>;
        if (typeof record.message === "string") return record.message;
        if (typeof record.error === "string") return record.error;
    }
    return "AI 生成失败，请重试。";
}

function releaseTemporaryConversation(
    conversationId: string,
    leaseId: string | undefined,
    fetchFn: StreamFetchFn,
): void {
    try {
        void fetchFn(
            `/api/ai/conversations/${
                encodeURIComponent(conversationId)
            }/temporary`,
            {
                method: "DELETE",
                headers: leaseId
                    ? { "X-Searcher-Temporary-Lease": leaseId }
                    : {},
                credentials: "same-origin",
                keepalive: true,
            },
        ).catch(() => {});
    } catch {
        // Best-effort cleanup; server lease expiry handles fallback.
    }
}

function useResolvedAiModels(
    signedIn: boolean,
    modelsOverride?: readonly AiModelDto[],
): readonly AiModelDto[] {
    const fetched = useAiModels(signedIn && modelsOverride === undefined);
    return modelsOverride ?? fetched;
}

export interface EditorAiAssistTriggerProps {
    buttonRef?: RefObject<HTMLButtonElement | null>;
    signedIn: boolean;
    open: boolean;
    onOpen: () => void;
    modelsOverride?: readonly AiModelDto[];
}

/** Lightweight header button shown only when at least one usable AI model exists. */
export function EditorAiAssistTrigger({
    buttonRef,
    signedIn,
    open,
    onOpen,
    modelsOverride,
}: EditorAiAssistTriggerProps) {
    const models = useResolvedAiModels(signedIn, modelsOverride);
    if (models.length === 0) return null;

    return (
        <Tooltip>
            <TooltipTrigger
                render={
                    <Button
                        ref={buttonRef}
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="editor-ai-assist__trigger"
                        aria-label="AI 写作辅助"
                        aria-pressed={open}
                        onClick={onOpen}
                    />
                }
            >
                <Sparkles size="1em" className="icon-sm" aria-hidden="true" />
            </TooltipTrigger>
            <TooltipContent>AI 辅助</TooltipContent>
        </Tooltip>
    );
}

export interface EditorAiAssistPanelProps {
    open: boolean;
    anchorRef?: RefObject<HTMLElement | null>;
    onClose: () => void;
    context: EditorAiContext;
    editorOwner?: string;
    signedIn?: boolean;
    modelsOverride?: readonly AiModelDto[];
    fetchFn?: StreamFetchFn;
    onAppendToEnd: (text: string) => void;
    onReplaceSelection: (text: string) => void;
}

/**
 * Floating AI writing assist panel with streaming preview and explicit
 * user-confirmed actions (replace selection / append to end / copy).
 */
export function EditorAiAssistPanel({
    open,
    anchorRef,
    onClose,
    context,
    editorOwner,
    signedIn = true,
    modelsOverride,
    fetchFn = globalThis.fetch.bind(globalThis),
    onAppendToEnd,
    onReplaceSelection,
}: EditorAiAssistPanelProps) {
    const activeModel = pickDefaultAiModel(
        useResolvedAiModels(signedIn, modelsOverride),
    );
    const [customInstruction, setCustomInstruction] = useState("");
    const [output, setOutput] = useState("");
    const [isStreaming, setIsStreaming] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [copied, setCopied] = useState(false);
    const [activeLabel, setActiveLabel] = useState<string | null>(null);

    const inputId = useId();
    const customInputRef = useRef<HTMLInputElement | null>(null);
    const abortRef = useRef<AbortController | null>(null);
    const tempLeaseRef = useRef<
        { conversationId: string; leaseId?: string } | null
    >(null);

    const cleanupTempConversation = useCallback(() => {
        const current = tempLeaseRef.current;
        tempLeaseRef.current = null;
        if (current) {
            releaseTemporaryConversation(
                current.conversationId,
                current.leaseId,
                fetchFn,
            );
        }
    }, [fetchFn]);

    const stopStream = useCallback(() => {
        abortRef.current?.abort();
        abortRef.current = null;
        setIsStreaming(false);
    }, []);

    const handleClose = useCallback(() => {
        stopStream();
        cleanupTempConversation();
        setError(null);
        setOutput("");
        setActiveLabel(null);
        setCopied(false);
        onClose();
    }, [stopStream, cleanupTempConversation, onClose]);

    useEscapeLayer(open, handleClose, "overlay");

    useEffect(() => {
        if (!open || !activeModel) return;
        const focusInput = () => {
            const input = customInputRef.current;
            if (input && document.activeElement !== input) {
                input.focus();
            }
        };
        focusInput();
        const timer = setTimeout(focusInput, 0);
        return () => clearTimeout(timer);
    }, [open, activeModel]);

    useEffect(() => () => {
        abortRef.current?.abort();
        cleanupTempConversation();
    }, [cleanupTempConversation]);

    const hasSelection = context.selectedText.trim().length > 0;

    const runInstruction = useCallback(
        async (instruction: string, label: string) => {
            if (!activeModel) {
                setError("暂无可用的 AI 模型，请先在设置中配置。");
                return;
            }
            const trimmed = instruction.trim();
            if (!trimmed) return;

            stopStream();
            cleanupTempConversation();

            const controller = new AbortController();
            abortRef.current = controller;
            setIsStreaming(true);
            setError(null);
            setOutput("");
            setCopied(false);
            setActiveLabel(label);

            try {
                const response = await fetchFn("/api/ai/chat/stream", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    credentials: "same-origin",
                    signal: controller.signal,
                    body: JSON.stringify({
                        providerId: activeModel.providerId,
                        modelId: activeModel.modelId,
                        message: buildEditorAiPrompt(trimmed, context),
                        historyEnabled: false,
                        systemInstruction: EDITOR_AI_SYSTEM_INSTRUCTION,
                    }),
                });

                if (!response.ok) {
                    let message = `请求失败（HTTP ${response.status}）`;
                    try {
                        const errJson = await response.json() as {
                            error?: { message?: string };
                            message?: string;
                        };
                        message = errJson.error?.message ?? errJson.message ??
                            message;
                    } catch { /* keep HTTP status fallback */ }
                    throw new Error(message);
                }

                const reader = response.body?.getReader();
                if (!reader) throw new Error("未收到流式响应内容");

                const decoder = new TextDecoder();
                let buffer = "";
                let accumulated = "";

                while (true) {
                    const { value, done } = await reader.read();
                    if (done) break;
                    buffer += decoder.decode(value, { stream: true });

                    for (
                        let boundary = buffer.indexOf("\n\n");
                        boundary !== -1;
                        boundary = buffer.indexOf("\n\n")
                    ) {
                        const parsed = parseSseBlock(buffer.slice(0, boundary));
                        buffer = buffer.slice(boundary + 2);
                        if (!parsed || !parsed.ok) continue;

                        if (
                            parsed.event === "meta" && parsed.data &&
                            typeof parsed.data === "object"
                        ) {
                            const meta = parsed.data as {
                                conversationId?: unknown;
                                temporaryLease?: { id?: unknown };
                            };
                            if (typeof meta.conversationId === "string") {
                                tempLeaseRef.current = {
                                    conversationId: meta.conversationId,
                                    leaseId: typeof meta.temporaryLease?.id ===
                                            "string"
                                        ? meta.temporaryLease.id
                                        : undefined,
                                };
                            }
                        } else if (
                            parsed.event === "token" &&
                            typeof parsed.data === "string"
                        ) {
                            accumulated += parsed.data;
                            setOutput(accumulated);
                        } else if (parsed.event === "error") {
                            setError(extractSseError(parsed.data));
                        }
                    }
                }
            } catch (err: unknown) {
                if (!(err instanceof Error && err.name === "AbortError")) {
                    setError(
                        err instanceof Error ? err.message : "AI 生成失败",
                    );
                }
            } finally {
                if (abortRef.current === controller) abortRef.current = null;
                setIsStreaming(false);
                cleanupTempConversation();
            }
        },
        [activeModel, context, fetchFn, stopStream, cleanupTempConversation],
    );

    const handleCustomSubmit = (e: FormEvent) => {
        e.preventDefault();
        if (customInstruction.trim() && !isStreaming) {
            void runInstruction(customInstruction, "自定义指令");
        }
    };

    const handleCopy = async () => {
        if (!output) return;
        try {
            await navigator.clipboard.writeText(output);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch {
            setError("无法访问剪贴板，请手动复制预览内容。");
        }
    };

    const applyOutput = (apply: (text: string) => void) => {
        if (!output || isStreaming) return;
        apply(output);
        handleClose();
    };

    const getInitialFocus = useCallback(() => customInputRef.current, []);

    if (!activeModel) return null;

    const CopyIcon = copied ? Check : Copy;

    return (
        <Popover
            open={open}
            modal={false}
            onOpenChange={(nextOpen, details) => {
                if (nextOpen) return;
                if (details.reason === "focus-out") {
                    details.cancel();
                    return;
                }
                if (details.reason === "outside-press") {
                    if (isStreaming) {
                        details.cancel();
                        return;
                    }
                    const target = (details as { event?: Event }).event?.target;
                    if (
                        target instanceof Node &&
                        anchorRef?.current?.contains(target)
                    ) {
                        details.cancel();
                        return;
                    }
                }
                handleClose();
            }}
        >
            <PopoverContent
                anchor={anchorRef?.current ?? undefined}
                side="bottom"
                align="end"
                sideOffset={8}
                collisionPadding={12}
                className="editor-ai-assist__panel"
                initialFocus={getInitialFocus}
                finalFocus="none"
                aria-label="AI 写作辅助"
                data-document-editor-owner={editorOwner}
            >
                <div className="editor-ai-assist__header">
                    <div className="editor-ai-assist__title-group">
                        <Sparkles
                            size="1em"
                            className="icon-sm editor-ai-assist__title-icon"
                            aria-hidden="true"
                        />
                        <PopoverTitle className="editor-ai-assist__title">
                            AI 辅助
                        </PopoverTitle>
                        <span className="editor-ai-assist__scope">
                            {hasSelection
                                ? `选区（${context.selectedText.trim().length} 字）`
                                : "当前笔记"}
                        </span>
                    </div>
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        aria-label="关闭 AI 辅助"
                        onClick={handleClose}
                    >
                        <X size="1em" className="icon-sm" aria-hidden="true" />
                    </Button>
                </div>

                <div
                    className="editor-ai-assist__presets"
                    role="group"
                    aria-label="快捷写作指令"
                >
                    {EDITOR_AI_PRESETS.map((preset) => (
                        <Button
                            key={preset.id}
                            type="button"
                            variant="outline"
                            size="sm"
                            className="editor-ai-assist__preset-btn"
                            disabled={isStreaming}
                            onClick={() =>
                                void runInstruction(
                                    preset.instruction,
                                    preset.label,
                                )}
                        >
                            {preset.label}
                        </Button>
                    ))}
                </div>

                <form
                    className="editor-ai-assist__custom-form"
                    onSubmit={handleCustomSubmit}
                >
                    <label className="sr-only" htmlFor={inputId}>
                        自定义 AI 指令
                    </label>
                    <Input
                        ref={customInputRef}
                        id={inputId}
                        type="text"
                        value={customInstruction}
                        onChange={(e) => setCustomInstruction(e.target.value)}
                        placeholder="输入自定义指令，如「改成要点列表」…"
                        className="editor-ai-assist__custom-input"
                        disabled={isStreaming}
                    />
                    {isStreaming
                        ? (
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={stopStream}
                                aria-label="停止生成"
                            >
                                <Square
                                    size="1em"
                                    className="icon-sm"
                                    aria-hidden="true"
                                />
                                <span>停止</span>
                            </Button>
                        )
                        : (
                            <Button
                                type="submit"
                                variant="default"
                                size="sm"
                                disabled={!customInstruction.trim()}
                            >
                                生成
                            </Button>
                        )}
                </form>

                {error && (
                    <div className="editor-ai-assist__error" role="alert">
                        <AlertCircle
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                        <span>{error}</span>
                    </div>
                )}

                {(isStreaming || output.length > 0) && (
                    <div className="editor-ai-assist__preview-wrap">
                        <div className="editor-ai-assist__status" role="status">
                            <span>
                                {isStreaming
                                    ? `正在${activeLabel ?? "生成"}…`
                                    : `${activeLabel ?? "生成"}完成`}
                            </span>
                            <span>{activeModel.displayName}</span>
                        </div>
                        <div
                            className="editor-ai-assist__preview"
                            aria-label="AI 生成结果预览"
                        >
                            {output || "正在思考…"}
                        </div>
                    </div>
                )}

                {output.length > 0 && (
                    <div className="editor-ai-assist__actions">
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => void handleCopy()}
                        >
                            <CopyIcon
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                            <span>{copied ? "已复制" : "复制"}</span>
                        </Button>
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={isStreaming}
                            onClick={() => applyOutput(onAppendToEnd)}
                        >
                            <CornerDownLeft
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                            <span>插入末尾</span>
                        </Button>
                        {hasSelection && (
                            <Button
                                type="button"
                                variant="default"
                                size="sm"
                                disabled={isStreaming}
                                onClick={() => applyOutput(onReplaceSelection)}
                            >
                                <Replace
                                    size="1em"
                                    className="icon-sm"
                                    aria-hidden="true"
                                />
                                <span>替换选区</span>
                            </Button>
                        )}
                    </div>
                )}
            </PopoverContent>
        </Popover>
    );
}
