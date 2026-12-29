import { readdir } from "node:fs/promises";
import { expect, test } from "vitest";
import { unzipSync } from "fflate";
import { migrateInlineBlobsToDisk } from "../../db/blob-migrator.ts";
import { withTempDir, withTestStore, insertTestUser } from "../../testing/helpers.ts";
import { type DatabaseStore, openDatabase } from "../../db/database.ts";
import {
    AiBlobStore,
    AvatarAssetStore,
} from "../../internal/storage/binary-asset-store.ts";
import { PortabilityService } from "../portability/service.ts";
import { ActiveStreamTracker } from "./active-stream-tracker.ts";
import {
    collectAiAssets,
    holdAsset,
    insertAsset,
    readAiAsset,
    readAiAssetMeta,
    releaseAsset,
    restoreAssetHold,
    withStagedAsset,
} from "./asset-service.ts";
import { AiTemporaryLeaseService } from "./temporary-lease-service.ts";
import {
    ADMIN_USER,
    PNG_1X1_BYTES,
    PNG_1X1_DATA_URL,
    SECOND_USER,
    TEST_USER,
    withAiTestStore,
} from "./test-helpers.ts";
import { readLimits, updateLimits } from "./usage-ledger.ts";

const owner = TEST_USER.id;
const chat = { kind: "conversation", id: "chat" } as const;
const saved = { kind: "saved", id: "saved-copy" } as const;

async function seed(
    store: DatabaseStore,
    blobs: AiBlobStore,
    temporary = false,
) {
    await store.nativeTransaction((db) =>
        db
            .prepare(
                `INSERT INTO ai_conversations(id,user_id,title,history_enabled,created_at,updated_at) VALUES('chat',?,'chat',?,1,1)`,
            )
            .run(owner, Number(!temporary)),
    );
    const leases = new AiTemporaryLeaseService({
        store,
        now: Date.now,
        activeStreams: new ActiveStreamTracker(),
        getAiBlobs: () => blobs,
    });
    const lease = temporary
        ? await leases.acquireTemporaryLease(owner, chat.id)
        : null;
    const id = await withStagedAsset(
        store,
        blobs,
        PNG_1X1_BYTES,
        "image/png",
        (asset) =>
            store.nativeTransaction((db) => {
                insertAsset(db, owner, asset, chat);
                return asset.id;
            }),
    );
    return { leases, lease, id };
}

for (const saveFirst of [true, false])
    test(`temporary expiry is serialized with independent save (save first: ${saveFirst})`, async () => {
        await withAiTestStore(async (store) => {
            const blobs = new AiBlobStore(":memory:");
            const { id, leases, lease } = await seed(store, blobs, true);
            const save = () =>
                store.nativeTransaction((db) =>
                    holdAsset(db, owner, id, saved, chat),
                );
            const expire = () =>
                leases.purgeTemporaryConversation(owner, chat.id, lease!.id);
            const results = await Promise.allSettled(
                saveFirst ? [save(), expire()] : [expire(), save()],
            );
            expect(results[saveFirst ? 1 : 0].status).toBe("fulfilled");
            expect(results[saveFirst ? 0 : 1].status).toBe(
                saveFirst ? "fulfilled" : "rejected",
            );
            expect(await readAiAssetMeta(store, owner, id)).toBeNull();
            expect(
                (await readAiAsset(store, blobs, owner, id, saved))?.bytes,
            ).toEqual(saveFirst ? PNG_1X1_BYTES : undefined);
            if (saveFirst) {
                for (const user of [ADMIN_USER, SECOND_USER]) {
                    expect(
                        await readAiAssetMeta(store, user.id, id, saved),
                    ).toBeNull();
                    await store.nativeTransaction((db) =>
                        releaseAsset(db, user.id, saved),
                    );
                }
                expect(await blobs.listFiles()).toEqual([`${id}.bin`]);
                await store.nativeTransaction((db) =>
                    releaseAsset(db, owner, saved),
                );
                await collectAiAssets(store, blobs);
            }
            expect(await blobs.listFiles()).toEqual([]);
        });
    });

