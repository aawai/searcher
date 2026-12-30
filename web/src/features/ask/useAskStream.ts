import { useCallback, useEffect, useRef, useState } from "react";
import { useCommittedRef } from "../../lib/use-committed-ref.ts";
import { api, chatStream } from "../../lib/api.ts";
import { createRandomId } from "../../lib/random-id.ts";
import { errorMessage } from "../../app/state.tsx";
import type { AiStreamTimingDto } from "@shared/contracts.ts";
import type {
    ChatStreamRequest,
    AiMessageDto,
    AiModelDto,
    AttachmentInput,
    GenerationConfig,
    MessageContentPart,
    SourceCitation,
    ToolsConfig,
} from "@shared/ai/types.ts";
import type {
    AskMessageDto,
    ConversationFullData,
    StreamMeta,
} from "./types.ts";
import { sanitizeFailureReason } from "./assistant-message-adapter.ts";

export interface SendChatRequestOptions {
    request?: ChatStreamRequest;
    verifyAiPermission?: () => Promise<boolean>;
    entry?: "inline";
    inheritedTools?: ChatStreamRequest["inheritedTools"];
    onMeta?: (meta: StreamMeta) => void;
    onComplete?:()=>void;
    editMessageId?: string;
    regenerateMessageId?: string;
    parentMessageId?: string;
}

export type SseParseResult =
    | { ok: true; event: string; data: unknown }
    | { ok: false; error: "invalid_json" }
    | null;

export interface StreamDoneState {
    assistantMessageId?: string;
    providerId?: string;
    modelId?: string;
    variantGroupId?: string | null;
    inputTokens?: number | null;
    outputTokens?: number | null;
    timing?: AiStreamTimingDto;
    updatedAt?: number;
    activeLeafMessageId?: string | null;
    revision?: number;
    branchRevision?: number;
    advanced?: boolean;
}

export interface StreamAccumulator {
    meta: StreamMeta | null;
    liveText: string;
    liveParts: MessageContentPart[];
    receivedDone: boolean;
    donePayload?: StreamDoneState;
    streamFailed: boolean;
    errorMessage?: string;
}

export interface TokenFrameBatcherEnv {
    requestAnimationFrame?: (callback: FrameRequestCallback) => number;
    cancelAnimationFrame?: (handle: number) => void;
    getVisibilityState?: () => DocumentVisibilityState | undefined;
}

export interface TokenFrameBatcher {
    markDirty: () => void;
    commitReadBatch: () => void;
    flush: () => void;
    cancel: () => void;
    hasPending: () => boolean;
}

/**
 * Coalesces consecutive SSE `token` events into at most one render per animation frame.
 * Control frames and stream termination cancel any queued frame and flush synchronously.
 * Hidden tabs or environments without `requestAnimationFrame` (e.g. Deno unit tests)
 * flush synchronously per read batch.
 */
export function createTokenFrameBatcher(
    onFlush: () => void,
    env: TokenFrameBatcherEnv = {},
): TokenFrameBatcher {
    let dirty = false;
    let rafId: number | null = null;

    const getRaf = () =>
        "requestAnimationFrame" in env
            ? env.requestAnimationFrame
            : typeof globalThis.requestAnimationFrame === "function"
              ? globalThis.requestAnimationFrame.bind(globalThis)
              : undefined;

    const getCaf = () =>
        "cancelAnimationFrame" in env
            ? env.cancelAnimationFrame
            : typeof globalThis.cancelAnimationFrame === "function"
              ? globalThis.cancelAnimationFrame.bind(globalThis)
              : undefined;

    const getVisibility = () =>
        "getVisibilityState" in env
            ? env.getVisibilityState?.()
            : typeof document !== "undefined"
              ? document.visibilityState
              : undefined;

    const cancelFrame = () => {
        if (rafId !== null) {
            getCaf()?.(rafId);
            rafId = null;
        }
    };

    return {
        markDirty() {
            dirty = true;
        },
        commitReadBatch() {
            if (!dirty) return;
            const raf = getRaf();
            const caf = getCaf();
            const hidden = getVisibility() === "hidden";
            if (hidden || !raf || !caf) {
                cancelFrame();
                dirty = false;
                onFlush();
                return;
            }
            if (rafId === null) {
                rafId = raf(() => {
                    rafId = null;
                    if (!dirty) return;
                    dirty = false;
                    onFlush();
                });
            }
        },
        flush() {
            cancelFrame();
            if (!dirty) return;
            dirty = false;
            onFlush();
        },
        cancel() {
            cancelFrame();
            dirty = false;
        },
        hasPending() {
            return dirty || rafId !== null;
        },
    };
}

