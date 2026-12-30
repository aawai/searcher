import { createRandomId } from "../../lib/random-id.ts";
import { Popover, PopoverContent, PopoverTitle } from "@ui-sdk/react/popover";
import {
    type FormEvent,
    lazy,
    type RefObject,
    Suspense,
    useCallback,
    useEffect,
    useId,
    useMemo,
    useRef,
    useState,
} from "react";
import {
    AlertCircle,
    ArrowDownToLine,
    Check,
    Copy,
    CornerDownLeft,
    ExternalLink,
    Hash,
    Link2,
    Replace,
    RotateCcw,
    Sparkles,
    Square,
    TextCursorInput,
    X,
} from "lucide-react";
import type { AiCapabilitiesDto, AiModelDto } from "@shared/ai/types.ts";
import { useSpaceResource } from "../ask/space-resource.ts";
import type { DocumentPageDto } from "@shared/documents.ts";
import { api, ApiError, chatStream } from "../../lib/api.ts";
import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import { ChromeIcon } from "../../components/ui/retro-pixel-icons.tsx";
import { Button } from "../../components/ui/button.tsx";
import { Checkbox } from "../../components/ui/checkbox.tsx";
import { Input } from "../../components/ui/input.tsx";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "../../components/ui/select.tsx";
import {
    Tooltip,
    TooltipContent,
    TooltipTrigger,
} from "../../components/ui/tooltip.tsx";
import { useEscapeLayer } from "../../components/ui/escape-layer-stack.tsx";
import { useWindowSurface } from "../../components/ui/window-surface.tsx";
import { parseSseBlock } from "../ask/useAskStream.ts";
import { subscribeAiCapabilitiesChanged, useAiModels, useModelsRefreshing } from "../omnibox/useAiModels.ts";
import {
    buildEditorAiPrompt,
    buildEditorAiPromptDetail,
    buildTagAndLinkPrompt,
    computeTextDiff,
    EDITOR_AI_NOTE_PRESETS,
    EDITOR_AI_PRESETS,
    EDITOR_AI_SELECTION_PRESETS,
    EDITOR_AI_SYSTEM_INSTRUCTION,
    type EditorAiContext,
    type EditorAiPreset,
    type EditorAiPresetId,
    type EditorAiPresetKind,
    extractExistingBodyTagsAndLinks,
    formatTagsAndLinksInsert,
    MAX_EDITOR_AI_CONTEXT_CHARS,
    parseTagAndLinkSuggestions,
    parseTitleSuggestions,
    readPreferredEditorAiModelId,
    resolveEditorAiModel,
    type TagAndLinkCandidates,
    writePreferredEditorAiModelId,
} from "./editor-ai-helpers.ts";

export {
    buildEditorAiPrompt,
    EDITOR_AI_NOTE_PRESETS,
    EDITOR_AI_PRESETS,
    EDITOR_AI_SELECTION_PRESETS,
    EDITOR_AI_SYSTEM_INSTRUCTION,
    MAX_EDITOR_AI_CONTEXT_CHARS,
};
export type {
    EditorAiContext,
    EditorAiPreset,
    EditorAiPresetId,
    EditorAiPresetKind,
    TagAndLinkCandidates,
};

// Exception (Bundler-only asset):
void import("./editor-ai-assist.css");

const LazyNoteMarkdown = lazy(async () => ({
    default: (await import("../../components/searcher/NoteMarkdown.tsx"))
        .NoteMarkdown,
}));

const LEASE_RENEW_INTERVAL_MS = 10 * 60 * 1000;

export type StreamFetchFn = (
    input: RequestInfo | URL,
    init?: RequestInit,
) => Promise<Response>;

const defaultStreamFetch: StreamFetchFn = (input, init) =>
    globalThis.fetch(input, init);

async function defaultFetchTagAndLinkCandidates(expectedUserId?: string): Promise<TagAndLinkCandidates> {
    const [tagsRes, docsRes] = await Promise.allSettled([
        api<Array<{ tag: string; count: number }>>("/api/documents/tags", { expectedUserId }),
        api<DocumentPageDto>("/api/documents?limit=50", { expectedUserId }),
    ]);
    const knownTags =
        tagsRes.status === "fulfilled" && Array.isArray(tagsRes.value)
            ? tagsRes.value.map((t) => t.tag)
            : [];
    const knownNoteTitles =
        docsRes.status === "fulfilled" && Array.isArray(docsRes.value?.items)
            ? docsRes.value.items
                  .filter((d) => !d.isLocked)
                  .map((d) => d.displayTitle || d.title || "")
                  .filter(Boolean)
            : [];
    return { knownTags, knownNoteTitles };
}

function getSafeStorage(): Storage | null {
    try {
        return typeof globalThis.localStorage !== "undefined"
            ? globalThis.localStorage
            : null;
    } catch {
        return null;
    }
}

function extractSseError(data: unknown): string {
    if (typeof data === "string") return data;
    if (data && typeof data === "object") {
        const record = data as Record<string, unknown>;
        if (typeof record.message === "string") return record.message;
        if (typeof record.error === "string") return record.error;
    }
    return "生成失败，请重试。";
}

