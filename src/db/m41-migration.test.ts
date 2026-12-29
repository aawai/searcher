import { makeTempDir } from "@internal/fs/runtime.ts";
import { rm } from "node:fs/promises";
import { test } from "vitest";
import { assert, assertEquals } from "@std/assert";
import { join } from "node:path";
import { type DatabaseStore, openDatabase } from "./database.ts";
import { backfillDocumentMaterializedData } from "./m4-backfill.ts";
import { migrateDatabase } from "./migrate.ts";
import {
    applyMigrations,
    withMigrationStore,
    withNative,
} from "./migration-test-helpers.ts";
import { DocumentsService } from "../features/documents/service.ts";

const M41_TAG = "0056_lively_the_call";

const EXPECTED_INDEXES = [
    "document_fts_map_document_id_unique",
    "document_links_user_target_idx",
    "document_links_source_idx",
    "document_tags_user_tag_doc_idx",
    "documents_user_list_idx",
    "documents_user_home_fixed_idx",
    "documents_user_open_tasks_idx",
    "documents_user_pending_meta_idx",
    "document_versions_doc_reason_created_idx",
    "search_history_user_created_idx",
    "user_avatars_user_avatar_idx",
    "webapps_user_live_sort_idx",
    "ai_conversations_user_hist_del_upd_idx",
    "ai_conversations_temp_user_upd_idx",
    "ai_messages_conv_created_idx",
] as const;

function matchDocumentIds(
    store: DatabaseStore,
    phrase: string,
    userId?: string,
): Promise<string[]> {
    return withNative(store, (native) => {
        const sql = userId
            ? `SELECT d.id FROM documents_fts
               JOIN document_fts_map m ON m.fts_rowid = documents_fts.rowid
               JOIN documents d ON d.id = m.document_id
               WHERE documents_fts MATCH ? AND d.user_id = ? AND d.deleted_at IS NULL
               ORDER BY d.id`
            : `SELECT m.document_id AS id FROM documents_fts
               JOIN document_fts_map m ON m.fts_rowid = documents_fts.rowid
               WHERE documents_fts MATCH ?
               ORDER BY m.document_id`;
        const rows = userId
            ? native.prepare(sql).all(`"${phrase}"`, userId)
            : native.prepare(sql).all(`"${phrase}"`);
        return rows.map((row) => String(row.id));
    });
}

function getFtsRowCount(store: DatabaseStore): Promise<{
    fts: number;
    map: number;
}> {
    return withNative(store, (native) => {
        const fts = Number(
            native.prepare("SELECT COUNT(*) AS n FROM documents_fts").all()[0]
                ?.n ?? 0,
        );
        const map = Number(
            native.prepare("SELECT COUNT(*) AS n FROM document_fts_map").all()[0]
                ?.n ?? 0,
        );
        return { fts, map };
    });
}