test("last release can be undone only before claim; failed unlink is retried after restart", async () => {
    class BusyStore extends AiBlobStore {
        busy = true;
        override async remove(ref: string) {
            if (this.busy) throw new Error("busy");
            await super.remove(ref);
        }
    }
    await withAiTestStore(async (store) => {
        const blobs = new BusyStore(":memory:");
        const { id } = await seed(store, blobs);
        const version = await store.nativeTransaction((db) => {
            releaseAsset(db, owner, chat, id);
            return Number(
                db.prepare("SELECT version FROM ai_blobs WHERE id=?").get(id)
                    ?.version,
            );
        });
        await store.nativeTransaction((db) =>
            restoreAssetHold(db, owner, id, version, chat),
        );
        expect(await collectAiAssets(store, blobs)).toBe(0);
        expect((await readAiAsset(store, blobs, owner, id))?.bytes).toEqual(
            PNG_1X1_BYTES,
        );
        await store.nativeTransaction((db) =>
            releaseAsset(db, owner, chat, id),
        );
        await expect(
            store.nativeTransaction((db) =>
                restoreAssetHold(db, owner, id, version, chat),
            ),
        ).rejects.toMatchObject({ statusCode: 404 });
        expect(await collectAiAssets(store, blobs)).toBe(0);
        await expect(
            store.nativeTransaction((db) =>
                restoreAssetHold(db, owner, id, version + 2, chat),
            ),
        ).rejects.toMatchObject({ statusCode: 404 });
        expect(await blobs.listFiles()).toEqual([`${id}.bin`]);
        blobs.busy = false;
        await migrateInlineBlobsToDisk(store, {
            aiBlobStore: blobs,
            avatarStore: new AvatarAssetStore(":memory:"),
        });
        expect(await blobs.listFiles()).toEqual([]);
        expect(await collectAiAssets(store, blobs)).toBe(0);
    });
});

test("legacy inline and disk ids remain readable; corruption is quarantined and a recovered original is rechecked", async () => {
    await withAiTestStore(async (store) => {
        const blobs = new AiBlobStore(":memory:");
        const { id } = await seed(store, blobs);
        const migrate = () =>
            migrateInlineBlobsToDisk(store, {
                aiBlobStore: blobs,
                avatarStore: new AvatarAssetStore(":memory:"),
            });
        await blobs.write("uncommitted", PNG_1X1_BYTES);
        await store.nativeTransaction((db) => {
            db.exec("INSERT INTO ai_asset_deletions(storage_ref) VALUES('fs:uncommitted.bin')");
            db.prepare(
                `INSERT INTO ai_blobs(id,user_id,conversation_id,mime_type,data,size,created_at) VALUES('old',?,'chat','image/png',?,?,1)`,
            ).run(owner, PNG_1X1_DATA_URL, PNG_1X1_BYTES.length);
        });
        await expect(
            store.nativeTransaction((db) =>
                holdAsset(db, owner, "old", saved, chat),
            ),
        ).rejects.toMatchObject({ statusCode: 404 });
        await blobs.write(
            id,
            PNG_1X1_BYTES.map((v) => v ^ 1),
        );
        await migrate();
        expect(await readAiAssetMeta(store, owner, id)).toBeNull();
        expect((await readAiAsset(store, blobs, owner, "old"))?.bytes).toEqual(
            PNG_1X1_BYTES,
        );
        expect(await blobs.readBytes("fs:uncommitted.bin")).toBeNull();
        await store.nativeTransaction((db) =>
            holdAsset(db, owner, "old", saved, chat),
        );
        await blobs.write(id, PNG_1X1_BYTES);
        await migrate();
        expect((await readAiAsset(store, blobs, owner, id))?.bytes).toEqual(
            PNG_1X1_BYTES,
        );
        await store.nativeTransaction((db) =>
            db.prepare("DELETE FROM users WHERE id=?").run(owner),
        );
        await collectAiAssets(store, blobs);
        expect(await blobs.listFiles()).toEqual([]);
    });
});

