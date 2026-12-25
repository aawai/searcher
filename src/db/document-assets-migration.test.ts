import { test } from "vitest";
import { assertEquals, assertThrows } from "@std/assert";
import {
    applyMigrations,
    seedRawUsers,
    withMigrationStore,
    withNative,
} from "./migration-test-helpers.ts";

const TAG = "0052_cheerful_scarlet_spider";

test("document_assets migration preserves legacy sqlite image rows, defaults kind to image, and allows nullable data for fs files", async () => {
    await withMigrationStore(TAG, async ({ store, target }) => {
        await seedRawUsers(store, ["u1"]);
        await withNative(store, (native) => {
            native.exec(`
                INSERT INTO documents (id, user_id, title, current_body, created_at, updated_at)
                VALUES ('d1', 'u1', 'Legacy Note', '![a](asset://img-1)', 10, 20);
                INSERT INTO document_assets (
                    id, document_id, user_id, mime_type, byte_size, sha256,
                    original_name, storage_ref, data, created_at
                ) VALUES (
                    'img-1', 'd1', 'u1', 'image/png', 4, 'abc',
                    'legacy.png', 'sqlite:img-1', X'89504E47', 15
                );
            `);
        });

        await applyMigrations(store, [target]);

        await withNative(store, (native) => {
            const rows = native.prepare(
                "SELECT id, kind, mime_type, byte_size, storage_ref, hex(data) AS hex_data, original_name FROM document_assets ORDER BY id",
            ).all();
            assertEquals(rows, [{
                id: "img-1",
                kind: "image",
                mime_type: "image/png",
                byte_size: 4,
                storage_ref: "sqlite:img-1",
                hex_data: "89504E47",
                original_name: "legacy.png",
            }]);

            // New fs-backed file rows with NULL data and >10MB size succeed
            native.exec(`
                INSERT INTO document_assets (
                    id, document_id, user_id, kind, mime_type, byte_size, sha256,
                    original_name, storage_ref, data, created_at
                ) VALUES (
                    'file-1', 'd1', 'u1', 'file', 'application/pdf', 26214400, 'def',
                    'report.pdf', 'fs:file-1.bin', NULL, 30
                );
            `);

            // Invalid kind rejected
            assertThrows(() =>
                native.exec(`
                    INSERT INTO document_assets (
                        id, document_id, user_id, kind, mime_type, byte_size, sha256,
                        original_name, storage_ref, data, created_at
                    ) VALUES (
                        'bad-kind', 'd1', 'u1', 'video', 'video/mp4', 100, 'x',
                        'v.mp4', 'fs:bad.bin', NULL, 31
                    );
                `)
            );

            // Empty mime_type rejected
            assertThrows(() =>
                native.exec(`
                    INSERT INTO document_assets (
                        id, document_id, user_id, kind, mime_type, byte_size, sha256,
                        original_name, storage_ref, data, created_at
                    ) VALUES (
                        'bad-mime', 'd1', 'u1', 'file', '   ', 100, 'x',
                        'a.bin', 'fs:bad2.bin', NULL, 32
                    );
                `)
            );

            // Oversized (>25 MiB) rejected
            assertThrows(() =>
                native.exec(`
                    INSERT INTO document_assets (
                        id, document_id, user_id, kind, mime_type, byte_size, sha256,
                        original_name, storage_ref, data, created_at
                    ) VALUES (
                        'too-big', 'd1', 'u1', 'file', 'application/pdf', 26214401, 'x',
                        'big.pdf', 'fs:big.bin', NULL, 33
                    );
                `)
            );
        });
    });
});

const DROP_DATA_TAG = "0053_yellow_captain_flint";

test("document_assets 0053 migration drops data column, deletes legacy sqlite rows, preserves fs rows, and enforces fs: CHECK", async () => {
    await withMigrationStore(DROP_DATA_TAG, async ({ store, target }) => {
        await seedRawUsers(store, ["u1"]);
        await withNative(store, (native) => {
            native.exec(`
                INSERT INTO documents (id, user_id, title, current_body, created_at, updated_at)
                VALUES ('d1', 'u1', 'Mixed Note', '', 10, 20);
                INSERT INTO document_assets (
                    id, document_id, user_id, kind, mime_type, byte_size, sha256,
                    original_name, storage_ref, data, created_at
                ) VALUES (
                    'legacy-1', 'd1', 'u1', 'image', 'image/png', 4, 'aaa',
                    'old.png', 'sqlite:legacy-1', X'89504E47', 15
                );
                INSERT INTO document_assets (
                    id, document_id, user_id, kind, mime_type, byte_size, sha256,
                    original_name, storage_ref, data, created_at
                ) VALUES (
                    'fs-1', 'd1', 'u1', 'file', 'application/yaml', 120, 'bbb',
                    'clash.yaml', 'fs:fs-1.bin', NULL, 25
                );
            `);
        });

        await applyMigrations(store, [target]);

        await withNative(store, (native) => {
            const cols = (native.prepare(
                "PRAGMA table_info(document_assets)",
            ).all() as Array<{ name: string }>).map((c) => c.name);
            assertEquals(cols.includes("data"), false);

            const rows = native.prepare(
                "SELECT id, kind, storage_ref, original_name FROM document_assets ORDER BY id",
            ).all();
            assertEquals(rows, [{
                id: "fs-1",
                kind: "file",
                storage_ref: "fs:fs-1.bin",
                original_name: "clash.yaml",
            }]);

            assertThrows(() =>
                native.exec(`
                    INSERT INTO document_assets (
                        id, document_id, user_id, kind, mime_type, byte_size, sha256,
                        original_name, storage_ref, created_at
                    ) VALUES (
                        'bad-ref', 'd1', 'u1', 'image', 'image/png', 4, 'ccc',
                        'x.png', 'sqlite:bad-ref', 30
                    );
                `)
            );
        });
    });
});
