import { test } from "vitest";
import { assertEquals, assertThrows } from "@std/assert";
import type { DatabaseStore } from "./database.ts";
import {
    applyMigrations,
    seedRawUsers,
    withMigrationStore,
    withNative,
} from "./migration-test-helpers.ts";

const TAG = "0029_dear_the_call";

async function seedLegacyApps(store: DatabaseStore) {
    await seedRawUsers(store, ["u1"]);
    await withNative(store, (native) => {
        native.exec(`
            INSERT INTO webapp_groups (id, user_id, name, sort_order, folder_size, created_at, updated_at)
            VALUES ('folder', 'u1', 'Folder', 1, 'small', 1, 1), ('empty', 'u1', 'Empty', 2, 'large', 1, 1);
            INSERT INTO webapps (id, user_id, name, url, group_id, sort_order, deleted_at, created_at, updated_at) VALUES
                ('root', 'u1', 'Root', 'https://root.example', NULL, 0, NULL, 1, 1),
                ('deletedRoot', 'u1', 'Deleted', 'https://deleted.example', NULL, 3, 9, 1, 1),
                ('member', 'u1', 'Member', 'https://member.example', 'folder', 0, NULL, 1, 1),
                ('deletedMember', 'u1', 'Deleted member', 'https://deleted-member.example', 'folder', 1, 9, 1, 1);
        `);
    });
}

test("Y8 migration pins existing root apps and all folders, leaving members and deleted apps alone", async () => {
    await withMigrationStore(TAG, async ({ store, target }) => {
        await seedLegacyApps(store);
        await applyMigrations(store, [target]);
        await withNative(store, (native) => {
            assertEquals(
                native.prepare(
                    "SELECT id, is_home_fixed FROM webapps ORDER BY id",
                ).all(),
                [
                    { id: "deletedMember", is_home_fixed: 0 },
                    { id: "deletedRoot", is_home_fixed: 0 },
                    { id: "member", is_home_fixed: 0 },
                    { id: "root", is_home_fixed: 1 },
                ],
            );
            assertEquals(
                native.prepare(
                    "SELECT id, is_home_fixed FROM webapp_groups ORDER BY id",
                ).all(),
                [
                    { id: "empty", is_home_fixed: 1 },
                    { id: "folder", is_home_fixed: 1 },
                ],
            );
            assertEquals(
                (native.prepare("SELECT count(*) AS n FROM webapps").get() as {
                    n: number;
                }).n,
                4,
            );
        });
    });
});

test("Y8 migration failure rolls back both columns and the pin updates", async () => {
    await withMigrationStore(TAG, async ({ store, target }) => {
        await seedLegacyApps(store);
        await withNative(store, () => {
            assertThrows(() =>
                store.migrate([
                    ...target.statements,
                    "INSERT INTO missing_table (id) VALUES ('boom')",
                ])
            );
        });
        await withNative(store, (native) => {
            for (const table of ["webapps", "webapp_groups"]) {
                const cols = (native.prepare(`PRAGMA table_info(${table})`)
                    .all() as Array<{ name: string }>).map((c) => c.name);
                assertEquals(cols.includes("is_home_fixed"), false);
            }
            assertEquals(
                (native.prepare("SELECT count(*) AS n FROM webapps").get() as {
                    n: number;
                }).n,
                4,
            );
        });
    });
});
