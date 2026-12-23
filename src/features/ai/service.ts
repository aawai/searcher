import type { DatabaseStore } from "../../db/database.ts";
import type { aiModels, aiProviders } from "../../db/ai-schema.ts";
import type { AiBlobStore } from "../../internal/storage/binary-asset-store.ts";
import type { GenerateLogoResult } from "./images.ts";
import type { WebAppIconService } from "../webapp-icons/service.ts";
import { defaultAiBlobStore } from "./attachments.ts";
import type {
    AiCapabilitiesDto,
    AiConversationDto,
    AiMessageDto,
    AiModelDto,
    AiProviderDto,
    AiWebSearchConfigDto,
    ChatStreamRequest,
    CreateProviderInput,
    NativeWebSearchMode,
    SourceCitation,
    TestWebSearchResultDto,
    UpdateAiWebSearchConfigInput,
    UpdateModelInput,
    UpdateProviderInput,
} from "./types.ts";
import { ActiveStreamTracker } from "./active-stream-tracker.ts";
import { AiProviderService } from "./provider-service.ts";
import { AiConversationService } from "./conversation-service.ts";
import { AiTemporaryLeaseService } from "./temporary-lease-service.ts";
import { AiLogoService, type GenerateLogoRequest } from "./logo-service.ts";
import { AiWebSearchService } from "./web-search/service.ts";
import { getAiCapabilities } from "./tools.ts";
import { decryptApiKey } from "./crypto.ts";
import { resolveNativeWebSearchMode } from "./model-capabilities.ts";
import { streamOpenAIResponses } from "./responses-client.ts";
import { streamGeminiSearch } from "./gemini-search-client.ts";
import {
    AiChatStreamOrchestrator,
    type ChatStreamEvent,
} from "./chat-stream-orchestrator.ts";

import { AiServiceError } from "./errors.ts";

export { AiServiceError };

export interface AiServiceDeps {
    store: DatabaseStore;
    now?: () => number;
    encryptionKey?: string;
    fetchFn?: typeof fetch;
    icons?: WebAppIconService;
    aiBlobs?: AiBlobStore;
}

/**
 * Facade composing AI domain services (providers/models, conversations,
 * temporary conversation leases, logo generation, and chat streaming).
 *
 * A single `ActiveStreamTracker` instance is injected into both
 * `AiTemporaryLeaseService` and `AiChatStreamOrchestrator` so background
 * expiration sweeps never purge a temporary conversation with an active stream.
 */
export class AiService {
    readonly #providers: AiProviderService;
    readonly #conversations: AiConversationService;
    readonly #temporaryLeases: AiTemporaryLeaseService;
    readonly #logos: AiLogoService;
    readonly #webSearch: AiWebSearchService;
    readonly #chatStreams: AiChatStreamOrchestrator;
    readonly #encryptionKey?: string;
    readonly #fetchFn: typeof fetch;
    #icons?: WebAppIconService;
    #aiBlobs: AiBlobStore;

