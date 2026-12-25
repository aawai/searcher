import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    applyMigrations,
    seedRawUsers,
    withMigrationStore,
    withNative,
} from "./migration-test-helpers.ts";

test("首页静状态迁移保留既有偏好并填充默认值", async () => {
    await withMigrationStore("0027_", async ({ store, target }) => {
        await seedRawUsers(store, ["u1"]);
        await withNative(store, (native) => {
            native.exec(
                "INSERT INTO preferences (user_id, show_home_apps, accent) VALUES ('u1', 0, 'violet')",
            );
        });
        await applyMigrations(store, [target]);
        await withNative(store, (native) => {
            assertEquals(
                native.prepare(
                    "SELECT user_id, show_home_apps, accent, show_home_date, show_home_time, show_home_continue FROM preferences",
                ).all(),
                [{
                    user_id: "u1",
                    show_home_apps: 0,
                    accent: "violet",
                    show_home_date: 1,
                    show_home_time: 0,
                    show_home_continue: 1,
                }],
            );
        });
    });
});
