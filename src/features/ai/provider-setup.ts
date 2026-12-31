import { geminiModelId, providerApiRoot, resolveProviderProtocol, isLocalOllama, type AuthMode, type ProviderProtocol } from "@shared/ai/provider-protocol.ts";
import { planModel, reviewModel, validateChoice } from "./provider-model-plan.ts";
import { classifyCatalogModel, RULE_VERSION } from "./provider-catalog-rules.ts";
import type { PurposeDefaults } from "@shared/ai/capability.ts";
import type { ModelChoice, ProviderPreview, ProviderSelection } from "@shared/ai/provider-preview.ts";
import { normalizeBaseUrl } from "./client.ts";
import { AiServiceError } from "./errors.ts";
import { capacityFields } from "./model-capabilities.ts";
import type { ProviderCatalog } from "./provider-adapter.ts";
import { digest } from "./task-state.ts";
import type { AiProviderDto, CreateProviderInput } from "./types.ts";

export function validateAuth(baseUrl: string, protocol: ProviderProtocol, authMode: AuthMode, apiKey: string) {
    if (authMode === "none") {
        if (protocol !== "ollama" || !isLocalOllama(baseUrl) || apiKey)
            throw new AiServiceError("仅明确指定的本机 Ollama 可免认证，且不能提交 API Key", 400);
    } else if (!apiKey) throw new AiServiceError("API Key 不能为空", 400);
}

export function providerConnection(input: CreateProviderInput, isAdmin: boolean) {
    const scope = input.scope ?? "user";
    if (scope === "system" && !isAdmin)
        throw new AiServiceError("只有管理员可以创建系统级 AI 服务商", 403);
    const address = normalizeBaseUrl(input.baseUrl);
    const protocol = resolveProviderProtocol(address, input.protocol);
    const baseUrl = providerApiRoot(address, protocol);
    const authMode = input.authMode ?? "key";
    const apiKey = input.apiKey?.trim() ?? "";
    validateAuth(baseUrl, protocol, authMode, apiKey);
    return {
        name: input.name.trim(), baseUrl, apiKey, scope, protocol, authMode,
        discoveryMode: input.discoveryMode ?? "auto", enabled: input.enabled ?? true,
    };
}

type Connection = { protocol: ProviderProtocol; baseUrl: string; id?: string };
type Snapshot = { observedAt: number; catalog: ProviderCatalog; defaults: PurposeDefaults; revision: string };
type Entry = {
    expires: number;
    binding: string;
    snapshot?: Snapshot;
    commit?: { fingerprint: string; result: Promise<AiProviderDto> };
};

// Keep only a bounded, short-lived catalog and a digest of the connection. Never cache
// a key, arbitrary provider JSON, or client-supplied capability/verification metadata.
const ttl = 5 * 60_000;
export class ProviderSetups {
    readonly #entries = new Map<string, Entry>();

    #put(key: string, entry: Entry) {
        if (this.#entries.size >= 64) this.#entries.delete(this.#entries.keys().next().value!);
        this.#entries.set(key, entry);
    }

    preview(userId: string, connection: Connection, catalog: ProviderCatalog, defaults: PurposeDefaults, revision: string, now: number): ProviderPreview {
        const previewId = crypto.randomUUID();
        const models = catalog.models.map((model) => ({
            ...model, rawMetadata: { ...capacityFields(model.rawMetadata), maxOutputTokens: model.rawMetadata?.maxOutputTokens },
        }));
        this.#put(digest([userId, previewId]), {
            expires: now + ttl, binding: digest([RULE_VERSION, connection]),
            snapshot: { observedAt: now, catalog: { ...catalog, models }, defaults, revision },
        });
        return {
            previewId, complete: catalog.complete,
            protocol: connection.protocol,
            models: connection.id ? [] : models.map(model => reviewModel(connection.baseUrl, connection.protocol, model.id,
                planModel(connection.protocol, model, catalog, now)!, now)),
        };
    }

    async apply(userId: string, connection: Connection, input: ProviderSelection & { requestKey?: string }, now: number,
        write: (snapshot?: Snapshot) => Promise<AiProviderDto>) {
        if (input.manualModels && (input.previewId || input.changes))
            throw new AiServiceError("不能同时使用手动添加和目录预览", 400);
        if (!input.manualModels && !input.previewId) {
            if (input.changes || input.editingDefault || input.generationDefault)
                throw new AiServiceError("请先获取模型后再确认用途", 400);
            if (!input.requestKey) return write();
        }
        const id = input.previewId ?? input.requestKey;
        if (!id || (input.previewId && input.requestKey && input.requestKey !== id))
            throw new AiServiceError("请使用当前请求的确认标识", 400);
        const key = digest([userId, id]);
        const binding = digest([RULE_VERSION, connection]);
        let entry = this.#entries.get(key);
        if (!entry || entry.expires <= now) {
            if (input.previewId) throw new AiServiceError("预览不存在或已过期，请重新获取模型", 404);
            entry = { expires: now + ttl, binding };
            this.#put(key, entry);
        }
        if (entry.binding !== binding || !!entry.snapshot !== !!input.previewId)
            throw new AiServiceError("连接信息已改变，请重新确认", 409);
        const fingerprint = digest(input);
        if (entry.commit) {
            if (entry.commit.fingerprint !== fingerprint)
                throw new AiServiceError("本次添加已提交，请刷新服务商列表", 409);
            return entry.commit.result;
        }
        if (entry.snapshot?.catalog.models.some(model => model.reference && model.reference.expiresAt <= now))
            throw new AiServiceError("模型参考资料已过期，请重新获取模型", 409);
        const result = write(entry.snapshot);
        entry.commit = { fingerprint, result };
        try {
            return await result;
        } catch (error) {
            delete entry.commit;
            throw error;
        }
    }
}

