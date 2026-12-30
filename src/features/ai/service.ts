import type { DatabaseStore } from "../../db/database.ts";
import { AiTaskService } from "./task-service.ts";
import { ChatTaskExecutor } from "./chat-task.ts";
import type { ConversationPatch } from "./types.ts";
import type { ReadingWindow } from "./conversation-service.ts";
import type { ChatTarget } from "./chat-plan.ts";
import type { AiBlobStore } from "../../internal/storage/binary-asset-store.ts";
import type { GenerateLogoResult } from "./images.ts";
import type { WebAppIconService } from "../webapp-icons/service.ts";
import { defaultAiBlobStore } from "./attachments.ts";
import { bindSourceBlobs } from "./source-read.ts";
import type {
    AiCapabilitiesDto,
    AiConversationDto,
    AiMessageDto,
    AiModelDto,
    AiProviderDto,
    AiWebSearchConfigDto,
    ChatStreamRequest,
    CreateProviderInput,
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
    readonly tasks: AiTaskService;
    readonly chat: ChatTaskExecutor;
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
        bindSourceBlobs(deps.store, getAiBlobs);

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
        this.tasks = new AiTaskService({ store: deps.store, now });
        this.#logos = new AiLogoService({
            tasks: this.tasks,
            store: deps.store,
            encryptionKey: deps.encryptionKey,
            fetchFn,
            providers: this.#providers,
            getIcons: () => this.#icons,
        });
        this.tasks.register("logo", this.#logos);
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
            temporaryLeases: this.#temporaryLeases,
            webSearch: this.#webSearch,
            getAiBlobs,
        });
        this.chat = new ChatTaskExecutor({
            now,
            streams: this.#chatStreams,
            tasks: this.tasks,
        });
        this.tasks.register("chat", this.chat);
    }

    get providers() {
        return this.#providers;
    }
    get conversations() {
        return this.#conversations;
    }
    get fetchFn() {
        return this.#fetchFn;
    }
    get encryptionKey() {
        return this.#encryptionKey;
    }
    get webSearch() {
        return this.#webSearch;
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

    async stopTemporaryCleanup(): Promise<void> {
        await this.tasks.shutdown();
        await this.#temporaryLeases.stopTemporaryCleanup();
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
        spaceId?: string | null,
    ) {
        return this.#providers.resolveTargetModel(
            userId,
            requestedProviderId,
            requestedModelId,
            spaceId,
        );
    }

    // --- Conversation & Messages ---

    listConversations(userId: string): Promise<AiConversationDto[]> {
        return this.#conversations.listConversations(userId);
    }

    getConversation(
        userId: string,
        conversationId: string,
        window?: ReadingWindow,
    ): Promise<{
        conversation: AiConversationDto;
        messages: AiMessageDto[];
    }> {
        return this.#conversations.getConversation(
            userId,
            conversationId,
            window,
        );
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
        input: ConversationPatch,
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

    // --- Streaming chat ---

    streamChat(
        userId: string,
        request: ChatStreamRequest,
        signal?: AbortSignal,
        resolvedTarget?: ChatTarget,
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
