import { createHash } from "node:crypto";
import type { aiModels, aiProviders } from "../../db/ai-schema.ts";
import type { aiCapabilityChecks } from "../../db/ai-capability-schema.ts";
import {
    purposes,
    type CapabilityMatrix,
    type ModelPurpose,
} from "@shared/ai/capability.ts";
import type { AiModelDto } from "./types.ts";
import { parseModelMetadata } from "./model-capabilities.ts";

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
    const binding =
        purpose === "chat"
            ? [m.supportsText, m.supportsStreaming]
            : purpose === "vision"
              ? m.supportsVision
              : purpose === "tools"
                ? m.supportsTools
                : purpose === "nativeWebSearch"
                  ? protocol?.nativeWebSearch
                  : purpose === "imageGeneration" || purpose === "imageEditing"
                    ? [
                          protocol?.imageProtocol ?? "openai",
                          protocol?.[purpose] ??
                              caps.capabilities?.discovered?.[purpose],
                      ]
                    : purpose === "reasoning"
                      ? [
                            caps.capabilities?.discovered?.reasoning,
                            caps.capabilities?.discovered?.transport,
                            protocol?.reasoning,
                            protocol?.transport,
                            caps.transport,
                            caps.capabilities?.transport,
                        ]
                      : [
                            m.enabled,
                            m.visibleToUsers,
                            m.supportsText,
                            m.supportsStreaming,
                            m.supportsVision,
                            m.supportsTools,
                            caps,
                        ];
    return createHash("sha256")
        .update(
            JSON.stringify([
                p.id,
                p.ownerUserId,
                p.scope,
                p.baseUrl,
                p.encryptedApiKey,
                p.discoveryMode,
                p.enabled,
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
        const supportsProtocol = purpose !== "chat" || dto.supportsStreaming;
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
                ? "不支持流式对话"
                : status === "failed"
                  ? (check?.reason ?? undefined)
                  : undefined,
        };
    }
    dto.capabilityStates = states;
    dto.configurationId = configurationId(provider, model);
    return dto;
}
