import type { DatabaseSync } from "node:sqlite";
import { AiServiceError } from "./errors.ts";
import type { TaskTarget } from "./task-executor.ts";

export function isSharedUsagePending(db: DatabaseSync, providerId: string): boolean {
    return Boolean(db.prepare("SELECT 1 FROM ai_providers WHERE id=? AND scope='system' AND shared_usage_pending=1").get(providerId));
}

export function requireSharedApproval(db: DatabaseSync, providerId: string) {
    if (isSharedUsagePending(db, providerId))
        throw new AiServiceError("请管理员先在服务商设置中确认共享模型的新增付费用途", 403);
}

export function guardTaskAccess(db: DatabaseSync, userId: string, kind: string, target: TaskTarget) {
    if (!db.prepare("SELECT 1 FROM users WHERE id=? AND disabled=0 AND soft_deleted_at IS NULL").get(userId))
        throw new AiServiceError("账户已停用，无法继续执行", 403);

    // Indexing is local. The chat executor distinguishes basic SSE from paid extensions.
    if (kind === "source-index" || (kind === "chat" && target.interactiveChat)) return;
    requireSharedApproval(db, target.providerId);
    if (target.recipients) {
        for (const { providerId } of target.recipients) {
            if (providerId !== target.providerId) requireSharedApproval(db, providerId);
        }
    }
}
