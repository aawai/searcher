import { test } from "vitest";
import { backfillDocumentMaterializedData } from "./m4-backfill.ts";
import { assertEquals } from "@std/assert";
import {
    applyMigrations,
    seedRawUsers,
    withMigrationStore,
    withNative,
} from "./migration-test-helpers.ts";

test("an existing locked note retains its ciphertext and attached files without invented provenance", async () => {
    await withMigrationStore(
        "0067_document_reliability",
        async ({ store, rest }) => {
            await seedRawUsers(store, ["owner"]);
            await withNative(store, (native) =>
                native.exec(`
            INSERT INTO document_notebooks (id, user_id, name, created_at, updated_at)
            VALUES ('folder', 'owner', '旧目录', 10, 10);
            INSERT INTO documents (id, user_id, notebook_id, current_body, current_version, is_locked, created_at, updated_at)
            VALUES ('note', 'owner', 'folder', 'encrypted-current', 2, 1, 10, 20);
            INSERT INTO document_versions (id, document_id, user_id, version, body, reason, created_at)
            VALUES ('v', 'note', 'owner', 1, 'encrypted-snapshot', 'snapshot', 10);
            INSERT INTO document_assets (id, document_id, user_id, kind, mime_type, byte_size, sha256, original_name, storage_ref, created_at)
            VALUES ('file', 'note', 'owner', 'file', 'text/plain', 1, 'old', '例证.txt', 'fs:file.bin', 10);
        `),
            );
            await applyMigrations(store, rest);
            await withNative(store, (native) => {
                const [row] = native
                    .prepare(`
                SELECT d.current_body, d.current_version, d.content_source, d.position_revision,
                    n.hierarchy_revision, v.body, v.source, v.protected, a.mounted, a.detached, a.storage_ref
                FROM documents d JOIN document_notebooks n ON d.notebook_id=n.id
                JOIN document_versions v ON v.document_id=d.id JOIN document_assets a ON a.document_id=d.id
                WHERE d.is_locked=1 AND d.user_id='owner'
            `)
                    .all();
                assertEquals(row, {
                    current_body: "encrypted-current",
                    current_version: 2,
                    content_source: null,
                    position_revision: 1,
                    hierarchy_revision: 1,
                    body: "encrypted-snapshot",
                    source: null,
                    protected: 0,
                    mounted: 1,
                    detached: 0,
                    storage_ref: "fs:file.bin",
                });
                assertEquals(
                    native.prepare("PRAGMA foreign_key_check").all(),
                    [],
                );
            });
        },
    );
});

test("migration reindexes existing stable links once without touching content or private notes", async () => {
    await withMigrationStore("0067_document_reliability", async ({ store, rest }) => {
        await seedRawUsers(store, ["owner"]);
        await withNative(store, (native) => native.exec(`
            INSERT INTO documents (id, user_id, current_body, current_version, is_locked, meta_synced, total_task_count, created_at, updated_at)
            VALUES ('source', 'owner', '[别名](/documents/target)', 7, 0, 1, 0, 10, 20),
                   ('target', 'owner', '原文', 1, 0, 1, 0, 10, 20),
                   ('private', 'owner', 'encrypted/documents/cipher', 2, 1, 1, 0, 10, 20);
        `));
        await applyMigrations(store, rest);
        assertEquals(await backfillDocumentMaterializedData(store), 1);
        assertEquals(await backfillDocumentMaterializedData(store), 0);
        await withNative(store, (native) => {
            assertEquals(native.prepare("SELECT source_document_id, target_norm, raw_target FROM document_links").all(), [
                { source_document_id: "source", target_norm: "id:target", raw_target: "target" },
            ]);
            assertEquals(native.prepare("SELECT current_body, current_version, updated_at FROM documents WHERE id='source'").get(), {
                current_body: "[别名](/documents/target)", current_version: 7, updated_at: 20,
            });
            assertEquals(native.prepare("SELECT meta_synced FROM documents WHERE id='private'").get(), { meta_synced: 1 });
        });
    });
});
