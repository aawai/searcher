import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { PreferencesService } from "../features/preferences/service.ts";
import {
    applyMigrations,
    seedRawUsers,
    withMigrationStore,
    withNative,
} from "./migration-test-helpers.ts";

test("icon size removal migrates every legacy tier without losing readable preferences", async () => {
    await withMigrationStore("0023_mute_terror", async ({ store, rest }) => {
        const tiers = ["compact", "default", "large"];
        await seedRawUsers(store, tiers);
        await withNative(store, (native) => {
            for (const tier of tiers) {
                native.exec(
                    `INSERT INTO preferences (user_id, webapp_icon_size, show_app_labels, webapp_home_limit, accent) VALUES ('${tier}', '${tier}', 0, '16', 'violet')`,
                );
            }
        });
        await applyMigrations(store, rest);
        const service = new PreferencesService(store);
        for (const tier of tiers) {
            const result = await service.get(tier);
            assertEquals(result.showAppLabels, false);
            assertEquals("showHomeApps" in result, false);
            assertEquals("showHomeAppPlate" in result, false);
            assertEquals(result.accent, "violet");
            assertEquals("webAppIconSize" in result, false);
        }
        await withNative(store, (native) => {
            const columns = native.prepare("PRAGMA table_info(preferences)")
                .all() as Array<{ name: string }>;
            assertEquals(
                columns.some(({ name }) => name === "webapp_icon_size"),
                false,
            );
        });
    });
});
