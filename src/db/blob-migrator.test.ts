import { isNotFoundError, makeTempDir } from "@internal/fs/runtime.ts";
import { copyFile, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { test } from "vitest";
import { Buffer } from "node:buffer";
import { assertEquals, assertExists, assertRejects } from "@std/assert";
import { eq } from "drizzle-orm";
import { join } from "node:path";
import { migrate } from "drizzle-orm/sqlite-proxy/migrator";
import { openDatabase } from "./database.ts";
import { migrateDatabase } from "./migrate.ts";
import { userAvatars } from "./schema.ts";
import { aiBlobs, aiConversations } from "./ai-schema.ts";
import { migrateInlineBlobsToDisk, type StatfsLike } from "./blob-migrator.ts";
import {
    AiBlobStore,
    AvatarAssetStore,
    computeSha256Hex,
    encodeBytesToBase64,
} from "../internal/storage/binary-asset-store.ts";
import { insertTestUser } from "../testing/helpers.ts";

function makeDeterministicBytes(size: number, seed: number): Uint8Array {
    const out = new Uint8Array(size);
    let state = seed >>> 0;
    for (let i = 0; i < size; i++) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        out[i] = state >>> 24;
    }
    return out;
}

async function fileSizeOrZero(path: string): Promise<number> {
    try {
        return (await stat(path)).size;
    } catch (error) {
        if (isNotFoundError(error)) return 0;
        throw error;
    }
}

