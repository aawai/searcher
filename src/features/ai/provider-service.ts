import {
    aiCapabilityChecks,
    aiPurposeDefaults,
} from "../../db/ai-capability-schema.ts";
import {
    preferredChatModel,
    purposes,
    requiresChat,
    type ModelPurpose,
    type PurposeDefaults,
} from "@shared/ai/capability.ts";
import {
    attachCapabilities,
    configurationId,
    type CheckRow,
    type ProviderRow,
} from "./capability-policy.ts";
import { createCapabilityExecutor } from "./capability-probe.ts";
import { publishAiChange } from "./ai-events.ts";
import { requireSpace } from "./space-service.ts";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import type { DatabaseStore, SearchDatabase } from "../../db/database.ts";
import { aiModels, aiProviders } from "../../db/ai-schema.ts";
import { auditLogs, preferences, users } from "../../db/schema.ts";
import { decryptApiKey, encryptApiKey, maskApiKey } from "./crypto.ts";
import {
    applyManualOverride,
    applyNativeWebSearchOverride,
    applyVisionOverride,
    capacityFields,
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
    type ProviderCatalog,
    discoverProviderCatalog,
    normalizeModelsEndpoint,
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
import { requireStage } from "./rollout.ts";
import { AiServiceError } from "./errors.ts";

type ProviderDb = Pick<SearchDatabase, "select" | "insert" | "update">;

function parseRawMetadata(
    metadataJson: string | null | undefined,
): Record<string, unknown> | null {
    if (!metadataJson || typeof metadataJson !== "string") return null;
    try {
        const parsed = JSON.parse(metadataJson);
        return parsed && typeof parsed === "object"
            ? (parsed as Record<string, unknown>)
            : null;
    } catch {
        return null;
    }
}

function sanitizePublicMetadataObject(
    parsed: Record<string, unknown> | null,
): string | null {
    if (!parsed) return null;
    const sanitized: Record<string, unknown> = capacityFields(parsed);
    if (parsed.capabilities && typeof parsed.capabilities === "object") {
        sanitized.capabilities = parsed.capabilities;
    }
    if (typeof parsed.discoveryMode === "string") {
        sanitized.discoveryMode = parsed.discoveryMode;
    }
    return JSON.stringify(sanitized);
}

function discoveredFields(model: DiscoveredModelWithCapabilities, extended?: boolean) {
    const discoveryMode: DiscoveryMode = extended ? "cliproxyapi" : "openai-compatible";
    return {
        discoveryMode,
        capacity: capacityFields(model.rawMetadata),
        chat: model.supportsText,
        tools: model.supportsTools,
        vision: model.supportsVision,
        imageGeneration: model.supportsImageGeneration,
        imageEditing: model.supportsImageEditing,
    };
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

    #writeConfiguration<T>(fn: (db: ProviderDb) => Promise<T>) {
        return this.#store.run((db) => db.transaction(fn, { behavior: "immediate" }));
    }

    async #audit(
        db: ProviderDb,
        actorUserId: string,
        action: AuditAction,
        targetId: string,
    ) {
        await db
            .insert(auditLogs)
            .values({
                id: crypto.randomUUID(),
                actorUserId,
                action,
                targetType: "ai_provider",
                targetId,
                metadataJson: null,
                createdAt: this.#now(),
            })
            .run();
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
        provider: ProviderRow,
        checks: CheckRow[],
    ): AiModelDto {
        const rawMeta = parseRawMetadata(r.metadataJson);
        const metadata = validateModelMetadata(rawMeta);
        const caps = populateModelDtoCapabilitiesFromMetadata(
            metadata,
            r.modelId,
        );
        const overrides = metadata.capabilities?.overrides;
        return attachCapabilities(
            {
                providerName: provider.name,
                supportsImageGeneration:
                    overrides?.imageGeneration ??
                    metadata.capabilities?.discovered?.imageGeneration ??
                    false,
                supportsImageEditing:
                    overrides?.imageEditing ??
                    metadata.capabilities?.discovered?.imageEditing ??
                    false,
                imageProtocol: overrides?.imageProtocol ?? "openai",
                id: r.id,
                providerId: r.providerId,
                modelId: r.modelId,
                displayName: r.displayName,
                enabled: r.enabled,
                visibleToUsers: r.visibleToUsers,
                isDefault: r.isDefault,
                providerEnabled: provider.enabled,
                supportsText: r.supportsText,
                supportsVision: r.supportsVision,
                supportsTools: r.supportsTools,
                supportsStreaming: r.supportsStreaming,
                supportsReasoning:
                    caps.supportsReasoning &&
                    caps.reasoningCapabilitySource !== "inferred",
                reasoningEfforts:
                    caps.reasoningCapabilitySource === "inferred"
                        ? []
                        : caps.reasoningEfforts,
                defaultReasoningEffort:
                    caps.reasoningCapabilitySource === "inferred"
                        ? null
                        : caps.defaultReasoningEffort,
                reasoningCapabilitySource: caps.reasoningCapabilitySource,
                isReasoningStrict: caps.isReasoningStrict,
                nativeWebSearchMode:
                    resolveNativeWebSearchModeFromMetadata(metadata),
                metadataJson: sanitizePublicMetadataObject(rawMeta),
                updatedAt: r.updatedAt,
            },
            provider,
            r,
            checks,
        );
    }

    async #requireEditableProvider(
        db: ProviderDb,
        providerId: string,
        userId: string,
        isAdmin: boolean,
        systemDeniedMsg: string,
    ): Promise<typeof aiProviders.$inferSelect> {
        const [row] = await db
            .select()
            .from(aiProviders)
            .where(
                and(
                    eq(aiProviders.id, providerId),
                    or(
                        eq(aiProviders.scope, "system"),
                        eq(aiProviders.ownerUserId, userId),
                    ),
                ),
            )
            .limit(1)
            .all();
        if (!row) throw new AiServiceError("服务商不存在", 404);
        if (row.scope === "system" && !isAdmin) {
            throw new AiServiceError(systemDeniedMsg, 403);
        }
        return row;
    }

    async #requireUnchangedProvider(
        db: ProviderDb,
        providerId: string,
        expectedUpdatedAt: number,
    ): Promise<typeof aiProviders.$inferSelect> {
        const [current] = await db
            .select()
            .from(aiProviders)
            .where(eq(aiProviders.id, providerId))
            .limit(1)
            .all();
        if (!current || current.updatedAt !== expectedUpdatedAt) {
            throw new AiServiceError("服务商已被其他操作修改，请重试", 409);
        }
        return current;
    }

    // Auto detection may disappear from /models while /user/models is still authoritative.
    async #catalogMode(provider: ProviderRow): Promise<DiscoveryMode> {
        const mode = (provider.discoveryMode as DiscoveryMode) ?? "auto";
        if (mode !== "auto") return mode;
        const previous = await this.#store.read((db) => db
            .select({ id: aiModels.id })
            .from(aiModels)
            .where(and(
                eq(aiModels.providerId, provider.id),
                sql`CASE WHEN json_valid(${aiModels.metadataJson}) THEN json_extract(${aiModels.metadataJson}, '$.discoveryMode') END = 'cliproxyapi'`,
            ))
            .limit(1)
            .all());
        return previous.length ? "cliproxyapi" : "auto";
    }

    async #discoverModels(
        baseUrl: string,
        apiKey: string,
        discoveryMode: DiscoveryMode,
        previous?: ProviderRow,
    ): Promise<ProviderCatalog> {
        let discovered: ProviderCatalog;
        try {
            if (previous && discoveryMode === "auto" &&
                (previous.discoveryMode ?? "auto") === "auto" &&
                normalizeModelsEndpoint(baseUrl) === normalizeModelsEndpoint(previous.baseUrl))
                discoveryMode = await this.#catalogMode(previous);
            discovered = await discoverProviderCatalog(baseUrl, apiKey, {
                fetchFn: this.#fetchFn,
                discoveryMode,
            });
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            throw new AiServiceError(`未能获取可用模型：${msg}`, 400);
        }
        if (discovered.models.length === 0) {
            throw new AiServiceError("服务商未返回可用模型，请检查配置", 400);
        }
        return discovered;
    }

    async #modelChecks(db: ProviderDb, ids: string[]) {
        const checks = new Map<string, CheckRow[]>();
        if (ids.length) {
            for (const check of await db
                .select()
                .from(aiCapabilityChecks)
                .where(
                    inArray(
                        aiCapabilityChecks.modelPk,
                        ids,
                    ),
                )
                .all()) {
                const group = checks.get(check.modelPk) ?? [];
                group.push(check);
                checks.set(check.modelPk, group);
            }
        }
        return checks;
    }

    async #expireChecks(
        db: ProviderDb,
        provider: ProviderRow,
        updated: typeof aiModels.$inferSelect,
        checks: CheckRow[],
    ) {
        const expired = checks.filter(
            (c) =>
                c.configurationId &&
                configurationId(provider, updated, c.purpose) !==
                    c.configurationId,
        );
        if (expired.length)
            await db
                .update(aiCapabilityChecks)
                .set({ configurationId: "" })
                .where(
                    and(
                        eq(aiCapabilityChecks.modelPk, updated.id),
                        inArray(
                            aiCapabilityChecks.purpose,
                            expired.map((c) => c.purpose),
                        ),
                    ),
                )
                .run();
    }

    async #syncDiscoveredModels(
        db: ProviderDb,
        provider: ProviderRow,
        { models: discovered, complete, extended }: ProviderCatalog,
        now: number,
        isCreate = false,
    ): Promise<void> {
        const providerId = provider.id;
        const known = isCreate
            ? new Map<string, typeof aiModels.$inferSelect>()
            : new Map(
                  (
                      await db
                          .select()
                          .from(aiModels)
                          .where(eq(aiModels.providerId, providerId))
                          .all()
                  ).map((m) => [m.modelId, m]),
              );

        const checks = complete && known.size
            ? await this.#modelChecks(db, Array.from(known.values(), (m) => m.id))
            : undefined;
        const defaultModel = isCreate
            ? discovered.find((model) => model.supportsText && model.supportsStreaming)
            : undefined;
        for (const model of discovered) {
            const existing = known.get(model.id);
            if (existing) {
                if (!complete) continue;
                known.delete(model.id);
                const overrides = validateModelMetadata(
                    parseRawMetadata(existing.metadataJson),
                ).capabilities?.overrides;
                const visionOverride = resolveVisionOverride(
                    existing.metadataJson,
                );
                const changes = {
                    metadataJson: mergeModelMetadata(
                        existing.metadataJson,
                        model.reasoningCapability,
                        discoveredFields(model, extended),
                    ),
                    supportsText: overrides?.chat ?? model.supportsText,
                    supportsVision: visionOverride ?? model.supportsVision,
                    supportsTools: overrides?.tools ?? model.supportsTools,
                    supportsStreaming: model.supportsStreaming,
                    updatedAt: now,
                };
                await db
                    .update(aiModels)
                    .set(changes)
                    .where(eq(aiModels.id, existing.id))
                    .run();
                const previousChecks = checks?.get(existing.id);
                if (previousChecks)
                    await this.#expireChecks(db, provider, { ...existing, ...changes }, previousChecks);
                continue;
            }
            await db
                .insert(aiModels)
                .values({
                    id: crypto.randomUUID(),
                    providerId,
                    modelId: model.id,
                    displayName: model.displayName ?? model.id,
                    enabled: true,
                    visibleToUsers: true,
                    isDefault: model === defaultModel,
                    supportsText: model.supportsText ?? true,
                    supportsVision: model.supportsVision ?? false,
                    supportsTools: model.supportsTools ?? false,
                    supportsStreaming: model.supportsStreaming ?? true,
                    metadataJson: mergeModelMetadata(
                        null,
                        model.reasoningCapability,
                        discoveredFields(model, extended),
                    ),
                    updatedAt: now,
                })
                .run();
        }
        if (complete && known.size) {
            // A withdrawn upstream model cannot keep receiving requests on a replacement endpoint.
            await db
                .update(aiModels)
                .set({
                    enabled: false,
                    visibleToUsers: false,
                    isDefault: false,
                    metadataJson: sql`CASE WHEN json_valid(${aiModels.metadataJson}) THEN json_remove(${aiModels.metadataJson}, '$.discoveryMode') ELSE ${aiModels.metadataJson} END`,
                    updatedAt: now,
                })
                .where(
                    inArray(
                        aiModels.id,
                        Array.from(known.values(), (m) => m.id),
                    ),
                )
                .run();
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
        const scope: ProviderScope =
            input.scope ?? (isAdmin ? "system" : "user");
        if (scope === "system" && !isAdmin) {
            throw new AiServiceError("只有管理员可以创建系统级 AI 服务商", 403);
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

        return await this.#writeConfiguration(async (db) => {
            await db.insert(aiProviders).values(providerRow).run();
            await this.#syncDiscoveredModels(
                db,
                providerRow,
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
            ),
        );
        const nextScope: ProviderScope =
            input.scope ?? (existing.scope as ProviderScope);
        if (nextScope !== existing.scope && !isAdmin) {
            throw new AiServiceError("只有管理员可以修改服务商范围", 403);
        }
        const baseUrl = input.baseUrl?.trim() ?? existing.baseUrl;
        const discoveryMode =
            input.discoveryMode ??
            (existing.discoveryMode as DiscoveryMode) ??
            "auto";
        let encryptedApiKey = existing.encryptedApiKey;
        let discovered: ProviderCatalog | undefined;
        if (
            input.enabled === true &&
            !existing.enabled &&
            input.apiKey === undefined
        ) {
            const existingKey = (
                await decryptApiKey(
                    existing.encryptedApiKey,
                    this.#encryptionKey,
                )
            ).trim();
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
            const effectiveKey =
                input.apiKey?.trim() ||
                (await decryptApiKey(
                    existing.encryptedApiKey,
                    this.#encryptionKey,
                ));
            discovered = await this.#discoverModels(
                baseUrl,
                effectiveKey,
                discoveryMode,
                existing,
            );
            if (input.apiKey !== undefined) {
                encryptedApiKey = await encryptApiKey(
                    effectiveKey,
                    this.#encryptionKey,
                );
            }
        }
        return await this.#writeConfiguration(async (db) => {
            const current = await this.#requireUnchangedProvider(
                db,
                providerId,
                existing.updatedAt,
            );
            const now = Math.max(this.#now(), current.updatedAt + 1);
            if (
                baseUrl !== current.baseUrl ||
                encryptedApiKey !== current.encryptedApiKey ||
                discoveryMode !== current.discoveryMode
            ) {
                await db
                    .update(aiCapabilityChecks)
                    .set({ configurationId: "" })
                    .where(
                        inArray(
                            aiCapabilityChecks.modelPk,
                            db
                                .select({ id: aiModels.id })
                                .from(aiModels)
                                .where(eq(aiModels.providerId, providerId)),
                        ),
                    )
                    .run();
            }
            if (discovered) {
                if (
                    !discovered.complete &&
                    (baseUrl !== current.baseUrl ||
                        encryptedApiKey !== current.encryptedApiKey ||
                        discoveryMode !== current.discoveryMode)
                )
                    throw new AiServiceError(
                        "扩展目录暂不可用，请稍后重试更换服务商配置",
                        503,
                    );
                await this.#syncDiscoveredModels(
                    db,
                    current,
                    discovered,
                    now,
                );
            }
            const name = input.name?.trim() ?? current.name;
            const enabled = input.enabled ?? current.enabled;
            const scopeChanged = nextScope !== current.scope;
            const nextOwnerUserId =
                nextScope === "system"
                    ? null
                    : scopeChanged
                      ? userId
                      : current.ownerUserId;
            await db
                .update(aiProviders)
                .set({
                    name,
                    baseUrl,
                    encryptedApiKey,
                    scope: nextScope,
                    ownerUserId: nextOwnerUserId,
                    discoveryMode,
                    enabled,
                    updatedAt: now,
                })
                .where(eq(aiProviders.id, providerId))
                .run();
            if (scopeChanged && nextScope === "user") {
                const providerModels = await db
                    .select()
                    .from(aiModels)
                    .where(eq(aiModels.providerId, providerId))
                    .all();
                for (const m of providerModels) {
                    if (m.visibleToUsers !== m.enabled) {
                        await db
                            .update(aiModels)
                            .set({
                                visibleToUsers: m.enabled,
                                updatedAt: now,
                            })
                            .where(eq(aiModels.id, m.id))
                            .run();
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
            );
            await db
                .delete(aiProviders)
                .where(eq(aiProviders.id, providerId))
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
            ),
        );
        const apiKey = await decryptApiKey(
            existing.encryptedApiKey,
            this.#encryptionKey,
        );
        const discovered = await discoverProviderCatalog(
            existing.baseUrl,
            apiKey,
            {
                fetchFn: this.#fetchFn,
                discoveryMode: await this.#catalogMode(existing),
            },
        );
        await this.#writeConfiguration(async (db) => {
            const current = await this.#requireUnchangedProvider(
                db,
                providerId,
                existing.updatedAt,
            );
            const now = Math.max(this.#now(), current.updatedAt + 1);
            await this.#syncDiscoveredModels(db, current, discovered, now);
            await db.update(aiProviders)
                .set({ updatedAt: now })
                .where(eq(aiProviders.id, providerId))
                .run();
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
            const checks = await this.#modelChecks(db, rows.map((row) => row.id));
            return this.#filterModels(
                rows,
                providerMap,
                userId,
                isAdmin,
                checks,
            );
        });
    }

    #filterModels(
        rows: (typeof aiModels.$inferSelect)[],
        providerMap: Map<string, typeof aiProviders.$inferSelect>,
        userId: string,
        isAdmin: boolean,
        checks: Map<string, CheckRow[]>,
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
                this.#toModelDto(
                    r,
                    providerMap.get(r.providerId)!,
                    checks.get(r.id) ?? [],
                ),
            );
    }

    // Older rows only recorded the effective column, not the provider's value.
    async #resetMetadata(userId: string, modelPk: string, isAdmin: boolean) {
        const { model, provider } = await this.getEditableModelWithProvider(
            userId, modelPk, isAdmin,
        );
        const meta = validateModelMetadata(parseRawMetadata(model.metadataJson));
        const caps = meta.capabilities;
        const missing = (["chat", "tools", "vision"] as const).some(
            (key) => caps?.discovered?.[key] === undefined,
        );
        if (caps) delete caps.overrides;
        let metadataJson = JSON.stringify(meta);
        let supportsStreaming = model.supportsStreaming;
        if (missing) {
            const catalog = await this.#discoverModels(
                provider.baseUrl,
                await decryptApiKey(provider.encryptedApiKey, this.#encryptionKey),
                await this.#catalogMode(provider),
            );
            const current = catalog.models.find((item) => item.id === model.modelId);
            if (!catalog.complete || !current)
                throw new AiServiceError("未能获取完整模型配置，请稍后重试", 503);
            supportsStreaming = current.supportsStreaming;
            metadataJson = mergeModelMetadata(
                metadataJson, current.reasoningCapability, discoveredFields(current, catalog.extended),
            );
        }
        return { metadataJson, supportsStreaming, configuration: configurationId(provider, model) };
    }

    async updateModel(
        userId: string,
        modelPk: string,
        input: UpdateModelInput,
        isAdmin = false,
    ): Promise<AiModelDto> {
        if (input.resetCapabilities || input.supportsText !== undefined ||
            input.supportsTools !== undefined || input.supportsVision !== undefined ||
            input.supportsImageGeneration !== undefined || input.supportsImageEditing !== undefined ||
            input.imageProtocol !== undefined || input.reasoningOverride !== undefined ||
            input.nativeWebSearchMode !== undefined || input.metadataJson !== undefined)
            requireStage(userId, "models", "write");
        const reset = input.resetCapabilities
            ? await this.#resetMetadata(userId, modelPk, isAdmin)
            : undefined;
        return await this.#writeConfiguration(async (db) => {
            const [model] = await db
                .select()
                .from(aiModels)
                .where(
                    and(
                        eq(aiModels.id, modelPk),
                        inArray(
                            aiModels.providerId,
                            db
                                .select({ id: aiProviders.id })
                                .from(aiProviders)
                                .where(
                                    or(
                                        eq(aiProviders.scope, "system"),
                                        eq(aiProviders.ownerUserId, userId),
                                    ),
                                ),
                        ),
                    ),
                )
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
            );

            const now = this.#now();
            if (reset && configurationId(provider, model) !== reset.configuration)
                throw new AiServiceError("模型配置已变更，请重新确认", 409);
            let updatedMetadata = reset?.metadataJson ?? model.metadataJson;
            const found = reset
                ? validateModelMetadata(parseRawMetadata(updatedMetadata)).capabilities?.discovered
                : undefined;
            const supportsText = input.supportsText ?? found?.chat ?? model.supportsText;
            const supportsTools = input.supportsTools ?? found?.tools ?? model.supportsTools;
            const supportsVision = input.supportsVision ?? found?.vision ?? model.supportsVision;
            const nextEnabled = input.enabled ?? model.enabled;
            const nextVisibleToUsers =
                input.visibleToUsers !== undefined
                    ? input.visibleToUsers
                    : provider.scope === "user" && input.enabled !== undefined
                      ? nextEnabled
                      : model.visibleToUsers;
            const supportsStreaming = reset?.supportsStreaming ?? model.supportsStreaming;
            const isUsable =
                nextEnabled &&
                nextVisibleToUsers &&
                supportsText && supportsStreaming;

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
                await db
                    .update(aiModels)
                    .set({ isDefault: false, updatedAt: now })
                    .where(eq(aiModels.providerId, model.providerId))
                    .run();
            }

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

            if (
                input.supportsText !== undefined ||
                input.supportsTools !== undefined ||
                input.supportsImageGeneration !== undefined ||
                input.supportsImageEditing !== undefined ||
                input.imageProtocol !== undefined
            ) {
                const meta = validateModelMetadata(
                    parseRawMetadata(updatedMetadata),
                );
                const overrides = ((meta.capabilities ??= {}).overrides ??= {});
                if (input.supportsText !== undefined)
                    overrides.chat = input.supportsText;
                if (input.supportsTools !== undefined)
                    overrides.tools = input.supportsTools;
                if (input.supportsImageGeneration !== undefined)
                    overrides.imageGeneration = input.supportsImageGeneration;
                if (input.supportsImageEditing !== undefined)
                    overrides.imageEditing = input.supportsImageEditing;
                if (input.imageProtocol !== undefined)
                    overrides.imageProtocol = input.imageProtocol;
                updatedMetadata = JSON.stringify(meta);
            }
            await db
                .update(aiModels)
                .set({
                    supportsText,
                    supportsTools,
                    supportsVision,
                    supportsStreaming,
                    displayName: input.displayName ?? model.displayName,
                    enabled: nextEnabled,
                    visibleToUsers: nextVisibleToUsers,
                    isDefault: nextIsDefault,
                    metadataJson: updatedMetadata,
                    updatedAt: now,
                })
                .where(eq(aiModels.id, modelPk))
                .run();
            await this.#audit(db, userId, "ai.model.update", model.providerId);

            const [updated] = await db
                .select()
                .from(aiModels)
                .where(
                    and(
                        eq(aiModels.id, modelPk),
                        inArray(
                            aiModels.providerId,
                            db
                                .select({ id: aiProviders.id })
                                .from(aiProviders)
                                .where(
                                    or(
                                        eq(aiProviders.scope, "system"),
                                        eq(aiProviders.ownerUserId, userId),
                                    ),
                                ),
                        ),
                    ),
                )
                .limit(1)
                .all();
            const checks = await db
                .select()
                .from(aiCapabilityChecks)
                .where(eq(aiCapabilityChecks.modelPk, modelPk))
                .all();
            await this.#expireChecks(db, provider, updated, checks);
            const dto = this.#toModelDto(updated, provider, checks);
            if (input.isDefault && !dto.capabilityStates!.chat.effective)
                throw new AiServiceError("只能将可用于流式对话的模型设为默认", 400);
            return dto;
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
                .where(
                    and(
                        eq(aiModels.id, modelPk),
                        inArray(
                            aiModels.providerId,
                            db
                                .select({ id: aiProviders.id })
                                .from(aiProviders)
                                .where(
                                    or(
                                        eq(aiProviders.scope, "system"),
                                        eq(aiProviders.ownerUserId, userId),
                                    ),
                                ),
                        ),
                    ),
                )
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
            );

            return { provider, model };
        });
    }

    async #defaults(
        db: SearchDatabase,
        userId: string,
        spaceId?: string | null,
    ): Promise<PurposeDefaults> {
        if (spaceId) await requireSpace(db, userId, spaceId);
        const rows = await db
            .select()
            .from(aiPurposeDefaults)
            .where(
                and(
                    eq(aiPurposeDefaults.userId, userId),
                    eq(aiPurposeDefaults.spaceId, spaceId ?? ""),
                ),
            )
            .all();
        return Object.fromEntries(rows.map((r) => [r.purpose, r.modelPk]));
    }

    async capabilities(userId: string, spaceId?: string | null) {
        const defaults = await this.#store.read((db) =>
            this.#defaults(db, userId, spaceId),
        );
        const models = (await this.listModels(userId)).filter(
            (m) => m.providerEnabled && m.enabled && m.visibleToUsers,
        );
        for (const key of purposes) {
            if (defaults[key] && !models.some((m) => m.id === defaults[key]))
                defaults[key] = "";
        }
        return { models, defaults };
    }

    async setPurposeDefault(
        userId: string,
        purpose: ModelPurpose,
        modelPk: string | null,
        spaceId?: string,
    ) {
        await this.#store.run(async (db) => {
            if (spaceId) await requireSpace(db, userId, spaceId);
            const t = aiPurposeDefaults;
            if (modelPk === null) {
                await db
                    .delete(t)
                    .where(
                        and(
                            eq(t.userId, userId),
                            eq(t.spaceId, spaceId ?? ""),
                            eq(t.purpose, purpose),
                        ),
                    )
                    .run();
            } else {
                await this.#select(db, userId, purpose, { modelPk });
                await db
                    .insert(t)
                    .values({
                        userId,
                        spaceId: spaceId ?? "",
                        purpose,
                        modelPk,
                    })
                    .onConflictDoUpdate({
                        target: [t.userId, t.spaceId, t.purpose],
                        set: { modelPk },
                    })
                    .run();
            }
        });
        if (spaceId) publishAiChange(userId, "space", spaceId);
        return this.capabilities(userId, spaceId);
    }

    async #select(
        db: SearchDatabase,
        userId: string,
        purpose: ModelPurpose,
        options: {
            modelPk?: string;
            spaceId?: string | null;
            providerId?: string;
            modelId?: string;
            required?: ModelPurpose[];
            preferred?: ModelPurpose[];
            probe?: boolean;
        },
    ) {
        const { spaceId, providerId, modelId, required = [] } = options;
        const space = spaceId
            ? await this.#defaults(db, userId, spaceId)
            : undefined;
        const modelPk =
            options.modelPk ??
            (!providerId && !modelId
                ? purpose === "chat"
                    ? preferredChatModel(options.preferred ?? required, space, await this.#defaults(db, userId))
                    : (space?.[purpose] ?? (await this.#defaults(db, userId))[purpose])
                : undefined);
        if (!modelId && !providerId && !modelPk && purpose !== "chat")
            throw new AiServiceError("请先为此用途选择模型", 400);
        let candidates = await db
            .select({ provider: aiProviders, model: aiModels })
            .from(aiModels)
            .innerJoin(aiProviders, eq(aiModels.providerId, aiProviders.id))
            .where(
                and(
                    eq(aiProviders.enabled, true),
                    or(
                        eq(aiProviders.ownerUserId, userId),
                        eq(aiProviders.scope, "system"),
                    ),
                    eq(aiModels.enabled, true),
                    eq(aiModels.visibleToUsers, true),
                    modelPk !== undefined
                        ? eq(aiModels.id, modelPk)
                        : undefined,
                    providerId ? eq(aiProviders.id, providerId) : undefined,
                    modelId
                        ? or(
                              eq(aiModels.modelId, modelId),
                              eq(aiModels.id, modelId),
                          )
                        : undefined,
                    !modelId && !modelPk && purpose === "chat"
                        ? and(eq(aiModels.supportsText, true), eq(aiModels.supportsStreaming, true))
                        : undefined,
                ),
            )
            .all();
        if (
            modelId &&
            !providerId &&
            candidates.length > 1 &&
            !candidates.some((c) => c.model.id === modelId)
        )
            throw new AiServiceError(
                "多个服务商提供同名模型，请明确选择服务商",
                400,
            );
        const automatic = !modelId && modelPk === undefined && purpose === "chat";
        const checksByModel = automatic
            ? await this.#modelChecks(db, candidates.map(({ model }) => model.id))
            : undefined;
        if (checksByModel) {
            candidates = candidates.filter(({ model, provider }) => {
                const checks = checksByModel.get(model.id);
                return !checks || this.#toModelDto(model, provider, checks).capabilityStates!.chat.effective;
            });
        }
        const selected =
            candidates.find((c) => c.model.id === modelId) ??
            candidates.find(
                (c) => c.provider.ownerUserId === userId && c.model.isDefault,
            ) ??
            candidates.find(
                (c) => c.provider.scope === "system" && c.model.isDefault,
            ) ??
            candidates.find((c) => c.provider.ownerUserId === userId) ??
            candidates[0];
        if (!selected) {
            if (!modelPk && !modelId && !providerId)
                throw new AiServiceError("未配置可用模型", 400);
            throw new AiServiceError(
                "所选模型不可用或未对用户开放，请重新选择",
                404,
            );
        }
        const { model, provider } = selected;
        const checks = checksByModel ? checksByModel.get(model.id) ?? [] : await db
            .select()
            .from(aiCapabilityChecks)
            .where(eq(aiCapabilityChecks.modelPk, model.id))
            .all();
        const dto = this.#toModelDto(model, provider, checks);
        const keys = [purpose, ...required];
        if (!options.probe && requiresChat(purpose) && !keys.includes("chat"))
            keys.push("chat");
        for (const key of keys) {
            const state = dto.capabilityStates![key];
            if (
                !state.effective &&
                !(options.probe && state.declared && state.status === "failed")
            )
                throw new AiServiceError(
                    state.reason ?? "所选模型不支持本次用途，请重新选择",
                    400,
                );
        }
        return {
            model,
            provider,
            configurationId: dto.configurationId!,
            imageProtocol: dto.imageProtocol!,
            dto,
        };
    }

    resolvePurposeModel(
        userId: string,
        purpose: ModelPurpose,
        options: {
            modelPk?: string;
            spaceId?: string | null;
            providerId?: string;
            modelId?: string;
        } = {},
    ) {
        return this.#store.read((db) =>
            this.#select(db, userId, purpose, {
                modelPk: options.modelPk,
                providerId: options.providerId,
                modelId: options.modelId,
                spaceId: options.spaceId,
            }),
        );
    }

    async resolveProbe(
        userId: string,
        purpose: ModelPurpose,
        modelPk: string,
        expected: string,
    ) {
        return this.#store.read(async (db) => {
            const [user] = await db
                .select({ role: users.role })
                .from(users)
                .where(and(eq(users.id, userId), eq(users.disabled, false)))
                .all();
            if (!user) throw new AiServiceError("模型不存在", 404);
            const target = await this.#select(db, userId, purpose, {
                modelPk,
                probe: true,
            });
            if (target.provider.scope === "system" && user.role !== "admin")
                throw new AiServiceError("无权验证系统模型", 403);
            if (target.configurationId !== expected)
                throw new AiServiceError("配置已更改，请刷新后重新确认", 409);
            return target;
        });
    }

    capabilityExecutor() {
        return createCapabilityExecutor(
            this,
            this.#fetchFn,
            this.#encryptionKey,
            this.#now,
        );
    }

    resolveTargetModel(
        userId: string,
        providerId?: string,
        modelId?: string,
        spaceId?: string | null,
        required: ModelPurpose[] = [],
        preferred: ModelPurpose[] = required,
    ) {
        return this.#store.read((db) =>
            this.#select(db, userId, "chat", {
                providerId,
                modelId,
                spaceId,
                required,
                preferred,
            }),
        );
    }
}