export interface UseAskStreamOptions {
    user: { id: string } | null;
    models: AiModelDto[];
    selectedModelId: string | null;
    conversation: ConversationFullData | null;
    setConversation: React.Dispatch<
        React.SetStateAction<ConversationFullData | null>
    >;
    loadHistory?: (mode: "silent") => Promise<void>;
    setError: (error: string | null) => void;
    setInput?: (text: string) => void;
    newConvHistoryEnabled: boolean;
    newConvSystemInstruction: string | null;
    toolsConfig: ToolsConfig;
    generationConfig: GenerationConfig;
    generationEpochRef?: React.MutableRefObject<number>;
    onTemporaryLease?: (
        conversationId: string,
        lease: { id: string; expiresAt: number },
        active: boolean,
    ) => void;
}

export interface UseAskStreamResult {
    isStreaming: boolean;
    setIsStreaming: React.Dispatch<React.SetStateAction<boolean>>;
    abortRef: React.MutableRefObject<AbortController | null>;
    stop: () => void;
    reset: () => void;
    sendChatRequest: (
        messageText: string,
        attachmentsInput?: AttachmentInput[],
        options?: SendChatRequestOptions,
    ) => Promise<boolean>;
}

/**
 * Parses a single Server-Sent Events (SSE) block.
 * Returns null if the block does not contain both event and data fields.
 */