test("storage cap applies to new bytes, not extra holders, and failed staging leaves no file", async () => {
    await withAiTestStore(async (store) => {
        const blobs = new AiBlobStore(":memory:");
        const { id } = await seed(store, blobs);
        await store.nativeTransaction((db) => {
            const scope = `user:${owner}`;
            const { limits, revision } = readLimits(db, scope);
            updateLimits(
                db,
                scope,
                { ...limits, maxStorageBytes: PNG_1X1_BYTES.length },
                revision,
            );
            holdAsset(db, owner, id, saved, chat);
        });
        await expect(
            withStagedAsset(store, blobs, PNG_1X1_BYTES, "image/png", (asset) =>
                store.nativeTransaction((db) =>
                    insertAsset(db, owner, asset, chat),
                ),
            ),
        ).rejects.toMatchObject({ statusCode: 409 });
        expect(await blobs.listFiles()).toEqual([`${id}.bin`]);
    });
});

test("a second store cannot sweep an active stage, including a post-commit exception", async () => {
    await withTempDir("stage_race_", async (dir) => {
        await withAiTestStore(async (store) => {
            const blobs = new AiBlobStore(dir);
            const other = new AiBlobStore(dir);
            let committed = "";
            await expect(withStagedAsset(store, blobs, PNG_1X1_BYTES, "image/png", async (asset) => {
                expect(await collectAiAssets(store, other)).toBe(0);
                await store.nativeTransaction((db) => insertAsset(db, owner, asset, saved));
                committed = asset.id;
                throw new Error("after commit");
            })).rejects.toThrow("after commit");
            expect((await readAiAsset(store, other, owner, committed, saved))?.bytes).toEqual(PNG_1X1_BYTES);
        });
    });
});

test("late writes after revocation retain a durable cleanup ticket even if unlink fails", async () => {
    await withTempDir("revoked_stage_", async (dir) => {
        const path = dir + "/store.sqlite";
        const blobs = new AiBlobStore(dir + "/files");
        const sibling = await blobs.write("sibling", PNG_1X1_BYTES);
        await withTestStore(async (store) => {
            await insertTestUser(store, { id: owner, username: "staging" });
            const other = openDatabase(path);
            const write = blobs.write.bind(blobs);
            blobs.remove = async () => { throw new Error("busy"); };
            try {
                for (const partial of [false, true]) {
                    blobs.write = async (id, bytes, exclusive) => {
                        // Simulate recovery by a pre-lock process before creation.
                        await other.nativeTransaction((db) => db.prepare(
                            "DELETE FROM ai_asset_deletions WHERE storage_ref IN (?,?)",
                        ).run(`fs:${id}.bin`, `stage:fs:${id}.bin`));
                        const ref = await write(id, bytes, exclusive);
                        if (partial) throw new Error("partial write");
                        return ref;
                    };
                    await expect(withStagedAsset(store, blobs, PNG_1X1_BYTES, "image/png", (asset) =>
                        store.nativeTransaction((db) => insertAsset(db, owner, asset, saved)),
                    )).rejects.toThrow(partial ? "partial write" : "reservation lost");
                }
            } finally {
                await other.close();
            }
        }, path);
        await withTestStore(async (store) => {
            const reopened = new AiBlobStore(blobs.storageDir);
            expect(await collectAiAssets(store, reopened)).toBe(2);
            expect(await reopened.listFiles()).toEqual(["sibling.bin"]);
            expect(await reopened.readBytes(sibling)).toEqual(PNG_1X1_BYTES);
        }, path);
    });
});

