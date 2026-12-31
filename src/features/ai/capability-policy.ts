import { createHash } from "node:crypto";
import type { aiModels, aiProviders } from "../../db/ai-schema.ts";
import type { aiCapabilityChecks } from "../../db/ai-capability-schema.ts";
import {
    purposes,
    type CapabilityMatrix,
    type ModelPurpose,
} from "@shared/ai/capability.ts";
import type { AiModelDto } from "./types.ts";
import {
    defaultReasoningTransportForProtocol,
    parseModelMetadata,
    populateModelDtoCapabilitiesFromMetadata,
    resolveNativeWebSearchModeFromMetadata,
    resolveReasoningTransportFromMetadata,
} from "./model-capabilities.ts";

export type ModelRow = typeof aiModels.$inferSelect;
export type ProviderRow = typeof aiProviders.$inferSelect;
export type CheckRow = typeof aiCapabilityChecks.$inferSelect;

export function configurationId(
    p: Pick<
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
    >,
    m: Pick<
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
    >,
    purpose?: ModelPurpose,
) {
    const caps = parseModelMetadata(m.metadataJson);
    const protocol = caps.capabilities?.overrides;
    const webMode = purpose === undefined || purpose === "nativeWebSearch"
        ? resolveNativeWebSearchModeFromMetadata(caps, p.protocol)
        : undefined;
    const reasoning = purpose === undefined || purpose === "reasoning"
        ? populateModelDtoCapabilitiesFromMetadata(
            caps,
            m.modelId,
            resolveReasoningTransportFromMetadata(caps, p.protocol) ??
                defaultReasoningTransportForProtocol(p.protocol),
        )
        : undefined;
    const reasoningBinding = reasoning && [reasoning.supportsReasoning, reasoning.reasoningEfforts,
        reasoning.defaultReasoningEffort, reasoning.isReasoningStrict, resolveReasoningTransportFromMetadata(caps, p.protocol)];
    const imageProtocol = protocol?.imageProtocol ?? caps.capabilities?.discovered?.imageProtocol ??
        (p.protocol === "gemini" ? "gemini" : "openai");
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
    const enabled = provider.enabled && dto.enabled && dto.visibleToUsers;
    for (const purpose of purposes) {
        const check = checks.find((c) => c.purpose === purpose);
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
        states[purpose] = {
            declared: declared[purpose],
            effective:
                enabled &&
                declared[purpose] &&
                supportsProtocol &&
                status !== "failed",
            status,
            checkedAt: check?.checkedAt,
            reason: !supportsProtocol
                ? purpose === "chat" ? "不支持流式对话" : "当前连接协议不支持该用途"
                : status === "failed"
                  ? (check?.reason ?? undefined)
                  : expired ? "配置已更改，请重新验证" : undefined,
        };
    }
    dto.capabilityStates = states;
    dto.configurationId = configurationId(provider, model);
    return dto;
}
