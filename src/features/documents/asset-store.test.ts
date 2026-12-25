import { test } from "vitest";
import { assertEquals, assertRejects } from "@std/assert";
import { withTempDir } from "../../testing/helpers.ts";
import {
    backfillLegacySqliteDocumentAssets,
    DocumentAssetStore,
    parseDocumentAssetFsFilename,
} from "./asset-store.ts";
import {
    applyMigrations,
    seedRawUsers,
    withMigrationStore,
    withNative,
} from "../../db/migration-test-helpers.ts";

test("parseDocumentAssetFsFilename strictly rejects traversal and invalid refs", () => {
    assertEquals(
        parseDocumentAssetFsFilename("fs:abc-123_DEF.bin"),
        "abc-123_DEF.bin",
    );
    assertEquals(parseDocumentAssetFsFilename("sqlite:abc"), null);
    assertEquals(parseDocumentAssetFsFilename("fs:../secret.bin"), null);
    assertEquals(parseDocumentAssetFsFilename("fs:dir/file.bin"), null);
    assertEquals(parseDocumentAssetFsFilename("fs:file.png"), null);
    assertEquals(parseDocumentAssetFsFilename("fs:.bin"), null);
});

test("DocumentAssetStore: disk write, readBytes, openStream, remove round-trip", async () => {
    await withTempDir("searcher-doc-assets-", async (dir) => {
        const store = new DocumentAssetStore(dir);
        const payload = new TextEncoder().encode("hello pdf bytes");

        const ref = await store.write("asset-1", payload);
        assertEquals(ref, "fs:asset-1.bin");

        const read = await store.readBytes(ref);
        assertEquals(read, payload);

        const streamRes = await store.openStream(ref);
        assertEquals(streamRes?.size, payload.byteLength);
        const streamed = new Uint8Array(
            await new Response(streamRes!.stream).arrayBuffer(),
        );
        assertEquals(streamed, payload);

        await store.remove(ref);
        assertEquals(await store.readBytes(ref), null);
        assertEquals(await store.openStream(ref), null);
        // Removing again is idempotent
        await store.remove(ref);

        await assertRejects(() => store.write("../escape", payload));
    });
});

test("DocumentAssetStore: memory mode round-trip without filesystem access", async () => {
    const store = new DocumentAssetStore(":memory:");
    const payload = new Uint8Array([1, 2, 3, 4, 5]);
    const ref = await store.write("mem_1", payload);
    assertEquals(ref, "fs:mem_1.bin");
    assertEquals(store.isMemory, true);

    const read = await store.readBytes(ref);
    assertEquals(read, payload);
    // Mutating returned buffer does not corrupt stored bytes
    read![0] = 99;
    assertEquals((await store.readBytes(ref))![0], 1);

    const streamRes = await store.openStream(ref);
    assertEquals(streamRes?.size, 5);
    const streamed = new Uint8Array(
        await new Response(streamRes!.stream).arrayBuffer(),
    );
    assertEquals(streamed, payload);

    await store.remove(ref);
    assertEquals(await store.readBytes(ref), null);
});

test("backfillLegacySqliteDocumentAssets migrates legacy SQLite BLOB rows to disk before 0053 drops data column", async () => {
    await withTempDir("searcher-doc-backfill-", async (dir) => {
        const assetStore = new DocumentAssetStore(dir);
        await withMigrationStore(
            "0053_yellow_captain_flint",
            async ({ store, target }) => {
                await seedRawUsers(store, ["u1"]);
                await withNative(store, (native) => {
                    native.exec(`
                        INSERT INTO documents (id, user_id, title, current_body, created_at, updated_at)
                        VALUES ('d1', 'u1', 'Old Note', '![a](asset://legacy-img)', 10, 20);
                        INSERT INTO document_assets (
                            id, document_id, user_id, kind, mime_type, byte_size, sha256,
                            original_name, storage_ref, data, created_at
                        ) VALUES (
                            'legacy-img', 'd1', 'u1', 'image', 'image/png', 4, 'abc',
                            'old.png', 'sqlite:legacy-img', X'89504E47', 15
                        );
                    `);
                });

                const migrated = await backfillLegacySqliteDocumentAssets(
                    store,
                    assetStore,
                );
                assertEquals(migrated, 1);
                assertEquals(
                    await assetStore.readBytes("fs:legacy-img.bin"),
                    new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
                );

                await applyMigrations(store, [target]);

                await withNative(store, (native) => {
                    const rows = native.prepare(
                        "SELECT id, storage_ref FROM document_assets",
                    ).all();
                    assertEquals(rows, [{
                        id: "legacy-img",
                        storage_ref: "fs:legacy-img.bin",
                    }]);
                });

                // Idempotent after 0053 drops data column
                assertEquals(
                    await backfillLegacySqliteDocumentAssets(store, assetStore),
                    0,
                );
            },
        );
    });
});
