import type { DatabaseSync } from "node:sqlite";
import type { TaskTarget } from "./task-executor.ts";
import { AiServiceError } from "./errors.ts";
import { digest } from "./task-state.ts";

function receiverBinding(db: DatabaseSync, providerId: string, modelId: string) {
    const row = db
        .prepare(
            "SELECT base_url,protocol,auth_mode,encrypted_api_key,scope FROM ai_providers WHERE id=?",
        )
        .get(providerId);
    if (!row) {
        return [providerId, modelId];
    }
    return [
        providerId,
        modelId,
        row.base_url,
        row.protocol,
        row.auth_mode,
        row.encrypted_api_key,
        row.scope,
    ];
}

/** Binds dispatch strictly to connection endpoint, protocol, credential and scope — never to pricing. */
export function connectionFingerprint(db: DatabaseSync, target: TaskTarget): string {
    const bindings = [receiverBinding(db, target.providerId, target.modelId)];
    const seen = new Set<string>([JSON.stringify([target.providerId, target.modelId])]);
    for (const { providerId, modelId } of target.recipients ?? []) {
        const key = JSON.stringify([providerId, modelId]);
        if (seen.has(key)) continue;
        seen.add(key);
        bindings.push(receiverBinding(db, providerId, modelId));
    }
    return digest(bindings);
}

export function checkConnectionConditions(
    db: DatabaseSync,
    target: TaskTarget,
    kind: string,
) {
    if (kind === "source-index") return;
    if (!target.connectionFingerprint) {
        throw new AiServiceError("旧任务缺少连接记录，请核对服务商后重新提交", 409);
    }
    if (target.connectionFingerprint !== connectionFingerprint(db, target)) {
        throw new AiServiceError("服务商连接配置已变化，请重试", 409);
    }
}