test("failed staging survives an unlink error and restart without touching sibling files", async () => {
    await withTempDir("stage_restart_", async (dir) => {
        const dbPath = dir + "/store.sqlite";
        const blobDir = dir + "/ai-blobs";
        const blobs = new AiBlobStore(blobDir);
        const sibling = await blobs.write("sibling", PNG_1X1_BYTES);
        await withTestStore(async (store) => {
            await insertTestUser(store, { id: owner, username: "staging" });
            await store.nativeTransaction((db) => {
                const scope = `user:${owner}`;
                const { limits, revision } = readLimits(db, scope);
                updateLimits(db, scope, { ...limits, maxStorageBytes: 1 }, revision);
            });
            const write = blobs.write.bind(blobs);
            blobs.write = async (id, bytes, exclusive) => {
                const registered = await store.nativeTransaction((db) => db.prepare(
                    "SELECT 1 FROM ai_asset_deletions WHERE storage_ref=?",
                ).get(`fs:${id}.bin`));
                expect(registered).toBeDefined();
                return write(id, bytes, exclusive);
            };
            blobs.remove = async () => { throw new Error("busy"); };
            await expect(withStagedAsset(store, blobs, PNG_1X1_BYTES, "image/png", (asset) =>
                store.nativeTransaction((db) => insertAsset(db, owner, asset, saved)),
            )).rejects.toMatchObject({ statusCode: 409 });
            expect(await blobs.listFiles()).toHaveLength(2);
        }, dbPath);
        await withTestStore(async (store) => {
            const reopened = new AiBlobStore(blobDir);
            await migrateInlineBlobsToDisk(store, {
                aiBlobStore: reopened,
                avatarStore: new AvatarAssetStore(":memory:"),
            });
            expect(await reopened.listFiles()).toEqual(["sibling.bin"]);
            expect(await readdir(blobDir)).toEqual(["sibling.bin"]);
            expect(await reopened.readBytes(sibling)).toEqual(PNG_1X1_BYTES);
        }, dbPath);
    });
});

test("portable export follows main branch holds and excludes temporary and foreign originals", async () => {
    await withAiTestStore(async (store) => {
        const blobs = new AiBlobStore(":memory:");
        const { id } = await seed(store, blobs);
        const service = new PortabilityService(
            store,
            Date.now,
            undefined,
            blobs,
        );
        await store.nativeTransaction((db) => {
            db.prepare(
                `INSERT INTO ai_messages(id,conversation_id,role,content,parts_json,created_at) VALUES('m','chat','user','hello',?,1)`,
            ).run(JSON.stringify([{ type: "attachment", id }]));
        });
        const files = async (userId: string) =>
            unzipSync(await service.exportUserDataZip(userId));
        const path = `conversations/assets/${id}.png`;
        expect((await files(owner))[path]).toEqual(PNG_1X1_BYTES);
        expect((await files(ADMIN_USER.id))[path]).toBeUndefined();
        await store.nativeTransaction((db) =>
            db.exec("UPDATE ai_conversations SET history_enabled=0"),
        );
        expect((await files(owner))[path]).toBeUndefined();
    });
});

test("discarding a message retains attachments referenced by other branches until the last removal", async () => {
    await withAiTestStore(async (store) => {
        const blobs = new AiBlobStore(":memory:");
        const { id } = await seed(store, blobs);
        await store.nativeTransaction((db) => {
            const insert = db.prepare(
                "INSERT INTO ai_messages(id,conversation_id,role,content,parts_json,created_at) VALUES(?,'chat','user','attachment',?,1)",
            );
            const parts = JSON.stringify([{ type: "attachment", id }]);
            insert.run("a", parts);
            insert.run("b", parts);
            db.exec("DELETE FROM ai_messages WHERE id='a'");
        });
        expect(await collectAiAssets(store, blobs)).toBe(0);
        expect((await readAiAsset(store, blobs, owner, id))?.bytes).toEqual(
            PNG_1X1_BYTES,
        );
        await store.nativeTransaction((db) =>
            db.exec("DELETE FROM ai_messages WHERE id='b'"),
        );
        expect(await collectAiAssets(store, blobs)).toBe(1);
        expect(await blobs.listFiles()).toEqual([]);
    });
});
