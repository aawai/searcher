import type { DatabaseSync } from "node:sqlite";
import { AiServiceError } from "../features/ai/errors.ts";

export function aiRestoreBlock(db: DatabaseSync) {
    const row = db.prepare(`SELECT lineage, snapshot_at, blocked_at FROM ai_restore_state
        WHERE id=1 AND blocked_at IS NOT NULL AND released_at IS NULL`).get();
    return row ? {
        revision: String(row.lineage),
        snapshotAt: Number(row.snapshot_at),
        blockedAt: Number(row.blocked_at),
    } : null;
}

export function assertAiDispatchAllowed(db: DatabaseSync) {
    if (aiRestoreBlock(db))
        throw new AiServiceError("备份后的用量和派发记录不完整，AI 调用已暂停。请管理员在备份与还原中核实后放行。", 409);
}

// Compare the exact recovery incident: stale browser tabs cannot release a later restore.
export function releaseAiRestore(db: DatabaseSync, revision: string, administrator: string, now: number) {
    return db.prepare(`UPDATE ai_restore_state SET released_at=?, released_by=?
        WHERE id=1 AND lineage=? AND blocked_at IS NOT NULL AND released_at IS NULL
        AND EXISTS(SELECT 1 FROM users WHERE id=? AND role='admin' AND disabled=0 AND soft_deleted_at IS NULL)`)
        .run(now, administrator, revision, administrator).changes === 1;
}