test("M4.1 migration upgrades pre-0056 DB, creates indexes/FTS map without content_rowid, and backfills idempotently", async () => {
    await withMigrationStore(M41_TAG, async ({ store, target }) => {
        await withNative(store, (native) => {
            native.exec(`
                INSERT INTO users (id, username, display_name, password_hash, created_at, updated_at)
                VALUES ('u1', 'u1', 'User 1', 'hash', 1, 1), ('u2', 'u2', 'User 2', 'hash', 1, 1);

                INSERT INTO documents (id, user_id, title, kind, open_task_count, total_task_count, current_body, current_version, is_favorite, is_home_fixed, home_sort_order, sort_order, deleted_at, created_at, updated_at)
                VALUES
                    ('d-live', 'u1', NULL, 'doc', 0, NULL, '# 架构总览\n\n参考 [[目标笔记]] #架构 #SQLite\n\n- [ ] 待办事项\n- [x] 已完成\n\n\`\`\`bash\ndeno task test\n\`\`\`', 1, 0, 0, 0, 0, NULL, 100, 100),
                    ('d-target', 'u1', '目标笔记', 'doc', 0, 0, '目标内容 #target', 1, 0, 0, 0, 1, NULL, 110, 110),
                    ('d-trashed', 'u1', '已删文档', 'doc', 0, NULL, '已删内容 #trash [[目标笔记]]', 1, 0, 0, 0, 2, 200, 120, 200),
                    ('d-other', 'u2', '他人文档', 'doc', 0, NULL, '他人私有内容 #secret', 1, 0, 0, 0, 0, NULL, 130, 130);
            `);
        });

        await applyMigrations(store, [target]);

        await withNative(store, (native) => {
            const indexNames = new Set(
                native.prepare(
                    "SELECT name FROM sqlite_master WHERE type = 'index'",
                ).all().map((row) => String(row.name)),
            );
            for (const expected of EXPECTED_INDEXES) {
                assert(
                    indexNames.has(expected),
                    `Missing index after 0056: ${expected}`,
                );
            }

            const ftsCreateSql = String(
                native.prepare(
                    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'documents_fts'",
                ).all()[0]?.sql ?? "",
            );
            assert(!ftsCreateSql.toLowerCase().includes("content_rowid"));
            assert(!ftsCreateSql.toLowerCase().includes("content="));
            assert(ftsCreateSql.toLowerCase().includes("tokenize='trigram'"));

            const triggerNames = native.prepare(
                "SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name",
            ).all().map((row) => String(row.name));
            assertEquals(triggerNames, [
                "document_fts_map_ad",
                "documents_ai",
                "documents_au",
                "documents_soft_delete_meta_cleanup",
            ]);
        });

        // Pre-backfill: FTS already indexes only live documents via document_fts_map.
        assertEquals(await getFtsRowCount(store), { fts: 3, map: 3 });
        assertEquals(await matchDocumentIds(store, "架构总览"), ["d-live"]);
        assertEquals(await matchDocumentIds(store, "已删内容"), []);

        const firstPass = await backfillDocumentMaterializedData(store);
        assertEquals(firstPass, 3);

        const secondPass = await backfillDocumentMaterializedData(store);
        assertEquals(secondPass, 0);

        await withNative(store, (native) => {
            const liveRow = native.prepare(
                `SELECT display_title, snippet, meta_synced, open_task_count, total_task_count, primary_command, primary_command_lang
                 FROM documents WHERE id = 'd-live'`,
            ).all()[0];
            assertEquals(liveRow, {
                display_title: "架构总览",
                snippet: "架构总览 参考 [[目标笔记]] #架构 #SQLite 待办事项 已完成 deno task test",
                meta_synced: 1,
                open_task_count: 1,
                total_task_count: 2,
                primary_command: "deno task test",
                primary_command_lang: "bash",
            });

            const trashedRow = native.prepare(
                "SELECT meta_synced, display_title FROM documents WHERE id = 'd-trashed'",
            ).all()[0];
            assertEquals(trashedRow, {
                meta_synced: 0,
                display_title: "",
            });

            const tags = native.prepare(
                "SELECT document_id, user_id, tag FROM document_tags ORDER BY document_id, tag",
            ).all();
            assertEquals(tags, [
                { document_id: "d-live", user_id: "u1", tag: "sqlite" },
                { document_id: "d-live", user_id: "u1", tag: "架构" },
                { document_id: "d-other", user_id: "u2", tag: "secret" },
                { document_id: "d-target", user_id: "u1", tag: "target" },
            ]);

            const links = native.prepare(
                "SELECT source_document_id, user_id, target_norm, raw_target FROM document_links ORDER BY source_document_id",
            ).all();
            assertEquals(links, [
                {
                    source_document_id: "d-live",
                    user_id: "u1",
                    target_norm: "目标笔记",
                    raw_target: "目标笔记",
                },
            ]);
        });
    });
});

