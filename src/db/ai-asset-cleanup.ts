import { mkdirSync, realpathSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { DatabaseStore } from "./database.ts";
import type { AiBlobStore } from "../internal/storage/binary-asset-store.ts";

// Every new file gets a fresh physical name, including legacy migrations. Never
// reuse a name from an archive or logical id: another DB may still retry unlink.
export function reserveAiFile(db: DatabaseSync, ref: string) {
    db.prepare("INSERT INTO ai_asset_deletions(storage_ref) VALUES(?)").run(ref);
}

const memoryLocks = new WeakMap<DatabaseStore, number>();

// Keep the mutex outside both the replaced database and the asset payloads.
// SQLite releases its OS locks on process death. No application transaction
// spans file I/O; concurrent stages can share the read lock.
function lockFiles(store: DatabaseStore, blobs: AiBlobStore, mode: "stage" | "restore" | "sweep") {
    if (blobs.isMemory) {
        // Multi-attachment requests nest stages. Positive counts are shared
        // stages; an exclusive restore or sweep owns the negative sentinel.
        const current = memoryLocks.get(store) ?? 0;
        if (current < 0 || (current > 0 && mode !== "stage")) {
            if (mode === "sweep") return null;
            throw new Error("AI asset files are busy");
        }
        memoryLocks.set(store, mode === "stage" ? current + 1 : -1);
        return () => {
            const count = memoryLocks.get(store)!;
            if (count > 1) memoryLocks.set(store, count - 1);
            else memoryLocks.delete(store);
        };
    }
    mkdirSync(blobs.storageDir, { recursive: true });
    const mutex = new DatabaseSync(`${realpathSync(blobs.storageDir)}.custody.sqlite`);
    try {
        mutex.exec(mode === "stage"
            ? "BEGIN; SELECT count(*) FROM sqlite_schema"
            : "BEGIN EXCLUSIVE");
        if (!store.isCurrentFile()) {
            if (mode !== "sweep") throw new Error("AI asset database was replaced");
            mutex.close();
            return null;
        }
        return () => mutex.close();
    } catch (error) {
        mutex.close();
        // A sweep is opportunistic: never block an active writer or restore.
        if (mode === "sweep" && error instanceof Error && "errcode" in error && error.errcode === 5)
            return null;
        throw error;
    }
}

export async function withAiRestoreLock<T>(
    store: DatabaseStore,
    blobs: AiBlobStore,
    restore: () => Promise<T>,
) {
    const release = lockFiles(store, blobs, "restore")!;
    try {
        return await restore();
    } finally {
        release();
    }
}

// Revoke any remaining commit ticket and re-journal late writes, even when
// recovery already acknowledged an absent file. A committed row wins.
export async function discardAiStage(store: DatabaseStore, blobs: AiBlobStore, ref: string) {
    const discard = await store.nativeTransaction((db) => {
        if (db.prepare("SELECT 1 FROM ai_blobs WHERE storage_ref=?").get(ref)) return false;
        db.prepare("DELETE FROM ai_asset_deletions WHERE storage_ref=?").run(`stage:${ref}`);
        db.prepare("INSERT OR IGNORE INTO ai_asset_deletions(storage_ref) VALUES(?)").run(ref);
        return true;
    });
    if (discard) await blobs.remove(ref).catch(() => {});
}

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
    const release = lockFiles(store, blobs, "stage")!;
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
            else await discardAiStage(store, blobs, ref);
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
        const release = lockFiles(store, blobs, "sweep");
        if (!release) return 0;
        try {
            return await sweepAiAssets(store, blobs);
        } finally {
            release();
        }
    });
}

async function sweepAiAssets(store: DatabaseStore, blobs: AiBlobStore) {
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
}
