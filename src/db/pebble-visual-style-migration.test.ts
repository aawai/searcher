import { test } from "vitest";
import { assertEquals, assertThrows } from "@std/assert";
import {
    applyMigrations,
    seedRawUsers,
    withMigrationStore,
    withNative,
} from "./migration-test-helpers.ts";

const TAG = "0060_dizzy_sunfire";

test("pebble visual style migration resets nocturne to standard, keeps other styles, accepts pebble, and rejects nocturne", async () => {
    await withMigrationStore(TAG, async ({ store, target }) => {
        await seedRawUsers(store, [
            "u_nocturne",
            "u_standard",
            "u_vivid",
            "u_retro",
        ]);
        await withNative(store, (native) => {
            native.exec(`
                INSERT INTO preferences (user_id, visual_style) VALUES ('u_nocturne', 'nocturne');
                INSERT INTO preferences (user_id, visual_style) VALUES ('u_standard', 'standard');
                INSERT INTO preferences (user_id, visual_style) VALUES ('u_vivid', 'vivid');
                INSERT INTO preferences (user_id, visual_style) VALUES ('u_retro', 'retro');
            `);
        });
        await applyMigrations(store, [target]);
        await withNative(store, (native) => {
            assertEquals(
                native.prepare(
                    "SELECT user_id, visual_style FROM preferences ORDER BY user_id",
                ).all(),
                [
                    { user_id: "u_nocturne", visual_style: "standard" },
                    { user_id: "u_retro", visual_style: "retro" },
                    { user_id: "u_standard", visual_style: "standard" },
                    { user_id: "u_vivid", visual_style: "vivid" },
                ],
            );
            native.exec(
                "UPDATE preferences SET visual_style = 'pebble' WHERE user_id = 'u_nocturne'",
            );
            assertEquals(
                native.prepare(
                    "SELECT visual_style FROM preferences WHERE user_id = 'u_nocturne'",
                ).get(),
                { visual_style: "pebble" },
            );
            assertThrows(() =>
                native.exec(
                    "UPDATE preferences SET visual_style = 'nocturne' WHERE user_id = 'u_standard'",
                )
            );
        });
    });
});
