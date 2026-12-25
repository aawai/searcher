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

const TAG = "0040_high_contrast_themes";
const LEGACY = ["system", "light", "dark"] as const;

async function seedLegacy(store: DatabaseStore) {
    await seedRawUsers(store, [...LEGACY, "hc-light", "hc-dark"]);
    await withNative(store, (native) => {
        for (const theme of LEGACY) {
            native.exec(
                `INSERT INTO preferences (user_id, theme, accent, glass_intensity) VALUES ('${theme}', '${theme}', 'violet', 'clear')`,
            );
        }
    });
}

test("high-contrast theme migration keeps legacy themes and accepts both high-contrast themes", async () => {
    await withMigrationStore(TAG, async ({ store, rest }) => {
        await seedLegacy(store);
        await applyMigrations(store, rest);
        const service = new PreferencesService(store);
        for (const theme of LEGACY) {
            const saved = await service.get(theme);
            assertEquals(saved.theme, theme);
            assertEquals(saved.accent, "violet");
            assertEquals(saved.glassIntensity, "clear");
        }
        await service.update("hc-light", { theme: "high-contrast-light" });
        await service.update("hc-dark", { theme: "high-contrast-dark" });
        assertEquals(
            (await service.get("hc-light")).theme,
            "high-contrast-light",
        );
        assertEquals(
            (await service.get("hc-dark")).theme,
            "high-contrast-dark",
        );
        await withNative(store, (native) => {
            assertThrows(() =>
                native.exec(
                    "UPDATE preferences SET theme = 'contrast' WHERE user_id = 'light'",
                )
            );
        });
    });
});

test("high-contrast rollback SQL maps both themes to their base scheme for the previous version", async () => {
    await withMigrationStore(TAG, async ({ store, target }) => {
        await seedLegacy(store);
        await applyMigrations(store, [target]);
        await withNative(store, (native) => {
            native.exec(`
                INSERT INTO preferences (user_id, theme, accent) VALUES
                    ('hc-light', 'high-contrast-light', 'wallpaper'),
                    ('hc-dark', 'high-contrast-dark', 'wallpaper');
            `);
        });
        const rollback = await readRollbackSql(TAG);
        await withNative(store, (native) => {
            native.exec(rollback);
            assertEquals(
                native.prepare(
                    "SELECT user_id, theme, accent FROM preferences ORDER BY user_id",
                ).all(),
                [
                    { user_id: "dark", theme: "dark", accent: "violet" },
                    { user_id: "hc-dark", theme: "dark", accent: "wallpaper" },
                    {
                        user_id: "hc-light",
                        theme: "light",
                        accent: "wallpaper",
                    },
                    { user_id: "light", theme: "light", accent: "violet" },
                    { user_id: "system", theme: "system", accent: "violet" },
                ],
            );
            assertThrows(() =>
                native.exec(
                    "UPDATE preferences SET theme = 'high-contrast-dark' WHERE user_id = 'dark'",
                )
            );
        });
    });
});
