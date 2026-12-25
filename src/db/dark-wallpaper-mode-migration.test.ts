import { test } from "vitest";
import { assertEquals, assertThrows } from "@std/assert";
import { PreferencesService } from "../features/preferences/service.ts";
import {
    applyMigrations,
    seedRawUsers,
    withMigrationStore,
    withNative,
} from "./migration-test-helpers.ts";

const TAG = "0048_slippery_talos";

test("darkWallpaperMode migration converts legacy 'auto' to 'follow', preserves other modes, and enforces 4-mode CHECK", async () => {
    await withMigrationStore(TAG, async ({ store, rest }) => {
        const legacyRows = [
            { id: "u-auto", mode: "auto", expected: "follow" },
            { id: "u-default", mode: null, expected: "follow" },
            { id: "u-follow", mode: "follow", expected: "follow" },
            { id: "u-ambient", mode: "ambient", expected: "ambient" },
            { id: "u-canvas", mode: "canvas", expected: "canvas" },
            { id: "u-custom", mode: "custom", expected: "custom" },
        ] as const;

        await seedRawUsers(store, [...legacyRows.map((r) => r.id), "u-new"]);
        await withNative(store, (native) => {
            for (const { id, mode } of legacyRows) {
                const bg = `https://example.com/${id}.jpg`;
                const darkBg = `https://example.com/${id}-dark.jpg`;
                native.exec(
                    mode === null
                        ? `INSERT INTO preferences (user_id, accent, background_image, dark_background_image) VALUES ('${id}', 'violet', '${bg}', '${darkBg}')`
                        : `INSERT INTO preferences (user_id, accent, background_image, dark_wallpaper_mode, dark_background_image) VALUES ('${id}', 'violet', '${bg}', '${mode}', '${darkBg}')`,
                );
            }
        });

        await applyMigrations(store, rest);
        const service = new PreferencesService(store);

        for (const { id, expected } of legacyRows) {
            const prefs = await service.get(id);
            assertEquals(prefs.darkWallpaperMode, expected);
            assertEquals(prefs.accent, "violet");
            assertEquals(
                prefs.backgroundImage,
                `https://example.com/${id}.jpg`,
            );
            assertEquals(
                prefs.darkBackgroundImage,
                `https://example.com/${id}-dark.jpg`,
            );
        }

        // New rows without explicit dark_wallpaper_mode default to 'follow'
        await withNative(store, (native) => {
            native.exec("INSERT INTO preferences (user_id) VALUES ('u-new')");
        });
        assertEquals((await service.get("u-new")).darkWallpaperMode, "follow");

        // Database CHECK rejects 'auto'
        await withNative(store, (native) => {
            assertThrows(() =>
                native.exec(
                    "UPDATE preferences SET dark_wallpaper_mode = 'auto' WHERE user_id = 'u-follow'",
                )
            );
        });
    });
});
