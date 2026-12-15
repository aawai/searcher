import { and, eq } from "drizzle-orm";
import type { DatabaseStore, SearchDatabase } from "../../db/database.ts";
import {
    aiBlobs,
    aiConversations,
    aiMessages,
    aiModels,
    aiProviders,
} from "../../db/ai-schema.ts";
import { decryptApiKey } from "./crypto.ts";
import { type OpenAIChatMessage, streamOpenAIChat } from "./client.ts";
import type { AiStreamDonePayload } from "@shared/contracts.ts";
import {
    buildProviderGenerationParams,
    resolveEffectiveGenerationConfig,
} from "./reasoning.ts";
import {
    isStrictReasoningModel,
    parseModelMetadata,
    resolveEffectiveCapability,
    resolveReasoningTransport,
} from "./model-capabilities.ts";
import {
    processAndStoreAttachments,
    validateAttachments,
} from "./attachments.ts";
import {
    buildToolDefinitions,
    executeToolCall,
    resolveCanonicalToolName,
} from "./tools.ts";
import type { ChatStreamRequest, MessageContentPart } from "./types.ts";
import type { ActiveStreamTracker } from "./active-stream-tracker.ts";
import type { AiProviderService } from "./provider-service.ts";
import type { AiConversationService } from "./conversation-service.ts";
import {
    type AiTemporaryLeaseService,
    TEMP_LEASE_TTL_MS,
} from "./temporary-lease-service.ts";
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
}

export class AiChatStreamOrchestrator {
    readonly #store: DatabaseStore;
    readonly #now: () => number;
    readonly #encryptionKey?: string;
    readonly #fetchFn: typeof fetch;
    readonly #activeStreams: ActiveStreamTracker;
    readonly #providers: AiProviderService;
    readonly #conversations: AiConversationService;
    readonly #temporaryLeases: AiTemporaryLeaseService;

    constructor(deps: AiChatStreamOrchestratorDeps) {
        this.#store = deps.store;
        this.#now = deps.now;
        this.#encryptionKey = deps.encryptionKey;
        this.#fetchFn = deps.fetchFn;
        this.#activeStreams = deps.activeStreams;
        this.#providers = deps.providers;
        this.#conversations = deps.conversations;
        this.#temporaryLeases = deps.temporaryLeases;
    }

