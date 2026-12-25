import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    applyMigrations,
    seedRawUsers,
    withMigrationStore,
    withNative,
} from "./migration-test-helpers.ts";

const TAG = "0049_windy_archangel";

test("home apps removal migration drops legacy columns while preserving existing rows", async () => {
    await withMigrationStore(TAG, async ({ store, target }) => {
        await seedRawUsers(store, ["u1"]);
        await withNative(store, (native) => {
            native.exec(`
                INSERT INTO preferences (user_id, accent, show_home_apps, show_home_app_plate, show_app_labels)
                VALUES ('u1', 'violet', 1, 0, 0);
                INSERT INTO webapp_groups (id, user_id, name, sort_order, is_home_fixed, folder_size, created_at, updated_at)
                VALUES ('g1', 'u1', 'Work', 1, 1, 'small', 1, 1);
                INSERT INTO webapps (id, user_id, name, url, group_id, sort_order, is_home_fixed, created_at, updated_at)
                VALUES ('a1', 'u1', 'Docs', 'https://docs.example', 'g1', 0, 1, 1, 1);
            `);
        });
        await applyMigrations(store, [target]);
        await withNative(store, (native) => {
            const cols = (table: string) =>
                (native.prepare(`PRAGMA table_info(${table})`).all() as Array<
                    { name: string }
                >).map((c) => c.name);

            assertEquals(cols("preferences").includes("show_home_apps"), false);
            assertEquals(
                cols("preferences").includes("show_home_app_plate"),
                false,
            );
            assertEquals(cols("preferences").includes("show_app_labels"), true);
            assertEquals(
                cols("webapp_groups").includes("is_home_fixed"),
                false,
            );
            assertEquals(cols("webapps").includes("is_home_fixed"), false);
            assertEquals(cols("documents").includes("is_home_fixed"), true);

            assertEquals(
                native.prepare(
                    "SELECT user_id, accent, show_app_labels FROM preferences WHERE user_id = 'u1'",
                ).get(),
                { user_id: "u1", accent: "violet", show_app_labels: 0 },
            );
            assertEquals(
                native.prepare(
                    "SELECT id, name, folder_size FROM webapp_groups WHERE id = 'g1'",
                ).get(),
                { id: "g1", name: "Work", folder_size: "small" },
            );
            assertEquals(
                native.prepare(
                    "SELECT id, name, url, group_id FROM webapps WHERE id = 'a1'",
                ).get(),
                {
                    id: "a1",
                    name: "Docs",
                    url: "https://docs.example",
                    group_id: "g1",
                },
            );
        });
    });
});
