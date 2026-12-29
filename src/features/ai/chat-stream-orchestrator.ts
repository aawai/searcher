import type { DatabaseStore } from "../../db/database.ts";
import {
    type AiBlobStore,
    encodeBytesToBase64,
} from "../../internal/storage/binary-asset-store.ts";
import {
    prepareChat,
    estimateTokens,
    reauthorizeChat,
    checkChatReferences,
    type PreparedChat,
    type ChatTarget,
} from "./chat-plan.ts";
import {
    openChat,
    stageTurn,
    commitTurn,
    committedResult,
    retainsAssistant,
    checkTaskAnswer,
    type TerminalData,
} from "./chat-persistence.ts";
import { readAiAsset, collectAiAssets } from "./asset-service.ts";
import { publishAiChange } from "./ai-events.ts";
import { imageProposalPart } from "./image-proposal.ts";
import { verifyEvidence } from "./evidence.ts";
import { analyzeBatches } from "./full-analysis.ts";
import { markMemoriesUsed } from "./space-service.ts";
import type { TaskCompletion, TaskContext } from "./task-executor.ts";
import type { AttachmentPart } from "./types.ts";
import type { aiMessages } from "../../db/ai-schema.ts";
import { projectMessage } from "@shared/ai/projection.ts";
export type { PreparedChat } from "./chat-plan.ts";

import { decryptApiKey } from "./crypto.ts";
import {
    type OpenAIChatMessage,
    type StreamEvent,
    isProviderRejection,
    outputIncomplete,
    streamOpenAIChat,
} from "./client.ts";
import { streamOpenAIResponses } from "./responses-client.ts";
import { streamGeminiSearch } from "./gemini-search-client.ts";
import type { AiStreamDonePayload } from "@shared/contracts.ts";
import { attachmentText, defaultAiBlobStore } from "./attachments.ts";
import {
    executeToolCall,
    resolveCanonicalToolName,
} from "./tools.ts";
import type { ChatStreamRequest, MessageContentPart } from "./types.ts";
import type { ActiveStreamTracker } from "./active-stream-tracker.ts";
import type { AiProviderService } from "./provider-service.ts";
import { type AiTemporaryLeaseService } from "./temporary-lease-service.ts";
import type { AiWebSearchService } from "./web-search/service.ts";
import {
    buildFinalSynthesisMessages,
    type CollectedToolEvidence,
    RawToolMarkupStreamGuard,
    stripRawToolMarkup,
} from "./tool-synthesis.ts";
import { AiServiceError } from "./errors.ts";

function roundTokens(messages: OpenAIChatMessage[]) {
    let tokens = 0;
    for (const message of messages) {
        tokens += 6;
        if (typeof message.content === "string")
            tokens += estimateTokens(message.content);
        else
            for (const part of message.content)
                tokens += part.type === "image_url" ? 1024 : estimateTokens(part.text);
        if (message.tool_calls)
            tokens += estimateTokens(JSON.stringify(message.tool_calls));
        if (message.tool_call_id) tokens += estimateTokens(message.tool_call_id);
    }
    return tokens;
}

interface ChatStreamOptions {
    attachmentsValidated?: boolean;
    prepared?: PreparedChat;
    task?: TaskContext;
    live?: boolean;
    finish?: (completion: TaskCompletion) => void;
    step?: (value: string) => Promise<void>;
}

export type ChatStreamEvent =
    | {
          event:
              | "meta"
              | "token"
              | "tool-call"
              | "tool-result"
              | "sources"
              | "error";
          data: unknown;
      }
    | {
          event: "done";
          data: AiStreamDonePayload;
      };

export interface AiChatStreamOrchestratorDeps {
    store: DatabaseStore;
    now: () => number;
    encryptionKey?: string;
    fetchFn: typeof fetch;
    activeStreams: ActiveStreamTracker;
    providers: AiProviderService;
    temporaryLeases: AiTemporaryLeaseService;
    webSearch: AiWebSearchService;
    getAiBlobs?: () => AiBlobStore;
}

export const publicWebRecipient = {
    providerId: "public-web",
    modelId: "fetch-webpage",
};

export function chatSearchRecipient(search: PreparedChat["search"]) {
    if (search.channel !== "external" || !search.recipient) return undefined;
    return { providerId: "search:" + search.recipient, modelId: "web-search" };
}

export class AiChatStreamOrchestrator {
    readonly #store: DatabaseStore;
    readonly #now: () => number;
    readonly #encryptionKey?: string;
    readonly #fetchFn: typeof fetch;
    readonly #activeStreams: ActiveStreamTracker;
    readonly #providers: AiProviderService;
    readonly #temporaryLeases: AiTemporaryLeaseService;
    readonly #webSearch: AiWebSearchService;
    readonly #getAiBlobs: () => AiBlobStore;

