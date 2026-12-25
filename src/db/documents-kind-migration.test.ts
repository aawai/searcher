import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    applyMigrations,
    seedRawUsers,
    withMigrationStore,
    withNative,
} from "./migration-test-helpers.ts";

const TAG = "0054_tranquil_the_fury";

test("migration 0054 preserves legacy documents with null total_task_count and restores documents_fts triggers", async () => {
    await withMigrationStore(TAG, async ({ store, target }) => {
        await seedRawUsers(store, ["u1"]);
        await withNative(store, (native) => {
            native.exec(`
                INSERT INTO documents (id, user_id, title, current_body, current_version, is_favorite, is_home_fixed, home_sort_order, sort_order, created_at, updated_at)
                VALUES ('d1', 'u1', '旧文档', '- [ ] 待办项\n\n搜索关键词', 1, 0, 0, 0, 0, 1000, 1000);
            `);
        });

        await applyMigrations(store, [target]);

        await withNative(store, (native) => {
            assertEquals(
                native.prepare(
                    "SELECT kind, open_task_count, total_task_count, primary_command, primary_command_lang FROM documents WHERE id = 'd1'",
                ).get(),
                {
                    kind: "doc",
                    open_task_count: 0,
                    total_task_count: null,
                    primary_command: null,
                    primary_command_lang: null,
                },
            );

            // Verify FTS triggers were restored on the rebuilt table.
            native.exec(`
                INSERT INTO documents (id, user_id, title, kind, open_task_count, total_task_count, current_body, current_version, is_favorite, is_home_fixed, home_sort_order, sort_order, created_at, updated_at)
                VALUES ('d2', 'u1', '新片段', 'snippet', 0, 0, '新插入的检索内容', 1, 0, 0, 0, 1, 2000, 2000);
            `);
            assertEquals(
                native.prepare(
                    `SELECT document_id FROM documents_fts WHERE documents_fts MATCH '"新插入的检索内容"'`,
                ).all(),
                [{ document_id: "d2" }],
            );

            native.exec(
                `UPDATE documents SET current_body = '已更新的检索内容' WHERE id = 'd2'`,
            );
            assertEquals(
                native.prepare(
                    `SELECT document_id FROM documents_fts WHERE documents_fts MATCH '"已更新的检索内容"'`,
                ).all(),
                [{ document_id: "d2" }],
            );

            native.exec(`DELETE FROM documents WHERE id = 'd2'`);
            assertEquals(
                native.prepare(
                    `SELECT document_id FROM documents_fts WHERE document_id = 'd2'`,
                ).all(),
                [],
            );
        });
    });
});
