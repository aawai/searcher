import { geminiModelId, providerApiRoot, resolveProviderProtocol, type AuthMode, type ProviderProtocol } from "@shared/ai/provider-protocol.ts";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import type { ApplyProviderPreview, ModelChoice, ProviderSelection } from "@shared/ai/provider-preview.ts";
import type { ModelPrice } from "@shared/ai/pricing.ts";
import { aiModelRates } from "../../db/ai-cost-schema.ts";
import { managePrice } from "./pricing.ts";
import { compareCatalog, selectedModels } from "./provider-review.ts";
import { catalogMetadata, effectiveFields, planModel, stampOverrides, validateChoice, withdrawModel } from "./provider-model-plan.ts";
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
    type CheckRow, type ModelRow,
    type ProviderRow,
} from "./capability-policy.ts";
import { createCapabilityExecutor } from "./capability-probe.ts";
import { publishAiChange } from "./ai-events.ts";
import { requireSpace } from "./space-service.ts";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { DatabaseStore, type SearchDatabase } from "../../db/database.ts";
import { aiModels, aiProviders } from "../../db/ai-schema.ts";
import { auditLogs, preferences, users } from "../../db/schema.ts";
import { readProviderKey, encryptApiKey, maskApiKey } from "./crypto.ts";
import {
    applyManualOverride,
    applyNativeWebSearchOverride,
    applyVisionOverride,
    capacityFields,
    parseModelMetadata,
    populateModelDtoCapabilitiesFromMetadata,
    resolveNativeWebSearchModeFromMetadata,
    resolveReasoningTransportFromMetadata,
    validateModelMetadata,
} from "./model-capabilities.ts";
import type {
    AiGenerationDefaultsDto,
    AuditAction,
} from "@shared/contracts.ts";
import {
    type ProviderCatalog,
    discoverProviderCatalog,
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
import { needsSharedApproval, requireStage } from "./rollout.ts";
import { normalizeBaseUrl } from "./client.ts";
import { digest } from "./task-state.ts";
import { pickRecommendedDefaultModel, suggestsImageGeneration } from "./provider-catalog-rules.ts";
import { chatSuggestion, resolveKnownModelProfile } from "./chat-presets.ts";
import { manualCatalog, modelChoices, normalizeManualSelection, providerConnection, ProviderSetups, validateAuth } from "./provider-setup.ts";
import { AiServiceError } from "./errors.ts";

type ProviderDb = Pick<SearchDatabase, "select" | "insert" | "update">;

// Check the routing policy inside the same native transaction that authorizes dispatch.
// Explicit purpose defaults outrank catalog stars, including pending star reselection.
export function chatRoute(db: DatabaseSync, user: string, space: string | null | undefined, preferred: ModelPurpose[]): string {
    const local: PurposeDefaults = {}, personal: PurposeDefaults = {};
    for (const row of db.prepare(
        "SELECT space_id,purpose,model_pk FROM ai_purpose_defaults WHERE user_id=? AND space_id IN ('',?)",
    ).iterate(user, space ?? "")) {
        (row.space_id ? local : personal)[row.purpose as ModelPurpose] = String(row.model_pk);
    }
    const configured = preferredChatModel(preferred, local, personal);
    if (configured !== undefined) return "configured:" + configured;
    // Mirror #select's ranking and eligibility, not catalog edit timestamps. A failed
    // chat check stops excluding its model when its configuration binding expires.
    const row = db.prepare(`SELECT json_group_array(json_array(
            m.id, m.is_default, p.owner_user_id IS ?, p.scope='system',
            CASE WHEN json_valid(m.metadata_json) THEN
                (json_extract(m.metadata_json,'$.withdrawn.isDefault')=1 AND json_extract(m.metadata_json,'$.withdrawn.visibleToUsers')=1) OR
                (m.visible_to_users=1 AND json_extract(m.metadata_json,'$.pendingChatReselection')=1) END,
            CASE WHEN m.is_default=0 AND json_valid(m.metadata_json) THEN
                json_extract(m.metadata_json,'$.deprecated') IS 1 OR (
                    json_extract(m.metadata_json,'$.capabilities.overrides.chat') IS NOT 1 AND
                    json_type(m.metadata_json,'$.fields') IS 'object' AND
                    coalesce(json_extract(m.metadata_json,'$.fields.chat.source'),'') NOT IN ('provider','home','preset'))
                ELSE 0 END,
            CASE WHEN c.reason IS NOT NULL AND c.reason<>'' THEN
                json_array(c.configuration_id,p.id,p.base_url,p.encrypted_api_key,p.protocol,p.auth_mode,m.model_id) END)
            ORDER BY m.rowid) AS candidates
        FROM ai_models m JOIN ai_providers p ON p.id=m.provider_id
        LEFT JOIN ai_capability_checks c ON c.model_pk=m.id AND c.purpose='chat'
        WHERE p.enabled=1 AND (p.scope='system' OR p.owner_user_id=?) AND (
            (m.enabled=1 AND m.visible_to_users=1 AND m.supports_text=1 AND m.supports_streaming=1)
            OR CASE WHEN json_valid(m.metadata_json) THEN
                (json_extract(m.metadata_json,'$.withdrawn.isDefault')=1 AND json_extract(m.metadata_json,'$.withdrawn.visibleToUsers')=1) OR
                (m.visible_to_users=1 AND json_extract(m.metadata_json,'$.pendingChatReselection')=1) END)
        `).get(user, user)!;
    return digest(row.candidates);
}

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
    if (typeof parsed.catalogSource === "string") sanitized.catalogSource = parsed.catalogSource;
    if (parsed.fields) sanitized.fields = parsed.fields;
    if (parsed.capabilities && typeof parsed.capabilities === "object") {
        sanitized.capabilities = parsed.capabilities;
    }
    if (typeof parsed.discoveryMode === "string") {
        sanitized.discoveryMode = parsed.discoveryMode;
    }
    return JSON.stringify(sanitized);
}

