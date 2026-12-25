import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    applyMigrations,
    seedRawUsers,
    withMigrationStore,
    withNative,
} from "./migration-test-helpers.ts";

test("app library migration puts pinned root apps first, keeps the rest in order, and loses no rows", async () => {
    await withMigrationStore(
        "0025_app_library_home",
        async ({ store, target }) => {
            await seedRawUsers(store, ["u1", "u2"]);
            await withNative(store, (native) => {
                native.exec(`
                    INSERT INTO preferences (user_id, webapp_home_limit, show_app_labels) VALUES ('u1', '8', 0);
                    INSERT INTO webapp_groups (id, user_id, name, sort_order, created_at, updated_at)
                    VALUES ('g1', 'u1', 'Folder', 1, 1, 1), ('g2', 'u2', 'Other', 0, 1, 1);
                    INSERT INTO webapps (id, user_id, name, url, group_id, is_pinned, sort_order, pinned_sort_order, created_at, updated_at) VALUES
                        ('plain0', 'u1', 'plain0', 'https://example.com/plain0', NULL, 0, 0, 0, 1, 1),
                        ('pinB', 'u1', 'pinB', 'https://example.com/pinB', NULL, 1, 5, 2, 1, 1),
                        ('plain2', 'u1', 'plain2', 'https://example.com/plain2', NULL, 0, 2, 0, 1, 1),
                        ('pinA', 'u1', 'pinA', 'https://example.com/pinA', NULL, 1, 9, 1, 1, 1),
                        ('inFolderPinned', 'u1', 'inFolderPinned', 'https://example.com/inFolderPinned', 'g1', 1, 7, 3, 1, 1),
                        ('inFolderPlain', 'u1', 'inFolderPlain', 'https://example.com/inFolderPlain', 'g1', 0, 3, 0, 1, 1),
                        ('u2plain', 'u2', 'u2plain', 'https://example.com/u2plain', NULL, 0, 4, 0, 1, 1),
                        ('u2pinned', 'u2', 'u2pinned', 'https://example.com/u2pinned', NULL, 1, 8, 0, 1, 1);
                `);
            });
            await applyMigrations(store, [target]);
            await withNative(store, (native) => {
                const rootOrder = (user: string) =>
                    (native.prepare(
                        `SELECT id, sort_order FROM (
                            SELECT id, sort_order FROM webapps WHERE user_id = ? AND group_id IS NULL
                            UNION ALL SELECT id, sort_order FROM webapp_groups WHERE user_id = ?
                        ) ORDER BY sort_order`,
                    ).all(user, user) as Array<{ id: string }>).map((r) =>
                        r.id
                    );
                // pinned first by pinned_sort_order, then plain0(0), g1(1), plain2(2)
                assertEquals(rootOrder("u1"), [
                    "pinA",
                    "pinB",
                    "plain0",
                    "g1",
                    "plain2",
                ]);
                assertEquals(rootOrder("u2"), ["u2pinned", "g2", "u2plain"]);
                assertEquals(
                    native.prepare(
                        "SELECT id, group_id, sort_order FROM webapps WHERE group_id = 'g1' ORDER BY id",
                    ).all(),
                    [
                        { id: "inFolderPinned", group_id: "g1", sort_order: 7 },
                        { id: "inFolderPlain", group_id: "g1", sort_order: 3 },
                    ],
                );
                assertEquals(
                    (native.prepare("SELECT count(*) AS n FROM webapps")
                        .get() as {
                            n: number;
                        }).n,
                    8,
                );
                assertEquals(
                    (native.prepare("SELECT count(*) AS n FROM webapp_groups")
                        .get() as { n: number }).n,
                    2,
                );
                const columns = (native.prepare("PRAGMA table_info(webapps)")
                    .all() as Array<{ name: string }>).map((c) => c.name);
                assertEquals(columns.includes("is_pinned"), false);
                assertEquals(columns.includes("pinned_sort_order"), false);
                assertEquals(
                    native.prepare(
                        "SELECT show_home_apps, show_app_labels FROM preferences WHERE user_id = 'u1'",
                    ).get(),
                    { show_home_apps: 1, show_app_labels: 0 },
                );
            });
        },
    );
});
