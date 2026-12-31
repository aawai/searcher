import type { DatabaseSync } from "node:sqlite";
import { reserveAiFile } from "../../db/ai-asset-cleanup.ts";
import {
    type AiBlobStore,
    computeSha256Hex,
    decodeBase64ToBytes,
} from "../../internal/storage/binary-asset-store.ts";
import { abandon, discardEmptyImageConversation, expire, redact } from "../ai/task-state.ts";
import { finishImageTurn } from "../ai/image-store.ts";
import type { ImageRequest } from "../../shared/ai/image-studio.ts";

// Incoming names and deletion tickets have no ownership in the destination.
// Journal writes in the live DB; its replacement atomically claims the new
// files and inherits only the retiring instance's cleanup obligations.
export async function installAiBackup(
    live: DatabaseSync,
    incoming: DatabaseSync,
    files: Record<string, Uint8Array>,
    blobs: AiBlobStore,
    installed: string[],
) {
    incoming.exec("DELETE FROM ai_asset_deletions");
    const retire = incoming.prepare("INSERT INTO ai_asset_deletions(storage_ref) VALUES(?)");
    for (const row of live.prepare(
        `SELECT storage_ref FROM ai_blobs b WHERE storage_ref IS NOT NULL AND state <> 'legacy'
            AND NOT EXISTS(SELECT 1 FROM ai_asset_deletions WHERE storage_ref='shared:' || b.storage_ref)
         UNION SELECT storage_ref FROM ai_asset_deletions WHERE storage_ref GLOB 'fs:*'`,
    ).iterate()) retire.run(row.storage_ref);

    const update = incoming.prepare(
        "UPDATE ai_blobs SET storage_ref=?,sha256=?,data=NULL,state='ready' WHERE id=?",
    );
    const get = incoming.prepare("SELECT storage_ref,data,sha256 FROM ai_blobs WHERE id=?");
    for (const { id } of incoming.prepare("SELECT id FROM ai_blobs").all()) {
        const row = get.get(id)!;
        const bytes = row.storage_ref === null
            ? decodeBase64ToBytes(String(row.data))
            : files[`assets/ai-blobs/${String(row.storage_ref).slice(3)}`];
        const sha256 = row.sha256 ?? await computeSha256Hex(bytes);
        const fileId = crypto.randomUUID();
        const ref = `fs:${fileId}.bin`;
        reserveAiFile(live, ref);
        try {
            await blobs.write(fileId, bytes, true);
        } catch (error) {
            // A partial exclusive write also belongs to the rollback journal.
            if ((error as NodeJS.ErrnoException).code !== "EEXIST") installed.push(ref);
            throw error;
        }
        installed.push(ref);
        update.run(ref, sha256, id);
    }
}

// Only called on private copies. The running instance may have sent even a
// queued request after this snapshot; ordinary crash recovery is not safe here.
export function freezeBackupTasks(db: DatabaseSync, now: number) {
    const tasks = db
        .prepare(`SELECT id,user_id,conversation_id,
            CASE WHEN kind IN ('image-generation','image-editing') THEN payload_json END AS image_request
            FROM ai_tasks WHERE status IN ('queued','running','cancel_requested')`)
        .all();
    const freeze = db.prepare(`UPDATE ai_tasks SET status=CASE
        WHEN ? THEN 'unknown'
        WHEN EXISTS(SELECT 1 FROM ai_task_attempts WHERE task_id=ai_tasks.id AND status='settled') THEN 'partial'
        ELSE 'cancelled' END,
        terminal_at=coalesce(terminal_at,?),generation=generation+1,seq=seq+1,reason='备份任务已停止，请核对上游结果后再发起新请求'
        WHERE id=?`);
    db.exec("BEGIN");
    for (const task of tasks) {
        const id = String(task.id);
        freeze.run(Number(abandon(db, id)), now, id);
        if (task.image_request && task.conversation_id) {
            const userId = String(task.user_id);
            if (discardEmptyImageConversation(db, userId, id)) continue;
            const request: ImageRequest = JSON.parse(String(task.image_request));
            if ((request.conversationId ?? id) === task.conversation_id)
                finishImageTurn(db, { taskId: id, userId }, request, now, "backup");
        }
    }
    const interrupted = db
        .prepare("UPDATE ai_messages SET status='interrupted' WHERE status='streaming'")
        .run();
    db.exec("COMMIT");
    return tasks.length > 0 || interrupted.changes > 0;
}

export function prepareAiBackup(db: DatabaseSync, now: number) {
    db.exec("PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON");
    freezeBackupTasks(db, now);
    expire(db, now);
    // A first request may not yet have created its conversation. Once bound,
    // the current history setting wins over the original request (explicit save).
    db.exec(`BEGIN;
        CREATE TEMP TABLE private_tasks(id TEXT PRIMARY KEY);
        INSERT INTO private_tasks SELECT id FROM ai_tasks WHERE
            conversation_id IN (SELECT id FROM ai_conversations WHERE history_enabled=0)
            OR (conversation_id IS NULL AND CASE WHEN json_valid(payload_json)
                THEN json_extract(payload_json,'$.historyEnabled')=0 END);
        DELETE FROM ai_cost_consents;
        DELETE FROM ai_research WHERE task_id IN private_tasks;`);
    for (const task of db.prepare("SELECT id FROM private_tasks").iterate()) redact(db, String(task.id));
    db.exec(`DROP TABLE private_tasks;
        DELETE FROM ai_conversations WHERE history_enabled=0 OR temporary_delete_pending=1 OR deleted_at IS NOT NULL;
        DELETE FROM ai_blobs WHERE state IN ('pending','deleting')
            AND NOT EXISTS(SELECT 1 FROM ai_asset_holds WHERE asset_id=ai_blobs.id);
        DELETE FROM ai_asset_deletions;
        COMMIT`);
    // All tasks are terminal on this private copy. Reads still parse the
    // request (including attachment-only questions); keep the shape and the
    // original idempotency hash, not the provider's image input bytes.
    const compact = db.prepare("UPDATE ai_tasks SET payload_json=? WHERE id=?");
    for (const row of db.prepare(`SELECT id,payload_json FROM ai_tasks
        WHERE kind='chat' AND CASE WHEN json_valid(payload_json)
            THEN json_array_length(payload_json,'$.attachments')>0 END`).iterate()) {
        const payload = JSON.parse(String(row.payload_json));
        let changed = false;
        for (const part of payload.attachments) {
            if (part?.type !== "image" || !part.data) continue;
            part.data = "";
            changed = true;
        }
        if (changed) compact.run(JSON.stringify(payload), row.id);
    }
    // History can be disabled after indexing. FTS tombstones and free pages
    // must not carry old terms or the original task payload into the zip.
    db.exec("INSERT INTO ai_search_fts(ai_search_fts) VALUES('rebuild'); VACUUM");
}
