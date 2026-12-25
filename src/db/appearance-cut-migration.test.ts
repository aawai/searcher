import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    applyMigrations,
    seedRawUsers,
    withMigrationStore,
    withNative,
} from "./migration-test-helpers.ts";

test("appearance cut migration drops removed preference columns and keeps row data", async () => {
    await withMigrationStore(21, async ({ store, target }) => {
        await seedRawUsers(store, ["legacy"]);
        await withNative(store, (native) => {
            native.exec(
                `INSERT INTO preferences (user_id, default_engine, theme, accent, background_image, background_opacity, wallpaper_mask, search_target, search_history_enabled, webapp_home_limit, style, visual_style, search_shape, search_opacity, webapp_icon_size, wallpaper_blur, wallpaper_grayscale, wallpaper_glow_strength, ambient_motion_mode, ambient_motion_strength, wallpaper_presentations) VALUES ('legacy', 'google', 'dark', 'emerald', 'https://example.com/bg.png', 0.5, 0.42, 'new', 1, '16', 'zen', 'linear-dark', 'pill', 0.5, 'large', 2, 0.5, 0.2, 'breathe', 0.5, '{"https://example.com/bg.png":{"composition":"cover","readability":"quiet","motion":"drift"}}')`,
            );
        });
        await applyMigrations(store, [target]);
        await withNative(store, (native) => {
            assertEquals(
                (native.prepare(
                    "SELECT name FROM pragma_table_info('preferences') ORDER BY name",
                ).all() as Array<{ name: string }>).map((c) => c.name),
                [
                    "accent",
                    "ai_generation_defaults",
                    "background_image",
                    "default_engine",
                    "search_history_enabled",
                    "search_opacity",
                    "search_shape",
                    "search_target",
                    "show_app_labels",
                    "theme",
                    "user_id",
                    "wallpaper_compositions",
                    "wallpaper_mask",
                    "wallpaper_presentations",
                    "webapp_home_limit",
                    "webapp_icon_size",
                ],
            );
            assertEquals(
                native.prepare(
                    "SELECT default_engine, theme, accent, search_shape, search_opacity, background_image, wallpaper_mask, search_target, search_history_enabled, webapp_home_limit, webapp_icon_size, show_app_labels, wallpaper_presentations FROM preferences WHERE user_id = 'legacy'",
                ).all(),
                [{
                    default_engine: "google",
                    theme: "dark",
                    accent: "emerald",
                    search_shape: "pill",
                    search_opacity: 0.5,
                    background_image: "https://example.com/bg.png",
                    wallpaper_mask: 0.42,
                    search_target: "new",
                    search_history_enabled: 1,
                    webapp_home_limit: "16",
                    webapp_icon_size: "large",
                    show_app_labels: 1,
                    wallpaper_presentations:
                        '{"https://example.com/bg.png":{"composition":"cover","readability":"quiet","motion":"drift"}}',
                }],
            );
        });
    });
});