test("M4.1 document_fts_map stays consistent across VACUUM and all lifecycle mutations including user cascade delete", async () => {
    const tempDir = await makeTempDir({ prefix: "searcher-m41-vacuum-" });
    const dbPath = join(tempDir, "test.sqlite");
    const store = openDatabase(dbPath);
    try {
        await migrateDatabase(store);
        await withNative(store, (native) => {
            native.exec(`
                INSERT INTO users (id, username, display_name, password_hash, created_at, updated_at)
                VALUES ('u1', 'u1', 'U1', 'hash', 1, 1), ('u2', 'u2', 'U2', 'hash', 1, 1);
            `);
            // Create holes in implicit rowids before VACUUM.
            for (let i = 0; i < 40; i++) {
                native.exec(
                    `INSERT INTO documents (id, user_id, title, current_body, created_at, updated_at)
                     VALUES ('churn-${i}', 'u1', '临时${i}', '临时检索内容_${i}', ${i}, ${i});`,
                );
            }
            native.exec(`DELETE FROM documents WHERE id LIKE 'churn-%' AND id NOT IN ('churn-35', 'churn-39');`);
            native.exec(`
                INSERT INTO documents (id, user_id, title, current_body, created_at, updated_at)
                VALUES
                    ('keep-1', 'u1', '真空测试甲', '跨真空保留关键词甲 #keep', 100, 100),
                    ('keep-2', 'u2', '真空测试乙', '跨真空保留关键词乙 #other', 101, 101);
            `);
        });

        const beforeMap = await withNative(store, (native) =>
            native.prepare(
                "SELECT fts_rowid, document_id FROM document_fts_map ORDER BY fts_rowid",
            ).all());
        assertEquals(await matchDocumentIds(store, "跨真空保留关键词甲", "u1"), [
            "keep-1",
        ]);
        assertEquals(await matchDocumentIds(store, "跨真空保留关键词乙", "u2"), [
            "keep-2",
        ]);

        await withNative(store, (native) => {
            native.exec("VACUUM;");
        });

        const afterMap = await withNative(store, (native) =>
            native.prepare(
                "SELECT fts_rowid, document_id FROM document_fts_map ORDER BY fts_rowid",
            ).all());
        assertEquals(afterMap, beforeMap);
        assertEquals(await matchDocumentIds(store, "跨真空保留关键词甲", "u1"), [
            "keep-1",
        ]);
        assertEquals(await matchDocumentIds(store, "跨真空保留关键词乙", "u2"), [
            "keep-2",
        ]);
        assertEquals(await matchDocumentIds(store, "临时检索内容_35", "u1"), [
            "churn-35",
        ]);

        // After VACUUM: insert, update, soft-delete, restore, hard-delete, user cascade delete.
        await withNative(store, (native) => {
            native.exec(`
                INSERT INTO documents (id, user_id, title, current_body, created_at, updated_at)
                VALUES ('post-vac', 'u1', '新文档', '真空后新增内容 #post [[目标]]', 200, 200);
                INSERT INTO document_tags (document_id, user_id, tag) VALUES ('post-vac', 'u1', 'post');
                INSERT INTO document_links (source_document_id, user_id, target_norm, raw_target) VALUES ('post-vac', 'u1', '目标', '目标');
            `);
        });
        assertEquals(await matchDocumentIds(store, "真空后新增内容", "u1"), [
            "post-vac",
        ]);

        await withNative(store, (native) => {
            native.exec(
                "UPDATE documents SET title = '已修改', current_body = '真空后更新内容' WHERE id = 'post-vac';",
            );
        });
        assertEquals(await matchDocumentIds(store, "真空后新增内容", "u1"), []);
        assertEquals(await matchDocumentIds(store, "真空后更新内容", "u1"), [
            "post-vac",
        ]);

        // Soft delete clears FTS, tags, and links via triggers.
        await withNative(store, (native) => {
            native.exec(
                "UPDATE documents SET deleted_at = 300 WHERE id = 'post-vac';",
            );
        });
        assertEquals(await matchDocumentIds(store, "真空后更新内容", "u1"), []);
        await withNative(store, (native) => {
            assertEquals(
                native.prepare(
                    "SELECT COUNT(*) AS n FROM document_tags WHERE document_id = 'post-vac'",
                ).all()[0]?.n,
                0,
            );
            assertEquals(
                native.prepare(
                    "SELECT COUNT(*) AS n FROM document_links WHERE source_document_id = 'post-vac'",
                ).all()[0]?.n,
                0,
            );
        });

        // Restore re-indexes FTS.
        await withNative(store, (native) => {
            native.exec(
                "UPDATE documents SET deleted_at = NULL WHERE id = 'post-vac';",
            );
        });
        assertEquals(await matchDocumentIds(store, "真空后更新内容", "u1"), [
            "post-vac",
        ]);

        // Hard delete removes FTS row and map row.
        await withNative(store, (native) => {
            native.exec("DELETE FROM documents WHERE id = 'post-vac';");
        });
        assertEquals(await matchDocumentIds(store, "真空后更新内容", "u1"), []);

        // User cascade delete removes all docs, FTS rows, and map rows for u1, leaving u2 intact.
        await withNative(store, (native) => {
            native.exec("DELETE FROM users WHERE id = 'u1';");
        });
        assertEquals(await getFtsRowCount(store), { fts: 1, map: 1 });
        assertEquals(await matchDocumentIds(store, "跨真空保留关键词甲"), []);
        assertEquals(await matchDocumentIds(store, "跨真空保留关键词乙", "u2"), [
            "keep-2",
        ]);
    } finally {
        await store.close();
        await rm(tempDir, { recursive: true, force: true });
    }
});

