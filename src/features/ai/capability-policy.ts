import { createHash } from "node:crypto";
import type { aiModels, aiProviders } from "../../db/ai-schema.ts";
import type { aiCapabilityChecks } from "../../db/ai-capability-schema.ts";
import {
    eligibleChat,
    purposes,
    requiresChat,
    type CapabilityMatrix,
    type ModelPurpose,
} from "@shared/ai/capability.ts";
import { buildProviderGenerationParams } from "./reasoning.ts";
import type { AiModelDto } from "./types.ts";
import {
    isValidNativeWebSearchMode,
    type ModelMetadata,
    resolveEffectiveCapabilityFromMetadata,
    parseModelMetadata,
    populateModelDtoCapabilitiesFromMetadata,
    resolveNativeWebSearchModeFromMetadata,
    resolveReasoningTransportFromMetadata,
} from "./model-capabilities.ts";

export type ModelRow = typeof aiModels.$inferSelect;
export type ProviderRow = typeof aiProviders.$inferSelect;
export type CheckRow = typeof aiCapabilityChecks.$inferSelect;

type ProviderIdentity = Pick<
        ProviderRow,
        | "id"
        | "ownerUserId"
        | "scope"
        | "baseUrl"
        | "encryptedApiKey"
        | "discoveryMode"
        | "protocol"
        | "authMode"
        | "enabled"
    >;
type ModelIdentity = Pick<
        ModelRow,
        | "id"
        | "modelId"
        | "metadataJson"
        | "enabled"
        | "visibleToUsers"
        | "supportsText"
        | "supportsStreaming"
        | "supportsVision"
        | "supportsTools"
    >;

/** Without a purpose this is the concurrency token, not a verification identity. */
export function configurationId(p: ProviderIdentity, m: ModelIdentity, purpose?: ModelPurpose) {
    return fingerprint(p, m, purpose, false);
}

function matchesLegacyBinding(provider: ProviderRow, model: ModelRow, check: CheckRow): boolean {
    if (!check.configurationId) return false;
    if (check.configurationId === fingerprint(provider, model, check.purpose, true)) return true;
    if (!check.reason) return false;
    // Allow same-connection legacy failure checks whose old boolean column drifted.
    if (check.purpose === "chat") return check.configurationId === digest(provider, model, "chat", [true, true]);
    if (check.purpose === "vision" || check.purpose === "tools")
        return check.configurationId === digest(provider, model, check.purpose, true);
    if (check.purpose === "imageGeneration" || check.purpose === "imageEditing") {
        const caps = parseModelMetadata(model.metadataJson);
        const imageProtocol = caps.capabilities?.overrides?.imageProtocol ??
            caps.capabilities?.discovered?.imageProtocol ??
            (provider.protocol === "gemini" ? "gemini" : "openai");
        return check.configurationId === digest(provider, model, check.purpose, [imageProtocol, true]);
    }
    return false;
}

/** Unbound successes and expired cross-connection failures grant or carry nothing. */
export function migrateCheckId(provider: ProviderRow, model: ModelRow, check: CheckRow, convertedMetadata: string | null): string {
    if (check.modelPk !== model.id || model.providerId !== provider.id) throw new Error("验证记录与模型不匹配");
    if (!matchesLegacyBinding(provider, model, check)) return "";
    return configurationId(provider, { ...model, metadataJson: convertedMetadata }, check.purpose);
}

// Before 0076, explicit overrides took precedence even over connection denials.
function legacyWebMode(metadata: ModelMetadata, protocol: ProviderIdentity["protocol"]) {
    const mode = metadata.capabilities?.overrides?.nativeWebSearch?.mode;
    if (isValidNativeWebSearchMode(mode)) return mode;
    const field = metadata.fields?.nativeWebSearch;
    if (field?.value === true && ["provider", "home", "preset"].includes(field.source)) {
        if (protocol === "gemini") return "gemini_native";
        if (protocol === "openai-compatible") return "openai_responses";
    }
    return "disabled";
}

function fingerprint(p: ProviderIdentity, m: ModelIdentity, purpose: ModelPurpose | undefined, legacy: boolean) {
    if (!legacy && (purpose === "chat" || purpose === "tools" || purpose === "vision"))
        return digest(p, m, purpose, null);
    const caps = parseModelMetadata(m.metadataJson);
    const protocol = caps.capabilities?.overrides;
    const webMode = purpose === undefined || purpose === "nativeWebSearch"
        ? legacy ? legacyWebMode(caps, p.protocol) : resolveNativeWebSearchModeFromMetadata(caps, p.protocol)
        : undefined;
    const reasoning = purpose === undefined || purpose === "reasoning"
        ? populateModelDtoCapabilitiesFromMetadata(
            caps,
            m.modelId,
            resolveReasoningTransportFromMetadata(caps, p.protocol),
        )
        : undefined;
    const reasoningBinding = reasoning && [reasoning.supportsReasoning, reasoning.reasoningEfforts,
        reasoning.defaultReasoningEffort, reasoning.isReasoningStrict, resolveReasoningTransportFromMetadata(caps, p.protocol)];
    const imageProtocol = protocol?.imageProtocol ?? caps.capabilities?.discovered?.imageProtocol ??
        (p.protocol === "gemini" ? "gemini" : "openai");
    if (purpose && !legacy) {
        if (reasoning) {
            const cap = resolveEffectiveCapabilityFromMetadata(caps, m.modelId);
            const transport = resolveReasoningTransportFromMetadata(caps, p.protocol);
            const params = reasoning.reasoningEfforts
                .filter(level => level !== "none" && level !== "auto")
                .map(reasoningEffort => buildProviderGenerationParams({ reasoningEffort }, cap, transport));
            const defaultParam = reasoning.defaultReasoningEffort
                ? buildProviderGenerationParams({ reasoningEffort: reasoning.defaultReasoningEffort }, cap, transport)
                : null;
            return digest(p, m, purpose, [params, defaultParam]);
        }
        return digest(p, m, purpose, webMode ?? imageProtocol);
    }
    const binding =
        purpose === "chat"
            ? [m.supportsText, m.supportsStreaming]
            : purpose === "vision"
              ? m.supportsVision
              : purpose === "tools"
                ? m.supportsTools
                : purpose === "nativeWebSearch"
                  ? webMode
                  : purpose === "imageGeneration" || purpose === "imageEditing"
                    ? [imageProtocol, protocol?.[purpose] ?? caps.capabilities?.discovered?.[purpose] ?? false]
                    : purpose === "reasoning"
                      ? reasoningBinding
                      : [
                            m.enabled,
                            m.visibleToUsers,
                            m.supportsText,
                            m.supportsStreaming,
                            m.supportsVision,
                            m.supportsTools,
                            reasoningBinding,
                            webMode,
                            imageProtocol,
                            protocol?.imageGeneration ?? caps.capabilities?.discovered?.imageGeneration ?? false,
                            protocol?.imageEditing ?? caps.capabilities?.discovered?.imageEditing ?? false,
                        ];
    return digest(p, m, purpose, binding);
}

