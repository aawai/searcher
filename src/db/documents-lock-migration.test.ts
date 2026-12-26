import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    applyMigrations,
    seedRawUsers,
    withMigrationStore,
    withNative,
} from "./migration-test-helpers.ts";

const TAG = "0061_massive_smasher";

function queryFts(
    native: {
        prepare: (sql: string) => { all: (...params: string[]) => unknown[] };
    },
    term: string,
): string[] {
    const rows = native.prepare(
        `SELECT m.document_id AS id
         FROM documents_fts
         JOIN document_fts_map m ON m.fts_rowid = documents_fts.rowid
         WHERE documents_fts MATCH ?
         ORDER BY m.document_id`,
    ).all(term) as Array<{ id: string }>;
    return rows.map((r) => r.id);
}

test("migration 0061 adds user_document_locks, documents.is_locked, and excludes locked bodies from documents_fts", async () => {
    await withMigrationStore(TAG, async ({ store, target }) => {
        await seedRawUsers(store, ["u1"]);
        await withNative(store, (native) => {
            native.exec(`
                INSERT INTO documents (id, user_id, title, display_title, snippet, meta_synced, kind, open_task_count, total_task_count, current_body, current_version, is_favorite, is_home_fixed, home_sort_order, sort_order, created_at, updated_at)
                VALUES ('d1', 'u1', '存量文档', '存量文档', '旧正文', 1, 'doc', 0, 0, '旧正文searchable', 1, 0, 0, 0, 0, 1000, 1000);
            `);
        });

        await applyMigrations(store, [target]);

        await withNative(store, (native) => {
            assertEquals(
                native.prepare(
                    "SELECT is_locked, locked_at FROM documents WHERE id = 'd1'",
                ).all(),
                [{ is_locked: 0, locked_at: null }],
            );

            // Insert a locked document directly: title stays searchable, encrypted body does not.
            native.exec(`
                INSERT INTO documents (id, user_id, title, display_title, snippet, meta_synced, kind, open_task_count, total_task_count, current_body, current_version, is_favorite, is_home_fixed, home_sort_order, is_locked, locked_at, sort_order, created_at, updated_at)
                VALUES ('d2', 'u1', '私密账单', '私密账单', '', 1, 'doc', 0, 0, 'v1:deadbeef:secretciphertext999', 1, 0, 0, 0, 1, 2000, 1, 2000, 2000);
            `);
            assertEquals(queryFts(native, '"私密账单"'), ["d2"]);
            assertEquals(queryFts(native, '"secretciphertext999"'), []);
            assertEquals(queryFts(native, '"deadbeef"'), []);

            // Lock an existing document: body is dropped from FTS while title remains.
            native.exec(
                `UPDATE documents SET is_locked = 1, current_body = 'v1:cafebabe:encryptedlegacy' WHERE id = 'd1'`,
            );
            assertEquals(queryFts(native, '"存量文档"'), ["d1"]);
            assertEquals(queryFts(native, '"旧正文searchable"'), []);
            assertEquals(queryFts(native, '"encryptedlegacy"'), []);

            // Unlock document: plaintext body becomes searchable again.
            native.exec(
                `UPDATE documents SET is_locked = 0, current_body = '还原后的明文内容' WHERE id = 'd1'`,
            );
            assertEquals(queryFts(native, '"还原后的明文内容"'), ["d1"]);
        });
    });
});
