import { and, eq, inArray, or } from "drizzle-orm";
import type { DatabaseStore, SearchDatabase } from "../../db/database.ts";
import { aiModels, aiProviders } from "../../db/ai-schema.ts";
import { auditLogs, preferences } from "../../db/schema.ts";
import { decryptApiKey, encryptApiKey, maskApiKey } from "./crypto.ts";
import {
    applyManualOverride,
    applyNativeWebSearchOverride,
    applyVisionOverride,
    mergeModelMetadata,
    populateModelDtoCapabilitiesFromMetadata,
    resolveNativeWebSearchModeFromMetadata,
    resolveVisionOverride,
    validateModelMetadata,
} from "./model-capabilities.ts";
import type {
    AiGenerationDefaultsDto,
    AuditAction,
} from "@shared/contracts.ts";
import {
    type DiscoveredModelWithCapabilities,
    discoverProviderModels,
} from "./provider-adapter.ts";
import type {
    AiModelDto,
    AiProviderDto,
    CreateProviderInput,
    DiscoveryMode,
    ProviderScope,
    UpdateModelInput,
    UpdateProviderInput,
} from "./types.ts";
import { AiServiceError } from "./errors.ts";

function parseRawMetadata(
    metadataJson: string | null | undefined,
): Record<string, unknown> | null {
    if (!metadataJson || typeof metadataJson !== "string") return null;
    try {
        const parsed = JSON.parse(metadataJson);
        return parsed && typeof parsed === "object"
            ? parsed as Record<string, unknown>
            : null;
    } catch {
        return null;
    }
}

function sanitizePublicMetadataObject(
    parsed: Record<string, unknown> | null,
): string | null {
    if (!parsed) return null;
    const sanitized: Record<string, unknown> = {};
    if (parsed.capabilities && typeof parsed.capabilities === "object") {
        sanitized.capabilities = parsed.capabilities;
    }
    if (typeof parsed.discoveryMode === "string") {
        sanitized.discoveryMode = parsed.discoveryMode;
    }
    return JSON.stringify(sanitized);
}

export interface AiProviderServiceDeps {
    store: DatabaseStore;
    now: () => number;
    encryptionKey?: string;
    fetchFn: typeof fetch;
}

export class AiProviderService {
    readonly #store: DatabaseStore;
    readonly #now: () => number;
    readonly #encryptionKey?: string;
    readonly #fetchFn: typeof fetch;

    constructor(deps: AiProviderServiceDeps) {
        this.#store = deps.store;
        this.#now = deps.now;
        this.#encryptionKey = deps.encryptionKey;
        this.#fetchFn = deps.fetchFn;
    }