function imageDefaultsRevision(userId: string, defaults: PurposeDefaults) {
    return digest([userId, defaults.imageGeneration, defaults.imageEditing]);
}

function requireReviewedImageDefaults(userId: string, input: ProviderSelection, defaults: PurposeDefaults) {
    if ((input.generationDefault || input.editingDefault) && (input.replaceDefaults || input.expectedImageDefaults !== undefined) &&
        input.expectedImageDefaults !== imageDefaultsRevision(userId, defaults))
        throw new AiServiceError("图片默认模型已更改，请刷新偏好后重新核对", 409);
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
    readonly #setups = new ProviderSetups();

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
            apiKeyMasked: r.authMode === "none" ? "" : apiKeyMasked,
            protocol: r.protocol, authMode: r.authMode,
            discoveryMode: (r.discoveryMode as DiscoveryMode) ?? "auto",
            enabled: r.enabled,
            ...(r.manualOnly && { manualOnly: true }),
            ...(r.scope === "system" && r.sharedUsagePending && needsSharedApproval() && { sharedUsagePending: true }),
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
            resolveReasoningTransportFromMetadata(metadata, provider.protocol),
        );
        const overrides = metadata.capabilities?.overrides;
        const webMode = resolveNativeWebSearchModeFromMetadata(metadata, provider.protocol);
        const dto = attachCapabilities(
            {
                providerName: provider.name,
                protocol: provider.protocol, fields: effectiveFields(metadata), alias: metadata.alias,
                chatSuggestion: chatSuggestion(r.modelId, provider.protocol, metadata, r.supportsStreaming),
                deprecated: metadata.deprecated, manual: metadata.catalogSource === "manual", missing: !!metadata.withdrawn,
                suggestedImageGeneration: overrides?.imageGeneration === undefined &&
                    metadata.capabilities?.discovered?.imageGeneration === undefined &&
                    (metadata.suggestedImageGeneration === true ||
                        (!metadata.catalogSource && suggestsImageGeneration(r.modelId))),
                supportsImageGeneration:
                    overrides?.imageGeneration ??
                    metadata.capabilities?.discovered?.imageGeneration ??
                    false,
                supportsImageEditing:
                    overrides?.imageEditing ??
                    metadata.capabilities?.discovered?.imageEditing ??
                    false,
                imageProtocol: overrides?.imageProtocol ?? metadata.capabilities?.discovered?.imageProtocol ?? (provider.protocol === "gemini" ? "gemini" : "openai"),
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
                nativeWebSearchMode: provider.protocol === "openai-compatible" ||
                    (provider.protocol === "gemini" && webMode === "gemini_native") ? webMode : "disabled",
                metadataJson: sanitizePublicMetadataObject(rawMeta),
                updatedAt: r.updatedAt,
            },
            provider,
            r,
            checks,
        );
        const chatFieldSource = metadata.fields?.chat?.source;
        const chatStatus = dto.capabilityStates?.chat.status;
        const verified = chatStatus === "passed" ||
            (chatStatus !== "failed" && chatStatus !== "expired" && metadata.catalogSource !== "manual" &&
                (chatFieldSource === "provider" ||
                    chatFieldSource === "home" ||
                    chatFieldSource === "preset" ||
                    Boolean(resolveKnownModelProfile(r.modelId))));
        return {
            ...dto,
            capabilityConfidence: verified ? "verified" : "tentative",
        };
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

    // Pin only a successful supplement to this endpoint. Legacy union catalogs did not record provenance.
    async #catalogMode(provider: ProviderRow): Promise<DiscoveryMode> {
        const mode = (provider.discoveryMode as DiscoveryMode) ?? "auto";
        if (mode !== "auto") return mode;
        const previous = await this.#store.read((db) => db
            .select({ id: aiModels.id })
            .from(aiModels)
            .where(and(
                eq(aiModels.providerId, provider.id),
                sql`CASE WHEN json_valid(${aiModels.metadataJson}) THEN
                    json_extract(${aiModels.metadataJson}, '$.discoveryMode') = 'cliproxyapi'
                    AND json_extract(${aiModels.metadataJson}, '$.catalogSource') <> 'manual'
                    AND json_extract(${aiModels.metadataJson}, '$.withdrawn') IS NULL END`,
            ))
            .limit(1)
            .all());
        return previous.length ? "cliproxyapi" : "auto";
    }

    async #discoverModels(
        baseUrl: string,
        apiKey: string,
        discoveryMode: DiscoveryMode,
        connection: { protocol: ProviderProtocol; authMode: AuthMode },
        previous?: ProviderRow,
    ): Promise<ProviderCatalog> {
        let discovered: ProviderCatalog;
        try {
            if (previous && discoveryMode === "auto" &&
                (previous.discoveryMode ?? "auto") === "auto" &&
                baseUrl === previous.baseUrl)
                discoveryMode = await this.#catalogMode(previous);
            // This is already the dispatch root. Pass the complete directory URL
            // so a tenant segment named "models" isn't consumed as a suffix.
            const directory = connection.protocol === "ollama" ? baseUrl : `${baseUrl}/models`;
            discovered = await discoverProviderCatalog(directory, apiKey, {
                fetchFn: this.#fetchFn,
                discoveryMode, protocol: connection.protocol, authMode: connection.authMode,
            });
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            throw new AiServiceError(`未能获取可用模型：${msg}`, 400);
        }
        if (apiKey && discovered.models.some((model) => model.id === apiKey || model.displayName === apiKey ||
            (apiKey.length >= 8 && (model.id.includes(apiKey) || model.displayName.includes(apiKey)))))
            throw new AiServiceError("目录含敏感信息，请检查服务商返回的模型数据", 400);
        if (discovered.models.length > 4096 || discovered.models.some((m) => m.id.length > 256 || m.displayName.length > 512))
            throw new AiServiceError("模型目录超出限制，请按 ID 手动添加", 400);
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
        catalog: ProviderCatalog,
        now: number,
        options?: { userId: string; input: ProviderSelection; defaults?: PurposeDefaults; selected?: Set<string>; rows?: ModelRow[] },
    ) {
        const providerId = provider.id;
        const rows = options?.rows ?? (options ? [] : await db.select().from(aiModels).where(eq(aiModels.providerId, providerId)).all());
        // Imported connections can have no models or usable key yet. Allow the
        // key to be configured, but do not activate an unreviewed first catalog.
        if (!options && !rows.length) return false;
        const manual = !!options?.input.manualModels;
        // Connection edits and legacy refreshes share the transaction with model writes
        // and check expiry. Reject the entire operation on any unreviewed dispatch change.
        const unreviewed = !options || (options.rows && !manual && !options.selected);
        const requirePreview = () => {
            throw new AiServiceError(`模型目录变化需确认，请先检查模型更新并应用；如需更换连接，请另行添加服务商（POST /api/ai/providers/${providerId}/preview）`, 409);
        };
        const known = new Map(rows.map(row => [manual && provider.protocol === "gemini"
            ? geminiModelId(row.modelId) ?? row.modelId : row.modelId, row]));
        const checks = rows.length ? await this.#modelChecks(db, rows.map(row => row.id)) : undefined;
        const changes = options && modelChoices(options.input, catalog, provider.protocol);
        const defaultModel = options && !options.rows
            ? pickRecommendedDefaultModel(catalog.models, changes)
            : undefined;
        const defaults: PurposeDefaults = {};
        let changed = false;
        for (const model of catalog.models) {
            if (options?.selected && !options.selected.has(model.id)) continue;
            const existing = known.get(model.id);
            known.delete(model.id);
            if (existing) {
                if (manual) throw new AiServiceError("该模型 ID 已存在，请编辑原模型", 409);
                if (!catalog.complete || parseModelMetadata(existing.metadataJson).catalogSource === "manual") {
                    if (changes?.has(model.id)) throw new AiServiceError("手动模型或不完整目录不能批量覆盖", 400);
                    continue;
                }
            }
            const patch = planModel(provider.protocol, model, catalog, now, existing, changes?.get(model.id), manual, model === defaultModel, provider.scope !== "system");
            if (unreviewed && patch) {
                // Changing only how the directory was obtained does not change its contents.
                const previous = parseModelMetadata(existing?.metadataJson);
                const next = parseModelMetadata(patch.metadataJson);
                previous.discoveryMode = next.discoveryMode;
                if (!existing || !isDeepStrictEqual(previous, next) ||
                    Object.entries(patch).some(([key, value]) => key !== "metadataJson" && existing[key as keyof ModelRow] !== value))
                    requirePreview();
            }
            const id = existing?.id ?? crypto.randomUUID();
            const row = { ...existing, ...patch, id, providerId, modelId: model.id, updatedAt: now } as ModelRow;
            const previousChecks = checks?.get(id) ?? [];
            if (patch) {
                changed = true;
                if (existing) {
                    await db.update(aiModels).set({ ...patch, updatedAt: now }).where(eq(aiModels.id, id)).run();
                    await this.#expireChecks(db, provider, row, previousChecks);
                } else await db.insert(aiModels).values(row).run();
            }
            if (options?.input.generationDefault === model.id || options?.input.editingDefault === model.id) {
                const states = this.#toModelDto(row, provider, previousChecks).capabilityStates!;
                if (options.input.generationDefault === model.id && states.imageGeneration.effective) defaults.imageGeneration = id;
                if (options.input.editingDefault === model.id && states.imageEditing.effective) defaults.imageEditing = id;
            }
        }
        if (options) {
            for (const purpose of ["imageGeneration", "imageEditing"] as const) {
                if (!(purpose === "imageGeneration" ? options.input.generationDefault : options.input.editingDefault)) continue;
                const modelPk = defaults[purpose];
                if (!modelPk) throw new AiServiceError("所选默认模型不可用于该图片用途", 400);
                const t = aiPurposeDefaults;
                const [current] = await db.select({ modelPk: t.modelPk }).from(t).where(and(
                    eq(t.userId, options.userId), eq(t.spaceId, ""), eq(t.purpose, purpose),
                )).all();
                if (current?.modelPk === modelPk) continue;
                if ((options.defaults && current?.modelPk !== options.defaults[purpose]) ||
                    (current && !options.input.replaceDefaults))
                    throw new AiServiceError("默认模型已设置或更改，请重新确认替换", 409);
                await this.#saveDefault(db, options.userId, purpose, modelPk);
                changed = true;
            }
        }
        if (catalog.complete) for (const row of known.values()) {
            if (options?.selected && !options.selected.has(row.modelId)) continue;
            const patch = withdrawModel(row);
            if (!patch) continue;
            if (unreviewed) requirePreview();
            await db.update(aiModels).set({ ...patch, updatedAt: now }).where(eq(aiModels.id, row.id)).run();
            changed = true;
        }
        return changed;
    }

    async #providerState(db: ProviderDb, provider: ProviderRow) {
        const rows = await db.select().from(aiModels).where(eq(aiModels.providerId, provider.id)).orderBy(aiModels.id).all();
        const rates = await db.select().from(aiModelRates).where(eq(aiModelRates.providerId, provider.id)).orderBy(aiModelRates.modelId).all();
        return { rows, rates, revision: digest([provider, rows, rates]) };
    }

    async #reviewedProvider(db: ProviderDb, userId: string, providerId: string, expectedUpdatedAt: number, isAdmin: boolean) {
        const provider = await this.#requireEditableProvider(db, providerId, userId, isAdmin, "无权操作系统级服务商");
        if (provider.updatedAt !== expectedUpdatedAt)
            throw new AiServiceError("服务商已更改，请刷新后重新核对连接和使用范围", 409);
        return provider;
    }

    async previewExisting(userId: string, providerId: string, expectedUpdatedAt: number, isAdmin = false) {
        requireStage(userId, "models", "write");
        const { previous, before, defaults } = await this.#store.read(async db => {
            const previous = await this.#reviewedProvider(db, userId, providerId, expectedUpdatedAt, isAdmin);
            const { revision } = await this.#providerState(db, previous);
            return { previous, before: revision, defaults: await this.#defaults(db, userId) };
        });
        const key = await readProviderKey(previous, this.#encryptionKey);
        const catalog = await this.#discoverModels(previous.baseUrl, key, await this.#catalogMode(previous), previous, previous);
        return this.#store.read(async db => {
            requireStage(userId, "models", "write");
            const provider = await this.#requireUnchangedProvider(db, providerId, previous.updatedAt);
            const { rows, rates, revision } = await this.#providerState(db, provider);
            if (before !== revision) throw new AiServiceError("模型配置已更改，请重新识别", 409);
            const now = this.#now();
            const preview = this.#setups.preview(userId, provider, catalog, defaults, revision, now);
            preview.imageDefaults = imageDefaultsRevision(userId, defaults);
            const native = DatabaseStore.activeConnection(db);
            const prices = new Map<string, ModelPrice>();
            if (rates.length) {
                const rated = new Set(rates.map(rate => rate.modelId));
                const actor = { id: userId, role: isAdmin ? "admin" : "user" };
                for (const row of rows) {
                    if (!rated.has(row.modelId)) continue;
                    const price = managePrice(native, actor, row.id, now);
                    if (price.manual) prices.set(row.modelId, price);
                }
            }
            preview.models = compareCatalog(provider, rows, defaults, catalog, now, prices);
            return preview;
        });
    }

    async applyExisting(userId: string, providerId: string, input: ApplyProviderPreview, isAdmin = false) {
        requireStage(userId, "models", "write");
        const provider = await this.#store.read(db => this.#requireEditableProvider(db, providerId, userId, isAdmin, "无权操作系统级服务商"));
        return this.#setups.apply(userId, provider, input, this.#now(), snapshot => this.#writeConfiguration(async db => {
            requireStage(userId, "models", "write");
            const current = await this.#requireUnchangedProvider(db, providerId, provider.updatedAt);
            const state = await this.#providerState(db, current);
            if (!snapshot || snapshot.revision !== state.revision) throw new AiServiceError("模型配置已更改，请重新识别", 409);
            const selected = selectedModels(input, state.rows, snapshot.catalog);
            requireReviewedImageDefaults(userId, input, snapshot.defaults);
            if (!isDeepStrictEqual(snapshot.defaults, await this.#readDefaults(db, userId)))
                throw new AiServiceError("默认模型已更改，请重新检查模型更新", 409);
            const changed = await this.#syncDiscoveredModels(db, current, snapshot.catalog, this.#now(), {
                userId, input, rows: state.rows, selected, defaults: snapshot.defaults,
            });
            if (changed) await this.#audit(db, userId, "ai.provider.refresh", providerId);
            return this.#toProviderDto(current);
        }));
    }

    async addManualModels(userId: string, providerId: string, input: { manualModels: ModelChoice[]; requestKey?: string; expectedUpdatedAt: number }, isAdmin = false) {
        requireStage(userId, "models", "write");
        const provider = await this.#store.read(db => this.#reviewedProvider(db, userId, providerId, input.expectedUpdatedAt, isAdmin));
        input = normalizeManualSelection(input, provider.protocol);
        const catalog = manualCatalog(input.manualModels);
        return this.#setups.apply(userId, provider, { ...input, requestKey: input.requestKey ?? crypto.randomUUID() }, this.#now(), () =>
            this.#writeConfiguration(async db => {
                requireStage(userId, "models", "write");
                const current = await this.#requireUnchangedProvider(db, providerId, provider.updatedAt);
                const rows = await db.select().from(aiModels).where(eq(aiModels.providerId, providerId)).all();
                await this.#syncDiscoveredModels(db, current, catalog, this.#now(), { userId, input, rows });
                await this.#audit(db, userId, "ai.model.update", providerId);
                return this.#toProviderDto(current);
            }));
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

    async #connectionRevision(db: ProviderDb, userId: string, scope: ProviderScope, baseUrl: string) {
        const t = aiProviders;
        const connections = await db.select({ id: t.id, updatedAt: t.updatedAt }).from(t).where(and(
            eq(t.baseUrl, baseUrl), eq(t.scope, scope), scope === "user" ? eq(t.ownerUserId, userId) : undefined,
        )).orderBy(t.id).all();
        return digest(connections);
    }

    async previewProvider(userId: string, input: CreateProviderInput, isAdmin = false) {
        const connection = providerConnection(input, isAdmin);
        const { defaults, revision } = await this.#store.read(async db => ({
            defaults: await this.#defaults(db, userId),
            revision: await this.#connectionRevision(db, userId, connection.scope, connection.baseUrl),
        }));
        const catalog = await this.#discoverModels(connection.baseUrl, connection.apiKey, connection.discoveryMode, connection);
        const preview = this.#setups.preview(userId, connection, catalog, defaults, revision, this.#now());
        preview.imageDefaults = imageDefaultsRevision(userId, defaults);
        return preview;
    }

    async createProvider(
        userId: string,
        input: CreateProviderInput,
        isAdmin = false,
    ): Promise<AiProviderDto> {
        const connection = providerConnection(input, isAdmin);
        input = normalizeManualSelection(input, connection.protocol);
        const { apiKey, ...fields } = connection;
        const customized = input.changes || input.manualModels || input.generationDefault || input.editingDefault;
        if (customized) requireStage(userId, "models", "write");
        return this.#setups.apply(userId, connection, input, this.#now(), async (snapshot) => {
            const catalog = input.manualModels ? manualCatalog(input.manualModels) :
                snapshot?.catalog ?? await this.#discoverModels(fields.baseUrl, apiKey, fields.discoveryMode, fields);
            if (!input.manualModels && catalog.models.length === 0) {
                throw new AiServiceError("未获取到可用模型，可直接填写模型 ID", 422);
            }
            const encryptedApiKey = fields.authMode === "none" ? "" : await encryptApiKey(apiKey, this.#encryptionKey);
            const now = this.#now();
            const row: ProviderRow = {
                ...fields, encryptedApiKey, id: crypto.randomUUID(),
                ownerUserId: fields.scope === "system" ? null : userId,
                manualOnly: !!input.manualModels, sharedUsagePending: false,
                createdAt: now, updatedAt: now,
            };
            return this.#writeConfiguration(async (db) => {
                if (customized) requireStage(userId, "models", "write");
                if (snapshot && snapshot.revision !== await this.#connectionRevision(db, userId, row.scope as ProviderScope, row.baseUrl))
                    throw new AiServiceError("服务商列表已更改，请重新获取模型后确认", 409);
                if (input.generationDefault || input.editingDefault) {
                    const current = await this.#readDefaults(db, userId);
                    requireReviewedImageDefaults(userId, input, current);
                    if (snapshot) requireReviewedImageDefaults(userId, input, snapshot.defaults);
                }
                await db.insert(aiProviders).values(row).run();
                await this.#syncDiscoveredModels(db, row, catalog, now, { userId, input, defaults: snapshot?.defaults });
                await this.#audit(db, userId, "ai.provider.create", row.id);
                return this.#toProviderDto(row, maskApiKey(apiKey));
            });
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
        if (input.expectedUpdatedAt !== undefined && input.expectedUpdatedAt !== existing.updatedAt)
            throw new AiServiceError("服务商已被其他操作修改，请刷新后重新确认", 409);
        const nextScope: ProviderScope =
            input.scope ?? (existing.scope as ProviderScope);
        if (nextScope !== existing.scope && !isAdmin) {
            throw new AiServiceError("只有管理员可以修改服务商范围", 403);
        }
        const address = input.baseUrl !== undefined ? normalizeBaseUrl(input.baseUrl) : existing.baseUrl;
        const protocol = input.protocol === undefined ? existing.protocol : resolveProviderProtocol(address, input.protocol);
        const baseUrl = input.baseUrl !== undefined && address !== existing.baseUrl
            ? providerApiRoot(address, protocol) : existing.baseUrl;
        const changedEndpoint = baseUrl !== existing.baseUrl;
        const authMode = input.authMode ?? existing.authMode;
        const changedTransport = changedEndpoint || protocol !== existing.protocol || authMode !== existing.authMode;
        if (changedTransport && authMode === "key" && !input.apiKey?.trim())
            throw new AiServiceError("服务地址或认证协议已变更，请重新填写 API Key", 400);
        if (authMode === "none") validateAuth(baseUrl, protocol, authMode, input.apiKey?.trim() ?? "");
        if (input.approveSharedUsage) {
            requireStage(userId, "models", "write");
            if (!isAdmin || existing.scope !== "system" || nextScope !== "system")
                throw new AiServiceError("仅管理员可以确认系统共享用途", 403);
            if (input.expectedUpdatedAt !== existing.updatedAt || !existing.sharedUsagePending)
                throw new AiServiceError("共享配置已更改，请刷新后重新确认", 409);
        }
        const discoveryMode =
            input.discoveryMode ??
            (existing.discoveryMode as DiscoveryMode) ??
            "auto";
        let encryptedApiKey = authMode === "none" ? "" : existing.encryptedApiKey;
        let discovered: ProviderCatalog | undefined;
        const reconnect = input.apiKey !== undefined || changedTransport || discoveryMode !== existing.discoveryMode;
        if (reconnect || (input.enabled === true && !existing.enabled)) {
            const effectiveKey = authMode === "none" ? "" : input.apiKey?.trim() ??
                await readProviderKey(existing, this.#encryptionKey);
            validateAuth(baseUrl, protocol, authMode, effectiveKey);
            if (reconnect && !existing.manualOnly)
                discovered = await this.#discoverModels(baseUrl, effectiveKey, discoveryMode, { protocol, authMode }, existing);
            if (authMode === "key" && input.apiKey !== undefined)
                encryptedApiKey = await encryptApiKey(effectiveKey, this.#encryptionKey);
        }
        return await this.#writeConfiguration(async (db) => {
            const current = await this.#requireUnchangedProvider(
                db,
                providerId,
                existing.updatedAt,
            );
            if (input.approveSharedUsage) requireStage(userId, "models", "write");
            const sharedUsagePending = nextScope === "system" && current.sharedUsagePending && !input.approveSharedUsage;
            const now = Math.max(this.#now(), current.updatedAt + 1);
            if (
                changedTransport || encryptedApiKey !== current.encryptedApiKey || nextScope !== current.scope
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
                if (!discovered.complete)
                    throw new AiServiceError("主目录不完整，请稍后重试更换服务商配置", 503);
                // A supplemental outage must not prevent rotating the key for the same endpoint.
                if (discovered.extendedComplete === false &&
                    (changedTransport || discoveryMode !== current.discoveryMode))
                    throw new AiServiceError("扩展目录暂不可用，请稍后重试或关闭扩展", 503);
                await this.#syncDiscoveredModels(
                    db,
                    { ...current, baseUrl, encryptedApiKey, protocol, authMode, scope: nextScope },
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
                    baseUrl, protocol, authMode,
                    encryptedApiKey,
                    scope: nextScope,
                    ownerUserId: nextOwnerUserId,
                    sharedUsagePending,
                    discoveryMode,
                    enabled,
                    updatedAt: now,
                })
                .where(eq(aiProviders.id, providerId))
                .run();
            if (scopeChanged) {
                const providerModels = await db
                    .select()
                    .from(aiModels)
                    .where(eq(aiModels.providerId, providerId))
                    .all();
                for (const m of providerModels) {
                    const visibleToUsers = nextScope === "user" && m.enabled;
                    const meta = parseModelMetadata(m.metadataJson);
                    // Restoration must not reinstate visibility from the previous scope.
                    let metadataJson: string | undefined;
                    if (meta.withdrawn) {
                        meta.withdrawn.visibleToUsers = nextScope === "user" && meta.withdrawn.enabled;
                        metadataJson = JSON.stringify(meta);
                    }
                    if (m.visibleToUsers !== visibleToUsers || metadataJson) {
                        await db
                            .update(aiModels)
                            .set({
                                visibleToUsers,
                                metadataJson,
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
                baseUrl, protocol, authMode,
                scope: nextScope,
                ownerUserId: nextOwnerUserId,
                sharedUsagePending,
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
        if (existing.manualOnly) return this.listModels(userId, providerId, isAdmin);
        const before = await this.#store.read(async db => (await this.#providerState(db, existing)).revision);
        const apiKey = await readProviderKey(existing, this.#encryptionKey);
        const discovered = await this.#discoverModels(existing.baseUrl, apiKey, await this.#catalogMode(existing), existing, existing);
        await this.#writeConfiguration(async (db) => {
            const current = await this.#requireUnchangedProvider(
                db,
                providerId,
                existing.updatedAt,
            );
            const now = Math.max(this.#now(), current.updatedAt + 1);
            const state = await this.#providerState(db, current);
            if (before !== state.revision) throw new AiServiceError("模型配置已更改，请重新刷新", 409);
            if (!await this.#syncDiscoveredModels(db, current, discovered, now, { userId, input: {}, rows: state.rows })) return;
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
                .orderBy(sql`rowid ASC`)
                .all();
            // The automatic picker consumes this order within each star tier.
            // Match #select's personal-before-system priority and stable insertion order.
            if (!providerId && !isAdmin && providers.some(p => p.scope === "system") && providers.some(p => p.scope === "user"))
                rows.sort((a, b) => Number(providerMap.get(a.providerId)?.scope === "system") -
                    Number(providerMap.get(b.providerId)?.scope === "system"));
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
    async #resetMetadata(userId: string, modelPk: string, isAdmin: boolean, field: NonNullable<UpdateModelInput["reset"]>) {
        const { model, provider } = await this.getEditableModelWithProvider(
            userId, modelPk, isAdmin,
        );
        const meta = validateModelMetadata(parseRawMetadata(model.metadataJson));
        const caps = meta.capabilities;
        const missing = (["chat", "tools", "vision"] as const).some(
            (key) => caps?.discovered?.[key] === undefined,
        );
        if (caps?.overrides) {
            if (field === "all") delete caps.overrides;
            else {
                delete caps.overrides[field];
                if (field === "reasoning") delete caps.overrides.transport;
            }
        }
        let metadataJson = JSON.stringify(meta);
        let supportsStreaming = model.supportsStreaming;
        if (missing && meta.catalogSource !== "manual" && !provider.manualOnly &&
            (field === "all" || field === "tools" || field === "vision" || field === "chat")) {
            const catalog = await this.#discoverModels(
                provider.baseUrl,
                await readProviderKey(provider, this.#encryptionKey),
                await this.#catalogMode(provider), provider, provider,
            );
            const current = catalog.models.find((item) => item.id === model.modelId);
            if (!catalog.complete || catalog.extendedComplete === false || !current)
                throw new AiServiceError("未能获取完整模型配置，请稍后重试", 503);
            supportsStreaming = current.supportsStreaming;
            metadataJson = JSON.stringify(catalogMetadata(current, meta, !!catalog.extended, this.#now()));
        }
        return { metadataJson, supportsStreaming, configuration: digest([provider, model]) };
    }

    async updateModel(
        userId: string,
        modelPk: string,
        input: UpdateModelInput,
        isAdmin = false,
    ): Promise<AiModelDto> {
        const editsCapabilities = input.resetCapabilities || input.reset || input.convertToManual ||
            input.alias !== undefined || input.displayName !== undefined || input.isDefault !== undefined || input.supportsText !== undefined ||
            input.supportsTools !== undefined || input.supportsVision !== undefined ||
            input.supportsImageGeneration !== undefined || input.supportsImageEditing !== undefined ||
            input.imageProtocol !== undefined || input.reasoningOverride !== undefined ||
            input.nativeWebSearchMode !== undefined || input.metadataJson !== undefined;
        if (editsCapabilities) requireStage(userId, "models", "write");
        const resetField = input.reset ?? (input.resetCapabilities ? "all" : undefined);
        const reset = resetField
            ? await this.#resetMetadata(userId, modelPk, isAdmin, resetField)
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

            if (editsCapabilities) requireStage(userId, "models", "write");
            return this.#writeModel(db, userId, provider, model, input, reset);
        });
    }

    async toggleModels(userId: string, providerId: string, input: { expectedUpdatedAt: number; ids: string[]; enabled: boolean }, isAdmin = false) {
        return this.#writeConfiguration(async db => {
            const provider = await this.#reviewedProvider(db, userId, providerId, input.expectedUpdatedAt, isAdmin);
            const models = await db.select().from(aiModels).where(and(
                eq(aiModels.providerId, providerId), inArray(aiModels.id, input.ids),
            )).all();
            if (models.length !== input.ids.length)
                throw new AiServiceError("模型列表已更改，请刷新后重新选择", 409);
            const updated: AiModelDto[] = [];
            const patch = { enabled: input.enabled };
            for (const model of models) updated.push(await this.#writeModel(db, userId, provider, model, patch));
            return updated;
        });
    }

    async #writeModel(db: ProviderDb, userId: string, provider: ProviderRow, model: ModelRow, input: UpdateModelInput,
        reset?: { metadataJson: string | null; supportsStreaming: boolean; configuration: string }) {
        const modelPk = model.id;
        const now = this.#now();
        if (reset && digest([provider, model]) !== reset.configuration)
            throw new AiServiceError("模型配置已变更，请重新确认", 409);
        let updatedMetadata = reset?.metadataJson ?? model.metadataJson;
        const initial = parseModelMetadata(updatedMetadata);
        const withdrawn = initial.withdrawn;
        if (input.nativeWebSearchMode && input.nativeWebSearchMode !== "disabled" && provider.protocol !== "openai-compatible" &&
            !(provider.protocol === "gemini" && input.nativeWebSearchMode === "gemini_native"))
            throw new AiServiceError("当前连接协议不支持所选联网方式", 400);
        if (input.reasoningOverride?.enabled && provider.protocol === "ollama")
            throw new AiServiceError("当前连接协议不支持手动推理档位", 400);
        if (withdrawn && !input.convertToManual && (input.enabled || input.visibleToUsers || input.isDefault))
            throw new AiServiceError("模型已不在目录中，请先转为手动模型", 400);
        validateChoice(provider.protocol, {
            imageGeneration: input.supportsImageGeneration, imageEditing: input.supportsImageEditing, imageProtocol: input.imageProtocol,
        });
        const found = reset ? initial.capabilities?.discovered : undefined;
        const retained = initial.capabilities?.overrides;
        const supportsText = input.supportsText ?? retained?.chat ?? found?.chat ?? model.supportsText;
        const supportsTools = input.supportsTools ?? retained?.tools ?? found?.tools ?? model.supportsTools;
        const supportsVision = input.supportsVision ?? retained?.vision ?? found?.vision ?? model.supportsVision;
        const nextEnabled = input.enabled ?? (input.convertToManual && withdrawn ? withdrawn.enabled : model.enabled);
        const nextVisibleToUsers =
            input.visibleToUsers !== undefined
                ? input.visibleToUsers
                : provider.scope === "user" && input.enabled !== undefined
                  ? nextEnabled
                  : input.convertToManual && withdrawn ? withdrawn.visibleToUsers : model.visibleToUsers;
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
                .set({
                    isDefault: false, updatedAt: now,
                    metadataJson: sql`CASE WHEN json_valid(${aiModels.metadataJson}) THEN
                        json_remove(json_replace(${aiModels.metadataJson}, '$.withdrawn.isDefault', json('false')), '$.pendingChatReselection')
                        ELSE ${aiModels.metadataJson} END`,
                })
                .where(and(eq(aiModels.providerId, model.providerId), or(
                    eq(aiModels.isDefault, true),
                    sql`CASE WHEN json_valid(${aiModels.metadataJson}) THEN
                        json_extract(${aiModels.metadataJson}, '$.withdrawn.isDefault') = 1 OR
                        json_extract(${aiModels.metadataJson}, '$.pendingChatReselection') = 1 END`,
                )))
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
        let displayName = input.displayName ?? model.displayName;
        if (updatedMetadata !== null || input.convertToManual || input.alias !== undefined || input.displayName !== undefined) {
            const meta = parseModelMetadata(updatedMetadata);
            if (input.isDefault) delete meta.pendingChatReselection;
            else if (input.convertToManual && withdrawn?.isDefault) meta.pendingChatReselection = true;
            if (input.convertToManual) {
                meta.catalogSource = "manual";
                delete meta.withdrawn;
                delete meta.catalogPrice;
            }
            if (input.alias !== undefined || input.displayName !== undefined) {
                meta.originalName ??= model.displayName;
                meta.alias = input.alias === null ? undefined : input.alias ?? input.displayName;
                displayName = meta.alias ?? meta.originalName;
            }
            stampOverrides(meta, now);
            updatedMetadata = JSON.stringify(meta);
        }
        await db
            .update(aiModels)
            .set({
                supportsText,
                supportsTools,
                supportsVision,
                supportsStreaming,
                displayName,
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
        return this.#readDefaults(db, userId, spaceId);
    }

    async #readDefaults(db: ProviderDb, userId: string, spaceId?: string | null): Promise<PurposeDefaults> {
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

    async defaultPurposeId(userId: string, purpose: ModelPurpose, spaceId?: string | null): Promise<string | undefined> {
        return this.#store.read(async db => {
            const space = spaceId ? await this.#defaults(db, userId, spaceId) : undefined;
            return space?.[purpose] ?? (await this.#defaults(db, userId))[purpose];
        });
    }

    async #withdrawnDefault(db: ProviderDb, userId: string, providerId?: string) {
        const [withdrawn] = await db.select({ id: aiModels.id }).from(aiModels)
            .innerJoin(aiProviders, eq(aiModels.providerId, aiProviders.id))
            .where(and(
                eq(aiProviders.enabled, true),
                or(eq(aiProviders.ownerUserId, userId), eq(aiProviders.scope, "system")),
                providerId ? eq(aiProviders.id, providerId) : undefined,
                sql`CASE WHEN json_valid(${aiModels.metadataJson}) THEN
                    (json_extract(${aiModels.metadataJson}, '$.withdrawn.isDefault') = 1 AND json_extract(${aiModels.metadataJson}, '$.withdrawn.visibleToUsers') = 1) OR
                    (${aiModels.visibleToUsers} = 1 AND json_extract(${aiModels.metadataJson}, '$.pendingChatReselection') = 1) END`,
            )).limit(1).all();
        return !!withdrawn;
    }

    async capabilities(userId: string, spaceId?: string | null) {
        const defaults = await this.#store.read((db) =>
            this.#defaults(db, userId, spaceId),
        );
        const imageDefaults = imageDefaultsRevision(userId, defaults);
        const models = (await this.listModels(userId)).filter(
            (m) => m.providerEnabled && m.enabled && m.visibleToUsers,
        );
        for (const key of purposes) {
            if (defaults[key] && !models.some((m) => m.id === defaults[key]))
                defaults[key] = "";
        }
        const withdrawnDefault = await this.#store.read(db => this.#withdrawnDefault(db, userId));
        return { models, defaults, imageDefaults, ...(withdrawnDefault && { withdrawnDefault }) };
    }

    async #saveDefault(db: ProviderDb, userId: string, purpose: ModelPurpose, modelPk: string, spaceId = "") {
        const t = aiPurposeDefaults;
        requireStage(userId, "models", "write");
        if (spaceId) requireStage(userId, "spaces", "write");
        await db.insert(t).values({ userId, spaceId, purpose, modelPk })
            .onConflictDoUpdate({ target: [t.userId, t.spaceId, t.purpose], set: { modelPk } }).run();
    }

    async setPurposeDefault(
        userId: string,
        purpose: ModelPurpose,
        modelPk: string | null,
        spaceId?: string,
    ) {
        requireStage(userId, "models", "write");
        if (spaceId) requireStage(userId, "spaces", "write");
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
                await this.#saveDefault(db, userId, purpose, modelPk, spaceId);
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
        const autoImage =
            !modelId &&
            !modelPk &&
            (purpose === "imageGeneration" || purpose === "imageEditing");
        if (!modelId && !modelPk && purpose !== "chat" && !autoImage)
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
            .orderBy(sql`${aiModels}.rowid ASC`)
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
        const automatic = !modelId && modelPk === undefined && (purpose === "chat" || autoImage);
        const checksByModel = automatic
            ? await this.#modelChecks(db, candidates.map(({ model }) => model.id))
            : undefined;
        if (checksByModel && autoImage) {
            candidates = candidates
                .filter(({ model, provider }) => {
                    const checks = checksByModel.get(model.id) ?? [];
                    return this.#toModelDto(model, provider, checks).capabilityStates![purpose].effective;
                })
                .sort((a, b) => a.model.modelId.localeCompare(b.model.modelId));
            if (!candidates.length) {
                throw new AiServiceError(
                    purpose === "imageEditing"
                        ? "暂无可用的图片编辑模型，请先添加或开启模型"
                        : "暂无可用的图片生成模型，请先添加或开启模型",
                    400,
                );
            }
        } else if (checksByModel) {
            const effective = candidates.filter(({ model, provider }) => {
                const checks = checksByModel.get(model.id) ?? [];
                return this.#toModelDto(model, provider, checks).capabilityStates!.chat.effective;
            });
            const preferredCandidates = effective.filter(({ model }) => {
                const metadata = parseModelMetadata(model.metadataJson);
                return model.isDefault || (!metadata.deprecated && (
                    metadata.capabilities?.overrides?.chat === true ||
                    !metadata.fields ||
                    ["provider", "home", "preset"].includes(metadata.fields.chat?.source)
                ));
            });
            // P0-04: fall back to tentative (unknown private ID) text models when no verified candidate exists.
            candidates = preferredCandidates.length
                ? preferredCandidates
                : effective.filter(({ model }) => !parseModelMetadata(model.metadataJson).deprecated);
        }
        if (automatic && purpose === "chat" && await this.#withdrawnDefault(db, userId, providerId))
            throw new AiServiceError("默认对话模型已下架，请重新选择模型", 404);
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
        if (requiresChat(purpose) && !keys.includes("chat"))
            keys.push("chat");
        for (const key of keys) {
            const state = dto.capabilityStates![key];
            if (
                !state.effective &&
                !(options.probe && key === purpose && state.declared && state.status === "failed")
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
        return this.#store.read(async (db) => {
            const route = !providerId && !modelId
                ? chatRoute(DatabaseStore.activeConnection(db), userId, spaceId, preferred)
                : undefined;
            const target = await this.#select(db, userId, "chat", {
                providerId,
                modelId,
                spaceId,
                required,
                preferred,
            });
            return { ...target, routingFingerprint: route, routingCurrent: (native: DatabaseSync) =>
                route !== undefined && chatRoute(native, userId, spaceId, preferred) === route };
        });
    }
}
