import type { DatabaseSync } from "node:sqlite";
import { requiresChat, type ModelPurpose } from "@shared/ai/capability.ts";
import { configurationId, type ProviderRow } from "./capability-policy.ts";
import { AiServiceError } from "./errors.ts";

/** On the dispatch connection, bind exactly the recipient resolved before the asynchronous call. */
export function guardDispatchModel(
    db: DatabaseSync,
    userId: string,
    modelPk: string,
    expected: string,
    purpose: ModelPurpose,
    probe = false,
) {
    const row = db.prepare(`SELECT p.id,p.owner_user_id,p.scope,p.base_url,p.encrypted_api_key,p.discovery_mode,
        p.protocol,p.auth_mode,m.model_id,m.metadata_json,m.supports_text,m.supports_streaming,m.supports_vision,
        m.supports_tools,c.reason,c.configuration_id
        FROM ai_models m JOIN ai_providers p ON p.id=m.provider_id JOIN users u ON u.id=?
        LEFT JOIN ai_capability_checks c ON c.model_pk=m.id AND c.purpose=?
        WHERE u.disabled=0 AND m.id=? AND p.enabled=1 AND m.enabled=1 AND m.visible_to_users=1
        AND ((p.scope='user' AND p.owner_user_id=u.id) OR (p.scope='system' AND (?=0 OR u.role='admin')))`)
        .get(userId, purpose, modelPk, Number(probe));
    if (!row) throw new AiServiceError("模型不存在", 404);
    const provider = {
        id: String(row.id),
        ownerUserId: row.owner_user_id as string | null,
        scope: row.scope as ProviderRow["scope"],
        baseUrl: String(row.base_url),
        encryptedApiKey: String(row.encrypted_api_key),
        discoveryMode: row.discovery_mode as ProviderRow["discoveryMode"],
        protocol: row.protocol as ProviderRow["protocol"],
        authMode: row.auth_mode as ProviderRow["authMode"],
        enabled: true,
    };
    const model = {
        id: modelPk,
        modelId: String(row.model_id),
        metadataJson: row.metadata_json as string | null,
        enabled: true,
        visibleToUsers: true,
        supportsText: Boolean(row.supports_text),
        supportsStreaming: Boolean(row.supports_streaming),
        supportsVision: Boolean(row.supports_vision),
        supportsTools: Boolean(row.supports_tools),
    };
    if (probe && purpose !== "chat" && requiresChat(purpose)) {
        const failed = db.prepare("SELECT 1 FROM ai_capability_checks WHERE model_pk=? AND purpose='chat' AND reason IS NOT NULL AND configuration_id=?")
            .get(modelPk, configurationId(provider, model, "chat"));
        if (!model.supportsText || !model.supportsStreaming || failed)
            throw new AiServiceError("请先配置可用的流式对话，再验证此能力", 409);
    }
    if (configurationId(provider, model) !== expected ||
        (!probe && row.reason && row.configuration_id === configurationId(provider, model, purpose)))
        throw new AiServiceError("模型配置已变更，请重新确认", 409);
}