    async #buildLlmMessages(params: {
        systemInstruction?: string;
        branchChain: typeof aiMessages.$inferSelect[];
        model: typeof aiModels.$inferSelect;
        request: ChatStreamRequest;
        hasImages: boolean;
        attachmentParts: Awaited<ReturnType<typeof processAndStoreAttachments>>;
    }): Promise<OpenAIChatMessage[]> {
        const {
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

        for (const m of branchChain) {
            if (m.role === "user" && m.partsJson) {
                try {
                    const parts = JSON.parse(m.partsJson);
                    if (Array.isArray(parts)) {
                        const blocks: Array<
                            | { type: "text"; text: string }
                            | {
                                type: "image_url";
                                image_url: { url: string };
                            }
                        > = [];
                        for (const p of parts) {
                            if (
                                p.type === "attachment" &&
                                p.mimeType?.startsWith("image/")
                            ) {
                                if (model.supportsVision) {
                                    const blob = await this.#store.run(
                                        async (db) => {
                                            const [row] = await db
                                                .select()
                                                .from(aiBlobs)
                                                .where(eq(aiBlobs.id, p.id))
                                                .limit(1)
                                                .all();
                                            return row;
                                        },
                                    );
                                    if (blob && blob.data) {
                                        blocks.push({
                                            type: "image_url",
                                            image_url: { url: blob.data },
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
                                    text:
                                        `[Attached file: ${p.name}]\n${p.data}\n`,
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
                } catch {
                    // fallback
                }
            }
            llmMessages.push({
                role: m.role as "system" | "user" | "assistant",
                content: m.content,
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
    ): AsyncGenerator<ChatStreamEvent, void, unknown> {
        // 0. Preliminary validation (zero mutations on 4xx)
        if (
            !request.regenerateMessageId &&
            !request.message &&
            (!request.attachments || request.attachments.length === 0)
        ) {
            throw new AiServiceError("消息内容不能为空", 400);
        }

        if (request.attachments && request.attachments.length > 0) {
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

        const capability = resolveEffectiveCapability(
            model.metadataJson,
            model.modelId,
        );
        const transport = resolveReasoningTransport(model.metadataJson);
        const metadata = parseModelMetadata(model.metadataJson);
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
                });
            }

            // 3. Process and store attachments safely tied to conversation
            const attachmentParts = await processAndStoreAttachments(
                userId,
                convId,
                request.attachments,
                this.#store,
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
                    userParts.push(att);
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
                systemInstruction,
                branchChain,
                model,
                request,
                hasImages,
                attachmentParts,
            });

            const toolDefs = buildToolDefinitions(
                request.tools,
                model.supportsTools,
            );

            // 7. Stream and multi-round tool loop
            const apiKey = await decryptApiKey(
                provider.encryptedApiKey,
                this.#encryptionKey,
            );

            let fullContent = "";
            let finalStatus: "complete" | "interrupted" | "failed" = "complete";
            let totalInputTokens = 0;
            let totalOutputTokens = 0;
            const assistantParts: MessageContentPart[] = [];
            const MAX_TOOL_ROUNDS = 3;
            let hadToolCalls = false;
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
                // if tool calls occurred without producing any textual answer.
                for (let round = 1; round <= MAX_TOOL_ROUNDS + 1; round++) {
                    const isFinalForcedRound = round > MAX_TOOL_ROUNDS;
                    if (isFinalForcedRound && (!hadToolCalls || fullContent)) {
                        break;
                    }
                    const stream = streamOpenAIChat(
                        provider.baseUrl,
                        apiKey,
                        {
                            model: model.modelId,
                            messages: llmMessages,
                            ...generationParams,
                            tools: !isFinalForcedRound && toolDefs.length > 0
                                ? toolDefs
                                : undefined,
                        },
                        this.#fetchFn,
                        signal,
                    );

                    let roundHadToolCalls = false;
                    for await (const chunk of stream) {
                        if (signal?.aborted) {
                            finalStatus = "interrupted";
                            yield { event: "error", data: "请求已中断" };
                            break;
                        }

                        if (chunk.type === "token" && chunk.token) {
                            fullContent += chunk.token;
                            yield { event: "token", data: chunk.token };
                        } else if (
                            !isFinalForcedRound &&
                            chunk.type === "tool_calls" &&
                            chunk.toolCalls &&
                            chunk.toolCalls.length > 0
                        ) {
                            roundHadToolCalls = true;
                            hadToolCalls = true;
                            recordUsage(chunk);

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

                                const execResult = await executeToolCall(
                                    tc.name,
                                    parsedArgs,
                                    {
                                        userId,
                                        store: this.#store,
                                        allowedTools: request.tools,
                                        signal,
                                    },
                                );

                                yield {
                                    event: "tool-result",
                                    data: {
                                        callId: tc.id,
                                        toolName: canonicalName,
                                        result: execResult.result,
                                        error: execResult.error,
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

                                llmMessages.push({
                                    role: "tool",
                                    tool_call_id: tc.id,
                                    content:
                                        typeof execResult.result === "string"
                                            ? execResult.result
                                            : JSON.stringify(
                                                execResult.result ?? {
                                                    error: execResult.error,
                                                },
                                            ),
                                });
                            }

                            llmMessages.splice(
                                llmMessages.length - toolCallMessages.length,
                                0,
                                {
                                    role: "assistant",
                                    content: "",
                                    tool_calls: toolCallMessages,
                                },
                            );

                            break; // re-invoke next round
                        } else if (chunk.type === "done") {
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

                    if (
                        finalStatus !== "complete" ||
                        signal?.aborted ||
                        isFinalForcedRound
                    ) {
                        break;
                    }
                    if (!roundHadToolCalls) {
                        if (hadToolCalls && !fullContent) {
                            round = MAX_TOOL_ROUNDS;
                            continue;
                        }
                        break;
                    }
                }

                if (
                    hadToolCalls && !fullContent && finalStatus === "complete"
                ) {
                    finalStatus = "failed";
                    fullContent = "工具调用次数过多，未能生成完整回答，请重试";
                }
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
                if (signal?.aborted) {
                    finalStatus = "interrupted";
                }

                if (fullContent) {
                    assistantParts.unshift({ type: "text", text: fullContent });
                }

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

                // NOW emit done event AFTER persistence is committed!
                if (finalStatus === "complete") {
                    const finalInputTokens = totalInputTokens > 0
                        ? totalInputTokens
                        : null;
                    const finalOutputTokens = totalOutputTokens > 0
                        ? totalOutputTokens
                        : null;
                    const donePayload: AiStreamDonePayload = {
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
                        updatedAt: finishedNow,
                        activeLeafMessageId: assistantMsgId,
                    };
                    yield {
                        event: "done",
                        data: donePayload,
                    };
                }
            }
        } finally {
            if (registered) {
                try {
                    if (pendingAssistantId) {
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