    async #audit(
        db: SearchDatabase,
        actorUserId: string,
        action: AuditAction,
        targetId: string,
    ) {
        await db.insert(auditLogs).values({
            id: crypto.randomUUID(),
            actorUserId,
            action,
            targetType: "ai_provider",
            targetId,
            metadataJson: null,
            createdAt: this.#now(),
        }).run();
    }

    #toProviderDto(
        r: typeof aiProviders.$inferSelect,
        apiKeyMasked = "********",
    ): AiProviderDto {
        return {
            id: r.id,
            ownerUserId: r.ownerUserId,
            scope: r.scope as ProviderScope,
            name: r.name,
            baseUrl: r.baseUrl,
            apiKeyMasked,
            discoveryMode: (r.discoveryMode as DiscoveryMode) ?? "auto",
            enabled: r.enabled,
            createdAt: r.createdAt,
            updatedAt: r.updatedAt,
        };
    }

    #toModelDto(
        r: typeof aiModels.$inferSelect,
        providerEnabled = true,
    ): AiModelDto {
        const rawMeta = parseRawMetadata(r.metadataJson);
        const metadata = validateModelMetadata(rawMeta);
        const caps = populateModelDtoCapabilitiesFromMetadata(
            metadata,
            r.modelId,
        );
        return {
            id: r.id,
            providerId: r.providerId,
            modelId: r.modelId,
            displayName: r.displayName,
            enabled: r.enabled,
            visibleToUsers: r.visibleToUsers,
            isDefault: r.isDefault,
            providerEnabled,
            supportsText: r.supportsText,
            supportsVision: r.supportsVision,
            supportsTools: r.supportsTools,
            supportsStreaming: r.supportsStreaming,
            supportsReasoning: caps.supportsReasoning,
            reasoningEfforts: caps.reasoningEfforts,
            defaultReasoningEffort: caps.defaultReasoningEffort,
            reasoningCapabilitySource: caps.reasoningCapabilitySource,
            isReasoningStrict: caps.isReasoningStrict,
            nativeWebSearchMode: resolveNativeWebSearchModeFromMetadata(
                metadata,
            ),
            metadataJson: sanitizePublicMetadataObject(rawMeta),
            updatedAt: r.updatedAt,
        };
    }

    async #requireEditableProvider(
        db: SearchDatabase,
        providerId: string,
        userId: string,
        isAdmin: boolean,
        systemDeniedMsg: string,
        userDeniedMsg: string,
    ): Promise<typeof aiProviders.$inferSelect> {
        const [row] = await db.select().from(aiProviders)
            .where(eq(aiProviders.id, providerId)).limit(1).all();
        if (!row) throw new AiServiceError("服务商不存在", 404);
        if (row.scope === "system" && !isAdmin) {
            throw new AiServiceError(systemDeniedMsg, 403);
        }
        if (row.scope === "user" && row.ownerUserId !== userId && !isAdmin) {
            throw new AiServiceError(userDeniedMsg, 403);
        }
        return row;
    }

    async #requireUnchangedProvider(
        db: SearchDatabase,
        providerId: string,
        expectedUpdatedAt: number,
    ): Promise<typeof aiProviders.$inferSelect> {
        const [current] = await db.select().from(aiProviders)
            .where(eq(aiProviders.id, providerId)).limit(1).all();
        if (!current || current.updatedAt !== expectedUpdatedAt) {
            throw new AiServiceError("服务商已被其他操作修改，请重试", 409);
        }
        return current;
    }

    async #discoverModels(
        baseUrl: string,
        apiKey: string,
        discoveryMode: DiscoveryMode,
    ): Promise<DiscoveredModelWithCapabilities[]> {
        let discovered: DiscoveredModelWithCapabilities[];
        try {
            discovered = await discoverProviderModels(baseUrl, apiKey, {
                fetchFn: this.#fetchFn,
                discoveryMode,
            });
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            throw new AiServiceError(`未能获取可用模型：${msg}`, 400);
        }
        if (discovered.length === 0) {
            throw new AiServiceError("服务商未返回可用模型，请检查配置", 400);
        }
        return discovered;
    }

    async #syncDiscoveredModels(
        db: SearchDatabase,
        providerId: string,
        discovered: DiscoveredModelWithCapabilities[],
        now: number,
        isCreate = false,
    ): Promise<void> {
        const known = isCreate
            ? new Map<string, typeof aiModels.$inferSelect>()
            : new Map(
                (await db.select().from(aiModels)
                    .where(eq(aiModels.providerId, providerId)).all())
                    .map((m) => [m.modelId, m]),
            );

        for (let i = 0; i < discovered.length; i++) {
            const model = discovered[i];
            const existing = known.get(model.id);
            if (existing) {
                const visionOverride = resolveVisionOverride(
                    existing.metadataJson,
                );
                await db.update(aiModels).set({
                    metadataJson: mergeModelMetadata(
                        existing.metadataJson,
                        model.reasoningCapability,
                    ),
                    supportsText: model.supportsText,
                    supportsVision: visionOverride ?? model.supportsVision,
                    supportsTools: model.supportsTools,
                    supportsStreaming: model.supportsStreaming,
                    updatedAt: now,
                }).where(eq(aiModels.id, existing.id)).run();
                continue;
            }
            await db.insert(aiModels).values({
                id: crypto.randomUUID(),
                providerId,
                modelId: model.id,
                displayName: model.displayName ?? model.id,
                enabled: true,
                visibleToUsers: true,
                isDefault: isCreate && i === 0,
                supportsText: model.supportsText ?? true,
                supportsVision: model.supportsVision ?? false,
                supportsTools: model.supportsTools ?? false,
                supportsStreaming: model.supportsStreaming ?? true,
                metadataJson: mergeModelMetadata(
                    null,
                    model.reasoningCapability,
                ),
                updatedAt: now,
            }).run();
        }
    }

    async loadUserAiDefaults(
        userId: string,
    ): Promise<AiGenerationDefaultsDto | undefined> {
        try {
            const userPrefs = await this.#store.read(async (db) => {
                const [row] = await db
                    .select()
                    .from(preferences)
                    .where(eq(preferences.userId, userId))
                    .limit(1)
                    .all();
                return row;
            });
            if (userPrefs?.aiGenerationDefaults) {
                const parsed = JSON.parse(userPrefs.aiGenerationDefaults);
                if (parsed && typeof parsed === "object") {
                    return parsed as AiGenerationDefaultsDto;
                }
            }
        } catch {
            // Ignore if preferences table not in isolated store or malformed JSON
        }
        return undefined;
    }

    async listProviders(
        userId: string,
        _isAdmin = false,
    ): Promise<AiProviderDto[]> {
        return await this.#store.read(async (db: SearchDatabase) => {
            const rows = await db
                .select()
                .from(aiProviders)
                .where(
                    or(
                        eq(aiProviders.scope, "system"),
                        eq(aiProviders.ownerUserId, userId),
                    ),
                )
                .all();

            return rows.map((r) => this.#toProviderDto(r));
        });
    }

    async createProvider(
        userId: string,
        input: CreateProviderInput,
        isAdmin = false,
    ): Promise<AiProviderDto> {
        const scope: ProviderScope = input.scope ??
            (isAdmin ? "system" : "user");
        if (scope === "system" && !isAdmin) {
            throw new AiServiceError(
                "只有管理员可以创建系统级 AI 服务商",
                403,
            );
        }

        const trimmedApiKey = input.apiKey?.trim();
        if (!trimmedApiKey) {
            throw new AiServiceError("API Key 不能为空", 400);
        }

        const discoveryMode: DiscoveryMode = input.discoveryMode ?? "auto";
        const discovered = await this.#discoverModels(
            input.baseUrl,
            trimmedApiKey,
            discoveryMode,
        );

        const encrypted = await encryptApiKey(
            trimmedApiKey,
            this.#encryptionKey,
        );
        const now = this.#now();
        const providerRow: typeof aiProviders.$inferSelect = {
            id: crypto.randomUUID(),
            ownerUserId: scope === "system" ? null : userId,
            scope,
            name: input.name.trim(),
            baseUrl: input.baseUrl.trim(),
            encryptedApiKey: encrypted,
            discoveryMode,
            enabled: input.enabled ?? true,
            createdAt: now,
            updatedAt: now,
        };

        return await this.#store.run(async (db: SearchDatabase) => {
            await db.insert(aiProviders).values(providerRow).run();
            await this.#syncDiscoveredModels(
                db,
                providerRow.id,
                discovered,
                now,
                true,
            );
            await this.#audit(db, userId, "ai.provider.create", providerRow.id);
            return this.#toProviderDto(providerRow, maskApiKey(trimmedApiKey));
        });
    }

    async updateProvider(
        userId: string,
        providerId: string,
        input: UpdateProviderInput,
        isAdmin = false,
    ): Promise<AiProviderDto> {
        const existing = await this.#store.read((db) =>
            this.#requireEditableProvider(
                db,
                providerId,
                userId,
                isAdmin,
                "无权修改系统级服务商",
                "无权修改该服务商",
            )
        );
        const nextScope: ProviderScope = input.scope ??
            (existing.scope as ProviderScope);
        if (nextScope !== existing.scope && !isAdmin) {
            throw new AiServiceError("只有管理员可以修改服务商范围", 403);
        }
        const baseUrl = input.baseUrl?.trim() ?? existing.baseUrl;
        const discoveryMode = input.discoveryMode ??
            (existing.discoveryMode as DiscoveryMode) ?? "auto";
        let encryptedApiKey = existing.encryptedApiKey;
        let discovered: DiscoveredModelWithCapabilities[] = [];
        if (
            input.enabled === true &&
            !existing.enabled &&
            input.apiKey === undefined
        ) {
            const existingKey = (await decryptApiKey(
                existing.encryptedApiKey,
                this.#encryptionKey,
            )).trim();
            if (!existingKey) {
                throw new AiServiceError(
                    "请先在编辑中配置 API Key 后再启用服务商",
                    400,
                );
            }
        }
        if (
            input.apiKey !== undefined ||
            input.baseUrl !== undefined ||
            input.discoveryMode !== undefined
        ) {
            const effectiveKey = input.apiKey?.trim() ||
                await decryptApiKey(
                    existing.encryptedApiKey,
                    this.#encryptionKey,
                );
            discovered = await this.#discoverModels(
                baseUrl,
                effectiveKey,
                discoveryMode,
            );
            if (input.apiKey !== undefined) {
                encryptedApiKey = await encryptApiKey(
                    effectiveKey,
                    this.#encryptionKey,
                );
            }
        }
        return await this.#store.run(async (db) => {
            const current = await this.#requireUnchangedProvider(
                db,
                providerId,
                existing.updatedAt,
            );
            const now = this.#now();
            if (discovered.length) {
                await this.#syncDiscoveredModels(
                    db,
                    providerId,
                    discovered,
                    now,
                );
            }
            const name = input.name?.trim() ?? current.name;
            const enabled = input.enabled ?? current.enabled;
            const scopeChanged = nextScope !== current.scope;
            const nextOwnerUserId = nextScope === "system"
                ? null
                : scopeChanged
                ? userId
                : current.ownerUserId;
            await db.update(aiProviders).set({
                name,
                baseUrl,
                encryptedApiKey,
                scope: nextScope,
                ownerUserId: nextOwnerUserId,
                discoveryMode,
                enabled,
                updatedAt: now,
            }).where(eq(aiProviders.id, providerId)).run();
            if (scopeChanged && nextScope === "user") {
                const providerModels = await db
                    .select()
                    .from(aiModels)
                    .where(eq(aiModels.providerId, providerId))
                    .all();
                for (const m of providerModels) {
                    if (m.visibleToUsers !== m.enabled) {
                        await db.update(aiModels).set({
                            visibleToUsers: m.enabled,
                            updatedAt: now,
                        }).where(eq(aiModels.id, m.id)).run();
                    }
                }
            }
            await this.#audit(db, userId, "ai.provider.update", providerId);
            return this.#toProviderDto({
                ...current,
                name,
                baseUrl,
                scope: nextScope,
                ownerUserId: nextOwnerUserId,
                discoveryMode,
                enabled,
                updatedAt: now,
            });
        });
    }

    async deleteProvider(
        userId: string,
        providerId: string,
        isAdmin = false,
    ): Promise<void> {
        await this.#store.run(async (db: SearchDatabase) => {
            await this.#requireEditableProvider(
                db,
                providerId,
                userId,
                isAdmin,
                "无权删除系统级服务商",
                "无权删除该服务商",
            );
            await db.delete(aiProviders).where(eq(aiProviders.id, providerId))
                .run();
            await this.#audit(db, userId, "ai.provider.delete", providerId);
        });
    }

    async refreshProviderModels(
        userId: string,
        providerId: string,
        isAdmin = false,
    ): Promise<AiModelDto[]> {
        const existing = await this.#store.read((db) =>
            this.#requireEditableProvider(
                db,
                providerId,
                userId,
                isAdmin,
                "无权操作系统级服务商",
                "无权操作该服务商",
            )
        );
        const apiKey = await decryptApiKey(
            existing.encryptedApiKey,
            this.#encryptionKey,
        );
        const discovered = await discoverProviderModels(
            existing.baseUrl,
            apiKey,
            {
                fetchFn: this.#fetchFn,
                discoveryMode: (existing.discoveryMode as DiscoveryMode) ??
                    "auto",
            },
        );
        await this.#store.run(async (db) => {
            await this.#requireUnchangedProvider(
                db,
                providerId,
                existing.updatedAt,
            );
            await this.#syncDiscoveredModels(
                db,
                providerId,
                discovered,
                this.#now(),
            );
            await this.#audit(db, userId, "ai.provider.refresh", providerId);
        });
        return await this.listModels(userId, providerId, isAdmin);
    }

    async listModels(
        userId: string,
        providerId?: string,
        isAdmin = false,
    ): Promise<AiModelDto[]> {
        return await this.#store.read(async (db: SearchDatabase) => {
            const providers = await db
                .select()
                .from(aiProviders)
                .where(
                    or(
                        eq(aiProviders.scope, "system"),
                        eq(aiProviders.ownerUserId, userId),
                    ),
                )
                .all();

            const providerMap = new Map(providers.map((p) => [p.id, p]));
            const providerIds = Array.from(providerMap.keys());
            if (providerIds.length === 0) return [];
            if (providerId && !providerMap.has(providerId)) return [];

            const rows = await db
                .select()
                .from(aiModels)
                .where(
                    providerId
                        ? eq(aiModels.providerId, providerId)
                        : inArray(aiModels.providerId, providerIds),
                )
                .all();
            return this.#filterModels(rows, providerMap, userId, isAdmin);
        });
    }

    #filterModels(
        rows: typeof aiModels.$inferSelect[],
        providerMap: Map<string, typeof aiProviders.$inferSelect>,
        userId: string,
        isAdmin: boolean,
    ): AiModelDto[] {
        return rows
            .filter((r) => {
                const provider = providerMap.get(r.providerId);
                if (!provider) return false;
                if (
                    isAdmin ||
                    (provider.scope === "user" &&
                        provider.ownerUserId === userId)
                ) {
                    return true;
                }
                return provider.enabled && r.enabled && r.visibleToUsers;
            })
            .map((r) =>
                this.#toModelDto(r, providerMap.get(r.providerId)?.enabled)
            );
    }

    async updateModel(
        userId: string,
        modelPk: string,
        input: UpdateModelInput,
        isAdmin = false,
    ): Promise<AiModelDto> {
        return await this.#store.run(async (db: SearchDatabase) => {
            const [model] = await db
                .select()
                .from(aiModels)
                .where(eq(aiModels.id, modelPk))
                .limit(1)
                .all();

            if (!model) {
                throw new AiServiceError("模型配置不存在", 404);
            }

            const provider = await this.#requireEditableProvider(
                db,
                model.providerId,
                userId,
                isAdmin,
                "普通用户无权修改系统模型的配置",
                "无权修改该模型配置",
            );

            const now = this.#now();
            const nextEnabled = input.enabled ?? model.enabled;
            const nextVisibleToUsers = input.visibleToUsers !== undefined
                ? input.visibleToUsers
                : provider.scope === "user" && input.enabled !== undefined
                ? nextEnabled
                : model.visibleToUsers;
            const isUsable = nextEnabled && nextVisibleToUsers;

            if (input.isDefault === true && !isUsable) {
                throw new AiServiceError(
                    provider.scope === "system"
                        ? "只能将已启用且对用户可见的模型设为默认"
                        : "只能将已启用的模型设为默认",
                    400,
                );
            }

            const nextIsDefault = isUsable
                ? (input.isDefault ?? model.isDefault)
                : false;

            if (nextIsDefault && input.isDefault) {
                await db.update(aiModels)
                    .set({ isDefault: false, updatedAt: now })
                    .where(eq(aiModels.providerId, model.providerId))
                    .run();
            }

            let updatedMetadata = model.metadataJson;
            if (input.reasoningOverride !== undefined) {
                updatedMetadata = applyManualOverride(
                    updatedMetadata,
                    input.reasoningOverride,
                );
            } else if (input.metadataJson !== undefined) {
                updatedMetadata = input.metadataJson;
            }
            if (input.nativeWebSearchMode !== undefined) {
                updatedMetadata = applyNativeWebSearchOverride(
                    updatedMetadata,
                    input.nativeWebSearchMode,
                );
            }
            if (input.supportsVision !== undefined) {
                updatedMetadata = applyVisionOverride(
                    updatedMetadata,
                    input.supportsVision,
                );
            }

            await db.update(aiModels)
                .set({
                    displayName: input.displayName ?? model.displayName,
                    enabled: nextEnabled,
                    visibleToUsers: nextVisibleToUsers,
                    isDefault: nextIsDefault,
                    ...(input.supportsVision !== undefined
                        ? { supportsVision: input.supportsVision }
                        : {}),
                    metadataJson: updatedMetadata,
                    updatedAt: now,
                })
                .where(eq(aiModels.id, modelPk))
                .run();
            await this.#audit(db, userId, "ai.model.update", model.providerId);

            const [updated] = await db
                .select()
                .from(aiModels)
                .where(eq(aiModels.id, modelPk))
                .limit(1)
                .all();
            return this.#toModelDto(
                updated ?? { ...model, metadataJson: updatedMetadata },
                provider.enabled,
            );
        });
    }

    async getEditableModelWithProvider(
        userId: string,
        modelPk: string,
        isAdmin = false,
    ): Promise<{
        provider: typeof aiProviders.$inferSelect;
        model: typeof aiModels.$inferSelect;
    }> {
        return await this.#store.read(async (db: SearchDatabase) => {
            const [model] = await db
                .select()
                .from(aiModels)
                .where(eq(aiModels.id, modelPk))
                .limit(1)
                .all();

            if (!model) {
                throw new AiServiceError("模型配置不存在", 404);
            }

            const provider = await this.#requireEditableProvider(
                db,
                model.providerId,
                userId,
                isAdmin,
                "普通用户无权操作该系统模型",
                "模型配置不存在",
            );

            return { provider, model };
        });
    }

    async resolveTargetModel(
        userId: string,
        requestedProviderId?: string,
        requestedModelId?: string,
    ): Promise<{
        provider: typeof aiProviders.$inferSelect;
        model: typeof aiModels.$inferSelect;
    }> {
        return await this.#store.read(async (db: SearchDatabase) => {
            const accessibleProvider = and(
                eq(aiProviders.enabled, true),
                or(
                    eq(aiProviders.ownerUserId, userId),
                    eq(aiProviders.scope, "system"),
                ),
            );
            const usableModel = and(
                eq(aiModels.enabled, true),
                eq(aiModels.visibleToUsers, true),
            );
            const matchesRequestedModel = requestedModelId
                ? or(
                    eq(aiModels.modelId, requestedModelId),
                    eq(aiModels.id, requestedModelId),
                )
                : undefined;

            if (requestedModelId && requestedProviderId) {
                const [row] = await db
                    .select({ provider: aiProviders, model: aiModels })
                    .from(aiProviders)
                    .leftJoin(
                        aiModels,
                        and(
                            eq(aiModels.providerId, aiProviders.id),
                            matchesRequestedModel,
                            usableModel,
                        ),
                    )
                    .where(
                        and(
                            eq(aiProviders.id, requestedProviderId),
                            accessibleProvider,
                        ),
                    )
                    .limit(1)
                    .all();

                if (!row) {
                    throw new AiServiceError(
                        "指定的 AI 服务商不存在或已被禁用",
                        404,
                    );
                }
                if (!row.model) {
                    throw new AiServiceError(
                        `模型 ${requestedModelId} 不可用或未对用户开放`,
                        404,
                    );
                }
                return { provider: row.provider, model: row.model };
            }

            const candidates = await db
                .select({ provider: aiProviders, model: aiModels })
                .from(aiModels)
                .innerJoin(aiProviders, eq(aiModels.providerId, aiProviders.id))
                .where(
                    and(
                        accessibleProvider,
                        usableModel,
                        matchesRequestedModel,
                    ),
                )
                .all();

            if (requestedModelId) {
                if (candidates.length === 0) {
                    throw new AiServiceError(
                        `模型 ${requestedModelId} 不可用或未对用户开放`,
                        404,
                    );
                }
                return candidates.find((c) => c.provider.scope === "user") ??
                    candidates[0];
            }

            const match = candidates.find(
                (c) => c.provider.ownerUserId === userId && c.model.isDefault,
            ) ??
                candidates.find(
                    (c) => c.provider.scope === "system" && c.model.isDefault,
                ) ??
                candidates.find((c) => c.provider.ownerUserId === userId) ??
                candidates.find((c) => c.provider.scope === "system");
            if (match) return match;

            throw new AiServiceError("未配置可用模型", 400);
        });
    }
}