    constructor(deps: AiChatStreamOrchestratorDeps) {
        this.#store = deps.store;
        this.#now = deps.now;
        this.#encryptionKey = deps.encryptionKey;
        this.#fetchFn = deps.fetchFn;
        this.#activeStreams = deps.activeStreams;
        this.#providers = deps.providers;
        this.#temporaryLeases = deps.temporaryLeases;
        this.#webSearch = deps.webSearch;
        const fallbackStore = deps.getAiBlobs
            ? undefined
            : defaultAiBlobStore(deps.store);
        this.#getAiBlobs = deps.getAiBlobs ?? (() => fallbackStore!);
    }

    async #buildLlmMessages(params: {
        userId: string;
        systemInstruction?: string;
        branchChain: (typeof aiMessages.$inferSelect)[];
        vision: boolean;
        request: ChatStreamRequest;
        hasImages: boolean;
        attachmentParts: AttachmentPart[];
    }): Promise<OpenAIChatMessage[]> {
        const {
            userId,
            systemInstruction,
            branchChain,
            vision,
            request,
            hasImages,
            attachmentParts,
        } = params;
        const llmMessages: OpenAIChatMessage[] = [];
        if (systemInstruction) {
            llmMessages.push({
                role: "system",
                content: systemInstruction,
            });
        }

        // Pre-parse user message parts once and batch-fetch all distinct historical image blobs.
        const parsedPartsByMsgId = new Map<string, unknown[]>();
        const blobIdSet = new Set<string>();
        for (const m of branchChain) {
            if (m.role === "user" && m.partsJson) {
                try {
                    const parts = JSON.parse(m.partsJson);
                    if (Array.isArray(parts)) {
                        parsedPartsByMsgId.set(m.id, parts);
                        if (vision) {
                            for (const p of parts) {
                                if (
                                    p &&
                                    typeof p === "object" &&
                                    p.type === "attachment" &&
                                    p.mimeType?.startsWith("image/") &&
                                    typeof p.id === "string" &&
                                    p.id.length > 0
                                ) {
                                    blobIdSet.add(p.id);
                                }
                            }
                        }
                    }
                } catch {
                    // fallback to plain content below
                }
            }
        }

        const blobMap = new Map<string, string>();
        if (blobIdSet.size > 0) {
            const blobs = this.#getAiBlobs();
            for (const id of blobIdSet) {
                const asset = await readAiAsset(
                    this.#store,
                    blobs,
                    userId,
                    id,
                    { kind: "conversation", id: branchChain[0].conversationId },
                );
                if (!asset)
                    throw new AiServiceError(
                        "历史图片不可用，请排除图片或重新选择。",
                        409,
                    );
                blobMap.set(
                    id,
                    "data:" +
                        asset.mimeType +
                        ";base64," +
                        encodeBytesToBase64(asset.bytes),
                );
            }
        }

        for (const m of branchChain) {
            const parts = parsedPartsByMsgId.get(m.id);
            if (parts) {
                const blocks: Array<
                    | { type: "text"; text: string }
                    | {
                          type: "image_url";
                          image_url: { url: string };
                      }
                > = [];
                for (const rawPart of parts) {
                    const p = rawPart as {
                        type?: string;
                        id?: string;
                        name?: string;
                        mimeType?: string;
                        data?: string;
                        text?: string;
                    };
                    if (
                        p.type === "attachment" &&
                        p.mimeType?.startsWith("image/")
                    ) {
                        if (vision) {
                            const data = p.id ? blobMap.get(p.id) : undefined;
                            if (data) {
                                blocks.push({
                                    type: "image_url",
                                    image_url: { url: data },
                                });
                            }
                        } else {
                            blocks.push({
                                type: "text",
                                text: `[Attached image: ${p.name}]`,
                            });
                        }
                    } else if (p.type === "attachment" && p.data) {
                        blocks.push({
                            type: "text",
                            text: attachmentText(p.name, p.data),
                        });
                    } else if (p.type === "text" && p.text) {
                        blocks.push({ type: "text", text: p.text });
                    }
                }
                if (blocks.length > 0) {
                    llmMessages.push({
                        role: "user",
                        content: blocks,
                    });
                    continue;
                }
            }
            const sanitizedContent =
                m.role === "assistant"
                    ? stripRawToolMarkup(m.content)
                    : m.content;
            if (m.role === "assistant" && !sanitizedContent) {
                continue;
            }
            llmMessages.push({
                role: m.role as "system" | "user" | "assistant",
                content: sanitizedContent,
            });
        }

        if (
            !request.regenerateMessageId ||
            request.context?.mode === "strict"
        ) {
            if (vision && hasImages) {
                const blocks: Array<
                    | { type: "text"; text: string }
                    | { type: "image_url"; image_url: { url: string } }
                > = [];
                for (const att of attachmentParts) {
                    if (att.mimeType.startsWith("image/") && att.data) {
                        blocks.push({
                            type: "image_url",
                            image_url: { url: att.data },
                        });
                    } else if (att.data) {
                        blocks.push({
                            type: "text",
                            text: attachmentText(att.name, att.data),
                        });
                    }
                }
                if (request.message) {
                    blocks.push({ type: "text", text: request.message });
                }
                llmMessages.push({ role: "user", content: blocks });
            } else {
                let userText = request.message;
                const textAtts = attachmentParts.filter(
                    (a) => !a.mimeType.startsWith("image/") && a.data,
                );
                if (textAtts.length > 0) {
                    const prefix = textAtts
                        .map((a) => attachmentText(a.name, a.data!))
                        .join("\n");
                    userText = `${prefix}\n${userText}`;
                }
                llmMessages.push({ role: "user", content: userText });
            }
        }

        return llmMessages;
    }

    prepare(
        userId: string,
        request: ChatStreamRequest,
        preview = false,
        recoveredTaskId?: string,
    ) {
        return prepareChat(
            {
                store: this.#store,
                providers: this.#providers,
                webSearch: this.#webSearch,
                now: this.#now,
            },
            userId,
            request,
            { preview, recoveredTaskId },
        );
    }
    reauthorize(userId: string, plan: PreparedChat) {
        return reauthorizeChat(
            {
                store: this.#store,
                providers: this.#providers,
                webSearch: this.#webSearch,
                now: this.#now,
            },
            userId,
            plan,
        );
    }
    checkReadable(userId: string, request: ChatStreamRequest) {
        return this.#store.nativeTransaction((db) =>
            checkChatReferences(db, userId, request, this.#now()),
        );
    }
    committedResult(
        userId: string,
        conversationId: string,
        id: string,
        taskId: string,
    ) {
        return this.#store.nativeTransaction((db) => {
            checkTaskAnswer(db, userId, taskId, this.#now);
            return committedResult(db, userId, conversationId, id, taskId);
        });
    }
    async *streamChat(
        userId: string,
        request: ChatStreamRequest,
        signal?: AbortSignal,
        resolvedTarget?: ChatTarget,
        options?: ChatStreamOptions,
    ): AsyncGenerator<ChatStreamEvent, void, unknown> {
        if (
            !request.regenerateMessageId &&
            !request.message &&
            !request.attachments?.length
        )
            throw new AiServiceError("消息内容不能为空");
        const plan =
            options?.prepared ??
            (await prepareChat(
                {
                    store: this.#store,
                    providers: this.#providers,
                    webSearch: this.#webSearch,
                    now: this.#now,
                },
                userId,
                request,
                {
                    target: resolvedTarget,
                    validated: options?.attachmentsValidated,
                },
            ));
        const events = this.#generate(userId, plan, signal, options);
        if (options?.task && !options.live) {
            // Durable readers go through the transactionally guarded task snapshot.
            yield* events;
            return;
        }
        for await (const event of events) {
            if (
                event.event !== "error" &&
                event.event !== "done" &&
                event.event !== "meta"
            ) {
                await this.#store.nativeTransaction((db) =>
                    plan.guard(db, false),
                );
            }
            yield event;
        }
    }

    async *#generate(
        userId: string,
        plan: PreparedChat,
        signal?: AbortSignal,
        options?: ChatStreamOptions,
    ): AsyncGenerator<ChatStreamEvent, void, unknown> {
        const { request } = plan;
        const supportsTools = plan.required.includes("tools");
        const task = options?.task;
        const { provider, model } = plan.target;
        const hasImages = Boolean(
            request.attachments?.some(
                (a) => a.type === "image" || a.mimeType.startsWith("image/"),
            ),
        );
        const { variantGroupId } = plan;
        const { generationParams } = plan;
        const now = this.#now();
        let convId: string | undefined;
        let created = false;
        let metaYielded = false;
        let pendingAssistantId: string | undefined;
        let registered = false;
        try {
            const opened = await this.#store.nativeTransaction((db) => {
                plan.guard(db, true);
                const result = openChat(db, userId, plan, now, task?.taskId);
                this.#activeStreams.register(result.id);
                registered = true;
                return result;
            });
            convId = opened.id;
            created = opened.created;
            // Newly staged questions are not other conversations, even before the first answer is committed.
            plan.spaceOptions.omitConversationId = opened.id;
            const turn = await stageTurn(
                this.#store,
                this.#getAiBlobs(),
                plan,
                userId,
                opened.id,
                now,
                task?.taskId,
            );
            const {
                assistantMessageId: assistantMsgId,
                userMessageId: userMsgId,
                parts: attachmentParts,
                before,
            } = turn;
            pendingAssistantId = assistantMsgId;
            metaYielded = true;
            yield {
                event: "meta",
                data: {
                    conversationId: convId,
                    messageId: assistantMsgId,
                    userMessageId: userMsgId,
                    assistantMessageId: assistantMsgId,
                    title: opened.title,
                    providerId: provider.id,
                    modelId: model.modelId,
                    branchRevision: before.branchRevision,
                    revision: before.revision,
                    activeLeafMessageId: before.activeLeafMessageId,
                    taskId: task?.taskId,
                    temporaryLease: opened.temporaryLease,
                    verification: plan.manifest.verification,
                },
            };
            const llmMessages = await this.#buildLlmMessages({
                userId,
                systemInstruction: plan.instruction,
                branchChain: plan.chain,
                vision: plan.required.includes("vision"),
                request,
                hasImages,
                attachmentParts,
            });
            const searchChannel = plan.search.channel;
            const effectiveToolDefs = plan.toolDefinitions;
            // A search is settled only after its body is consumed. Transport failures
            // must escape the tool's recoverable error path and stop further dispatch.
            let ledgerFailure: unknown;
            const meteredFetch = (
                recipient: typeof publicWebRecipient,
                onAccepted?: (attempt: string) => void,
            ): typeof fetch => {
                if (!task)
                    return async (input, init) => {
                        await this.#store.nativeTransaction((db) =>
                            plan.guard(db, false),
                        );
                        return this.#fetchFn(input, init);
                    };
                return async (input, init) => {
                    init?.signal?.throwIfAborted();
                    try {
                        const attempt = await task.reserve(recipient);
                        init?.signal?.throwIfAborted();
                        await task.dispatch(attempt);
                        const response = await this.#fetchFn(input, init);
                        if (
                            response.status === 202 ||
                            response.status === 408 ||
                            response.status >= 500
                        ) {
                            await response.body?.cancel();
                            throw new AiServiceError(
                                "联网请求结果未知，请核对用量。",
                                502,
                            );
                        }
                        if (response.ok && onAccepted) onAccepted(attempt);
                        else await task.settle(attempt, {});
                        return response;
                    } catch (error) {
                        ledgerFailure = error;
                        throw error;
                    }
                };
            };
            const recipient = chatSearchRecipient(plan.search);
            const webpageFetch = recipient && meteredFetch(publicWebRecipient);
            const externalSearchExecutor = recipient
                ? async (query: string, toolSignal?: AbortSignal) => {
                      let pending: string | undefined;
                      try {
                          const result = await this.#webSearch.executeSearch(
                              query,
                              toolSignal,
                              plan.search.configuration,
                              meteredFetch(recipient, (id) => {
                                  pending = id;
                              }),
                          );
                          if (pending) await task!.settle(pending, {});
                          return result;
                      } catch (error) {
                          if (pending) ledgerFailure = error;
                          throw error;
                      }
                  }
                : undefined;
            // 7. Stream and multi-round tool loop
            const apiKey = await decryptApiKey(
                provider.encryptedApiKey,
                this.#encryptionKey,
            );

            let fullContent = "";
            let failure: string | undefined;
            let finalStatus: "complete" | "interrupted" | "failed" = "complete";
            let completedNormally = false;
            let donePayloadToEmit: AiStreamDonePayload | null = null;
            let totalInputTokens = 0;
            let totalOutputTokens = 0;
            const assistantParts: MessageContentPart[] = [];
            const MAX_TOOL_ROUNDS = searchChannel === "gemini_native" ? 1 : 5;
            const baseMessages: OpenAIChatMessage[] = llmMessages.map((m) => ({
                ...m,
            }));
            const collectedEvidence: CollectedToolEvidence[] = [];
            const streamStartedAt = Date.now();
            let firstTokenMs: number | null = null;
            let totalToolDurationMs = 0;
            const nativeToolStarts = new Map<string, number>();
            let hadToolCalls = false;
            let rawMarkupLeaked = false;
            let needsFinalSynthesis = false;
            const recordUsage = (chunk: {
                inputTokens?: number;
                outputTokens?: number;
            }) => {
                if (typeof chunk.inputTokens === "number") {
                    totalInputTokens += chunk.inputTokens;
                }
                if (typeof chunk.outputTokens === "number") {
                    totalOutputTokens += chunk.outputTokens;
                }
            };

            try {
                let material = plan.evidenceText;
                if (plan.evidence.batches.length) {
                    if (!task || !options?.step)
                        throw new AiServiceError(
                            "全文分析需要通过可恢复的任务执行。",
                            409,
                        );
                    const analyzed = await analyzeBatches(
                        plan,
                        apiKey,
                        this.#fetchFn,
                        task,
                        options.step,
                    );
                    material = analyzed.text;
                    totalInputTokens += analyzed.inputTokens;
                    totalOutputTokens += analyzed.outputTokens;
                }
                const background = [...plan.contextText, material]
                    .filter(Boolean)
                    .join("\n\n");
                if (background) {
                    const pos = Math.max(0, llmMessages.length - 1);
                    const extra = {
                        role: "user" as const,
                        content: background,
                    };
                    llmMessages.splice(pos, 0, extra);
                    baseMessages.splice(pos, 0, extra);
                }
                if (
                    plan.manifest.mode === "strict" &&
                    !plan.evidence.chunks.some((c) => !c.generated)
                ) {
                    fullContent =
                        "所选资料中没有找到足以核验的原文，暂时无法下结论。";
                } else {
                    // Up to MAX_TOOL_ROUNDS with tools, plus an optional forced final round without tools
                    // if tool calls occurred (or raw tool markup leaked) without producing a post-tool textual answer.
                    for (let round = 1; round <= MAX_TOOL_ROUNDS + 1; round++) {
                        const isFinalForcedRound = round > MAX_TOOL_ROUNDS;
                        if (isFinalForcedRound && !needsFinalSynthesis) {
                            break;
                        }
                        const roundMessages = isFinalForcedRound
                            ? buildFinalSynthesisMessages(
                                  baseMessages,
                                  collectedEvidence,
                              )
                            : llmMessages;
                        const requestPayload = {
                            model: model.modelId,
                            messages: roundMessages,
                            ...generationParams,
                            tools:
                                !isFinalForcedRound &&
                                effectiveToolDefs.length > 0
                                    ? effectiveToolDefs
                                    : undefined,
                        };
                        if (signal?.aborted) {
                            finalStatus = "interrupted";
                            break;
                        }
                        const { reservedTokens, capacity } = plan.manifest;
                        if (
                            roundTokens(roundMessages) +
                                (requestPayload.tools ? plan.toolTokens : 0) +
                                reservedTokens >
                            (capacity ?? 128000)
                        ) {
                            finalStatus = "failed";
                            failure =
                                "本轮上下文和回答预留超出容量，请减少资料或更换模型。";
                            yield { event: "error", data: failure };
                            break;
                        }
                        if (round === 1 && plan.space.memories.length)
                            await markMemoriesUsed(
                                this.#store,
                                userId,
                                plan.space.memories,
                            );
                        if (!task) {
                            await this.reauthorize(userId, plan);
                            await this.#store.nativeTransaction((db) =>
                                plan.guard(db, false),
                            );
                        }
                        const attempt = await task?.reserve();
                        if (attempt && task) await task.dispatch(attempt);
                        const stream: AsyncGenerator<
                            StreamEvent,
                            void,
                            unknown
                        > =
                            searchChannel === "openai_responses" &&
                            !isFinalForcedRound
                                ? streamOpenAIResponses(
                                      provider.baseUrl,
                                      apiKey,
                                      requestPayload,
                                      this.#fetchFn,
                                      signal,
                                  )
                                : searchChannel === "gemini_native" &&
                                    !isFinalForcedRound
                                  ? streamGeminiSearch(
                                        provider.baseUrl,
                                        apiKey,
                                        requestPayload,
                                        this.#fetchFn,
                                        signal,
                                    )
                                  : streamOpenAIChat(
                                        provider.baseUrl,
                                        apiKey,
                                        requestPayload,
                                        this.#fetchFn,
                                        signal,
                                    );

                        let roundHadToolCalls = false;
                        let roundContent = "";
                        const hadPriorRoundContent =
                            fullContent.trim().length > 0;
                        let roundSeparatorEmitted = false;
                        const markupGuard = new RawToolMarkupStreamGuard();
                        const appendSafeText = function* (
                            safe: string,
                        ): Generator<ChatStreamEvent, void, unknown> {
                            if (!safe) return;
                            if (
                                hadPriorRoundContent &&
                                !roundSeparatorEmitted &&
                                safe.trim().length > 0
                            ) {
                                roundSeparatorEmitted = true;
                                const trailing = fullContent.endsWith("\n\n")
                                    ? 2
                                    : fullContent.endsWith("\n")
                                      ? 1
                                      : 0;
                                const leading = safe.startsWith("\n\n")
                                    ? 2
                                    : safe.startsWith("\n")
                                      ? 1
                                      : 0;
                                const needed = Math.max(
                                    0,
                                    2 - (trailing + leading),
                                );
                                if (needed > 0) {
                                    const sep = "\n".repeat(needed);
                                    fullContent += sep;
                                    yield { event: "token", data: sep };
                                }
                            }
                            if (firstTokenMs === null) {
                                firstTokenMs = Math.max(
                                    0,
                                    Date.now() - streamStartedAt,
                                );
                            }
                            roundContent += safe;
                            fullContent += safe;
                            if (plan.manifest.mode !== "strict")
                                yield { event: "token", data: safe };
                        };
                        const emitSafeToken = function* (
                            rawToken: string,
                        ): Generator<ChatStreamEvent, void, unknown> {
                            yield* appendSafeText(markupGuard.push(rawToken));
                        };
                        for await (const chunk of stream) {
                            if (
                                task &&
                                attempt &&
                                (chunk.type === "done" ||
                                    chunk.type === "tool_calls" ||
                                    isProviderRejection(chunk))
                            ) {
                                await task.settle(attempt, {
                                    inputTokens: chunk.inputTokens,
                                    outputTokens: chunk.outputTokens,
                                });
                            }
                            if (signal?.aborted) {
                                finalStatus = "interrupted";
                                yield { event: "error", data: "请求已中断" };
                                break;
                            }

                            if (chunk.type === "token" && chunk.token) {
                                yield* emitSafeToken(chunk.token);
                            } else if (
                                chunk.type === "native_tool_start" &&
                                chunk.callId
                            ) {
                                nativeToolStarts.set(chunk.callId, Date.now());
                                const args = chunk.args ?? {};
                                yield {
                                    event: "tool-call",
                                    data: {
                                        callId: chunk.callId,
                                        toolName: "webSearch",
                                        args,
                                    },
                                };
                                assistantParts.push({
                                    type: "tool-call",
                                    callId: chunk.callId,
                                    toolName: "webSearch",
                                    args,
                                });
                            } else if (
                                chunk.type === "native_tool_end" &&
                                chunk.callId
                            ) {
                                const started = nativeToolStarts.get(
                                    chunk.callId,
                                );
                                const durationMs =
                                    started !== undefined
                                        ? Math.max(0, Date.now() - started)
                                        : undefined;
                                if (durationMs !== undefined) {
                                    totalToolDurationMs += durationMs;
                                    nativeToolStarts.delete(chunk.callId);
                                }
                                yield {
                                    event: "tool-result",
                                    data: {
                                        callId: chunk.callId,
                                        toolName: "webSearch",
                                        result: chunk.result,
                                        error: chunk.error,
                                        ...(durationMs !== undefined
                                            ? { durationMs }
                                            : {}),
                                    },
                                };
                                assistantParts.push({
                                    type: "tool-result",
                                    callId: chunk.callId,
                                    toolName: "webSearch",
                                    result: chunk.result,
                                    error: chunk.error,
                                    ...(durationMs !== undefined
                                        ? { durationMs }
                                        : {}),
                                });
                            } else if (
                                chunk.type === "sources" &&
                                chunk.sources &&
                                chunk.sources.length > 0
                            ) {
                                yield {
                                    event: "sources",
                                    data: { sources: chunk.sources },
                                };
                                assistantParts.push({
                                    type: "sources",
                                    sources: chunk.sources,
                                });
                            } else if (
                                !isFinalForcedRound &&
                                chunk.type === "tool_calls" &&
                                chunk.toolCalls &&
                                chunk.toolCalls.length > 0
                            ) {
                                recordUsage(chunk);
                                yield* appendSafeText(markupGuard.flush());

                                const toolCallMessages: Array<{
                                    id: string;
                                    type: "function";
                                    function: {
                                        name: string;
                                        arguments: string;
                                    };
                                }> = [];

                                for (const tc of chunk.toolCalls) {
                                    let parsedArgs: Record<string, unknown> =
                                        {};
                                    try {
                                        parsedArgs = JSON.parse(
                                            tc.arguments || "{}",
                                        );
                                    } catch {
                                        parsedArgs = { raw: tc.arguments };
                                    }

                                    if (
                                        tc.name === "generate_image" ||
                                        tc.name === "edit_image"
                                    ) {
                                        const proposal =
                                            request.tools?.images &&
                                            supportsTools
                                                ? imageProposalPart(
                                                      tc.name,
                                                      parsedArgs,
                                                  )
                                                : null;
                                        if (!proposal)
                                            throw new AiServiceError(
                                                "本次未授权生图建议，或参数不完整。",
                                            );
                                        assistantParts.push(proposal);
                                        yield* appendSafeText(
                                            proposal.edit
                                                ? "已准备好改图建议，请选择原图并确认。"
                                                : "已准备好生图建议，请核对提示词和接收方。",
                                        );
                                        continue;
                                    }
                                    roundHadToolCalls = true;
                                    hadToolCalls = true;
                                    toolCallMessages.push({
                                        id: tc.id,
                                        type: "function",
                                        function: {
                                            name: tc.name,
                                            arguments: tc.arguments,
                                        },
                                    });
                                    const canonicalName =
                                        resolveCanonicalToolName(tc.name);
                                    if (
                                        !canonicalName ||
                                        (canonicalName === "webSearch" &&
                                            !externalSearchExecutor)
                                    ) {
                                        llmMessages.push({
                                            role: "tool",
                                            tool_call_id: tc.id,
                                            content: JSON.stringify({
                                                error: "本轮不支持该工具调用",
                                            }),
                                        });
                                        continue;
                                    }

                                    yield {
                                        event: "tool-call",
                                        data: {
                                            callId: tc.id,
                                            toolName: canonicalName,
                                            args: parsedArgs,
                                        },
                                    };

                                    const toolStartedAt = Date.now();
                                    if (plan.manifest.mode === "strict")
                                        throw new AiServiceError(
                                            "仅依据资料时不允许调用外部工具",
                                            409,
                                        );
                                    const execResult = await executeToolCall(
                                        tc.name,
                                        parsedArgs,
                                        {
                                            userId,
                                            store: this.#store,
                                            allowedTools: request.tools,
                                            webSearchExecutor:
                                                externalSearchExecutor,
                                            signal,
                                            fetchFn: webpageFetch,
                                        },
                                    );
                                    if (ledgerFailure) throw ledgerFailure;
                                    for (const source of execResult.sources ??
                                        []) {
                                        if (source.type !== "document")
                                            continue;
                                        if (source.version === undefined)
                                            throw new AiServiceError(
                                                "引用文档缺少版本",
                                                409,
                                            );
                                        plan.manifest.references.push({
                                            type: "document",
                                            id: source.documentId,
                                            title: source.title,
                                            version: source.version,
                                            start: source.start,
                                            end: source.end,
                                            policy: "once",
                                            origin: "tool",
                                            reason: "工具读取",
                                        });
                                    }
                                    const toolDurationMs = Math.max(
                                        0,
                                        Date.now() - toolStartedAt,
                                    );
                                    totalToolDurationMs += toolDurationMs;

                                    yield {
                                        event: "tool-result",
                                        data: {
                                            callId: tc.id,
                                            toolName: canonicalName,
                                            result:
                                                canonicalName === "documents"
                                                    ? undefined
                                                    : execResult.result,
                                            error: execResult.error,
                                            durationMs: toolDurationMs,
                                        },
                                    };

                                    if (
                                        execResult.sources &&
                                        execResult.sources.length > 0
                                    ) {
                                        yield {
                                            event: "sources",
                                            data: {
                                                sources: execResult.sources,
                                            },
                                        };
                                        assistantParts.push({
                                            type: "sources",
                                            sources: execResult.sources.map(
                                                (source) =>
                                                    source.type === "document"
                                                        ? {
                                                              ...source,
                                                              snippet:
                                                                  undefined,
                                                          }
                                                        : source,
                                            ),
                                        });
                                    }

                                    assistantParts.push(
                                        {
                                            type: "tool-call",
                                            callId: tc.id,
                                            toolName: canonicalName,
                                            args: parsedArgs,
                                        },
                                        {
                                            type: "tool-result",
                                            callId: tc.id,
                                            toolName: canonicalName,
                                            result:
                                                canonicalName === "documents"
                                                    ? undefined
                                                    : execResult.result,
                                            error: execResult.error,
                                            durationMs: toolDurationMs,
                                        },
                                    );

                                    const serializedToolOutput =
                                        typeof execResult.result === "string"
                                            ? execResult.result
                                            : JSON.stringify(
                                                  execResult.result ?? {
                                                      error: execResult.error,
                                                  },
                                              );
                                    collectedEvidence.push({
                                        toolName: tc.name,
                                        args: parsedArgs,
                                        output: serializedToolOutput,
                                    });
                                    llmMessages.push({
                                        role: "tool",
                                        tool_call_id: tc.id,
                                        content: serializedToolOutput,
                                    });
                                }

                                if (!roundHadToolCalls) break;
                                llmMessages.splice(
                                    llmMessages.length -
                                        toolCallMessages.length,
                                    0,
                                    {
                                        role: "assistant",
                                        content: roundContent,
                                        tool_calls: toolCallMessages,
                                    },
                                );

                                break; // re-invoke next round
                            } else if (chunk.type === "done") {
                                yield* appendSafeText(markupGuard.flush());
                                recordUsage(chunk);
                                if (outputIncomplete(chunk)) {
                                    finalStatus = "interrupted";
                                    failure =
                                        "服务商提前结束了输出，请缩小范围后重试。";
                                    yield { event: "error", data: failure };
                                } else finalStatus = "complete";
                                break;
                            } else if (chunk.type === "error") {
                                finalStatus = signal?.aborted
                                    ? "interrupted"
                                    : "failed";
                                failure = chunk.error;
                                yield { event: "error", data: failure };
                                break;
                            }
                        }

                        if (markupGuard.suppressed) {
                            rawMarkupLeaked = true;
                        }

                        if (roundHadToolCalls) {
                            needsFinalSynthesis = true;
                        } else if (roundContent.trim().length > 0) {
                            needsFinalSynthesis = false;
                        } else if (hadToolCalls || rawMarkupLeaked) {
                            needsFinalSynthesis = true;
                        }

                        if (
                            finalStatus !== "complete" ||
                            signal?.aborted ||
                            isFinalForcedRound
                        ) {
                            break;
                        }
                        if (!roundHadToolCalls) {
                            if (needsFinalSynthesis) {
                                round = MAX_TOOL_ROUNDS;
                                continue;
                            }
                            break;
                        }
                    }

                    if (
                        (hadToolCalls || rawMarkupLeaked) &&
                        needsFinalSynthesis &&
                        finalStatus === "complete"
                    ) {
                        finalStatus = "failed";
                        yield {
                            event: "error",
                            data: "工具调用次数过多，未能生成完整回答，请重试",
                        };
                    }
                }
                if (
                    finalStatus === "complete" &&
                    !signal?.aborted &&
                    (plan.manifest.mode === "strict" ||
                        plan.evidence.chunks.length)
                ) {
                    fullContent = verifyEvidence(
                        projectMessage("assistant", fullContent),
                        plan.evidence.chunks,
                        plan.manifest,
                    );
                    if (plan.manifest.mode === "strict")
                        yield { event: "token", data: fullContent };
                }
                completedNormally = true;
            } catch (error) {
                failure =
                    error instanceof AiServiceError
                        ? error.message
                        : "回答生成失败，请核对任务状态。";
                finalStatus = signal?.aborted ? "interrupted" : "failed";
                yield {
                    event: "error",
                    data: signal?.aborted
                        ? "请求已中断"
                        : "回答生成失败，请重试。",
                };
            } finally {
                const finishedNow = this.#now();
                const durationMs = Math.max(0, Date.now() - streamStartedAt);
                if (
                    signal?.aborted ||
                    (!completedNormally && finalStatus === "complete")
                ) {
                    finalStatus = "interrupted";
                }

                if (
                    plan.manifest.mode === "strict" &&
                    plan.manifest.verification === "pending"
                )
                    fullContent = "";
                if (fullContent) {
                    assistantParts.unshift({ type: "text", text: fullContent });
                }
                const timingMetrics = {
                    durationMs,
                    firstTokenMs,
                    toolDurationMs: totalToolDurationMs,
                };
                assistantParts.push({
                    type: "metrics",
                    ...timingMetrics,
                });

                const terminal: TerminalData = {
                    id: assistantMsgId,
                    before,
                    userId,
                    plan,
                    status: finalStatus,
                    content: fullContent,
                    parts: assistantParts,
                    inputTokens: totalInputTokens,
                    outputTokens: totalOutputTokens,
                    now: finishedNow,
                };
                if (task && options?.finish) {
                    options.finish({
                        status:
                            finalStatus === "complete"
                                ? "succeeded"
                                : fullContent
                                  ? "partial"
                                  : "failed",
                        resultId: retainsAssistant(finalStatus, fullContent)
                            ? assistantMsgId
                            : undefined,
                        advance: {
                            branchRevision: before.branchRevision + 1,
                            revision: before.revision,
                        },
                        reason: failure,
                        commit: (db) => {
                            commitTurn(db, terminal);
                        },
                        commitCancelled: (db) => {
                            commitTurn(db, terminal, true);
                        },
                    });
                    pendingAssistantId = undefined;
                } else {
                    await this.reauthorize(userId, plan);
                    const saved = await this.#store.nativeTransaction((db) => {
                        plan.guard(db, false);
                        return commitTurn(db, terminal);
                    });
                    pendingAssistantId = undefined;
                    publishAiChange(
                        userId,
                        "conversation",
                        opened.id,
                        before.revision,
                    );
                    if (
                        completedNormally &&
                        finalStatus === "complete" &&
                        !signal?.aborted
                    ) {
                        const usage = {
                            inputTokens: totalInputTokens || null,
                            outputTokens: totalOutputTokens || null,
                        };
                        donePayloadToEmit = {
                            conversationId: opened.id,
                            assistantMessageId: assistantMsgId,
                            status: "complete",
                            providerId: provider.id,
                            modelId: model.modelId,
                            variantGroupId,
                            ...usage,
                            usage,
                            timing: timingMetrics,
                            updatedAt: finishedNow,
                            advanced: saved.advanced,
                            revision: saved.branch.revision,
                            activeLeafMessageId:
                                saved.branch.activeLeafMessageId,
                            branchRevision: saved.branch.branchRevision,
                        };
                    }
                }
            }
            if (donePayloadToEmit && !signal?.aborted)
                yield { event: "done", data: donePayloadToEmit };
        } finally {
            if (registered && convId) {
                try {
                    if (!metaYielded && created && plan.history) {
                        await this.#store.nativeTransaction((db) =>
                            db
                                .prepare(
                                    `DELETE FROM ai_conversations WHERE id=? AND user_id=?
                                     AND NOT EXISTS (SELECT 1 FROM ai_messages WHERE conversation_id=ai_conversations.id)`,
                                )
                                .run(convId!, userId),
                        );
                        await collectAiAssets(this.#store, this.#getAiBlobs());
                    } else if (!task && pendingAssistantId) {
                        await this.#store.nativeTransaction((db) => {
                            db.prepare(
                                "DELETE FROM ai_messages WHERE id=? AND status='streaming' AND content=''",
                            ).run(pendingAssistantId!);
                            db.prepare(
                                "UPDATE ai_messages SET status='interrupted' WHERE id=? AND status='streaming'",
                            ).run(pendingAssistantId!);
                        });
                    }
                } finally {
                    await this.#temporaryLeases.finishStream(convId);
                }
            }
        }
    }
}