test("M4.1 DocumentsService write paths keep materialized metadata, tags, links, and FTS in sync", async () => {
    const store = openDatabase(":memory:");
    try {
        await migrateDatabase(store);
        await withNative(store, (native) => {
            native.exec(
                "INSERT INTO users (id, username, display_name, password_hash, created_at, updated_at) VALUES ('u1', 'u1', 'U1', 'hash', 1, 1);",
            );
        });
        let clock = 1_000;
        const service = new DocumentsService(store, () => ++clock);

        const target = await service.create("u1", {
            title: "知识节点",
            body: "被引用文档 #hub",
        });
        const doc = await service.create("u1", {
            title: "源文档",
            body: `初始引用 [知识节点](/documents/${target.id}) #v1tag\n\n- [ ] 初始待办`,
        });

        assertEquals(await service.listTags("u1"), {
            items: [
                { tag: "hub", count: 1 },
                { tag: "v1tag", count: 1 },
            ],
        });
        assertEquals(
            (await service.getBacklinks("u1", target.id)).backlinks.map((b) =>
                b.id
            ),
            [doc.id],
        );

        // Update body & clear title -> displayTitle falls back to heading, tags/links/FTS replaced.
        const updated = await service.update("u1", doc.id, {
            version: doc.version,
            title: null,
            body: "# 派生新标题\n\n不再引用 #v2tag",
        });
        assertEquals(updated.displayTitle, "派生新标题");
        assertEquals(await service.listTags("u1"), {
            items: [
                { tag: "hub", count: 1 },
                { tag: "v2tag", count: 1 },
            ],
        });
        assertEquals(
            (await service.getBacklinks("u1", target.id)).backlinks,
            [],
        );
        assertEquals(
            (await service.search("u1", "派生新标题")).items.map((i) => i.id),
            [doc.id],
        );

        // Title-only update preserves tags/links and updates displayTitle.
        const renamed = await service.update("u1", doc.id, {
            version: updated.version,
            title: "重命名标题",
        });
        assertEquals(renamed.displayTitle, "重命名标题");
        assertEquals(
            (await service.list("u1", { scope: { type: "tag", tag: "v2tag" } }))
                .items.map((i) => i.id),
            [doc.id],
        );

        // quickAddTask keeps materialized counts, tags, and FTS synced.
        const withTask = (await service.quickAddTask("u1", {
            targetDocumentId: doc.id,
            text: "跟进 #tasktag",
        })).document;
        assertEquals(withTask.openTaskCount, 1);
        assertEquals(withTask.totalTaskCount, 1);
        assertEquals(
            (await service.list("u1", {
                scope: { type: "tag", tag: "tasktag" },
            })).items.map((i) => i.id),
            [doc.id],
        );

        // restoreVersion restores v1 body, title, tags, links, and FTS.
        const restoredV1 = await service.restoreVersion(
            "u1",
            doc.id,
            1,
            withTask.version,
            (await service.previewRestore("u1", doc.id, 1, withTask.version))
                .fingerprint,
        );
        assertEquals(restoredV1.displayTitle, "源文档");
        assertEquals(
            (await service.getBacklinks("u1", target.id)).backlinks.map((b) =>
                b.id
            ),
            [doc.id],
        );
        assertEquals(
            (await service.search("u1", "初始引用")).items.map((i) => i.id),
            [doc.id],
        );

        // softDelete clears tags, links, and FTS; restore repopulates them.
        await service.softDelete("u1", doc.id, restoredV1.version);
        assertEquals(
            (await service.getBacklinks("u1", target.id)).backlinks,
            [],
        );
        assertEquals(await service.listTags("u1"), {
            items: [{ tag: "hub", count: 1 }],
        });
        assertEquals((await service.search("u1", "初始引用")).items, []);

        const unTrashed = await service.restore("u1", doc.id);
        assertEquals(unTrashed.displayTitle, "源文档");
        assertEquals(
            (await service.getBacklinks("u1", target.id)).backlinks.map((b) =>
                b.id
            ),
            [doc.id],
        );
        assertEquals(await service.listTags("u1"), {
            items: [
                { tag: "hub", count: 1 },
                { tag: "v1tag", count: 1 },
            ],
        });
        assertEquals(
            (await service.search("u1", "初始引用")).items.map((i) => i.id),
            [doc.id],
        );

        // Inbox clearCompletedInboxTasks syncs materialized counts & tags.
        const inbox = await service.ensureInbox("u1");
        const inboxSeeded = await service.update("u1", inbox.id, {
            version: inbox.version,
            body: "- [x] 完成项 #doneonly\n- [ ] 未完成项 #openonly",
        });
        const cleared = await service.clearCompletedInboxTasks(
            "u1",
            inboxSeeded.version,
        );
        assertEquals(cleared.openTaskCount, 1);
        assertEquals(cleared.totalTaskCount, 1);
        assertEquals(
            (await service.list("u1", {
                scope: { type: "tag", tag: "doneonly" },
            })).items,
            [],
        );
        assertEquals(
            (await service.list("u1", {
                scope: { type: "tag", tag: "openonly" },
            })).items.map((i) => i.id),
            [inbox.id],
        );
    } finally {
        await store.close();
    }
});