function releaseTemporaryConversation(
    conversationId: string,
    leaseId: string | undefined,
    fetchFn: StreamFetchFn,
): void {
    try {
        void fetchFn(
            `/api/ai/conversations/${encodeURIComponent(
                conversationId,
            )}/temporary`,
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

function renewTemporaryLease(
    conversationId: string,
    leaseId: string,
    fetchFn: StreamFetchFn,
): void {
    try {
        void fetchFn(
            `/api/ai/conversations/${encodeURIComponent(
                conversationId,
            )}/temporary/leases/${encodeURIComponent(leaseId)}`,
            {
                method: "PUT",
                credentials: "same-origin",
            },
        ).catch(() => {});
    } catch {
        // Best-effort renewal.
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
                        className="editor-ai-assist__trigger gap-1 text-[var(--accent)]"
                        aria-label="AI 写作辅助"
                        aria-pressed={open}
                        onClick={onOpen}
                    />
                }
            >
                <ChromeIcon
                    name="sparkles"
                    fallback={Sparkles}
                    size="1em"
                    className="icon-sm"
                    aria-hidden="true"
                />
            </TooltipTrigger>
            <TooltipContent>AI 辅助</TooltipContent>
        </Tooltip>
    );
}

type PreviewViewMode = "rendered" | "source" | "diff";

export interface EditorAiAssistPanelProps {
    open: boolean;
    anchorRef?: RefObject<HTMLElement | null>;
    selectionAnchorRef?: RefObject<HTMLElement | null>;
    dragBoundsRef?: RefObject<HTMLElement | null>;
    onClose: () => void;
    context: EditorAiContext;
    editorOwner?: string;
    signedIn?: boolean;
    userId?: string;
    modelsOverride?: readonly AiModelDto[];
    fetchFn?: StreamFetchFn;
    fetchCandidatesFn?: () => Promise<TagAndLinkCandidates>;
    hasCursor?: boolean;
    targetStale?: boolean;
    verifyTarget?: () => Promise<boolean>;
    onAppendToEnd: (text: string) => boolean | void;
    onReplaceSelection: (text: string) => boolean | void;
    onInsertAtCursor?: (text: string) => boolean | void;
    onInsertBelow?: (text: string) => boolean | void;
    onApplyTitle?: (title: string) => boolean | void;
    onAskWithNote?: (
        draft?: string,
        origin?: HTMLElement | null,
    ) => void | Promise<void>;
}

interface EditorRequest {
    candidates?: TagAndLinkCandidates;
    message: string;
    kind: EditorAiPresetKind;
    conversationId?: string;
    regenerateMessageId?: string;
    truncated?: boolean;
    isFollowUp?: boolean;
    rawInstruction: string;
    customDraft?: string;
    retryTurn?: number;
}

interface LastRunMeta {
    turn: number;
    assistantMessageId?: string;
    instruction: string;
    kind: EditorAiPresetKind;
    isFollowUp: boolean;
}

/**
 * Floating AI writing assist panel with multi-turn refinement, model selection,
 * Markdown/Diff preview, structured note actions, and explicit user-confirmed writes.
 */
export function EditorAiAssistPanel({
    open,
    anchorRef,
    selectionAnchorRef,
    dragBoundsRef,
    onClose,
    context,
    editorOwner,
    signedIn = true,
    userId,
    modelsOverride,
    fetchFn = defaultStreamFetch,
    fetchCandidatesFn = defaultFetchTagAndLinkCandidates,
    hasCursor = false,
    targetStale = false,
    verifyTarget,
    onAppendToEnd,
    onReplaceSelection,
    onInsertAtCursor,
    onInsertBelow,
    onApplyTitle,
    onAskWithNote,
}: EditorAiAssistPanelProps) {
    const windowSurface = useWindowSurface();
    const models = useResolvedAiModels(signedIn, modelsOverride);
    const [preferredModelId, setPreferredModelId] = useState<string | null>(
        () => readPreferredEditorAiModelId(getSafeStorage(), userId),
    );
    const policy = useSpaceResource<AiCapabilitiesDto>(
        open && signedIn && userId && !preferredModelId ? "/api/ai/capabilities" : null,
        0,
        userId,
    );
    useEffect(() => {
        if (open && signedIn && userId && !preferredModelId)
            return subscribeAiCapabilitiesChanged(policy.refresh);
    }, [open, signedIn, userId, preferredModelId, policy.refresh]);
    const modelsRefreshing = useModelsRefreshing(models);
    const loadingModel = modelsRefreshing || policy.loading;
    const activeModel = loadingModel || policy.error ? null : resolveEditorAiModel(
        models, preferredModelId ?? policy.data?.defaults?.chat, policy.data?.withdrawnDefault,
    );

    const [customInstruction, setCustomInstruction] = useState("");
    const [pending, setPending] = useState<EditorRequest | null>(null);
    const requestEpoch = useRef(0);
    const [includeContext, setIncludeContext] = useState(false);
    const [output, setOutput] = useState("");
    const [isStreaming, setIsStreaming] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [copied, setCopied] = useState(false);
    const [turnCount, setTurnCount] = useState(0);
    const [activeKind, setActiveKind] =
        useState<EditorAiPresetKind>("generate");
    const [previewMode, setPreviewMode] = useState<PreviewViewMode>("rendered");
    const [truncatedNotice, setTruncatedNotice] = useState(false);
    const [hasTempLease, setHasTempLease] = useState(false);
    const [candidates, setCandidates] = useState<TagAndLinkCandidates>({
        knownTags: [],
        knownNoteTitles: [],
    });
    const [excludedTags, setExcludedTags] = useState<string[]>([]);
    const [excludedLinks, setExcludedLinks] = useState<string[]>([]);

    const inputId = useId();
    const customInputRef = useRef<HTMLInputElement | null>(null);
    const fetchFnRef = useCommittedRef(fetchFn);
    const fetchCandidatesRef = useCommittedRef<typeof defaultFetchTagAndLinkCandidates>(fetchCandidatesFn);
    const stale = useCommittedRef(targetStale || !open || !signedIn);
    const verify = useCallback(async () => {
        const token = requestEpoch.current;
        if (stale.current) return false;
        try {
            if (verifyTarget && !await verifyTarget()) {
                if (requestEpoch.current === token) setError("文档已变化，请关闭后重新选择内容");
                return false;
            }
        } catch {
            if (requestEpoch.current === token) setError("无法核对文档，请联网后重试");
            return false;
        }
        return !stale.current && requestEpoch.current === token;
    }, [verifyTarget, stale]);
    const wasOpenRef = useRef(open);
    const abortRef = useRef<AbortController | null>(null);
    const tempLeaseRef = useRef<{
        conversationId: string;
        leaseId?: string;
        revision?: number;
        branchRevision?: number;
        leaf?: string | null;
    } | null>(null);
    const lastRunRef = useRef<LastRunMeta | null>(null);

    const cleanupTempConversation = useCallback(() => {
        const current = tempLeaseRef.current;
        tempLeaseRef.current = null;
        lastRunRef.current = null;
        setHasTempLease(false);
        if (current) {
            releaseTemporaryConversation(
                current.conversationId,
                current.leaseId,
                fetchFnRef.current,
            );
        }
    }, [fetchFnRef]);

    const stopStream = useCallback(() => {
        abortRef.current?.abort();
        abortRef.current = null;
        setIsStreaming(false);
    }, []);

    const invalidateRequest = useCallback(() => {
        requestEpoch.current++;
        setPending(null);
    }, []);
    useEffect(() => {
        invalidateRequest();
    }, [activeModel?.id, activeModel?.configurationId, targetStale, invalidateRequest]);

    const resetSession = useCallback(() => {
        invalidateRequest();
        setCandidates({ knownTags: [], knownNoteTitles: [] });
        stopStream();
        cleanupTempConversation();
        setError(null);
        setOutput("");
        setCopied(false);
        setTurnCount(0);
        setIncludeContext(false);
        setPreviewMode("rendered");
        setTruncatedNotice(false);
        setExcludedTags([]);
        setExcludedLinks([]);
    }, [stopStream, cleanupTempConversation, invalidateRequest]);

    const handleClose = useCallback(() => {
        resetSession();
        setCustomInstruction("");
        onClose();
    }, [resetSession, onClose]);

    useEscapeLayer(open, handleClose, "overlay");

    useEffect(() => {
        if ((wasOpenRef.current && !open) || !signedIn) {
            resetSession();
            setCustomInstruction("");
        }
        wasOpenRef.current = open;
    }, [open, signedIn, resetSession]);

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

    // Periodically renew the active temporary conversation lease while open.
    useEffect(() => {
        if (!open || !hasTempLease) return;
        const timer = setInterval(() => {
            const lease = tempLeaseRef.current;
            if (lease?.conversationId && lease.leaseId) {
                renewTemporaryLease(
                    lease.conversationId,
                    lease.leaseId,
                    fetchFnRef.current,
                );
            }
        }, LEASE_RENEW_INTERVAL_MS);
        return () => clearInterval(timer);
    }, [open, hasTempLease, fetchFnRef]);

    useEffect(() => () => {
        abortRef.current?.abort();
        requestEpoch.current++;
        abortRef.current = null;
        cleanupTempConversation();
    }, [cleanupTempConversation]);

    const hasSelection = context.selectedText.trim().length > 0;
    const promptContext = useMemo(() => {
        if (!hasSelection || includeContext) return context;
        return { selectedText: context.selectedText, noteTitle: "", noteBody: "" };
    }, [context, hasSelection, includeContext]);
    const presets = hasSelection
        ? EDITOR_AI_SELECTION_PRESETS
        : EDITOR_AI_NOTE_PRESETS;

    const existingBodyMeta = useMemo(
        () => extractExistingBodyTagsAndLinks(context.noteBody),
        [context.noteBody],
    );

    const titleSuggestions = useMemo(
        () =>
            activeKind === "title" && !isStreaming && output
                ? parseTitleSuggestions(output)
                : [],
        [activeKind, isStreaming, output],
    );

    const tagLinkSuggestions = useMemo(
        () =>
            activeKind === "tags-links" && !isStreaming && output
                ? parseTagAndLinkSuggestions(output, {
                      existingBodyTags: existingBodyMeta.tags,
                      existingBodyLinks: existingBodyMeta.links,
                      knownTags: candidates.knownTags,
                      knownNoteTitles: candidates.knownNoteTitles,
                      currentNoteTitle: context.noteTitle,
                  })
                : { tags: [], links: [] },
        [
            activeKind,
            isStreaming,
            output,
            existingBodyMeta,
            candidates,
            context.noteTitle,
        ],
    );

    const selectedTags = useMemo(() => tagLinkSuggestions.tags
        .map((tag) => tag.value).filter((value) => !excludedTags.includes(value)),
    [tagLinkSuggestions, excludedTags]);
    const selectedLinks = useMemo(() => tagLinkSuggestions.links
        .map((link) => link.title).filter((title) => !excludedLinks.includes(title)),
    [tagLinkSuggestions, excludedLinks]);

    const diffSegments = useMemo(
        () =>
            previewMode === "diff" && hasSelection && output
                ? computeTextDiff(context.selectedText.trim(), output)
                : [],
        [previewMode, hasSelection, context.selectedText, output],
    );

    const executeStream = useCallback(
        async (params: EditorRequest) => {
            if (!await verify()) return "error";
            if (!activeModel) {
                setError("暂无可用模型，请先在设置中配置。");
                return "error";
            }

            if (abortRef.current) return "error";
            invalidateRequest();
            const epoch = requestEpoch.current;
            const controller = new AbortController();
            abortRef.current = controller;
            const run: LastRunMeta = {
                instruction: params.rawInstruction,
                turn: params.retryTurn ?? (params.isFollowUp ? turnCount + 1 : 1),
                kind: params.kind,
                isFollowUp: Boolean(params.isFollowUp),
            };
            setIsStreaming(true);
            setError(null);

            let statusResult: "ok" | "error" = "ok";

            try {
                const payload: Record<string, unknown> = {
                    providerId: activeModel.providerId,
                    modelId: activeModel.modelId,
                    configurationId: activeModel.configurationId,
                    historyEnabled: false,
                    requestKey: createRandomId(),
                    entry: "editor",
                    automaticModel: preferredModelId === null || undefined,
                };
                if (params.conversationId) {
                    payload.conversationId = params.conversationId;
                    const previous = tempLeaseRef.current;
                    if (previous?.conversationId === params.conversationId) {
                        payload.expectedRevision = previous.revision;
                        payload.expectedBranchRevision =
                            previous.branchRevision;
                        payload.expectedActiveLeafMessageId = previous.leaf;
                    }
                } else {
                    payload.systemInstruction = EDITOR_AI_SYSTEM_INSTRUCTION;
                }
                if (params.regenerateMessageId) {
                    payload.regenerateMessageId = params.regenerateMessageId;
                } else {
                    payload.message = params.message;
                }

                const response = await chatStream({
                    method: "POST",
                    expectedUserId: userId ?? undefined,
                    verifyAiPermission: async () => requestEpoch.current === epoch && await verify(),
                    signal: controller.signal,
                    body: JSON.stringify(payload),
                }, fetchFnRef.current);

                if (controller.signal.aborted) return "error";
                if (!response.ok) {
                    if (response.status === 404 && params.conversationId) {
                        cleanupTempConversation();
                        setTurnCount(0);
                        throw new Error("临时对话已结束，请重新选择指令。");
                    }
                    let message = `请求失败（HTTP ${response.status}）`;
                    try {
                        const errJson = (await response.json()) as {
                            error?: { message?: string };
                            message?: string;
                        };
                        message =
                            errJson.error?.message ??
                            errJson.message ??
                            message;
                    } catch {
                        /* keep HTTP status fallback */
                    }
                    throw new Error(message);
                }

                const reader = response.body?.getReader();
                if (!reader) throw new Error("未收到流式响应内容");

                // Keep the previous result and retry target until consent and acceptance.
                if (!params.conversationId) cleanupTempConversation();
                lastRunRef.current = run;
                if (params.candidates) setCandidates(params.candidates);
                setExcludedTags([]);
                setExcludedLinks([]);
                setOutput("");
                setCopied(false);
                setActiveKind(params.kind);
                if (!params.isFollowUp) setPreviewMode("rendered");
                if (params.truncated !== undefined) setTruncatedNotice(params.truncated);
                if (params.customDraft !== undefined) {
                    setCustomInstruction((value) => value === params.customDraft ? "" : value);
                }

                const decoder = new TextDecoder();
                let buffer = "";
                let accumulated = "";

                const consumeSseBlock = (block: string) => {
                    if (controller.signal.aborted) return;
                    const parsed = parseSseBlock(block);
                    if (!parsed || !parsed.ok) return;

                    if (
                        parsed.event === "meta" &&
                        parsed.data &&
                        typeof parsed.data === "object"
                    ) {
                        const meta = parsed.data as {
                            conversationId?: unknown;
                            assistantMessageId?: unknown;
                            revision?: number;
                            branchRevision?: number;
                            activeLeafMessageId?: string | null;
                            temporaryLease?: { id?: unknown };
                        };
                        if (typeof meta.conversationId === "string") {
                            const prevLease = tempLeaseRef.current;
                            tempLeaseRef.current = {
                                conversationId: meta.conversationId,
                                revision: meta.revision,
                                branchRevision: meta.branchRevision,
                                leaf: meta.activeLeafMessageId,
                                leaseId:
                                    typeof meta.temporaryLease?.id === "string"
                                        ? meta.temporaryLease.id
                                        : prevLease?.conversationId ===
                                            meta.conversationId
                                          ? prevLease.leaseId
                                          : undefined,
                            };
                            setHasTempLease(true);
                        }
                        run.assistantMessageId =
                            typeof meta.conversationId === "string" &&
                            typeof meta.assistantMessageId === "string"
                                ? meta.assistantMessageId
                                : undefined;
                    } else if (
                        parsed.event === "token" &&
                        typeof parsed.data === "string"
                    ) {
                        accumulated += parsed.data;
                        setOutput(accumulated);
                    } else if (
                        parsed.event === "done" &&
                        parsed.data &&
                        typeof parsed.data === "object"
                    ) {
                        const done = parsed.data as {
                            conversationId?: string;
                            branchRevision?: number;
                            activeLeafMessageId?: string | null;
                        };
                        const lease = tempLeaseRef.current;
                        if (
                            lease &&
                            lease.conversationId === done.conversationId
                        ) {
                            lease.branchRevision = done.branchRevision;
                            lease.leaf = done.activeLeafMessageId;
                        }
                    } else if (parsed.event === "error") {
                        statusResult = "error";
                        setError(extractSseError(parsed.data));
                    }
                };

                while (true) {
                    const { value, done } = await reader.read();
                    if (done) break;
                    buffer += decoder.decode(value, { stream: true });

                    const blocks = buffer.split(/\r?\n\r?\n/);
                    buffer = blocks.pop() ?? "";
                    for (const block of blocks) {
                        consumeSseBlock(block);
                    }
                }
                buffer += decoder.decode();
                if (buffer.trim()) {
                    consumeSseBlock(buffer);
                }

                if (statusResult === "ok" && !controller.signal.aborted) {
                    setTurnCount(run.turn);
                }
            } catch (err: unknown) {
                statusResult = "error";
                if (err instanceof ApiError && err.code === 428 && params.conversationId) return "error";
                if (!controller.signal.aborted && !(err instanceof Error && err.name === "AbortError")) {
                    setError(
                        err instanceof Error ? err.message : "AI 生成失败",
                    );
                }
            } finally {
                if (abortRef.current === controller) {
                    abortRef.current = null;
                    setIsStreaming(false);
                }
            }
            return statusResult;
        },
        [activeModel, preferredModelId, invalidateRequest, cleanupTempConversation, turnCount, verify, userId, fetchFnRef],

    );

    const runPreset = useCallback(
        async (preset: EditorAiPreset) => {
            if (abortRef.current) return;
            const epoch = ++requestEpoch.current;
            if (preset.kind === "tags-links") {
                let fetchedCandidates: TagAndLinkCandidates = {
                    knownTags: [],
                    knownNoteTitles: [],
                };
                try {
                    fetchedCandidates = await fetchCandidatesRef.current(userId);
                } catch {
                    // Continue with empty candidate pools on network error.
                }
                if (epoch !== requestEpoch.current || stale.current) return;
                const built = buildTagAndLinkPrompt(promptContext, fetchedCandidates);
                setPending({
                    candidates: fetchedCandidates,
                    message: built.prompt,
                    kind: preset.kind,
                    truncated: built.truncated,
                    rawInstruction: preset.instruction,
                });
                return;
            }

            const built = buildEditorAiPromptDetail(
                preset.instruction,
                promptContext,
            );
            setPending({
                message: built.prompt,
                kind: preset.kind,
                truncated: built.truncated,
                rawInstruction: preset.instruction,
            });
        },
        [promptContext, userId, fetchCandidatesRef, stale],
    );

    const runCustomOrFollowUp = useCallback(
        (instruction: string) => {
            const trimmed = instruction.trim();
            if (!trimmed || abortRef.current) return;
            requestEpoch.current++;

            const existingConvId = tempLeaseRef.current?.conversationId;
            if (turnCount > 0 && existingConvId) {
                setPending({
                    message: trimmed,
                    kind: activeKind,
                    conversationId: existingConvId,
                    isFollowUp: true,
                    rawInstruction: trimmed,
                    customDraft: instruction,
                });
                return;
            }

            const built = buildEditorAiPromptDetail(trimmed, promptContext);
            const nextKind: EditorAiPresetKind = hasSelection
                ? "rewrite"
                : "generate";

            setPending({
                message: built.prompt,
                kind: nextKind,
                truncated: built.truncated,
                rawInstruction: trimmed,
                customDraft: instruction,
            });
        },
        [
            turnCount,
            activeKind,
            hasSelection,
            promptContext,
        ],
    );

    const handleRetry = useCallback(() => {
        if (isStreaming) return;
        const convId = tempLeaseRef.current?.conversationId;
        const lastRun = lastRunRef.current;
        const msgId = lastRun?.assistantMessageId;
        if (!lastRun) return;
        requestEpoch.current++;

        if (convId && msgId) {
            setPending({
                message: "",
                kind: lastRun.kind,
                conversationId: convId,
                regenerateMessageId: msgId,
                retryTurn: lastRun.turn,
                isFollowUp: lastRun.isFollowUp,
                rawInstruction: lastRun.instruction,
            });
            return;
        }

        const built = buildEditorAiPromptDetail(lastRun.instruction, promptContext);
        setPending({
            message: built.prompt,
            kind: lastRun.kind,
            truncated: built.truncated,
            rawInstruction: lastRun.instruction,
        });
    }, [isStreaming, promptContext]);

    const handleCustomSubmit = (e: FormEvent) => {
        e.preventDefault();
        if (activeModel && customInstruction.trim() && !isStreaming && !pending && !targetStale) {
            runCustomOrFollowUp(customInstruction);
        }
    };

    const handleModelChange = (nextModelId: string | null) => {
        if (!nextModelId || nextModelId === activeModel?.id) return;
        invalidateRequest();
        setPreferredModelId(nextModelId);
        writePreferredEditorAiModelId(getSafeStorage(), userId, nextModelId);
    };

    const handleCopy = async () => {
        if (!output) return;
        try {
            await navigator.clipboard.writeText(output);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch {
            setError("无法访问剪贴板，请手动复制。");
        }
    };

    const applyOutput = async (apply: (text: string) => boolean | void, value = output) => {
        if (!value || isStreaming || !await verify()) return;
        if (apply(value) === false) {
            setError("未能应用建议，请检查内容长度和插入位置。可复制结果后手动修改。");
            return;
        }
        handleClose();
    };

    const applyTagsAndLinks = () => {
        const formatted = formatTagsAndLinksInsert(selectedTags, selectedLinks);
        void applyOutput(onAppendToEnd, formatted);
    };

    const toggleTag = (tag: string) => {
        setExcludedTags((prev) =>
            prev.includes(tag) ? prev.filter((t) => t !== tag) : [...prev, tag],
        );
    };

    const toggleLink = (title: string) => {
        setExcludedLinks((prev) =>
            prev.includes(title)
                ? prev.filter((t) => t !== title)
                : [...prev, title],
        );
    };

    const getInitialFocus = useCallback(() => customInputRef.current, []);

    const panelRef = useRef<HTMLDivElement>(null);
    const cleanupDragRef = useRef<(() => void) | null>(null);
    const [dragOffset, setDragOffset] = useState<{ x: number; y: number }>({
        x: 0,
        y: 0,
    });
    const [isDragging, setIsDragging] = useState(false);

    useEffect(() => {
        setDragOffset({ x: 0, y: 0 });
        setIsDragging(false);
        cleanupDragRef.current?.();
        cleanupDragRef.current = null;
    }, [open]);

    useEffect(
        () => () => {
            cleanupDragRef.current?.();
            cleanupDragRef.current = null;
        },
        [],
    );

    const handleHeaderPointerDown = useCallback(
        (event: React.PointerEvent<HTMLDivElement>) => {
            if (event.button !== 0) return;
            const target = event.target;
            if (
                target instanceof Element &&
                target.closest(
                    'button, input, select, textarea, a, [role="combobox"], [data-slot="select-trigger"]',
                )
            ) {
                return;
            }
            const panel = panelRef.current;
            const win = panel?.ownerDocument.defaultView;
            if (!panel || !win) return;

            event.preventDefault();
            const startX = event.clientX;
            const startY = event.clientY;
            const startOffset = dragOffset;
            const panelRect = panel.getBoundingClientRect();
            const boundsRect = (
                windowSurface?.overlayHost ?? dragBoundsRef?.current
            )?.getBoundingClientRect();
            const pad = 8;

            const minLeft = boundsRect ? boundsRect.left + pad : pad;
            const maxRight = boundsRect
                ? boundsRect.right - pad
                : (win.innerWidth || 1200) - pad;
            const minTop = boundsRect ? boundsRect.top + pad : pad;
            const maxBottom = boundsRect
                ? boundsRect.bottom - pad
                : (win.innerHeight || 800) - pad;

            const minDx = minLeft - panelRect.left;
            const maxDx = Math.max(minDx, maxRight - panelRect.right);
            const minDy = minTop - panelRect.top;
            const maxDy = Math.max(minDy, maxBottom - panelRect.bottom);

            setIsDragging(true);

            const onMove = (moveEvent: PointerEvent) => {
                const rawDx = moveEvent.clientX - startX;
                const rawDy = moveEvent.clientY - startY;
                const clampedDx = Math.max(minDx, Math.min(maxDx, rawDx));
                const clampedDy = Math.max(minDy, Math.min(maxDy, rawDy));
                setDragOffset({
                    x: Math.round(startOffset.x + clampedDx),
                    y: Math.round(startOffset.y + clampedDy),
                });
            };

            const finish = () => {
                win.removeEventListener("pointermove", onMove);
                win.removeEventListener("pointerup", finish);
                win.removeEventListener("pointercancel", finish);
                cleanupDragRef.current = null;
                setIsDragging(false);
            };

            win.addEventListener("pointermove", onMove);
            win.addEventListener("pointerup", finish);
            win.addEventListener("pointercancel", finish);
            cleanupDragRef.current = finish;
        },
        [dragOffset, dragBoundsRef, windowSurface?.overlayHost],
    );

    if (!signedIn || !models.length) return null;

    const CopyIcon = copied ? Check : Copy;
    const isRefining = turnCount > 0 && !error;
    const canShowDiff = hasSelection && activeKind === "rewrite" &&
        !isStreaming && output.length > 0;
    const canShowStructuredTitles = !targetStale && activeKind === "title" &&
        !isStreaming && titleSuggestions.length > 0 && onApplyTitle !== undefined;
    const canShowStructuredTagsLinks = !targetStale && activeKind === "tags-links" &&
        !isStreaming && output.length > 0;
    const showDefaultWriteActions = !targetStale && output.length > 0 &&
        !(canShowStructuredTitles && previewMode === "rendered") &&
        !(canShowStructuredTagsLinks && previewMode === "rendered");

    const useSelectionAnchor = Boolean(
        hasSelection && selectionAnchorRef?.current,
    );
    const resolvedAnchor = useSelectionAnchor
        ? (selectionAnchorRef?.current ?? undefined)
        : (anchorRef?.current ?? undefined);

    return (
        <Popover
            open={open}
            modal={false}
            container={windowSurface?.overlayHost ?? undefined}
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
                        target instanceof Element &&
                        target.closest(
                            '[data-slot="select-content"], [data-slot="select-item"]',
                        )
                    ) {
                        details.cancel();
                        return;
                    }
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
                ref={panelRef}
                anchor={resolvedAnchor}
                side="bottom"
                align={useSelectionAnchor ? "start" : "end"}
                sideOffset={8}
                collisionPadding={12}
                className="editor-ai-assist__panel m-0 box-border flex flex-col gap-[var(--space-3)] overflow-y-auto rounded-[var(--radius-lg)] bg-[var(--surface-l3)] bg-none p-[var(--space-3)] text-[var(--foreground)]"
                data-dragging={isDragging ? "true" : undefined}
                style={
                    dragOffset.x !== 0 || dragOffset.y !== 0
                        ? { translate: `${dragOffset.x}px ${dragOffset.y}px` }
                        : undefined
                }
                initialFocus={getInitialFocus}
                finalFocus="none"
                aria-label="AI 写作辅助"
                data-document-editor-owner={editorOwner}
            >
                <div
                    className="editor-ai-assist__header flex cursor-grab items-center justify-between gap-2 select-none"
                    onPointerDown={handleHeaderPointerDown}
                >
                    <div className="editor-ai-assist__title-group flex min-w-0 items-center gap-1">
                        <ChromeIcon
                            name="sparkles"
                            fallback={Sparkles}
                            size="1em"
                            className="icon-sm shrink-0 text-[var(--accent)]"
                            aria-hidden="true"
                        />
                        <PopoverTitle className="m-0 whitespace-nowrap text-[length:var(--font-title-size)] leading-[var(--font-title-line-height)] font-semibold text-[var(--foreground)]">
                            AI 辅助
                        </PopoverTitle>
                        <span className="whitespace-nowrap rounded-[var(--radius-pill)] bg-[var(--accent-soft)] px-2 py-[2px] text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] font-medium text-[var(--accent)]">
                            {hasSelection ? "选区" : "全文"}
                        </span>
                        {turnCount > 1 && (
                            <span className="max-w-[132px] truncate text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]">
                                第 {turnCount} 轮
                            </span>
                        )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                        {!activeModel || models.length > 1 ? (
                            <Select
                                value={activeModel?.id ?? null}
                                onValueChange={handleModelChange}
                                disabled={isStreaming || modelsRefreshing}
                            >
                                <SelectTrigger
                                    size="sm"
                                    className="editor-ai-assist__model-select min-h-[var(--control-compact-height)] text-[length:var(--font-metadata-size)]"
                                    aria-label="选择 AI 模型"
                                >
                                    <SelectValue>
                                        {activeModel?.displayName ?? "选择模型"}
                                    </SelectValue>
                                </SelectTrigger>
                                <SelectContent align="end">
                                    {models.map((m) => (
                                        <SelectItem key={m.id} value={m.id}>
                                            {m.displayName}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        ) : (
                            <span
                                className="max-w-[132px] truncate text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]"
                                title={activeModel.displayName}
                            >
                                {activeModel.displayName}
                            </span>
                        )}
                        {onAskWithNote && (
                            <Tooltip>
                                <TooltipTrigger
                                    render={
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="icon"
                                            aria-label="转到 AI 问答"
                                            disabled={isStreaming || targetStale}
                                            onClick={(event) => {
                                                const draft =
                                                    customInstruction.trim() ||
                                                    undefined;
                                                void onAskWithNote(
                                                    draft,
                                                    event.currentTarget,
                                                );
                                            }}
                                        />
                                    }
                                >
                                    <ExternalLink
                                        size="1em"
                                        className="icon-sm"
                                        aria-hidden="true"
                                    />
                                </TooltipTrigger>
                                <TooltipContent>
                                    转到 AI 问答，{hasSelection ? "仅引用选区" : "引用正文"}
                                </TooltipContent>
                            </Tooltip>
                        )}
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            aria-label="关闭 AI 辅助"
                            onClick={handleClose}
                        >
                            <X
                                size="1em"
                                className="icon-sm"
                                aria-hidden="true"
                            />
                        </Button>
                    </div>
                </div>

                {!activeModel ? (
                    <p role="status" className="m-0 text-[var(--muted)]">
                        {loadingModel ? "正在读取模型偏好…" : policy.error
                            ? "无法读取模型偏好，请手动选择接收文档的模型。"
                            : "请先选择接收文档的模型。"}
                    </p>
                ) : null}
                {activeModel && <>
                {!pending && !isRefining && !targetStale && (
                    hasSelection ? (
                        context.beforeSelection || context.afterSelection ? (
                            <label className="flex items-center gap-2 text-[var(--muted)]">
                                <Checkbox
                                    checked={includeContext}
                                    disabled={isStreaming || turnCount > 0}
                                    onCheckedChange={(checked) => {
                                        invalidateRequest();
                                        setIncludeContext(checked);
                                    }}
                                />
                                选区外一并发送标题和相邻文字
                            </label>
                        ) : <p className="m-0 text-[var(--muted)]">仅发送所选文字。</p>
                    ) : (
                        <p className="m-0 text-[var(--muted)]">
                            将发送标题和正文，长文仅发送部分内容。标签与双链还会发送候选标签和文档标题。
                        </p>
                    )
                )}
                {pending && !targetStale && !isStreaming && (
                    <section
                        className="flex flex-col gap-2 rounded bg-[var(--surface)] p-3"
                        aria-label="确认发送范围"
                    >
                        <strong>
                            {activeModel.providerName || activeModel.providerId}{" "}
                            · {activeModel.displayName}
                        </strong>
                        <span>
                            {pending.conversationId
                                ? "将发送临时对话上下文。"
                                : "仅用于本次临时对话。"}
                            确认后将发起一次请求。
                        </span>
                        <details>
                            <summary>查看发送内容</summary>
                            <pre className="max-h-40 overflow-auto whitespace-pre-wrap wrap-anywhere">
                                {pending.message || pending.rawInstruction}
                            </pre>
                        </details>
                        <div className="flex flex-wrap gap-2">
                            <Button
                                type="button"
                                variant="outline"
                                onClick={invalidateRequest}
                            >
                                取消
                            </Button>
                            <Button
                                type="button"
                                data-editor-ai-confirm="send"
                                onClick={() => void executeStream(pending)}
                            >
                                确认发送
                            </Button>
                        </div>
                    </section>
                )}
                {!pending && !isRefining && (
                    <div
                        className="flex flex-wrap gap-1"
                        role="group"
                        aria-label="快捷写作指令"
                    >
                        {presets.map((preset) => (
                            <Button
                                key={preset.id}
                                type="button"
                                variant="outline"
                                size="sm"
                                className="min-h-[var(--control-compact-height)]"
                                disabled={isStreaming || targetStale}
                                onClick={() => void runPreset(preset)}
                            >
                                {preset.label}
                            </Button>
                        ))}
                    </div>
                )}

                </>}
                {(activeModel || loadingModel || customInstruction) && <form
                    className="flex items-center gap-2"
                    onSubmit={handleCustomSubmit}
                >
                    <label className="sr-only" htmlFor={inputId}>
                        {isRefining ? "继续微调 AI 结果" : "自定义 AI 指令"}
                    </label>
                    <Input
                        ref={customInputRef}
                        id={inputId}
                        type="text"
                        value={customInstruction}
                        onValueChange={(value) => {
                            invalidateRequest();
                            setCustomInstruction(value);
                        }}
                        placeholder={
                            isRefining
                                ? "继续微调，如「再精简一半」「换正式语气」…"
                                : "输入指令，如「改成要点列表」…"
                        }
                        className="editor-ai-assist__custom-input min-w-0 flex-1"
                        disabled={isStreaming}
                    />
                    {isStreaming ? (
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
                    ) : (
                        <Button
                            type="submit"
                            variant="default"
                            size="sm"
                            disabled={!activeModel || targetStale || !!pending || !customInstruction.trim()}
                        >
                            {isRefining ? "微调" : "生成"}
                        </Button>
                    )}
                </form>}

                {truncatedNotice && (
                    <div
                        className="rounded-[var(--control-radius)] bg-[var(--warning-soft)] px-2 py-1 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--warning)]"
                        role="status"
                    >
                        长文档已按大纲与摘要范围截断
                    </div>
                )}

                {targetStale && (
                    <div
                        className="rounded-[var(--control-radius)] bg-[var(--warning-soft)] px-2 py-1 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--warning)]"
                        role="status"
                    >
                        文档已变化，请关闭后重新选择内容
                    </div>
                )}

                {error && (
                    <div
                        className="editor-ai-assist__error flex items-center gap-2 rounded-[var(--control-radius)] px-3 py-2 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)]"
                        role="alert"
                    >
                        <AlertCircle
                            size="1em"
                            className="icon-sm"
                            aria-hidden="true"
                        />
                        <span>{error}</span>
                    </div>
                )}

                {(isStreaming || output.length > 0) && (
                    <div className="flex min-h-0 flex-1 flex-col gap-2">
                        <div className="flex items-center justify-between gap-2">
                            <span
                                className="text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]"
                                role="status"
                            >
                                {isStreaming ? "生成中…" : "结果预览"}
                            </span>
                            {!isStreaming && output.length > 0 && (
                                <div
                                    className="flex items-center gap-1"
                                    role="group"
                                    aria-label="预览视图"
                                >
                                    <Button
                                        type="button"
                                        variant={
                                            previewMode === "rendered"
                                                ? "outline"
                                                : "ghost"
                                        }
                                        size="sm"
                                        className="min-h-[var(--control-compact-height)] px-2 text-[length:var(--font-metadata-size)]"
                                        aria-pressed={
                                            previewMode === "rendered"
                                        }
                                        onClick={() =>
                                            setPreviewMode("rendered")
                                        }
                                    >
                                        预览
                                    </Button>
                                    {canShowDiff && (
                                        <Button
                                            type="button"
                                            variant={
                                                previewMode === "diff"
                                                    ? "outline"
                                                    : "ghost"
                                            }
                                            size="sm"
                                            className="min-h-[var(--control-compact-height)] px-2 text-[length:var(--font-metadata-size)]"
                                            aria-pressed={
                                                previewMode === "diff"
                                            }
                                            onClick={() =>
                                                setPreviewMode("diff")
                                            }
                                        >
                                            对比
                                        </Button>
                                    )}
                                    <Button
                                        type="button"
                                        variant={
                                            previewMode === "source"
                                                ? "outline"
                                                : "ghost"
                                        }
                                        size="sm"
                                        className="min-h-[var(--control-compact-height)] px-2 text-[length:var(--font-metadata-size)]"
                                        aria-pressed={previewMode === "source"}
                                        onClick={() => setPreviewMode("source")}
                                    >
                                        源码
                                    </Button>
                                </div>
                            )}
                        </div>

                        {canShowStructuredTitles &&
                        previewMode === "rendered" ? (
                            <div
                                className="flex flex-col gap-2"
                                aria-label="推荐标题候选"
                            >
                                {titleSuggestions.map((title) => (
                                    <Button
                                        key={title}
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        className="h-auto justify-start px-3 py-2 text-left whitespace-normal"
                                        onClick={() => {
                                            if (onApplyTitle) void applyOutput(onApplyTitle, title);
                                        }}
                                    >
                                        <span>{title}</span>
                                    </Button>
                                ))}
                            </div>
                        ) : canShowStructuredTagsLinks &&
                          previewMode === "rendered" ? (
                            <div
                                className="editor-ai-assist__structured-box flex flex-col gap-[var(--space-3)] rounded-[var(--control-radius)] border border-[var(--border-subtle)] bg-[var(--surface)] p-[var(--space-3)]"
                                aria-label="推荐标签与双链"
                            >
                                {tagLinkSuggestions.tags.length === 0 &&
                                tagLinkSuggestions.links.length === 0 ? (
                                    <div className="text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]">
                                        未找到可新增的合法标签或已有文档关联。
                                    </div>
                                ) : (
                                    <>
                                        {tagLinkSuggestions.tags.length > 0 && (
                                            <div className="flex flex-col gap-2">
                                                <span className="flex items-center gap-1 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]">
                                                    <Hash
                                                        size="1em"
                                                        className="icon-xs"
                                                        aria-hidden="true"
                                                    />
                                                    推荐标签
                                                </span>
                                                <div className="flex flex-wrap gap-1">
                                                    {tagLinkSuggestions.tags.map(
                                                        (tag) => {
                                                            const checked =
                                                                selectedTags.includes(
                                                                    tag.value,
                                                                );
                                                            return (
                                                                <Button
                                                                    key={
                                                                        tag.value
                                                                    }
                                                                    type="button"
                                                                    variant={
                                                                        checked
                                                                            ? "default"
                                                                            : "outline"
                                                                    }
                                                                    size="sm"
                                                                    className="min-h-[var(--control-compact-height)] gap-1"
                                                                    aria-pressed={
                                                                        checked
                                                                    }
                                                                    onClick={() =>
                                                                        toggleTag(
                                                                            tag.value,
                                                                        )
                                                                    }
                                                                >
                                                                    #{tag.value}
                                                                    {tag.isExisting && (
                                                                        <span className="text-[11px] opacity-78">
                                                                            已有
                                                                        </span>
                                                                    )}
                                                                </Button>
                                                            );
                                                        },
                                                    )}
                                                </div>
                                            </div>
                                        )}
                                        {tagLinkSuggestions.links.length >
                                            0 && (
                                            <div className="flex flex-col gap-2">
                                                <span className="flex items-center gap-1 text-[length:var(--font-metadata-size)] leading-[var(--font-metadata-line-height)] text-[var(--muted)]">
                                                    <Link2
                                                        size="1em"
                                                        className="icon-xs"
                                                        aria-hidden="true"
                                                    />
                                                    关联文档
                                                </span>
                                                <div className="flex flex-wrap gap-1">
                                                    {tagLinkSuggestions.links.map(
                                                        (link) => {
                                                            const checked =
                                                                selectedLinks.includes(
                                                                    link.title,
                                                                );
                                                            return (
                                                                <Button
                                                                    key={
                                                                        link.title
                                                                    }
                                                                    type="button"
                                                                    variant={
                                                                        checked
                                                                            ? "default"
                                                                            : "outline"
                                                                    }
                                                                    size="sm"
                                                                    className="min-h-[var(--control-compact-height)] gap-1"
                                                                    aria-pressed={
                                                                        checked
                                                                    }
                                                                    onClick={() =>
                                                                        toggleLink(
                                                                            link.title,
                                                                        )
                                                                    }
                                                                >
                                                                    [[
                                                                    {link.title}
                                                                    ]]
                                                                </Button>
                                                            );
                                                        },
                                                    )}
                                                </div>
                                            </div>
                                        )}
                                    </>
                                )}
                            </div>
                        ) : previewMode === "diff" && canShowDiff ? (
                            <div
                                className="editor-ai-assist__preview editor-ai-assist__diff flex-1 overflow-y-auto wrap-anywhere whitespace-pre-wrap rounded-[var(--control-radius)] border border-[var(--border-subtle)] bg-[var(--surface)] p-[var(--space-3)]"
                                aria-label="原文与改写对比"
                            >
                                {diffSegments.map((seg, idx) =>
                                    seg.type === "delete" ? (
                                        <del
                                            key={idx}
                                            className="editor-ai-assist__diff-del rounded-[2px] px-[2px] line-through"
                                        >
                                            {seg.text}
                                        </del>
                                    ) : seg.type === "insert" ? (
                                        <ins
                                            key={idx}
                                            className="editor-ai-assist__diff-ins rounded-[2px] px-[2px] no-underline"
                                        >
                                            {seg.text}
                                        </ins>
                                    ) : (
                                        <span key={idx}>{seg.text}</span>
                                    ),
                                )}
                            </div>
                        ) : !isStreaming && previewMode === "rendered" ? (
                            <div
                                className="editor-ai-assist__preview editor-ai-assist__preview--rendered markdown flex-1 overflow-y-auto wrap-anywhere rounded-[var(--control-radius)] border border-[var(--border-subtle)] bg-[var(--surface)] p-[var(--space-3)]"
                                aria-label="AI 生成结果预览"
                            >
                                <Suspense fallback={<>{output}</>}>
                                    <LazyNoteMarkdown body={output} />
                                </Suspense>
                            </div>
                        ) : (
                            <div
                                className="editor-ai-assist__preview flex-1 overflow-y-auto wrap-anywhere whitespace-pre-wrap rounded-[var(--control-radius)] border border-[var(--border-subtle)] bg-[var(--surface)] p-[var(--space-3)]"
                                aria-label="AI 生成结果预览"
                            >
                                {output}
                            </div>
                        )}
                    </div>
                )}

                {output.length > 0 && (
                    <div className="editor-ai-assist__actions flex flex-wrap items-center justify-between gap-2 pt-1">
                        <div className="flex flex-wrap items-center gap-1">
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                disabled={!activeModel || isStreaming || targetStale}
                                onClick={() => void handleRetry()}
                                aria-label="重新生成"
                            >
                                <RotateCcw
                                    size="1em"
                                    className="icon-sm"
                                    aria-hidden="true"
                                />
                                <span>重试</span>
                            </Button>
                            {isRefining && (
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    disabled={isStreaming}
                                    onClick={resetSession}
                                >
                                    拒绝改动
                                </Button>
                            )}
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
                        </div>

                        <div className="flex flex-wrap items-center gap-1">
                            {canShowStructuredTagsLinks &&
                            previewMode === "rendered" ? (
                                <Button
                                    type="button"
                                    variant="default"
                                    size="sm"
                                    disabled={
                                        isStreaming ||
                                        (selectedTags.length === 0 &&
                                            selectedLinks.length === 0)
                                    }
                                    onClick={applyTagsAndLinks}
                                >
                                    <span>应用所选</span>
                                </Button>
                            ) : (
                                showDefaultWriteActions && (
                                    <>
                                        {hasSelection && !targetStale ? (
                                            <>
                                                {onInsertBelow && (
                                                    <Button
                                                        type="button"
                                                        variant="outline"
                                                        size="sm"
                                                        disabled={isStreaming}
                                                        onClick={() =>
                                                            applyOutput(
                                                                onInsertBelow,
                                                            )
                                                        }
                                                    >
                                                        <ArrowDownToLine
                                                            size="1em"
                                                            className="icon-sm"
                                                            aria-hidden="true"
                                                        />
                                                        <span>插入下方</span>
                                                    </Button>
                                                )}
                                                <Button
                                                    type="button"
                                                    variant="default"
                                                    size="sm"
                                                    disabled={isStreaming}
                                                    onClick={() =>
                                                        applyOutput(
                                                            onReplaceSelection,
                                                        )
                                                    }
                                                >
                                                    <Replace
                                                        size="1em"
                                                        className="icon-sm"
                                                        aria-hidden="true"
                                                    />
                                                    <span>替换选区</span>
                                                </Button>
                                            </>
                                        ) : (
                                            <>
                                                <Button
                                                    type="button"
                                                    variant={
                                                        !targetStale &&
                                                        hasCursor &&
                                                        onInsertAtCursor
                                                            ? "outline"
                                                            : "default"
                                                    }
                                                    size="sm"
                                                    disabled={isStreaming}
                                                    onClick={() =>
                                                        applyOutput(
                                                            onAppendToEnd,
                                                        )
                                                    }
                                                >
                                                    <CornerDownLeft
                                                        size="1em"
                                                        className="icon-sm"
                                                        aria-hidden="true"
                                                    />
                                                    <span>插入末尾</span>
                                                </Button>
                                                {!targetStale &&
                                                    hasCursor &&
                                                    onInsertAtCursor && (
                                                        <Button
                                                            type="button"
                                                            variant="default"
                                                            size="sm"
                                                            disabled={
                                                                isStreaming
                                                            }
                                                            onClick={() =>
                                                                applyOutput(
                                                                    onInsertAtCursor,
                                                                )
                                                            }
                                                        >
                                                            <TextCursorInput
                                                                size="1em"
                                                                className="icon-sm"
                                                                aria-hidden="true"
                                                            />
                                                            <span>
                                                                插入光标处
                                                            </span>
                                                        </Button>
                                                    )}
                                            </>
                                        )}
                                    </>
                                )
                            )}
                        </div>
                    </div>
                )}
            </PopoverContent>
        </Popover>
    );
}
