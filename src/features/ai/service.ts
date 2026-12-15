import type { DatabaseStore } from "../../db/database.ts";
import type { aiModels, aiProviders } from "../../db/ai-schema.ts";
import type { GenerateLogoResult } from "./images.ts";
import type { WebAppIconService } from "../webapp-icons/service.ts";
import type {
    AiConversationDto,
    AiMessageDto,
    AiModelDto,
    AiProviderDto,
    ChatStreamRequest,
    CreateProviderInput,
    UpdateModelInput,
    UpdateProviderInput,
} from "./types.ts";
import { ActiveStreamTracker } from "./active-stream-tracker.ts";
import { AiProviderService } from "./provider-service.ts";
import { AiConversationService } from "./conversation-service.ts";
import { AiTemporaryLeaseService } from "./temporary-lease-service.ts";
import { AiLogoService, type GenerateLogoRequest } from "./logo-service.ts";
import {
    AiChatStreamOrchestrator,
    type ChatStreamEvent,
} from "./chat-stream-orchestrator.ts";

export { AiServiceError } from "./errors.ts";

export interface AiServiceDeps {
    store: DatabaseStore;
    now?: () => number;
    encryptionKey?: string;
    fetchFn?: typeof fetch;
    icons?: WebAppIconService;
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
    readonly #chatStreams: AiChatStreamOrchestrator;
    #icons?: WebAppIconService;

    constructor(deps: AiServiceDeps) {
        const now = deps.now ?? (() => Date.now());
        const fetchFn = deps.fetchFn ?? fetch;
        this.#icons = deps.icons;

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
        });
        this.#temporaryLeases = new AiTemporaryLeaseService({
            store: deps.store,
            now,
            activeStreams,
        });
        this.#logos = new AiLogoService({
            store: deps.store,
            encryptionKey: deps.encryptionKey,
            fetchFn,
            providers: this.#providers,
            getIcons: () => this.#icons,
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
        });
    }

    get icons(): WebAppIconService | undefined {
        return this.#icons;
    }

    setIcons(icons: WebAppIconService): void {
        this.#icons = icons;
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

    // --- Streaming chat ---

    streamChat(
        userId: string,
        request: ChatStreamRequest,
        signal?: AbortSignal,
        resolvedTarget?: {
            provider: typeof aiProviders.$inferSelect;
            model: typeof aiModels.$inferSelect;
        },
    ): AsyncGenerator<ChatStreamEvent, void, unknown> {
        return this.#chatStreams.streamChat(
            userId,
            request,
            signal,
            resolvedTarget,
        );
    }
}
