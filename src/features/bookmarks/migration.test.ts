import { readFile } from "node:fs/promises";
import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { DatabaseSync } from "node:sqlite";
import { openDatabase } from "../../db/database.ts";
import { withTempDir } from "../../testing/helpers.ts";

const MIGRATION_TAGS = [
    "0000_messy_the_hunter",
    "0001_curious_sinister_six",
    "0002_sharp_gauntlet",
    "0003_polite_owl",
    "0004_naive_vector",
    "0005_v1_webapps_rich_notes_and_preferences",
    "0006_unknown_morgan_stark",
    "0007_friendly_vengeance",
    "0008_silent_iron_lad",
    "0009_flowery_firebrand",
    "0010_brainy_nemesis",
] as const;

async function applyMigrationTags(dbPath: string, tags: readonly string[]) {
    const store = openDatabase(dbPath);
    try {
        for (const tag of tags) {
            const sql = await readFile(`./drizzle/${tag}.sql`, "utf8");
            store.migrate(
                sql.split("--> statement-breakpoint").filter((s) =>
                    s.trim().length > 0
                ),
            );
        }
    } finally {
        await store.close();
    }
}

function withNative<T>(dbPath: string, fn: (db: DatabaseSync) => T): T {
    const db = new DatabaseSync(dbPath);
    try {
        return fn(db);
    } finally {
        db.close();
    }
}

test("migration 0005: preserves pre-existing user, session, preference and bookmark data", async () => {
    await withTempDir("searcher_mig0005_", async (dir) => {
        const dbPath = `${dir}/test.sqlite`;
        await applyMigrationTags(dbPath, MIGRATION_TAGS.slice(0, 5));

        withNative(dbPath, (db) => {
            db.exec(`
                INSERT INTO users (id, username, display_name, password_hash, role, disabled, auth_version, created_at, updated_at)
                VALUES ('u_test_legacy', 'legacy_user', 'Legacy User', 'hash123', 'user', 0, 1, 1000, 1000);
                INSERT INTO sessions (token_hash, user_id, auth_version, expires_at, created_at)
                VALUES ('sess_hash_1', 'u_test_legacy', 1, 9999999, 1000);
                INSERT INTO preferences (user_id, default_engine, theme, visual_style, background_image, background_opacity, search_target)
                VALUES ('u_test_legacy', 'bing', 'dark', 'spatial-glass', 'https://img.jpg', 0.5, 'new');
                INSERT INTO bookmarks (id, user_id, title, url, created_at, updated_at)
                VALUES ('bm_legacy_1', 'u_test_legacy', 'My Old Bookmark', 'https://example.com/test', 1000, 1000);
            `);
        });

        await applyMigrationTags(dbPath, [MIGRATION_TAGS[5]]);

        withNative(dbPath, (db) => {
            const count = (q: string) =>
                (db.prepare(q).all() as unknown as { c: number }[])[0].c;
            assertEquals(
                count(
                    "SELECT count(*) as c FROM users WHERE id = 'u_test_legacy'",
                ),
                1,
            );
            assertEquals(
                count(
                    "SELECT count(*) as c FROM sessions WHERE user_id = 'u_test_legacy'",
                ),
                1,
            );
            assertEquals(
                count(
                    "SELECT count(*) as c FROM bookmarks WHERE user_id = 'u_test_legacy'",
                ),
                1,
            );
            assertEquals(
                db.prepare(
                    "SELECT visual_style, theme, style FROM preferences WHERE user_id = 'u_test_legacy'",
                ).all(),
                [{
                    visual_style: "spatial-glass",
                    theme: "dark",
                    style: "quiet",
                }],
            );
            assertEquals(
                db.prepare(
                    "SELECT name, url FROM webapps WHERE id = 'bm_legacy_1'",
                )
                    .all(),
                [{ name: "My Old Bookmark", url: "https://example.com/test" }],
            );
        });
    });
});

test("migration 0010: preserves existing webapp_groups and preferences with folder_size and show_app_labels defaults", async () => {
    await withTempDir("searcher_mig0010_", async (dir) => {
        const dbPath = `${dir}/test.sqlite`;
        await applyMigrationTags(dbPath, MIGRATION_TAGS.slice(0, 10));

        withNative(dbPath, (db) => {
            db.exec(`
                INSERT INTO users (id, username, display_name, password_hash, role, disabled, auth_version, created_at, updated_at)
                VALUES ('u_test_10', 'user_10', 'User 10', 'hash', 'user', 0, 1, 1000, 1000);
                INSERT INTO preferences (user_id, default_engine, theme, visual_style, background_image, background_opacity, search_target)
                VALUES ('u_test_10', 'bing', 'dark', 'linear-dark', null, 0.36, 'same');
                INSERT INTO webapp_groups (id, user_id, name, sort_order, created_at, updated_at)
                VALUES ('group_10', 'u_test_10', 'My Group', 5, 1000, 1000);
                INSERT INTO webapps (id, user_id, name, url, group_id, created_at, updated_at)
                VALUES ('app_10', 'u_test_10', 'Existing App', 'https://example.com', 'group_10', 1000, 1000);
            `);
        });

        await applyMigrationTags(dbPath, [MIGRATION_TAGS[10]]);

        withNative(dbPath, (db) => {
            assertEquals(
                db.prepare(
                    "SELECT user_id, theme, show_app_labels FROM preferences WHERE user_id = 'u_test_10'",
                ).all(),
                [{ user_id: "u_test_10", theme: "dark", show_app_labels: 1 }],
            );
            assertEquals(
                db.prepare(
                    "SELECT id, name, sort_order, folder_size FROM webapp_groups WHERE id = 'group_10'",
                ).all(),
                [{
                    id: "group_10",
                    name: "My Group",
                    sort_order: 5,
                    folder_size: "small",
                }],
            );
            assertEquals(
                db.prepare(
                    "SELECT id, group_id FROM webapps WHERE id = 'app_10'",
                )
                    .all(),
                [{ id: "app_10", group_id: "group_10" }],
            );
            assertEquals(db.prepare("PRAGMA foreign_key_check").all(), []);
        });
    });
});