test("drizzle 0057 upgrades populated pre-0057 user_avatars and ai_blobs rows and enforces CHECKs", async () => {
    const dir = await makeTempDir({ prefix: "searcher_0057_upgrade_" });
    const dbPath = join(dir, "searcher.sqlite");
    const store = openDatabase(dbPath);
    const origBytes = makeDeterministicBytes(64, 0x11);
    const dispBytes = makeDeterministicBytes(32, 0x22);
    const blobBytes = makeDeterministicBytes(96, 0x33);
    const blobDataUrl = `data:image/png;base64,${
        encodeBytesToBase64(blobBytes)
    }`;

    try {
        // Apply migrations 0000..0056 only by staging a temporary migrations folder.
        const preMigDir = join(dir, "migrations-pre-0057");
        await mkdir(join(preMigDir, "meta"), { recursive: true });
        const journal = JSON.parse(
            await readFile("./drizzle/meta/_journal.json", "utf8"),
        ) as {
            version: string;
            dialect: string;
            entries: Array<{ idx: number; tag: string }>;
        };
        const preEntries = journal.entries.filter((e) => e.idx < 57);
        await writeFile(join(preMigDir, "meta", "_journal.json"), JSON.stringify({ ...journal, entries: preEntries }), "utf8");
        for (const entry of preEntries) {
            await copyFile(
                join("./drizzle", `${entry.tag}.sql`),
                join(preMigDir, `${entry.tag}.sql`),
            );
        }
        await store.run(async (db) => {
            await migrate(db, (stmts) => {
                store.migrate(stmts);
                return Promise.resolve();
            }, { migrationsFolder: preMigDir });
        });

        await insertTestUser(store, { id: "u-pre", username: "pre_user" });
        await store.exclusiveNative((native) => {
            native.prepare(
                `INSERT INTO user_avatars (
                    user_id, avatar_id, original_mime_type, original_byte_size,
                    original_width, original_height, original_data,
                    display_mime_type, display_byte_size, display_size, display_data,
                    crop_x, crop_y, crop_size, updated_at
                ) VALUES (?, ?, 'image/png', ?, 8, 8, ?, 'image/webp', ?, 256, ?, 0, 0, 1, 1000)`,
            ).run(
                "u-pre",
                "av-pre-1",
                origBytes.byteLength,
                origBytes,
                dispBytes.byteLength,
                dispBytes,
            );
            native.prepare(
                `INSERT INTO ai_conversations (id, user_id, title, history_enabled, created_at, updated_at)
                VALUES ('c-pre', 'u-pre', 'Legacy', 1, 1000, 1000)`,
            ).run();
            native.prepare(
                `INSERT INTO ai_blobs (id, user_id, conversation_id, mime_type, data, size, created_at)
                VALUES ('blob-pre-1', 'u-pre', 'c-pre', 'image/png', ?, ?, 1000)`,
            ).run(blobDataUrl, blobBytes.byteLength);
            return Promise.resolve();
        });

        await migrateDatabase(store);

        const avatarStore = new AvatarAssetStore(join(dir, "avatars"));
        const aiBlobStore = new AiBlobStore(join(dir, "ai-blobs"));
        const res = await migrateInlineBlobsToDisk(store, {
            avatarStore,
            aiBlobStore,
        });

        assertEquals(res.migratedAvatars, 1);
        assertEquals(res.migratedAiBlobs, 1);
        assertEquals(res.vacuumed, false);
        assertEquals(res.vacuumSkippedReason, "below_threshold");
        assertEquals(res.checkpointed, true);

        const [avatarRow] = await store.run((db) =>
            db.select().from(userAvatars).where(
                eq(userAvatars.userId, "u-pre"),
            ).limit(1).all()
        );
        assertEquals(avatarRow.originalStorageRef, "fs:av-pre-1-orig.bin");
        assertEquals(avatarRow.displayStorageRef, "fs:av-pre-1-disp.bin");
        assertEquals(avatarRow.originalData, null);
        assertEquals(avatarRow.displayData, null);
        assertEquals(
            avatarRow.originalSha256,
            await computeSha256Hex(origBytes),
        );
        assertEquals(
            avatarRow.displaySha256,
            await computeSha256Hex(dispBytes),
        );
        assertEquals(
            await avatarStore.readBytes("fs:av-pre-1-orig.bin"),
            origBytes,
        );
        assertEquals(
            await avatarStore.readBytes("fs:av-pre-1-disp.bin"),
            dispBytes,
        );

        const [blobRow] = await store.run((db) =>
            db.select().from(aiBlobs).where(
                eq(aiBlobs.id, "blob-pre-1"),
            ).limit(1).all()
        );
        assertExists(blobRow.storageRef);
        assertEquals(blobRow.storageRef === "fs:blob-pre-1.bin", false);
        assertEquals(blobRow.data, null);
        assertEquals(blobRow.size, blobBytes.byteLength);
        assertEquals(blobRow.sha256, await computeSha256Hex(blobBytes));
        assertEquals(
            await aiBlobStore.readBytes(blobRow.storageRef),
            blobBytes,
        );

        const sibling = openDatabase(join(dir, "sibling.sqlite"));
        try {
            await migrateDatabase(sibling);
            // A crashed after unlink, before acknowledgement. B must not reuse
            // even an absent path named exactly like its logical legacy ID.
            const retired = await aiBlobStore.write("retired", blobBytes);
            await store.nativeTransaction((db) => db.prepare(
                "INSERT INTO ai_asset_deletions(storage_ref) VALUES(?)",
            ).run(retired));
            await aiBlobStore.remove(retired);
            await insertTestUser(sibling, { id: "sibling", username: "sibling" });
            await sibling.nativeTransaction((db) => {
                db.exec("INSERT INTO ai_conversations(id,user_id,title,created_at,updated_at) VALUES('chat','sibling','chat',1,1)");
                db.prepare("INSERT INTO ai_blobs(id,user_id,conversation_id,mime_type,data,size,created_at) VALUES('retired','sibling','chat','image/png',?,?,1)")
                    .run(encodeBytesToBase64(blobBytes), blobBytes.length);
            });
            await migrateInlineBlobsToDisk(sibling, {
                avatarStore,
                aiBlobStore: new AiBlobStore(aiBlobStore.storageDir),
            });
            assertEquals(await aiBlobStore.readBytes(blobRow.storageRef), blobBytes);
            await migrateInlineBlobsToDisk(store, { avatarStore, aiBlobStore });
            const [other] = await sibling.read((db) => db.select().from(aiBlobs).all());
            assertExists(other.storageRef);
            assertEquals(await aiBlobStore.readBytes(other.storageRef), blobBytes);
        } finally {
            await sibling.close();
        }

        // CHECK constraint must reject rows with both ref and inline data NULL.
        await assertRejects(() =>
            store.run((db) =>
                db.insert(aiBlobs).values({
                    id: "bad-blob",
                    userId: "u-pre",
                    conversationId: "c-pre",
                    mimeType: "image/png",
                    storageRef: null,
                    data: null,
                    size: 10,
                    createdAt: 1000,
                }).run()
            )
        );
    } finally {
        await store.close();
        await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
});

test("migrateInlineBlobsToDisk supports partial crash recovery and idempotent re-runs", async () => {
    const dir = await makeTempDir({ prefix: "searcher_blob_resume_" });
    const dbPath = join(dir, "searcher.sqlite");
    const store = openDatabase(dbPath);
    const avatarStore = new AvatarAssetStore(join(dir, "avatars"));
    const aiBlobStore = new AiBlobStore(join(dir, "ai-blobs"));
    const origBytes = makeDeterministicBytes(120, 0x44);
    const dispBytes = makeDeterministicBytes(80, 0x55);
    const blobBytes = makeDeterministicBytes(150, 0x66);
    const blobDataUrl = `data:image/webp;base64,${
        encodeBytesToBase64(blobBytes)
    }`;

    try {
        await migrateDatabase(store);
        await insertTestUser(store, { id: "u1", username: "resume_user" });
        const origSha = await computeSha256Hex(origBytes);
        await avatarStore.write("av-half-orig", origBytes);
        // Simulate crash where original half finished and display half is still inline,
        // and ai_blob file was written on disk before DB commit.
        await aiBlobStore.write("blob-crashed", blobBytes);

        await store.run(async (db) => {
            await db.insert(userAvatars).values({
                userId: "u1",
                avatarId: "av-half",
                originalMimeType: "image/png",
                originalByteSize: origBytes.byteLength,
                originalWidth: 10,
                originalHeight: 10,
                originalStorageRef: "fs:av-half-orig.bin",
                originalSha256: origSha,
                originalData: null,
                displayMimeType: "image/webp",
                displayByteSize: dispBytes.byteLength,
                displaySize: 256,
                displayStorageRef: null,
                displaySha256: null,
                displayData: Buffer.from(dispBytes),
                cropX: 0,
                cropY: 0,
                cropSize: 1,
                updatedAt: 1000,
            }).run();
            await db.insert(aiConversations).values({
                id: "c1",
                userId: "u1",
                title: "Crash Resume",
                createdAt: 1000,
                updatedAt: 1000,
            }).run();
            await db.insert(aiBlobs).values({
                id: "blob-crashed",
                userId: "u1",
                conversationId: "c1",
                mimeType: "image/webp",
                storageRef: null,
                sha256: null,
                data: blobDataUrl,
                size: blobBytes.byteLength + 1,
                createdAt: 1000,
            }).run();
        });

        const first = await migrateInlineBlobsToDisk(store, {
            avatarStore,
            aiBlobStore,
        });
        assertEquals(first.migratedAvatars, 1);
        assertEquals(first.migratedAiBlobs, 1);

        const [avatarRow] = await store.run((db) =>
            db.select().from(userAvatars).where(eq(userAvatars.userId, "u1"))
                .limit(1).all()
        );
        assertEquals(avatarRow.originalStorageRef, "fs:av-half-orig.bin");
        assertEquals(avatarRow.originalSha256, origSha);
        assertEquals(avatarRow.displayStorageRef, "fs:av-half-disp.bin");
        assertEquals(avatarRow.displayData, null);
        assertEquals(
            await avatarStore.readBytes("fs:av-half-disp.bin"),
            dispBytes,
        );

        const [blobRow] = await store.run((db) =>
            db.select().from(aiBlobs).where(eq(aiBlobs.id, "blob-crashed"))
                .limit(1).all()
        );
        assertEquals(blobRow.size, blobBytes.byteLength);
        assertEquals(blobRow.state, "ready");
        assertExists(blobRow.storageRef);
        assertEquals(blobRow.storageRef === "fs:blob-crashed.bin", false);
        assertEquals(await aiBlobStore.readBytes(blobRow.storageRef), blobBytes);
        assertEquals(blobRow.data, null);
        assertEquals(
            await aiBlobStore.readBytes("fs:blob-crashed.bin"),
            blobBytes,
        );

        // Second run is a pure no-op.
        const second = await migrateInlineBlobsToDisk(store, {
            avatarStore,
            aiBlobStore,
        });
        assertEquals(second.migratedAvatars, 0);
        assertEquals(second.migratedAiBlobs, 0);
        assertEquals(second.totalFreedBytes, 0);
        assertEquals(second.vacuumed, false);
        assertEquals(second.vacuumSkippedReason, "nothing_freed");
    } finally {
        await store.close();
        await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
});

test("migrateInlineBlobsToDisk VACUUMs and shrinks SQLite file when freed bytes exceed 5 MiB", async () => {
    const dir = await makeTempDir({ prefix: "searcher_blob_vacuum_" });
    const dbPath = join(dir, "searcher.sqlite");
    const store = openDatabase(dbPath);
    const avatarStore = new AvatarAssetStore(join(dir, "avatars"));
    const aiBlobStore = new AiBlobStore(join(dir, "ai-blobs"));
    // ~4.5 MiB binary -> ~6 MiB base64 data URL (> 5 MiB threshold).
    const rawBytes = makeDeterministicBytes(
        Math.floor(4.5 * 1024 * 1024),
        0x77,
    );
    const dataUrl = `data:image/png;base64,${encodeBytesToBase64(rawBytes)}`;

    try {
        await migrateDatabase(store);
        await insertTestUser(store, { id: "u1", username: "vac_user" });
        await store.run(async (db) => {
            await db.insert(aiConversations).values({
                id: "c1",
                userId: "u1",
                title: "Big Blob",
                createdAt: 1000,
                updatedAt: 1000,
            }).run();
            await db.insert(aiBlobs).values({
                id: "blob-big",
                userId: "u1",
                conversationId: "c1",
                mimeType: "image/png",
                storageRef: null,
                sha256: null,
                data: dataUrl,
                size: rawBytes.byteLength,
                createdAt: 1000,
            }).run();
        });
        await store.exclusiveNative((native) => {
            native.exec("PRAGMA wal_checkpoint(TRUNCATE)");
            return Promise.resolve();
        });
        const beforeBytes = await fileSizeOrZero(dbPath) +
            await fileSizeOrZero(`${dbPath}-wal`);

        const result = await migrateInlineBlobsToDisk(store, {
            avatarStore,
            aiBlobStore,
            statfs: (): StatfsLike => ({ bavail: 100_000n, bsize: 4096n }),
        });

        const afterBytes = await fileSizeOrZero(dbPath) +
            await fileSizeOrZero(`${dbPath}-wal`);
        assertEquals(result.migratedAiBlobs, 1);
        assertEquals(result.vacuumed, true);
        assertEquals(result.checkpointed, true);
        assertEquals(result.vacuumSkippedReason, undefined);
        const [blob] = await store.read((db) => db.select().from(aiBlobs).all());
        assertExists(blob.storageRef);
        assertEquals(await aiBlobStore.readBytes(blob.storageRef), rawBytes);
        assertEquals(
            afterBytes < beforeBytes / 2,
            true,
            `Expected SQLite+WAL to shrink substantially: before=${beforeBytes}, after=${afterBytes}`,
        );
    } finally {
        await store.close();
        await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
});

test("migrateInlineBlobsToDisk degrades cleanly to checkpoint on insufficient disk space or statfs throw", async () => {
    const dir = await makeTempDir({ prefix: "searcher_blob_guard_" });
    const dbPath = join(dir, "searcher.sqlite");
    const store = openDatabase(dbPath);
    const avatarStore = new AvatarAssetStore(join(dir, "avatars"));
    const aiBlobStore = new AiBlobStore(join(dir, "ai-blobs"));

    try {
        await migrateDatabase(store);
        const lowSpace = await migrateInlineBlobsToDisk(store, {
            avatarStore,
            aiBlobStore,
            extraFreedBytes: 6 * 1024 * 1024,
            statfs: () => ({ bavail: 1, bsize: 4096 }),
        });
        assertEquals(lowSpace.vacuumed, false);
        assertEquals(lowSpace.checkpointed, true);
        assertEquals(lowSpace.vacuumSkippedReason, "insufficient_disk_space");

        const statfsError = await migrateInlineBlobsToDisk(store, {
            avatarStore,
            aiBlobStore,
            extraFreedBytes: 6 * 1024 * 1024,
            statfs: () => {
                throw new Error("ENOTSUP");
            },
        });
        assertEquals(statfsError.vacuumed, false);
        assertEquals(statfsError.checkpointed, true);
        assertEquals(statfsError.vacuumSkippedReason, "statfs_failed");
    } finally {
        await store.close();
        await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
});

test("migrateInlineBlobsToDisk skips disk write errors and keeps inline data intact", async () => {
    const dir = await makeTempDir({ prefix: "searcher_blob_sha_" });
    const dbPath = join(dir, "searcher.sqlite");
    const store = openDatabase(dbPath);
    const avatarStore = new AvatarAssetStore(join(dir, "avatars"));
    const rawBytes = makeDeterministicBytes(64, 0x88);
    const dataUrl = `data:image/png;base64,${encodeBytesToBase64(rawBytes)}`;

    class CorruptReadbackAiBlobStore extends AiBlobStore {
        override readBytes(
            _storageRef: string,
        ): Promise<Uint8Array<ArrayBuffer> | null> {
            return Promise.resolve(new Uint8Array([0, 1, 2, 3]));
        }
    }

    try {
        await migrateDatabase(store);
        await insertTestUser(store, { id: "u1", username: "sha_user" });
        await store.run(async (db) => {
            await db.insert(aiConversations).values({
                id: "c1",
                userId: "u1",
                title: "Corrupt Test",
                createdAt: 1000,
                updatedAt: 1000,
            }).run();
            await db.insert(aiBlobs).values({
                id: "blob-corrupt",
                userId: "u1",
                conversationId: "c1",
                mimeType: "image/png",
                storageRef: null,
                sha256: null,
                data: dataUrl,
                size: rawBytes.byteLength,
                createdAt: 1000,
            }).run();
        });

        await assertRejects(
            () =>
                migrateInlineBlobsToDisk(store, {
                    avatarStore,
                    aiBlobStore: new CorruptReadbackAiBlobStore(
                        join(dir, "ai-blobs"),
                    ),
                }),
            Error,
            "SHA-256 mismatch",
        );

        // Inline data must remain intact when verification fails.
        const [row] = await store.run((db) =>
            db.select().from(aiBlobs).where(eq(aiBlobs.id, "blob-corrupt"))
                .limit(1).all()
        );
        assertEquals(row.storageRef, null);
        assertEquals(row.data, dataUrl);
    } finally {
        await store.close();
        await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
});
