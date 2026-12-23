import { and, eq, inArray, isNotNull } from "drizzle-orm";
import type { DatabaseStore, SearchDatabase } from "../../db/database.ts";
import {
    aiBlobs,
    aiConversations,
    aiMessages,
    aiModels,
    aiProviders,
} from "../../db/ai-schema.ts";
import {
    type AiBlobStore,
    encodeBytesToBase64,
} from "../../internal/storage/binary-asset-store.ts";
import { decryptApiKey } from "./crypto.ts";
import {
    type OpenAIChatMessage,
    type StreamEvent,
    streamOpenAIChat,
} from "./client.ts";
import { streamOpenAIResponses } from "./responses-client.ts";
import { streamGeminiSearch } from "./gemini-search-client.ts";
import type { AiStreamDonePayload } from "@shared/contracts.ts";
import {
    buildProviderGenerationParams,
    resolveEffectiveGenerationConfig,
} from "./reasoning.ts";
import {
    isStrictReasoningModel,
    type NativeWebSearchMode,
    parseModelMetadata,
    resolveEffectiveCapabilityFromMetadata,
    resolveNativeWebSearchModeFromMetadata,
    resolveReasoningTransportFromMetadata,
} from "./model-capabilities.ts";
import {
    defaultAiBlobStore,
    processAndStoreAttachments,
    validateAttachments,
} from "./attachments.ts";
import {
    buildToolDefinitions,
    executeToolCall,
    resolveCanonicalToolName,
} from "./tools.ts";
import type {
    ChatStreamRequest,
    MessageContentPart,
    ToolsConfig,
} from "./types.ts";
import type { ActiveStreamTracker } from "./active-stream-tracker.ts";
import type { AiProviderService } from "./provider-service.ts";
import type { AiConversationService } from "./conversation-service.ts";
import {
    type AiTemporaryLeaseService,
    TEMP_LEASE_TTL_MS,
} from "./temporary-lease-service.ts";
import type { AiWebSearchService } from "./web-search/service.ts";
import type { WebSearchCapabilitiesSummary } from "./web-search/types.ts";
import {
    buildFinalSynthesisMessages,
    type CollectedToolEvidence,
    RawToolMarkupStreamGuard,
    stripRawToolMarkup,
} from "./tool-synthesis.ts";
import { AiServiceError } from "./errors.ts";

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
    conversations: AiConversationService;
    temporaryLeases: AiTemporaryLeaseService;
    webSearch: AiWebSearchService;
    getAiBlobs?: () => AiBlobStore;
}

type ActiveWebSearchChannel =
    | "none"
    | "external"
    | "openai_responses"
    | "gemini_native";

