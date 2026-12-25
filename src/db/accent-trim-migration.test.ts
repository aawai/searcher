import { test } from "vitest";
import { assertEquals, assertThrows } from "@std/assert";
import {
    applyMigrations,
    seedRawUsers,
    withMigrationStore,
    withNative,
} from "./migration-test-helpers.ts";

const TAG = "0051_goofy_brother_voodoo";

test("accent trim migration resets removed accents to wallpaper, keeps remaining accents, and enforces CHECK", async () => {
    await withMigrationStore(TAG, async ({ store, target }) => {
        await seedRawUsers(store, [
            "u_cyan",
            "u_emerald",
            "u_amber",
            "u_blue",
            "u_teal",
            "u_mono",
        ]);
        await withNative(store, (native) => {
            native.exec(`
                INSERT INTO preferences (user_id, accent) VALUES ('u_cyan', 'cyan');
                INSERT INTO preferences (user_id, accent) VALUES ('u_emerald', 'emerald');
                INSERT INTO preferences (user_id, accent) VALUES ('u_amber', 'amber');
                INSERT INTO preferences (user_id, accent) VALUES ('u_blue', 'blue');
                INSERT INTO preferences (user_id, accent) VALUES ('u_teal', 'teal');
                INSERT INTO preferences (user_id, accent) VALUES ('u_mono', 'mono');
            `);
        });
        await applyMigrations(store, [target]);
        await withNative(store, (native) => {
            assertEquals(
                native.prepare(
                    "SELECT user_id, accent FROM preferences ORDER BY user_id",
                ).all(),
                [
                    { user_id: "u_amber", accent: "wallpaper" },
                    { user_id: "u_blue", accent: "blue" },
                    { user_id: "u_cyan", accent: "wallpaper" },
                    { user_id: "u_emerald", accent: "wallpaper" },
                    { user_id: "u_mono", accent: "mono" },
                    { user_id: "u_teal", accent: "teal" },
                ],
            );
            for (const removed of ["cyan", "emerald", "amber"]) {
                assertThrows(() =>
                    native.exec(
                        `UPDATE preferences SET accent = '${removed}' WHERE user_id = 'u_blue'`,
                    )
                );
            }
        });
    });
});