export function parseSseBlock(block: string): SseParseResult {
    const eventMatch = /^event: (.+)$/m.exec(block);
    const dataMatch = /^data: (.+)$/m.exec(block);
    const event = eventMatch?.[1]?.trim();
    const rawData = dataMatch?.[1]?.trim();
    if (!event || !rawData) return null;

    try {
        const data = JSON.parse(rawData);
        return { ok: true, event, data };
    } catch {
        return { ok: false, error: "invalid_json" };
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === "object";
}

/**
 * Applies a parsed SSE event to the stream accumulator.
 */
export function applySseEvent(
    acc: StreamAccumulator,
    event: string,
    data: unknown,
): void {
    switch (event) {
        case "meta": {
            if (
                !isRecord(data) ||
                typeof data.conversationId !== "string" ||
                typeof data.userMessageId !== "string" ||
                typeof data.assistantMessageId !== "string"
            )
                return;
            const lease =
                isRecord(data.temporaryLease) &&
                typeof data.temporaryLease.id === "string" &&
                typeof data.temporaryLease.expiresAt === "number"
                    ? {
                          temporaryLease: {
                              id: data.temporaryLease.id,
                              expiresAt: data.temporaryLease.expiresAt,
                          },
                      }
                    : {};
            acc.meta = {
                type: "meta",
                conversationId: data.conversationId,
                userMessageId: data.userMessageId,
                assistantMessageId: data.assistantMessageId,
                title: typeof data.title === "string" ? data.title : undefined,
                ...lease,
                ...(typeof data.taskId === "string"
                    ? { taskId: data.taskId }
                    : {}),
                ...(typeof data.branchRevision === "number"
                    ? { branchRevision: data.branchRevision }
                    : {}),
                ...(typeof data.revision === "number"
                    ? { revision: data.revision }
                    : {}),
                ...(typeof data.activeLeafMessageId === "string" ||
                data.activeLeafMessageId === null
                    ? { activeLeafMessageId: data.activeLeafMessageId }
                    : {}),
            };
            return;
        }
        case "token":
            if (typeof data === "string") acc.liveText += data;
            return;
        case "done": {
            acc.receivedDone = true;
            if (isRecord(data)) {
                const usage = isRecord(data.usage) ? data.usage : null;
                const readNullableNumber = (
                    primary: unknown,
                    fallback: unknown,
                ): number | null | undefined => {
                    if (typeof primary === "number" || primary === null) {
                        return primary;
                    }
                    if (typeof fallback === "number" || fallback === null) {
                        return fallback;
                    }
                    return undefined;
                };
                const inputTokens = readNullableNumber(
                    data.inputTokens,
                    usage?.inputTokens,
                );
                const outputTokens = readNullableNumber(
                    data.outputTokens,
                    usage?.outputTokens,
                );
                const rawTiming = isRecord(data.timing) ? data.timing : null;
                const timing: AiStreamTimingDto | undefined =
                    rawTiming &&
                    typeof rawTiming.durationMs === "number" &&
                    Number.isFinite(rawTiming.durationMs)
                        ? {
                              durationMs: rawTiming.durationMs,
                              firstTokenMs:
                                  typeof rawTiming.firstTokenMs === "number" &&
                                  Number.isFinite(rawTiming.firstTokenMs)
                                      ? rawTiming.firstTokenMs
                                      : null,
                              toolDurationMs:
                                  typeof rawTiming.toolDurationMs ===
                                      "number" &&
                                  Number.isFinite(rawTiming.toolDurationMs)
                                      ? rawTiming.toolDurationMs
                                      : 0,
                          }
                        : undefined;
                acc.donePayload = {
                    ...(typeof data.assistantMessageId === "string"
                        ? { assistantMessageId: data.assistantMessageId }
                        : {}),
                    ...(typeof data.providerId === "string"
                        ? { providerId: data.providerId }
                        : {}),
                    ...(typeof data.modelId === "string"
                        ? { modelId: data.modelId }
                        : {}),
                    ...(typeof data.variantGroupId === "string" ||
                    data.variantGroupId === null
                        ? { variantGroupId: data.variantGroupId }
                        : {}),
                    ...(inputTokens !== undefined ? { inputTokens } : {}),
                    ...(outputTokens !== undefined ? { outputTokens } : {}),
                    ...(timing ? { timing } : {}),
                    ...(typeof data.updatedAt === "number"
                        ? { updatedAt: data.updatedAt }
                        : {}),
                    ...(typeof data.revision === "number"
                        ? { revision: data.revision }
                        : {}),
                    ...(typeof data.branchRevision === "number"
                        ? { branchRevision: data.branchRevision }
                        : {}),
                    ...(typeof data.advanced === "boolean"
                        ? { advanced: data.advanced }
                        : {}),
                    ...(typeof data.activeLeafMessageId === "string" ||
                    data.activeLeafMessageId === null
                        ? { activeLeafMessageId: data.activeLeafMessageId }
                        : {}),
                };
            }
            return;
        }
        case "tool-call":
            if (isRecord(data)) {
                const call = data as {
                    callId: string;
                    toolName: "documents" | "apps" | "webSearch";
                    args: Record<string, unknown>;
                };
                acc.liveParts = acc.liveParts.concat({
                    type: "tool-call",
                    callId: call.callId,
                    toolName: call.toolName,
                    args: call.args,
                });
            }
            return;
        case "tool-result":
            if (isRecord(data)) {
                const res = data as {
                    callId: string;
                    toolName: "documents" | "apps" | "webSearch";
                    result: unknown;
                    error?: string;
                    durationMs?: number;
                };
                acc.liveParts = acc.liveParts.concat({
                    type: "tool-result",
                    callId: res.callId,
                    toolName: res.toolName,
                    result: res.result,
                    error: res.error,
                    ...(typeof res.durationMs === "number" &&
                    Number.isFinite(res.durationMs)
                        ? { durationMs: res.durationMs }
                        : {}),
                });
            }
            return;
        case "sources":
            if (isRecord(data)) {
                acc.liveParts = acc.liveParts.concat({
                    type: "sources",
                    sources: (data as { sources: SourceCitation[] }).sources,
                });
            }
            return;
        case "error":
            acc.streamFailed = true;
            acc.errorMessage =
                typeof data === "string"
                    ? data
                    : isRecord(data) && typeof data.message === "string"
                      ? data.message
                      : isRecord(data) && typeof data.error === "string"
                        ? data.error
                        : "模型返回错误。";
            return;
    }
}

/**
 * Creates an optimistic conversation snapshot incorporating streaming tokens,
 * tool calls/results, sources, and message tree parentage.
 */
export function createOptimisticStreamSnapshot(params: {
    previous: ConversationFullData | null;
    meta: StreamMeta;
    userId: string;
    submittedText: string;
    attachments: AttachmentInput[];
    liveText: string;
    liveParts: MessageContentPart[];
    providerId: string;
    modelId: string;
    isAborted: boolean;
    isFailed?: boolean;
    isDone?: boolean;
    inputTokens?: number | null;
    outputTokens?: number | null;
    timing?: AiStreamTimingDto;
    updatedAt?: number;
    variantGroupId?: string | null;
    failureReason?: string;
    timestamp: number;
    effectiveHistoryEnabled: boolean;
    effectiveSystemInstruction: string | null;
    options?: SendChatRequestOptions;
}): ConversationFullData {
    const {
        previous,
        meta,
        userId,
        submittedText,
        attachments,
        liveText,
        liveParts,
        providerId,
        modelId,
        isAborted,
        isFailed,
        isDone,
        inputTokens,
        outputTokens,
        timing,
        updatedAt,
        variantGroupId,
        failureReason,
        timestamp,
        effectiveHistoryEnabled,
        effectiveSystemInstruction,
        options,
    } = params;

    const current =
        previous?.conversation.id === meta.conversationId ? previous : null;
    const existingMessages = current?.messages ?? [];
    const sourceMessage = existingMessages.find(
        (m) => m.id === options?.editMessageId,
    );

    const userMessageId = meta.userMessageId ?? "temp-user";
    const assistantMessageId = meta.assistantMessageId ?? "temp-assistant";

    const userMessage: AiMessageDto = {
        id: userMessageId,
        conversationId: meta.conversationId,
        parentMessageId: options?.editMessageId
            ? (sourceMessage?.parentMessageId ?? null)
            : (options?.parentMessageId ?? null),
        role: "user",
        sideThreadId: options?.request?.sideThreadId,
        content: submittedText,
        parts: [
            { type: "text", text: submittedText },
            ...attachments.map((a) => ({
                type: "attachment" as const,
                id: a.id,
                name: a.name,
                mimeType: a.mimeType,
                data: a.data,
            })),
        ],
        providerId: null,
        modelId: null,
        status: "complete",
        variantGroupId: null,
        inputTokens: null,
        outputTokens: null,
        createdAt: timestamp,
    };

    const terminalComplete = Boolean(isDone) && !isAborted && !isFailed;
    const hasMetricsPart = liveParts.some((p) => p.type === "metrics");
    const assistantParts: MessageContentPart[] = [
        { type: "text", text: liveText },
        ...liveParts,
        ...(terminalComplete && timing && !hasMetricsPart
            ? [
                  {
                      type: "metrics" as const,
                      durationMs: timing.durationMs,
                      firstTokenMs: timing.firstTokenMs,
                      toolDurationMs: timing.toolDurationMs,
                  },
              ]
            : []),
    ];
    const assistantMessage: AskMessageDto = {
        id: assistantMessageId,
        conversationId: meta.conversationId,
        parentMessageId: userMessageId,
        role: "assistant",
        sideThreadId: options?.request?.sideThreadId,
        content: liveText,
        parts: assistantParts,
        providerId,
        modelId,
        status: isAborted
            ? "interrupted"
            : isFailed
              ? "failed"
              : terminalComplete
                ? "complete"
                : "streaming",
        ...(isFailed && failureReason
            ? { failureReason: sanitizeFailureReason(failureReason) }
            : {}),
        variantGroupId:
            variantGroupId !== undefined
                ? variantGroupId
                : (options?.regenerateMessageId ?? null),
        inputTokens: terminalComplete ? (inputTokens ?? null) : null,
        outputTokens: terminalComplete ? (outputTokens ?? null) : null,
        createdAt: timestamp + 1,
    };

    return {
        conversation: {
            ...(current?.conversation ?? {
                id: meta.conversationId,
                userId,
                title: meta.title ?? submittedText.slice(0, 60),
                historyEnabled: effectiveHistoryEnabled,
                interaction: effectiveHistoryEnabled
                    ? options?.request?.interaction
                    : undefined,
                systemInstruction: effectiveSystemInstruction,
                createdAt: timestamp,
                updatedAt: timestamp,
            }),
            ...(terminalComplete && typeof updatedAt === "number"
                ? { updatedAt }
                : {}),
            ...(options?.request ? { spaceId: options.request.spaceId } : {}),
            ...(meta.revision !== undefined ? { revision: meta.revision } : {}),
            ...(meta.branchRevision !== undefined ? { branchRevision: meta.branchRevision } : {}),
            activeLeafMessageId: options?.request
                ? meta.activeLeafMessageId ?? null
                : terminalComplete && meta.activeLeafMessageId !== undefined
                  ? meta.activeLeafMessageId
                  : assistantMessageId,
        },
        messages: [
            ...existingMessages.filter((m) => m.id !== assistantMessageId),
            ...(existingMessages.some((m) => m.id === userMessageId)
                ? []
                : [userMessage]),
            assistantMessage,
        ],
    };
}
export function mergeCanonicalConversation(params: {
    canonical: ConversationFullData;
    previous: ConversationFullData | null;
    currentFailure?: {
        assistantMessageId: string;
        reason: string;
    };
}): ConversationFullData {
    let previousFailureReasons: Map<string, string> | undefined;
    for (const message of params.previous?.messages ?? []) {
        if (message.status === "failed" && message.failureReason) {
            previousFailureReasons ??= new Map();
            previousFailureReasons.set(
                message.id,
                sanitizeFailureReason(message.failureReason),
            );
        }
    }

    const currentFailureReason = params.currentFailure
        ? sanitizeFailureReason(params.currentFailure.reason)
        : undefined;
    if (!previousFailureReasons && !currentFailureReason) {
        return params.canonical;
    }

    return {
        ...params.canonical,
        messages: params.canonical.messages.map((message) => {
            const failureReason =
                message.id === params.currentFailure?.assistantMessageId
                    ? currentFailureReason
                    : message.status === "failed"
                      ? (previousFailureReasons?.get(message.id) ??
                        message.failureReason)
                      : message.failureReason;
            if (!failureReason || failureReason === message.failureReason) {
                return message;
            }
            return { ...message, failureReason };
        }),
    };
}

/**
 * Determines whether canonical conversation data from the backend should update
 * the client conversation state. If an aborted or failed stream has not yet
 * reached a terminal status on the server, retain the local terminal snapshot.
 */
export function shouldApplyCanonicalConversation(params: {
    isAborted: boolean;
    isFailed?: boolean;
    canonicalMessages: AiMessageDto[];
    assistantMessageId?: string;
}): boolean {
    if (!params.isAborted && !params.isFailed) return true;
    if (!params.assistantMessageId) return true;
    const response = params.canonicalMessages.find(
        (message) => message.id === params.assistantMessageId,
    );
    return response !== undefined && response.status !== "streaming";
}

function rethrowChatTransportError(cause: unknown): never {
    if (!(cause instanceof TypeError)) throw cause;
    throw new Error("AI 请求失败，请检查网络后重试。", { cause });
}

/**
 * Hook managing the Ask page streaming request lifecycle, SSE parsing,
 * optimistic snapshot updates, abort handling, and Searcher backend reconciliation.
 */
export function useAskStream(options: UseAskStreamOptions): UseAskStreamResult {
    const [isStreaming, setIsStreaming] = useState(false);
    const internalEpochRef = useRef(0);
    const epochRef = options.generationEpochRef ?? internalEpochRef;
    const abortRef = useRef<AbortController | null>(null);
    const latestRef = useCommittedRef(options);

    const stop = useCallback(() => {
        abortRef.current?.abort();
    }, []);

    const reset = useCallback(() => {
        const controller = abortRef.current;
        abortRef.current = null;
        controller?.abort();
        setIsStreaming(false);
    }, []);

    useEffect(() => () => abortRef.current?.abort(), []);

    const sendChatRequest = useCallback(
        async (
            messageText: string,
            attachmentsInput?: AttachmentInput[],
            sendOptions?: SendChatRequestOptions,
        ): Promise<boolean> => {
            const text = messageText.trim();
            const atts = attachmentsInput ?? [];
            const opts = latestRef.current;

            if (
                (!text &&
                    atts.length === 0 &&
                    !sendOptions?.regenerateMessageId) ||
                abortRef.current !== null ||
                !opts.user
            ) {
                return false;
            }

            const recipient = sendOptions?.request;
            if (!opts.selectedModelId && !recipient?.modelId) {
                opts.setError("请先选择一个可用的 AI 模型后再发送。");
                return false;
            }

            const model = opts.models.find(
                (m) => recipient?.modelId
                    ? m.providerId === recipient.providerId && m.modelId === recipient.modelId
                    : m.id === opts.selectedModelId,
            );
            if (!model) {
                opts.setError("当前选择的模型不可用，请重新选择。");
                return false;
            }
            const currentUser = opts.user;
            const currentEpoch = ++epochRef.current;
            const controller = new AbortController();
            abortRef.current = controller;
            setIsStreaming(true);
            opts.setError(null);

            const submittedText = text;
            if (!sendOptions?.regenerateMessageId) opts.setInput?.("");

            const acc: StreamAccumulator = {
                meta: null,
                liveText: "",
                liveParts: [],
                receivedDone: false,
                streamFailed: false,
            };

            const currentConversation = opts.conversation;
            const effectiveHistoryEnabled =
                currentConversation?.conversation.historyEnabled ??
                opts.newConvHistoryEnabled;
            const effectiveSystemInstruction =
                currentConversation?.conversation.systemInstruction ??
                opts.newConvSystemInstruction;
            const now = Date.now();

            function publishStream() {
                if (!acc.meta || currentEpoch !== epochRef.current) return;
                const donePayload = acc.donePayload;
                const meta = donePayload
                    ? {
                          ...acc.meta,
                          assistantMessageId: donePayload.assistantMessageId ?? acc.meta.assistantMessageId,
                          activeLeafMessageId: donePayload.activeLeafMessageId !== undefined
                              ? donePayload.activeLeafMessageId
                              : acc.meta.activeLeafMessageId,
                          revision: donePayload.revision ?? acc.meta.revision,
                          branchRevision: donePayload.branchRevision ?? acc.meta.branchRevision,
                      }
                    : acc.meta;
                // A queued updater can replay after later frames or an abort.
                const { liveText, liveParts, streamFailed, receivedDone, errorMessage } = acc;
                const isAborted = controller.signal.aborted;
                latestRef.current.setConversation((previous) =>
                    createOptimisticStreamSnapshot({
                        previous,
                        meta,
                        userId: currentUser.id,
                        submittedText,
                        attachments: atts,
                        liveText,
                        liveParts,
                        providerId:
                            donePayload?.providerId ?? model!.providerId,
                        modelId: donePayload?.modelId ?? model!.modelId,
                        isAborted,
                        isFailed: streamFailed,
                        isDone: receivedDone,
                        inputTokens: donePayload?.inputTokens,
                        outputTokens: donePayload?.outputTokens,
                        timing: donePayload?.timing,
                        updatedAt: donePayload?.updatedAt,
                        variantGroupId: donePayload?.variantGroupId,
                        failureReason: errorMessage,
                        timestamp: now,
                        effectiveHistoryEnabled,
                        effectiveSystemInstruction,
                        options: sendOptions,
                    }),
                );
            }

            const tokenBatcher = createTokenFrameBatcher(publishStream);
            const handleAbortSignal = () => {
                tokenBatcher.cancel();
            };
            controller.signal.addEventListener("abort", handleAbortSignal, {
                once: true,
            });

            const handleBlock = (block: string) => {
                const parseResult = parseSseBlock(block);
                if (!parseResult) return;
                if (!parseResult.ok) {
                    tokenBatcher.cancel();
                    acc.streamFailed = true;
                    acc.errorMessage = "返回数据异常，生成未完成。";
                    if (currentEpoch === epochRef.current)
                        latestRef.current.setError(acc.errorMessage);
                    publishStream();
                    return;
                }
                applySseEvent(acc, parseResult.event, parseResult.data);
                if (parseResult.event === "token") {
                    tokenBatcher.markDirty();
                    return;
                }
                // Any control frame cancels pending rAF and synchronously flushes
                // accumulated tokens alongside the control state.
                tokenBatcher.cancel();
                if (
                    parseResult.event === "meta" &&
                    acc.meta &&
                    currentEpoch === epochRef.current
                )
                    sendOptions?.onMeta?.(acc.meta);
                if (parseResult.event === "meta" && acc.meta?.temporaryLease) {
                    latestRef.current.onTemporaryLease?.(
                        acc.meta.conversationId,
                        acc.meta.temporaryLease,
                        currentEpoch === epochRef.current &&
                            !controller.signal.aborted,
                    );
                }
                if (acc.errorMessage && currentEpoch === epochRef.current) {
                    latestRef.current.setError(acc.errorMessage);
                }
                publishStream();
            };

            try {
                const { toolsConfig: currentTools, generationConfig: gen } =
                    latestRef.current;

                const response = await chatStream({
                    method: "POST",
                    expectedUserId: currentUser.id,
                    verifyAiPermission: sendOptions?.verifyAiPermission,
                    body: JSON.stringify(
                        sendOptions?.request ? {
                            ...sendOptions.request,
                            requestKey: sendOptions.request.requestKey ?? createRandomId(),
                        } : {
                            entry: sendOptions?.entry,
                            inheritedTools: sendOptions?.inheritedTools,
                            requestKey: createRandomId(),
                            conversationId:
                                currentConversation?.conversation.id,
                            expectedBranchRevision:currentConversation?.conversation.branchRevision,
                            expectedActiveLeafMessageId:currentConversation?currentConversation.conversation.activeLeafMessageId??null:undefined,
                            expectedRevision:currentConversation?.conversation.revision,
                            configurationId:model.configurationId,
                            providerId: model.providerId,
                            modelId: model.modelId,
                            message: submittedText,
                            parentMessageId: sendOptions?.parentMessageId,
                            editMessageId: sendOptions?.editMessageId,
                            regenerateMessageId:
                                sendOptions?.regenerateMessageId,
                            historyEnabled: effectiveHistoryEnabled,
                            systemInstruction:
                                effectiveSystemInstruction ?? undefined,
                            attachments: atts.length > 0 ? atts : undefined,
                            tools: model.supportsTools
                                ? currentTools
                                : currentTools.webSearch ? { webSearch: true } : undefined,
                            reasoningEffort: gen.reasoningEffort,
                            temperature: gen.temperature,
                            topP: gen.topP,
                            maxTokens: gen.maxTokens,
                        },
                    ),
                    signal: controller.signal,
                }).catch(rethrowChatTransportError);

                if (!response.ok || !response.body) {
                    const payload = await response.json().catch(() => null);
                    throw new Error(
                        response.status === 401
                            ? "登录已过期，请重新登录。"
                            : (payload?.message ??
                                  `请求失败（HTTP ${response.status}）`),
                    );
                }

                const reader = response.body.getReader();
                const decoder = new TextDecoder();
                let buffer = "";

                while (true) {
                    let chunk: ReadableStreamReadResult<Uint8Array>;
                    try {
                        chunk = await reader.read();
                    } catch (error) {
                        rethrowChatTransportError(error);
                    }
                    if (chunk.done) break;
                    buffer += decoder.decode(chunk.value, { stream: true });
                    const blocks = buffer.split(/\r?\n\r?\n/);
                    buffer = blocks.pop() ?? "";
                    for (const b of blocks) handleBlock(b);
                    tokenBatcher.commitReadBatch();
                }
                if (buffer.trim()) handleBlock(buffer);
                tokenBatcher.flush();

                if (
                    !controller.signal.aborted &&
                    (!acc.meta || !acc.receivedDone) &&
                    !acc.streamFailed
                ) {
                    acc.streamFailed = true;
                    throw new Error(
                        acc.meta
                            ? "连接提前中断，已生成的内容会保留。"
                            : "未收到有效响应，生成未完成。",
                    );
                }
            } catch (e) {
                tokenBatcher.cancel();
                if (!controller.signal.aborted) {
                    acc.streamFailed = true;
                    // A server error frame can arrive just before the connection drops.
                    acc.errorMessage ??= e instanceof Error ? e.message : errorMessage(e);
                    if (currentEpoch === epochRef.current)
                        latestRef.current.setError(acc.errorMessage);
                    publishStream();
                }
            } finally {
                controller.signal.removeEventListener(
                    "abort",
                    handleAbortSignal,
                );
                tokenBatcher.cancel();
                if (controller.signal.aborted) publishStream();

                if (
                    acc.streamFailed &&
                    currentEpoch === epochRef.current &&
                    !sendOptions?.regenerateMessageId
                ) {
                    latestRef.current.setInput?.(submittedText);
                }

                const completedNormally =
                    acc.receivedDone &&
                    !controller.signal.aborted &&
                    !acc.streamFailed;

                if (completedNormally) {
                    if(currentEpoch===epochRef.current)sendOptions?.onComplete?.();
                    // Terminal optimistic state (`status: "complete"` + usage) has already
                    // been committed on `done`; release streaming immediately with zero tail latency.
                    if (abortRef.current === controller) {
                        abortRef.current = null;
                    }
                    if (currentEpoch === epochRef.current) {
                        setIsStreaming(false);
                    }
                    if (acc.meta && currentEpoch === epochRef.current) {
                        // The sidebar refresh must not delay or fail a completed answer.
                        void opts.loadHistory?.("silent").catch(() => {});
                    }
                } else {
                    // Only update conversation state if epoch matches (prevents hijacking on conversation switch)
                    if (acc.meta && currentEpoch === epochRef.current) {
                        const convId = acc.meta.conversationId;
                        const recovered = await Promise.all([
                            api<ConversationFullData>(
                                `/api/ai/conversations/${
                                    encodeURIComponent(convId)
                                }`,
                            ),
                            opts.loadHistory?.("silent"),
                        ]).catch(() => null);
                        // A failed refresh must not replace the stream error or turn a stop into a failure.
                        if (recovered && currentEpoch === epochRef.current) {
                            const [currentConv] = recovered;
                            // Abort returns before the server finishes persisting its partial answer.
                            // Keep the observed stream snapshot until canonical data is terminal.
                            if (
                                shouldApplyCanonicalConversation({
                                    isAborted: controller.signal.aborted,
                                    isFailed: acc.streamFailed,
                                    canonicalMessages: currentConv.messages,
                                    assistantMessageId:
                                        acc.meta.assistantMessageId,
                                })
                            ) {
                                const assistantMessageId =
                                    acc.meta.assistantMessageId;
                                const currentFailure = acc.streamFailed &&
                                        acc.errorMessage &&
                                        assistantMessageId
                                    ? {
                                        assistantMessageId,
                                        reason: acc.errorMessage,
                                    }
                                    : undefined;
                                latestRef.current.setConversation(
                                    mergeCanonicalConversation({
                                        canonical: currentConv,
                                        previous: currentConversation,
                                        currentFailure,
                                    }),
                                );
                            }
                        }
                    }

                    if (abortRef.current === controller) {
                        abortRef.current = null;
                    }
                    if (currentEpoch === epochRef.current) {
                        setIsStreaming(false);
                    }
                }
            }

            return currentEpoch !== epochRef.current || !acc.streamFailed;
        },
        [epochRef, latestRef],
    );

    return {
        isStreaming,
        setIsStreaming,
        abortRef,
        stop,
        reset,
        sendChatRequest,
    };
}
