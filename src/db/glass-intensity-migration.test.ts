import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    applyMigrations,
    seedRawUsers,
    withMigrationStore,
    withNative,
} from "./migration-test-helpers.ts";

test("glass intensity migration maps legacy search_opacity to tiers and drops the column", async () => {
    await withMigrationStore(
        (m) => m.statements.some((s) => s.includes("glass_intensity")),
        async ({ store, rest }) => {
            const legacy: Array<[string, number]> = [
                ["opaque", 1],
                ["translucent", 0.72],
                ["boundary", 0.5],
                ["minimum", 0.1],
            ];
            await seedRawUsers(store, legacy.map(([id]) => id));
            await withNative(store, (native) => {
                for (const [id, opacity] of legacy) {
                    native.exec(
                        `INSERT INTO preferences (user_id, search_opacity) VALUES ('${id}', ${opacity})`,
                    );
                }
            });
            await applyMigrations(store, rest);
            await withNative(store, (native) => {
                const columns = native.prepare("PRAGMA table_info(preferences)")
                    .all() as Array<{ name: string }>;
                assertEquals(
                    columns.some(({ name }) => name === "search_opacity"),
                    false,
                );
                assertEquals(
                    native.prepare(
                        "SELECT user_id, glass_intensity FROM preferences ORDER BY user_id",
                    ).all(),
                    [
                        { user_id: "boundary", glass_intensity: "clear" },
                        { user_id: "minimum", glass_intensity: "clear" },
                        { user_id: "opaque", glass_intensity: "regular" },
                        { user_id: "translucent", glass_intensity: "regular" },
                    ],
                );
            });
        },
    );
});