type VerificationProvider = Pick<ProviderIdentity, "id" | "ownerUserId" | "scope" | "baseUrl" | "encryptedApiKey" | "protocol" | "authMode">;
type VerificationModel = Pick<ModelIdentity, "id" | "modelId">;

export function chatVerificationId(p: VerificationProvider, m: VerificationModel): string {
    return digest(p, m, "chat", null);
}

function digest(p: VerificationProvider & { enabled?: boolean }, m: VerificationModel, purpose: ModelPurpose | undefined, binding: unknown) {
    return createHash("sha256")
        .update(
            JSON.stringify([
                p.id,
                p.ownerUserId,
                p.scope,
                p.baseUrl,
                p.encryptedApiKey,
                p.protocol,
                p.authMode,
                purpose ? true : p.enabled,
                m.id,
                m.modelId,
                purpose,
                binding,
            ]),
        )
        .digest("hex");
}

export function attachCapabilities(
    dto: AiModelDto,
    provider: ProviderRow,
    model: ModelRow,
    checks: CheckRow[],
    legacyUnverified = false,
) {
    const declared = {
        chat: dto.supportsText,
        reasoning: dto.supportsReasoning,
        vision: dto.supportsVision,
        tools: dto.supportsTools,
        nativeWebSearch:
            !!dto.nativeWebSearchMode && dto.nativeWebSearchMode !== "disabled",
        imageGeneration: !!dto.supportsImageGeneration,
        imageEditing: !!dto.supportsImageEditing,
    };
    const states = {} as CapabilityMatrix;
    const enabled = provider.enabled && dto.enabled && dto.visibleToUsers && !dto.missing;
    for (const purpose of purposes) {
        const check = checks.find((c) => c.modelPk === model.id && c.purpose === purpose);
        const expired =
            check &&
            check.configurationId !== configurationId(provider, model, purpose);
        const status = !check
            ? "unverified"
            : expired
              ? "expired"
              : check.reason
                ? "failed"
                : "passed";
        const supportsProtocol = purpose === "chat" ? dto.supportsStreaming
            : purpose === "imageGeneration" || purpose === "imageEditing" ?
                provider.protocol === "openai-compatible" || (provider.protocol === "gemini" && dto.imageProtocol === "gemini")
            : purpose === "nativeWebSearch" ? provider.protocol === "openai-compatible" ||
                (provider.protocol === "gemini" && dto.nativeWebSearchMode === "gemini_native")
            : true;
        const requiresAvailableChat = purpose !== "chat" && requiresChat(purpose);
        const blockedByChat = requiresAvailableChat && states.chat.availability !== "available";
        const verified = status === "passed";
        const pendingReview = legacyUnverified && !verified;
        const canProbe = enabled && declared[purpose] && supportsProtocol && !blockedByChat;
        const effective = canProbe && status !== "failed" && (purpose === "chat" || !pendingReview);
        const tentative = purpose === "chat" && effective && !verified && !eligibleChat({
            chat: dto.supportsText, streaming: dto.supportsStreaming,
            source: dto.fields?.chat?.source, unverified: pendingReview,
        });
        const automatic = effective && !tentative && (requiresAvailableChat ? states.chat.automatic === true :
            !dto.deprecated || (purpose === "chat" && !!dto.isDefault));
        states[purpose] = {
            declared: declared[purpose], effective, automatic, canProbe,
            availability: !effective ? "unavailable" : tentative ? "tentative" : "available",
            status,
            checkedAt: check?.checkedAt,
            reason: !supportsProtocol
                ? purpose === "chat" ? "不支持流式对话" : "当前连接协议不支持该用途"
                : status === "failed" ? check?.reason ?? undefined
                : blockedByChat ? states.chat.effective ? "请先核实流式对话能力" : "当前模型不支持流式对话"
                : pendingReview ? "历史连接来源待核实，请重新验证"
                : tentative ? "仅可手动尝试纯文本对话"
                : expired ? "配置已更改，请重新验证"
                : !enabled ? "模型已停用或不可见"
                : !declared[purpose] ? "所选模型不支持本次用途，请重新选择" : undefined,
        };
    }
    dto.capabilityStates = states;
    dto.configurationId = configurationId(provider, model);
    return dto;
}
