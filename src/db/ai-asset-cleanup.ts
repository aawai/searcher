import type { DatabaseSync } from "node:sqlite";
import type { DatabaseStore } from "./database.ts";
import type { AiBlobStore } from "../internal/storage/binary-asset-store.ts";

// Every new file gets a fresh physical name, including legacy migrations. Never
// reuse a name from an archive or logical id: another DB may still retry unlink.
export function reserveAiFile(db: DatabaseSync, ref: string) {
    db.prepare("INSERT INTO ai_asset_deletions(storage_ref) VALUES(?)").run(ref);
}

// A stage can span multiple store instances. The second journal key is the
// right to commit: recovery revokes it atomically before unlinking, even
// if a writer in another process is still alive.
const activeStages = new Set<string>();

export function claimAiFile(db: DatabaseSync, ref: string) {
    const result = db.prepare("DELETE FROM ai_asset_deletions WHERE storage_ref IN (?,?)")
        .run(ref, `stage:${ref}`);
    if (result.changes !== 2) throw new Error("AI file reservation lost");
}

// Caller holds the file lock. A crash before claim leaves a startup tombstone.
export async function stageAiFile(
    store: DatabaseStore,
    blobs: AiBlobStore,
    id: string,
    bytes: Uint8Array,
) {
    const ref = `fs:${id}.bin`;
    if (activeStages.has(ref)) throw new Error("AI file already staged");
    activeStages.add(ref);
    const release = () => activeStages.delete(ref);
    try {
        await store.nativeTransaction((db) => {
            reserveAiFile(db, ref);
            reserveAiFile(db, `stage:${ref}`);
        });
        try {
            await blobs.write(id, bytes, true);
        } catch (error) {
            // Failed exclusive creation never grants ownership of an existing path.
            if ((error as NodeJS.ErrnoException).code === "EEXIST")
                await store.nativeTransaction((db) => claimAiFile(db, ref));
            throw error;
        }
        return { ref, release };
    } catch (error) {
        release();
        throw error;
    }
}

// A successful claim moves the path to a durable tombstone in the same transaction.
// No serving row remains to reattach; a failed unlink or ack simply retries next sweep.
export async function collectAiAssets(
    store: DatabaseStore,
    blobs: AiBlobStore,
) {
    return await blobs.withLock(async () => {
        const paths = await store.nativeTransaction((db) => {
            const candidates = db
                .prepare(
                    `SELECT id, version FROM ai_blobs WHERE state='pending'`,
                )
                .all();
            const claim = db.prepare(
                `UPDATE ai_blobs SET state='deleting' WHERE id=? AND version=? AND state='pending' AND NOT EXISTS(SELECT 1 FROM ai_asset_holds WHERE asset_id=ai_blobs.id)`,
            );
            for (const row of candidates) claim.run(row.id, row.version);
            db.exec(
                `DELETE FROM ai_blobs WHERE state='deleting' AND NOT EXISTS(SELECT 1 FROM ai_asset_holds WHERE asset_id=ai_blobs.id)`,
            );
            const revoke = db.prepare("DELETE FROM ai_asset_deletions WHERE storage_ref=?");
            const paths: string[] = [];
            for (const row of db.prepare(
                `SELECT storage_ref FROM ai_asset_deletions d WHERE storage_ref GLOB 'fs:*'
                 AND NOT EXISTS(SELECT 1 FROM ai_blobs WHERE storage_ref=d.storage_ref)`,
            ).all()) {
                const ref = String(row.storage_ref);
                if (activeStages.has(ref)) continue;
                revoke.run(`stage:${ref}`);
                paths.push(ref);
            }
            return paths;
        });
        const done: string[] = [];
        for (const ref of paths) {
            try {
                await blobs.remove(ref);
                done.push(ref);
            } catch {
                // Leave the durable deletion record in place.
            }
        }
        if (done.length)
            await store.nativeTransaction((db) => {
                const ack = db.prepare(
                    "DELETE FROM ai_asset_deletions WHERE storage_ref=?",
                );
                for (const ref of done) ack.run(ref);
            });
        return done.length;
    });
}