export class AiChatStreamOrchestrator {
    readonly #store: DatabaseStore;
    readonly #now: () => number;
    readonly #encryptionKey?: string;
    readonly #fetchFn: typeof fetch;
    readonly #activeStreams: ActiveStreamTracker;
    readonly #providers: AiProviderService;
    readonly #conversations: AiConversationService;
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
        this.#conversations = deps.conversations;
        this.#temporaryLeases = deps.temporaryLeases;
        this.#webSearch = deps.webSearch;
        const fallbackStore = deps.getAiBlobs
            ? undefined
            : defaultAiBlobStore(deps.store);
        this.#getAiBlobs = deps.getAiBlobs ?? (() => fallbackStore!);
    }

    #resolveWebSearchChannel(
        model: typeof aiModels.$inferSelect,
        requestTools: ToolsConfig | undefined,
        externalSummary: WebSearchCapabilitiesSummary,
        nativeMode: NativeWebSearchMode,
    ): ActiveWebSearchChannel {
        if (!requestTools?.webSearch) return "none";

        const canUseExternal = model.supportsTools &&
            externalSummary.externalConfigured;
        const canUseNative = nativeMode !== "disabled";
        const hasLocalTools = Boolean(
            requestTools.documents || requestTools.apps,
        );

        // Gemini native grounding cannot safely mix custom functionDeclarations
        // in the same request; prefer external search when available.
        if (
            nativeMode === "gemini_native" &&
            hasLocalTools &&
            canUseExternal
        ) {
            return "external";
        }
        if (
            canUseNative &&
            (!canUseExternal || externalSummary.preferNative)
        ) {
            return nativeMode;
        }
        if (canUseExternal) {
            return "external";
        }
        return "none";
    }

    async #buildLlmMessages(params: {
        userId: string;
        systemInstruction?: string;
        branchChain: typeof aiMessages.$inferSelect[];
        model: typeof aiModels.$inferSelect;
        request: ChatStreamRequest;
        hasImages: boolean;
        attachmentParts: Awaited<ReturnType<typeof processAndStoreAttachments>>;
    }): Promise<OpenAIChatMessage[]> {
        const {
            userId,
            systemInstruction,
            branchChain,
            model,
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
                        if (model.supportsVision) {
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
            const blobIds = Array.from(blobIdSet);
            const rows = await this.#store.read(async (db) => {
                return await db
                    .select({
                        id: aiBlobs.id,
                        mimeType: aiBlobs.mimeType,
                        storageRef: aiBlobs.storageRef,
                        data: aiBlobs.data,
                    })
                    .from(aiBlobs)
                    .where(
                        and(
                            inArray(aiBlobs.id, blobIds),
                            eq(aiBlobs.userId, userId),
                        ),
                    )
                    .all();
            });
            const blobStore = this.#getAiBlobs();
            for (const row of rows) {
                if (row.storageRef) {
                    const bytes = await blobStore.readBytes(row.storageRef);
                    if (bytes) {
                        blobMap.set(
                            row.id,
                            `data:${row.mimeType};base64,${
                                encodeBytesToBase64(bytes)
                            }`,
                        );
                    }
                } else if (row.data) {
                    blobMap.set(row.id, row.data);
                }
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
                        if (model.supportsVision) {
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
                            text: `[Attached file: ${p.name}]\n${p.data}\n`,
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
            const sanitizedContent = m.role === "assistant"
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

        if (!request.regenerateMessageId) {
            if (model.supportsVision && hasImages) {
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
                            text: `[Attached file: ${att.name}]\n${att.data}\n`,
                        });
                    }
                }
                if (request.message) {
                    blocks.push({ type: "text", text: request.message });
                }
                llmMessages.push({ role: "user", content: blocks });
            } else {
                let userText = request.message;
                const textAtts = attachmentParts.filter((a) =>
                    !a.mimeType.startsWith("image/") && a.data
                );
                if (textAtts.length > 0) {
                    const prefix = textAtts.map((a) =>
                        `[Attached file: ${a.name}]\n${a.data}\n`
                    ).join("\n");
                    userText = `${prefix}\n${userText}`;
                }
                llmMessages.push({ role: "user", content: userText });
            }
        }

        return llmMessages;
    }

    async *streamChat(
        userId: string,
        request: ChatStreamRequest,
        signal?: AbortSignal,
        resolvedTarget?: {
            provider: typeof aiProviders.$inferSelect;
            model: typeof aiModels.$inferSelect;
        },
        options?: { attachmentsValidated?: boolean },
    ): AsyncGenerator<ChatStreamEvent, void, unknown> {
        // 0. Preliminary validation (zero mutations on 4xx)
        if (
            !request.regenerateMessageId &&
            !request.message &&
            (!request.attachments || request.attachments.length === 0)
        ) {
            throw new AiServiceError("消息内容不能为空", 400);
        }

        if (
            !options?.attachmentsValidated &&
            request.attachments &&
            request.attachments.length > 0
        ) {
            validateAttachments(request.attachments);
        }

        // 1. Resolve Target Provider & Model (reuse pre-validated result when provided)
        const { provider, model } = resolvedTarget ??
            await this.#providers.resolveTargetModel(
                userId,
                request.providerId,
                request.modelId,
            );

        // Check image capability: non-vision models reject images before mutations
        const hasImages = Boolean(
            request.attachments &&
                request.attachments.some((a) =>
                    a.type === "image" ||
                    a.mimeType.toLowerCase().startsWith("image/")
                ),
        );
        if (hasImages && !model.supportsVision) {
            throw new AiServiceError("当前模型不支持识别图片", 400);
        }

        // Load user defaults from preferences
        const userDefaults = await this.#providers.loadUserAiDefaults(userId);

        const metadata = parseModelMetadata(model.metadataJson);
        const capability = resolveEffectiveCapabilityFromMetadata(
            metadata,
            model.modelId,
        );
        const transport = resolveReasoningTransportFromMetadata(metadata);
        const nativeWebSearchMode = resolveNativeWebSearchModeFromMetadata(
            metadata,
        );
        const isReasoningStrict = isStrictReasoningModel(
            model.modelId,
            metadata,
        );

        // Resolve generation params with strict precedence: request -> per-model user default -> global default -> model default
        const resolvedConfig = resolveEffectiveGenerationConfig({
            requestConfig: {
                reasoningEffort: request.reasoningEffort,
                temperature: request.temperature,
                topP: request.topP,
                maxTokens: request.maxTokens,
            },
            userDefaults,
            modelId: model.modelId,
            modelDbId: model.id,
            capability,
            transport,
            isReasoningStrict,
        });

        // Build generation params before any DB mutation (throws 400 if strict reasoning receives temp/topP)
        const generationParams = buildProviderGenerationParams(
            resolvedConfig,
            capability,
            transport,
            { isReasoningStrict },
        );

        const now = this.#now();
        const existingConvId = request.conversationId;
        let convId: string;
        const historyEnabled = request.historyEnabled ?? true;
        let systemInstruction = request.systemInstruction;
        let title = "新对话";

        let userMsgParentId: string | null = null;
        let variantGroupId: string | null = null;
        let branchStartParentId: string | null = null;
        const branchChain: typeof aiMessages.$inferSelect[] = [];
        let registered = false;
        let createdNewConv = false;
        let metaYielded = false;
        let temporaryLease: { id: string; expiresAt: number } | undefined;
        let pendingAssistantId: string | undefined;

        try {
            // 2. Validate conversation & targets BEFORE blob storage or any DB mutations
            if (existingConvId) {
                convId = existingConvId;
                const existing = await this.#store.run(async (db) => {
                    const conv = await this.#conversations.requireConversation(
                        db,
                        userId,
                        existingConvId,
                    );
                    this.#activeStreams.register(existingConvId);
                    registered = true;
                    return conv;
                });
                title = existing.title;
                if (!systemInstruction && existing.systemInstruction) {
                    systemInstruction = existing.systemInstruction;
                }

                const allMsgs = await this.#store.run(
                    async (db: SearchDatabase) => {
                        return await db
                            .select()
                            .from(aiMessages)
                            .where(
                                eq(aiMessages.conversationId, existingConvId),
                            )
                            .all();
                    },
                );
                const msgMap = new Map(allMsgs.map((m) => [m.id, m]));

                if (request.regenerateMessageId) {
                    const targetMsg = msgMap.get(request.regenerateMessageId);
                    if (!targetMsg || targetMsg.role !== "assistant") {
                        throw new AiServiceError(
                            "原回答不存在，无法重新生成",
                            404,
                        );
                    }
                    variantGroupId = targetMsg.variantGroupId ?? targetMsg.id;
                    userMsgParentId = targetMsg.parentMessageId;
                    branchStartParentId = targetMsg.parentMessageId;
                } else if (request.editMessageId) {
                    const editedMsg = msgMap.get(request.editMessageId);
                    if (!editedMsg || editedMsg.role !== "user") {
                        throw new AiServiceError("原消息不存在，无法编辑", 404);
                    }
                    userMsgParentId = editedMsg.parentMessageId;
                    branchStartParentId = editedMsg.parentMessageId;
                } else if (request.parentMessageId) {
                    const parentMsg = msgMap.get(request.parentMessageId);
                    if (!parentMsg) {
                        throw new AiServiceError("关联的消息不存在", 404);
                    }
                    userMsgParentId = request.parentMessageId;
                    branchStartParentId = request.parentMessageId;
                } else {
                    userMsgParentId = existing.activeLeafMessageId ?? null;
                    branchStartParentId = existing.activeLeafMessageId ?? null;
                }

                let currId: string | null = branchStartParentId;
                const visited = new Set<string>();
                while (currId && !visited.has(currId)) {
                    visited.add(currId);
                    const m = msgMap.get(currId);
                    if (!m) break;
                    branchChain.unshift(m);
                    currId = m.parentMessageId;
                }
            } else {
                if (
                    request.regenerateMessageId ||
                    request.editMessageId ||
                    request.parentMessageId
                ) {
                    throw new AiServiceError("请先指定所属对话", 400);
                }
                const newConvId = crypto.randomUUID();
                convId = newConvId;
                title = request.message.trim().slice(0, 30) || "新对话";
                temporaryLease = historyEnabled ? undefined : {
                    id: crypto.randomUUID(),
                    expiresAt: now + TEMP_LEASE_TTL_MS,
                };
                await this.#store.nativeTransaction((native) => {
                    native.prepare(`insert into ai_conversations
                    (id, user_id, title, history_enabled, system_instruction, deleted_at, created_at, updated_at)
                    values (?, ?, ?, ?, ?, null, ?, ?)`)
                        .run(
                            newConvId,
                            userId,
                            title,
                            historyEnabled ? 1 : 0,
                            systemInstruction ?? null,
                            now,
                            now,
                        );
                    if (temporaryLease) {
                        native.prepare(`insert into ai_temporary_leases
                        (id, conversation_id, user_id, expires_at, claimed, released)
                        values (?, ?, ?, ?, 0, 0)`)
                            .run(
                                temporaryLease.id,
                                newConvId,
                                userId,
                                temporaryLease.expiresAt,
                            );
                    }
                    this.#activeStreams.register(newConvId);
                    registered = true;
                    createdNewConv = true;
                });
            }

            // 3. Process and store attachments safely tied to conversation
            const attachmentParts = await processAndStoreAttachments(
                userId,
                convId,
                request.attachments,
                this.#store,
                { validated: true },
                this.#getAiBlobs(),
            );

            // 4. Insert new user message if not regenerate
            let userMsgId: string;
            if (!request.regenerateMessageId) {
                userMsgId = crypto.randomUUID();
                const userParts: MessageContentPart[] = [];
                if (request.message) {
                    userParts.push({ type: "text", text: request.message });
                }
                for (const att of attachmentParts) {
                    if (
                        att.mimeType.toLowerCase().startsWith("image/") &&
                        att.id &&
                        att.url?.startsWith("/api/ai/blobs/")
                    ) {
                        userParts.push({
                            type: "attachment",
                            id: att.id,
                            name: att.name,
                            mimeType: att.mimeType,
                            size: att.size,
                            url: att.url,
                        });
                    } else {
                        userParts.push(att);
                    }
                }

                await this.#store.run(async (db: SearchDatabase) => {
                    await db.insert(aiMessages).values({
                        id: userMsgId,
                        conversationId: convId!,
                        parentMessageId: userMsgParentId,
                        role: "user",
                        content: request.message,
                        partsJson: userParts.length > 0
                            ? JSON.stringify(userParts)
                            : null,
                        providerId: null,
                        modelId: null,
                        status: "complete",
                        variantGroupId: null,
                        inputTokens: null,
                        outputTokens: null,
                        createdAt: now,
                    }).run();
                });
            } else {
                userMsgId = branchStartParentId ?? "";
            }

            // 5. Create Assistant message (status: "streaming")
            const assistantMsgId = crypto.randomUUID();
            const assistantParentId = !request.regenerateMessageId
                ? userMsgId
                : branchStartParentId;

            await this.#store.run(async (db: SearchDatabase) => {
                await db.insert(aiMessages).values({
                    id: assistantMsgId,
                    conversationId: convId!,
                    parentMessageId: assistantParentId,
                    role: "assistant",
                    content: "",
                    partsJson: null,
                    providerId: provider.id,
                    modelId: model.modelId,
                    status: "streaming",
                    variantGroupId,
                    inputTokens: null,
                    outputTokens: null,
                    createdAt: this.#now(),
                }).run();
            });
            pendingAssistantId = assistantMsgId;

            // Emit meta event
            metaYielded = true;
            yield {
                event: "meta",
                data: {
                    conversationId: convId,
                    messageId: assistantMsgId,
                    userMessageId: userMsgId,
                    assistantMessageId: assistantMsgId,
                    title,
                    providerId: provider.id,
                    modelId: model.modelId,
                    ...(temporaryLease ? { temporaryLease } : {}),
                },
            };

            // 6. Prepare LLM message history with attachment replay
            const llmMessages = await this.#buildLlmMessages({
                userId,
                systemInstruction,
                branchChain,
                model,
                request,
                hasImages,
                attachmentParts,
            });

            const webSearchSummary = await this.#webSearch
                .getCapabilitiesSummary();
            const searchChannel = this.#resolveWebSearchChannel(
                model,
                request.tools,
                webSearchSummary,
                nativeWebSearchMode,
            );
            const effectiveToolDefs = searchChannel === "gemini_native"
                ? []
                : searchChannel === "openai_responses"
                ? buildToolDefinitions(
                    {
                        documents: request.tools?.documents,
                        apps: request.tools?.apps,
                        webSearch: false,
                    },
                    model.supportsTools,
                    false,
                )
                : buildToolDefinitions(
                    request.tools,
                    model.supportsTools,
                    searchChannel === "external",
                );
            const externalSearchExecutor = searchChannel === "external"
                ? (query: string, toolSignal?: AbortSignal) =>
                    this.#webSearch.executeSearch(query, toolSignal)
                : undefined;

            // 7. Stream and multi-round tool loop
            const apiKey = await decryptApiKey(
                provider.encryptedApiKey,
                this.#encryptionKey,
            );

            let fullContent = "";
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
            const recordUsage = (
                chunk: { inputTokens?: number; outputTokens?: number },
            ) => {
                if (typeof chunk.inputTokens === "number") {
                    totalInputTokens += chunk.inputTokens;
                }
                if (typeof chunk.outputTokens === "number") {
                    totalOutputTokens += chunk.outputTokens;
                }
            };

            try {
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
                        tools: !isFinalForcedRound &&
                                effectiveToolDefs.length > 0
                            ? effectiveToolDefs
                            : undefined,
                    };
                    const stream: AsyncGenerator<StreamEvent, void, unknown> =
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
                    const hadPriorRoundContent = fullContent.trim().length > 0;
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
                        yield { event: "token", data: safe };
                    };
                    const emitSafeToken = function* (
                        rawToken: string,
                    ): Generator<ChatStreamEvent, void, unknown> {
                        yield* appendSafeText(markupGuard.push(rawToken));
                    };
                    for await (const chunk of stream) {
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
                            const started = nativeToolStarts.get(chunk.callId);
                            const durationMs = started !== undefined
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
                            roundHadToolCalls = true;
                            hadToolCalls = true;
                            recordUsage(chunk);
                            yield* appendSafeText(markupGuard.flush());

                            const toolCallMessages: Array<{
                                id: string;
                                type: "function";
                                function: { name: string; arguments: string };
                            }> = [];

                            for (const tc of chunk.toolCalls) {
                                let parsedArgs: Record<string, unknown> = {};
                                try {
                                    parsedArgs = JSON.parse(
                                        tc.arguments || "{}",
                                    );
                                } catch {
                                    parsedArgs = { raw: tc.arguments };
                                }

                                const canonicalName:
                                    | "documents"
                                    | "apps"
                                    | "webSearch" =
                                        resolveCanonicalToolName(tc.name) ??
                                            "webSearch";

                                yield {
                                    event: "tool-call",
                                    data: {
                                        callId: tc.id,
                                        toolName: canonicalName,
                                        args: parsedArgs,
                                    },
                                };

                                const toolStartedAt = Date.now();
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
                                        fetchFn: this.#fetchFn,
                                    },
                                );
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
                                        result: execResult.result,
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
                                        data: { sources: execResult.sources },
                                    };
                                    assistantParts.push({
                                        type: "sources",
                                        sources: execResult.sources,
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
                                        result: execResult.result,
                                        error: execResult.error,
                                        durationMs: toolDurationMs,
                                    },
                                );

                                toolCallMessages.push({
                                    id: tc.id,
                                    type: "function",
                                    function: {
                                        name: tc.name,
                                        arguments: tc.arguments,
                                    },
                                });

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

                            llmMessages.splice(
                                llmMessages.length - toolCallMessages.length,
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
                            finalStatus = "complete";
                            break;
                        } else if (chunk.type === "error") {
                            finalStatus = signal?.aborted
                                ? "interrupted"
                                : "failed";
                            yield { event: "error", data: chunk.error };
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
                completedNormally = true;
            } catch {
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

                // Commit to DB BEFORE yielding done!
                await this.#store.run(async (db: SearchDatabase) => {
                    await db.update(aiMessages)
                        .set({
                            content: fullContent,
                            partsJson: assistantParts.length > 0
                                ? JSON.stringify(assistantParts)
                                : null,
                            status: finalStatus,
                            inputTokens: totalInputTokens > 0
                                ? totalInputTokens
                                : null,
                            outputTokens: totalOutputTokens > 0
                                ? totalOutputTokens
                                : null,
                        })
                        .where(eq(aiMessages.id, assistantMsgId))
                        .run();

                    await db.update(aiConversations)
                        .set({
                            activeLeafMessageId: assistantMsgId,
                            updatedAt: finishedNow,
                        })
                        .where(eq(aiConversations.id, convId!))
                        .run();
                });
                pendingAssistantId = undefined;

                // Prepare done event to yield OUTSIDE finally so early gen.return()
                // never suspends cleanup in outer finally.
                if (
                    completedNormally &&
                    finalStatus === "complete" &&
                    !signal?.aborted
                ) {
                    const finalInputTokens = totalInputTokens > 0
                        ? totalInputTokens
                        : null;
                    const finalOutputTokens = totalOutputTokens > 0
                        ? totalOutputTokens
                        : null;
                    donePayloadToEmit = {
                        conversationId: convId!,
                        assistantMessageId: assistantMsgId,
                        status: "complete",
                        providerId: provider.id,
                        modelId: model.modelId,
                        variantGroupId,
                        inputTokens: finalInputTokens,
                        outputTokens: finalOutputTokens,
                        usage: {
                            inputTokens: finalInputTokens,
                            outputTokens: finalOutputTokens,
                        },
                        timing: timingMetrics,
                        updatedAt: finishedNow,
                        activeLeafMessageId: assistantMsgId,
                    };
                }
            }
            if (donePayloadToEmit && !signal?.aborted) {
                yield {
                    event: "done",
                    data: donePayloadToEmit,
                };
            }
        } finally {
            if (registered) {
                try {
                    if (createdNewConv && historyEnabled && !metaYielded) {
                        const refs = await this.#store.run(async (db) => {
                            const blobRows = await db
                                .select({ storageRef: aiBlobs.storageRef })
                                .from(aiBlobs)
                                .where(and(
                                    eq(aiBlobs.conversationId, convId!),
                                    isNotNull(aiBlobs.storageRef),
                                ))
                                .all();
                            await db.delete(aiConversations).where(
                                eq(aiConversations.id, convId!),
                            ).run();
                            return blobRows
                                .map((r) => r.storageRef)
                                .filter((r): r is string => r !== null);
                        });
                        const blobStore = this.#getAiBlobs();
                        await Promise.all(
                            refs.map((ref) =>
                                blobStore.remove(ref).catch(() => {})
                            ),
                        );
                    } else if (pendingAssistantId) {
                        await this.#store.run(async (db) => {
                            await db.update(aiMessages).set({
                                status: "interrupted",
                            }).where(and(
                                eq(aiMessages.id, pendingAssistantId!),
                                eq(aiMessages.status, "streaming"),
                            )).run();
                        });
                    }
                } finally {
                    await this.#temporaryLeases.finishStream(convId!);
                }
            }
        }
    }
}