export function normalizeManualSelection<T extends ProviderSelection>(input: T, protocol: ProviderProtocol): T {
    if (!input.manualModels || protocol !== "gemini") return input;
    function canonical(value: string) {
        const id = geminiModelId(value);
        if (!id) throw new AiServiceError("请输入有效的 Gemini 模型 ID", 400);
        return id;
    }
    return {
        ...input,
        manualModels: input.manualModels.map(model => ({ ...model, id: canonical(model.id) })),
        generationDefault: input.generationDefault && canonical(input.generationDefault),
        editingDefault: input.editingDefault && canonical(input.editingDefault),
    };
}

export function manualCatalog(models: ModelChoice[], connection: Connection): ProviderCatalog {
    if (!models.length || models.length > 100) throw new AiServiceError("请添加 1 至 100 个模型", 400);
    const pickedKeys = ["tools", "vision", "reasoning", "contextWindow", "maxInputTokens", "maxOutputTokens"] as const;
    return {
        complete: false,
        models: models.map((choice) => {
            if (!choice.chat && !choice.imageGeneration && !choice.imageEditing)
                throw new AiServiceError("请为每个手动添加的模型选择用途", 400);
            const declared = choice.chat
                ? classifyCatalogModel(choice.id, {}, connection.baseUrl + "/models", connection.protocol)
                : undefined;
            const evidence = declared?.evidence
                ? Object.fromEntries(pickedKeys.flatMap((key) =>
                    declared.evidence?.[key] !== undefined ? [[key, declared.evidence[key]]] : []))
                : undefined;
            const refFields = declared?.reference?.fields
                ? Object.fromEntries(pickedKeys.flatMap((key) =>
                    declared.reference?.fields[key] !== undefined ? [[key, declared.reference.fields[key]]] : []))
                : undefined;
            const reference = declared?.reference && refFields && Object.keys(refFields).length
                ? { fields: refFields, expiresAt: declared.reference.expiresAt }
                : undefined;
            return {
                id: choice.id,
                displayName: choice.id,
                supportsText: !!choice.chat,
                supportsStreaming: true,
                supportsTools: declared?.supportsTools ?? false,
                supportsVision: declared?.supportsVision ?? false,
                supportsImageGeneration: !!choice.imageGeneration,
                supportsImageEditing: !!choice.imageEditing,
                imageProtocol: choice.imageProtocol,
                reasoningCapability: declared?.reasoningCapability ?? { status: "unknown", levels: [], source: "unknown" },
                ...(declared?.contextWindow !== undefined && { contextWindow: declared.contextWindow }),
                ...(declared?.maxInputTokens !== undefined && { maxInputTokens: declared.maxInputTokens }),
                ...(declared?.maxOutputTokens !== undefined && { maxOutputTokens: declared.maxOutputTokens }),
                ...(evidence && Object.keys(evidence).length && { evidence }),
                ...(reference && { reference }),
            };
        }),
    };
}

export function modelChoices(input: ProviderSelection, catalog: ProviderCatalog, protocol: ProviderProtocol) {
    const changes = new Map<string, Omit<ModelChoice, "id">>();
    const choices = input.manualModels ?? input.changes;
    if (!choices) return changes;
    const ids = new Set(catalog.models.map((model) => model.id));
    for (const { id, alias, chat, imageGeneration, imageEditing, imageProtocol, acceptChatSuggestions } of choices) {
        if (acceptChatSuggestions && !input.previewId)
            throw new AiServiceError("请先获取模型，再确认对话能力建议", 400);
        validateChoice(protocol, { imageGeneration, imageEditing, imageProtocol });
        if (!ids.has(id) || changes.has(id) || !id || id.trim() !== id || /\p{Cc}/u.test(id) || id.length > 256)
            throw new AiServiceError("模型 ID 不在预览中、无效或重复", 400);
        changes.set(id, { alias, chat, imageGeneration, imageEditing, imageProtocol, acceptChatSuggestions });
    }
    return changes;
}
