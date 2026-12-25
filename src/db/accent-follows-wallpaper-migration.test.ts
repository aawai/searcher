import { test } from "vitest";
import { assertEquals, assertThrows } from "@std/assert";
import { PreferencesService } from "../features/preferences/service.ts";
import type { DatabaseStore } from "./database.ts";
import {
    applyMigrations,
    readRollbackSql,
    seedRawUsers,
    withMigrationStore,
    withNative,
} from "./migration-test-helpers.ts";

const TAG = "0028_accent_follows_wallpaper";
const USERS = ["violet", "unset", "default"] as const;

async function seedLegacy(store: DatabaseStore) {
    await seedRawUsers(store, [...USERS, "fresh"]);
    await withNative(store, (native) => {
        native.exec(`
            INSERT INTO preferences (user_id, accent, show_app_labels) VALUES ('violet', 'violet', 0);
            INSERT INTO preferences (user_id, accent) VALUES ('unset', NULL);
            INSERT INTO preferences (user_id) VALUES ('default');
        `);
    });
}

test("accent migration keeps existing accounts' accent and makes new accounts follow the wallpaper", async () => {
    await withMigrationStore(TAG, async ({ store, rest }) => {
        await seedLegacy(store);
        await applyMigrations(store, rest);
        const service = new PreferencesService(store);
        const violet = await service.get("violet");
        assertEquals(violet.accent, "violet");
        assertEquals(violet.showAppLabels, false);
        // NULL and the old column default both rendered blue before the upgrade.
        assertEquals((await service.get("unset")).accent, "blue");
        assertEquals((await service.get("default")).accent, "blue");
        assertEquals((await service.get("fresh")).accent, "wallpaper");
        await withNative(store, (native) => {
            assertThrows(() =>
                native.exec(
                    "UPDATE preferences SET accent = 'neon' WHERE user_id = 'violet'",
                )
            );
        });
    });
});

test("accent rollback SQL turns 'follow wallpaper' back into blue for the previous version", async () => {
    await withMigrationStore(TAG, async ({ store, target }) => {
        await seedLegacy(store);
        await applyMigrations(store, [target]);
        await withNative(store, (native) => {
            native.exec(
                "INSERT INTO preferences (user_id, accent) VALUES ('fresh', 'wallpaper')",
            );
        });
        const rollback = await readRollbackSql(TAG);
        await withNative(store, (native) => {
            native.exec(rollback);
            assertEquals(
                native.prepare(
                    "SELECT user_id, accent FROM preferences ORDER BY user_id",
                ).all(),
                [
                    { user_id: "default", accent: "blue" },
                    { user_id: "fresh", accent: "blue" },
                    { user_id: "unset", accent: "blue" },
                    { user_id: "violet", accent: "violet" },
                ],
            );
            assertThrows(() =>
                native.exec(
                    "UPDATE preferences SET accent = 'wallpaper' WHERE user_id = 'violet'",
                )
            );
        });
    });
});