    constructor(deps: AiServiceDeps) {
        const now = deps.now ?? (() => Date.now());
        const fetchFn = deps.fetchFn ?? fetch;
        this.#encryptionKey = deps.encryptionKey;
        this.#fetchFn = fetchFn;
        this.#icons = deps.icons;
        this.#aiBlobs = deps.aiBlobs ?? defaultAiBlobStore(deps.store);
        const getAiBlobs = () => this.#aiBlobs;

        const activeStreams = new ActiveStreamTracker();

        this.#providers = new AiProviderService({
            store: deps.store,
            now,
            encryptionKey: deps.encryptionKey,
            fetchFn,
        });
        this.#conversations = new AiConversationService({
            store: deps.store,
            now,
            getAiBlobs,
        });
        this.#temporaryLeases = new AiTemporaryLeaseService({
            store: deps.store,
            now,
            activeStreams,
            getAiBlobs,
        });
        this.#logos = new AiLogoService({
            store: deps.store,
            encryptionKey: deps.encryptionKey,
            fetchFn,
            providers: this.#providers,
            getIcons: () => this.#icons,
        });
        this.#webSearch = new AiWebSearchService({
            store: deps.store,
            now,
            encryptionKey: deps.encryptionKey,
            fetchFn,
        });
        this.#chatStreams = new AiChatStreamOrchestrator({
            store: deps.store,
            now,
            encryptionKey: deps.encryptionKey,
            fetchFn,
            activeStreams,
            providers: this.#providers,
            conversations: this.#conversations,
            temporaryLeases: this.#temporaryLeases,
            webSearch: this.#webSearch,
            getAiBlobs,
        });
    }

    get icons(): WebAppIconService | undefined {
        return this.#icons;
    }

    setIcons(icons: WebAppIconService): void {
        this.#icons = icons;
    }

    get aiBlobs(): AiBlobStore {
        return this.#aiBlobs;
    }

    setAiBlobs(store: AiBlobStore): void {
        this.#aiBlobs = store;
    }

    // --- Temporary cleanup & leases ---

    startTemporaryCleanup(): void {
        this.#temporaryLeases.startTemporaryCleanup();
    }

    stopTemporaryCleanup(): Promise<void> {
        return this.#temporaryLeases.stopTemporaryCleanup();
    }

    acquireTemporaryLease(userId: string, conversationId: string) {
        return this.#temporaryLeases.acquireTemporaryLease(
            userId,
            conversationId,
        );
    }

    renewTemporaryLease(
        userId: string,
        conversationId: string,
        leaseId: string,
    ) {
        return this.#temporaryLeases.renewTemporaryLease(
            userId,
            conversationId,
            leaseId,
        );
    }

    purgeTemporaryConversation(
        userId: string,
        conversationId: string,
        leaseId?: string,
    ): Promise<void> {
        return this.#temporaryLeases.purgeTemporaryConversation(
            userId,
            conversationId,
            leaseId,
        );
    }

    purgeExpiredTemporaryConversations(ttlMs?: number): Promise<number> {
        return this.#temporaryLeases.purgeExpiredTemporaryConversations(ttlMs);
    }

    // --- Provider & Model management ---

    listProviders(userId: string, isAdmin = false): Promise<AiProviderDto[]> {
        return this.#providers.listProviders(userId, isAdmin);
    }

    createProvider(
        userId: string,
        input: CreateProviderInput,
        isAdmin = false,
    ): Promise<AiProviderDto> {
        return this.#providers.createProvider(userId, input, isAdmin);
    }

    updateProvider(
        userId: string,
        providerId: string,
        input: UpdateProviderInput,
        isAdmin = false,
    ): Promise<AiProviderDto> {
        return this.#providers.updateProvider(
            userId,
            providerId,
            input,
            isAdmin,
        );
    }

    deleteProvider(
        userId: string,
        providerId: string,
        isAdmin = false,
    ): Promise<void> {
        return this.#providers.deleteProvider(userId, providerId, isAdmin);
    }

    refreshProviderModels(
        userId: string,
        providerId: string,
        isAdmin = false,
    ): Promise<AiModelDto[]> {
        return this.#providers.refreshProviderModels(
            userId,
            providerId,
            isAdmin,
        );
    }

    listModels(
        userId: string,
        providerId?: string,
        isAdmin = false,
    ): Promise<AiModelDto[]> {
        return this.#providers.listModels(userId, providerId, isAdmin);
    }

    updateModel(
        userId: string,
        modelPk: string,
        input: UpdateModelInput,
        isAdmin = false,
    ): Promise<AiModelDto> {
        return this.#providers.updateModel(userId, modelPk, input, isAdmin);
    }

    resolveTargetModel(
        userId: string,
        requestedProviderId?: string,
        requestedModelId?: string,
    ): Promise<{
        provider: typeof aiProviders.$inferSelect;
        model: typeof aiModels.$inferSelect;
    }> {
        return this.#providers.resolveTargetModel(
            userId,
            requestedProviderId,
            requestedModelId,
        );
    }

    // --- Conversation & Messages ---

    listConversations(userId: string): Promise<AiConversationDto[]> {
        return this.#conversations.listConversations(userId);
    }

    getConversation(
        userId: string,
        conversationId: string,
    ): Promise<{
        conversation: AiConversationDto;
        messages: AiMessageDto[];
    }> {
        return this.#conversations.getConversation(userId, conversationId);
    }

    renameConversation(
        userId: string,
        conversationId: string,
        title: string,
    ): Promise<AiConversationDto> {
        return this.#conversations.renameConversation(
            userId,
            conversationId,
            title,
        );
    }

    updateConversation(
        userId: string,
        conversationId: string,
        input: {
            title?: string;
            historyEnabled?: boolean;
            activeLeafMessageId?: string | null;
            systemInstruction?: string | null;
        },
    ): Promise<AiConversationDto> {
        return this.#conversations.updateConversation(
            userId,
            conversationId,
            input,
        );
    }

    searchConversationMessages(
        userId: string,
        conversationId: string,
        query: string,
    ): Promise<
        Array<{
            messageId: string;
            role: string;
            content: string;
            createdAt: number;
            matchSnippet: string;
        }>
    > {
        return this.#conversations.searchConversationMessages(
            userId,
            conversationId,
            query,
        );
    }

    exportConversation(
        userId: string,
        conversationId: string,
        format: "markdown" | "json",
    ): Promise<{ filename: string; mimeType: string; content: string }> {
        return this.#conversations.exportConversation(
            userId,
            conversationId,
            format,
        );
    }

    deleteConversation(userId: string, conversationId: string): Promise<void> {
        return this.#conversations.deleteConversation(userId, conversationId);
    }

    restoreConversation(
        userId: string,
        conversationId: string,
    ): Promise<AiConversationDto> {
        return this.#conversations.restoreConversation(userId, conversationId);
    }

    // --- Logo generation ---

    generateLogo(
        userId: string,
        request: GenerateLogoRequest,
    ): Promise<GenerateLogoResult> {
        return this.#logos.generateLogo(userId, request);
    }

    // --- Capabilities & Web Search ---

    async getAiCapabilities(): Promise<AiCapabilitiesDto> {
        const summary = await this.#webSearch.getCapabilitiesSummary();
        return getAiCapabilities(summary);
    }

    getWebSearchConfig(): Promise<AiWebSearchConfigDto> {
        return this.#webSearch.getAdminConfig();
    }

    saveWebSearchConfig(
        actorUserId: string,
        input: UpdateAiWebSearchConfigInput,
    ): Promise<AiWebSearchConfigDto> {
        return this.#webSearch.saveAdminConfig(actorUserId, input);
    }

    deleteWebSearchConfig(actorUserId: string): Promise<AiWebSearchConfigDto> {
        return this.#webSearch.deleteAdminConfig(actorUserId);
    }

    testWebSearchConfig(
        input?: Partial<UpdateAiWebSearchConfigInput>,
    ): Promise<TestWebSearchResultDto> {
        return this.#webSearch.testExternalConfig(input);
    }

    async testModelNativeWebSearch(
        userId: string,
        modelPk: string,
        modeOverride?: NativeWebSearchMode,
        isAdmin = false,
    ): Promise<TestWebSearchResultDto> {
        const { provider, model } = await this.#providers
            .getEditableModelWithProvider(userId, modelPk, isAdmin);
        const mode = modeOverride ??
            resolveNativeWebSearchMode(model.metadataJson);
        if (mode === "disabled") {
            throw new AiServiceError(
                "请先选择一种原生联网协议后再测试",
                400,
            );
        }

        const apiKey = await decryptApiKey(
            provider.encryptedApiKey,
            this.#encryptionKey,
        );
        const startedAt = Date.now();
        const controller = new AbortController();
        const timer = setTimeout(() => {
            controller.abort(new DOMException("测试超时", "TimeoutError"));
        }, 15_000);

        const testRequest = {
            model: model.modelId,
            messages: [
                {
                    role: "user" as const,
                    content:
                        "Search the web and briefly summarize what example.com is in one short sentence.",
                },
            ],
            max_tokens: 160,
        };

        try {
            const stream = mode === "gemini_native"
                ? streamGeminiSearch(
                    provider.baseUrl,
                    apiKey,
                    testRequest,
                    this.#fetchFn,
                    controller.signal,
                )
                : streamOpenAIResponses(
                    provider.baseUrl,
                    apiKey,
                    testRequest,
                    this.#fetchFn,
                    controller.signal,
                );

            let snippet = "";
            const sources: SourceCitation[] = [];
            for await (const chunk of stream) {
                if (chunk.type === "token" && chunk.token) {
                    snippet += chunk.token;
                } else if (chunk.type === "sources" && chunk.sources) {
                    sources.push(...chunk.sources);
                } else if (chunk.type === "error") {
                    const latencyMs = Date.now() - startedAt;
                    return {
                        ok: false,
                        mode,
                        latencyMs,
                        resultCount: sources.length,
                        message: chunk.error || "原生联网测试失败",
                    };
                }
            }

            const latencyMs = Date.now() - startedAt;
            const trimmedSnippet = snippet.trim().slice(0, 160);
            return {
                ok: true,
                mode,
                latencyMs,
                resultCount: sources.length,
                sampleTitles: sources.slice(0, 3).map((s) => s.title),
                snippet: trimmedSnippet || undefined,
                message: sources.length > 0
                    ? `原生联网可用，提取到 ${sources.length} 条引用（${latencyMs} ms）`
                    : `端点响应正常（${latencyMs} ms），但本次未返回引用来源，请确认上游已开启联网权限`,
            };
        } catch (err: unknown) {
            const latencyMs = Date.now() - startedAt;
            return {
                ok: false,
                mode,
                latencyMs,
                resultCount: 0,
                message: err instanceof Error ? err.message : String(err),
            };
        } finally {
            clearTimeout(timer);
        }
    }

    // --- Streaming chat ---

    streamChat(
        userId: string,
        request: ChatStreamRequest,
        signal?: AbortSignal,
        resolvedTarget?: {
            provider: typeof aiProviders.$inferSelect;
            model: typeof aiModels.$inferSelect;
        },
        options?: { attachmentsValidated?: boolean },
    ): AsyncGenerator<ChatStreamEvent, void, unknown> {
        return this.#chatStreams.streamChat(
            userId,
            request,
            signal,
            resolvedTarget,
            options,
        );
    }
}
