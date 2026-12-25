import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { PreferencesService } from "../features/preferences/service.ts";
import {
    applyMigrations,
    seedRawUsers,
    withMigrationStore,
    withNative,
} from "./migration-test-helpers.ts";

test("gradient wallpaper removal clears only gradient backgrounds", async () => {
    await withMigrationStore(
        "0035_remove_gradient_wallpaper",
        async ({ store, rest }) => {
            const uploaded =
                "/api/wallpaper/12345678-1234-1234-1234-123456789abc";
            const remote = "https://example.com/wallpaper.jpg";
            const rows: Array<[string, string | null]> = [
                ["gradient", "linear-gradient(135deg, #102030, #405060)"],
                ["uploaded", uploaded],
                ["remote", remote],
                ["none", null],
            ];
            await seedRawUsers(store, rows.map(([id]) => id));
            await withNative(store, (native) => {
                for (const [id, bg] of rows) {
                    native.exec(
                        `INSERT INTO preferences (user_id, background_image, accent) VALUES ('${id}', ${
                            bg ? `'${bg}'` : "NULL"
                        }, 'violet')`,
                    );
                }
            });
            await applyMigrations(store, rest);
            const service = new PreferencesService(store);
            const result: Record<string, string | null> = {};
            for (const [id] of rows) {
                const prefs = await service.get(id);
                result[id] = prefs.backgroundImage ?? null;
                assertEquals(prefs.accent, "violet");
            }
            assertEquals(result, {
                gradient: null,
                uploaded,
                remote,
                none: null,
            });
        },
    );
});
