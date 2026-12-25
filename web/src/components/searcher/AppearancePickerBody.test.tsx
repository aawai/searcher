import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { MemoryRouter } from "react-router-dom";
import type {
    AccentPreference,
    DarkWallpaperMode,
    ThemeId,
} from "@shared/contracts.ts";
import type { BotanicalSpecies } from "@shared/wallpaper.ts";
import type { VisualStyle } from "../../app/appearance-first-frame.ts";
import { withUi } from "../ui/test-helpers.ts";
import { EscapeLayerProvider } from "../ui/escape-layer-stack.tsx";
import { Popover, PopoverContent } from "../ui/popover.tsx";
import { computeDockAlignOffset } from "./AppearancePicker.tsx";
import AppearancePickerBody from "./AppearancePickerBody.tsx";

function renderPicker(
    overrides?: Partial<{
        theme: ThemeId;
        resolvedScheme: "light" | "dark";
        visualStyle: VisualStyle;
        accent: AccentPreference;
        botanicalScene: BotanicalSpecies | null;
        wallpaper: string;
        darkWallpaperMode: DarkWallpaperMode;
        darkWallpaper: string;
        onThemeChange: (next: ThemeId) => void;
        onVisualStyleChange: (next: VisualStyle) => void;
        onAccentChange: (next: AccentPreference) => void;
        onBotanicalSceneChange: (next: BotanicalSpecies | null) => void;
        onDarkWallpaperModeChange: (next: DarkWallpaperMode) => void;
    }>,
) {
    return (
        <MemoryRouter>
            <EscapeLayerProvider>
                <Popover open>
                    <PopoverContent>
                        <AppearancePickerBody
                            open
                            theme={overrides?.theme ?? "light"}
                            resolvedScheme={overrides?.resolvedScheme ??
                                "light"}
                            visualStyle={overrides?.visualStyle ?? "standard"}
                            accent={overrides?.accent ?? "wallpaper"}
                            botanicalScene={overrides?.botanicalScene ===
                                    undefined
                                ? "auto"
                                : overrides.botanicalScene}
                            wallpaper={overrides?.wallpaper ?? ""}
                            darkWallpaperMode={overrides?.darkWallpaperMode ??
                                "follow"}
                            darkWallpaper={overrides?.darkWallpaper ?? ""}
                            wallpaperPresentations={{}}
                            canLoadWallpaperHistory={false}
                            historyOwnerKey={null}
                            onThemeChange={overrides?.onThemeChange ??
                                (() => {})}
                            onVisualStyleChange={overrides
                                ?.onVisualStyleChange ?? (() => {})}
                            onAccentChange={overrides?.onAccentChange ??
                                (() => {})}
                            onBotanicalSceneChange={overrides
                                ?.onBotanicalSceneChange ?? (() => {})}
                            onWallpaperChange={() => {}}
                            onDarkWallpaperModeChange={overrides
                                ?.onDarkWallpaperModeChange ?? (() => {})}
                            onDarkWallpaperChange={() => {}}
                            onClose={() => {}}
                        />
                    </PopoverContent>
                </Popover>
            </EscapeLayerProvider>
        </MemoryRouter>
    );
}

function withSafeDispatchEvent(fn: () => Promise<void>): Promise<void> {
    const orig = globalThis.dispatchEvent;
    globalThis.dispatchEvent = () => true;
    return fn().finally(() => {
        globalThis.dispatchEvent = orig;
    });
}

test("AppearancePickerBody renders mode, 7 accents with fallback title, botanical controls, and more link without presets", async () => {
    await withSafeDispatchEvent(() =>
        withUi(async ({ document, render, actFlush }) => {
            const accents: AccentPreference[] = [];
            const scenes: Array<BotanicalSpecies | null> = [];
            const themes: ThemeId[] = [];
            await render(
                renderPicker({
                    botanicalScene: "plum",
                    wallpaper: "",
                    onThemeChange: (next) => themes.push(next),
                    onAccentChange: (next) => accents.push(next),
                    onBotanicalSceneChange: (next) => scenes.push(next),
                }),
                20,
            );

            // No atmosphere presets inside quick popover
            assertEquals(
                document.body.querySelectorAll("[data-picker-preset]").length,
                0,
            );

            // 3 mode options work directly
            const darkMode = document.body.querySelector<HTMLElement>(
                '[data-picker-theme="dark"]',
            );
            assertEquals(Boolean(darkMode), true);
            await actFlush(() => {
                darkMode?.click();
            }, 10);
            assertEquals(themes, ["dark"]);

            // 7 accent swatches visible in a single row; first clarifies ink-blue fallback without wallpaper
            const swatchRadios = document.body.querySelectorAll<HTMLElement>(
                '[data-variant="swatch"] [role="radio"]',
            );
            assertEquals(swatchRadios.length, 7);
            assertEquals(
                swatchRadios[0].getAttribute("title"),
                "跟随壁纸（无壁纸时使用墨蓝）",
            );
            await actFlush(() => {
                swatchRadios[1].click();
            }, 10);
            assertEquals(accents, ["blue"]);

            // Botanical switch + 6 species grid rendered when enabled, without captions in popover
            const species = document.body.querySelectorAll<HTMLElement>(
                '[data-testid^="appearance-picker-scene-"]',
            );
            // Switch + 6 species choices
            const switchEl = document.body.querySelector<HTMLElement>(
                '[data-testid="appearance-picker-scene-switch"]',
            );
            assertEquals(Boolean(switchEl), true);
            assertEquals(species.length, 7);
            assertEquals(
                document.body.querySelectorAll(".botanical-choice-caption")
                    .length,
                0,
            );

            // Toggle off collapses species grid
            await actFlush(() => {
                switchEl?.click();
            }, 10);
            assertEquals(scenes, [null]);

            // Re-render with null and verify species grid is collapsed while remembering "plum"
            await render(
                renderPicker({
                    botanicalScene: null,
                    onBotanicalSceneChange: (next) => scenes.push(next),
                }),
                20,
            );
            assertEquals(
                document.body.querySelectorAll(".botanical-choice").length,
                0,
            );
            const switchAgain = document.body.querySelector<HTMLElement>(
                '[data-testid="appearance-picker-scene-switch"]',
            );
            await actFlush(() => {
                switchAgain?.click();
            }, 10);
            assertEquals(scenes, [null, "plum"]);

            const moreLink = document.body.querySelector<HTMLAnchorElement>(
                ".appearance-picker-more",
            );
            assertEquals(
                moreLink?.getAttribute("href"),
                "/settings/appearance",
            );
        })
    );
});

test("AppearancePickerBody hides dark wallpaper strategy without wallpaper and keeps it visible in canvas mode when wallpaper exists", async () => {
    await withSafeDispatchEvent(() =>
        withUi(async ({ document, render, actFlush }) => {
            const darkModes: DarkWallpaperMode[] = [];

            // Dark mode with NO active wallpaper and mode != custom -> no dead strategy bar
            await render(
                renderPicker({
                    theme: "dark",
                    resolvedScheme: "dark",
                    wallpaper: "",
                    darkWallpaper: "",
                    darkWallpaperMode: "ambient",
                }),
                20,
            );
            assertEquals(
                document.body.querySelectorAll(
                    '[data-testid^="appearance-picker-dark-mode-"]',
                ).length,
                0,
            );

            // Dark mode with "不使用壁纸" selected (mode: follow, no active wallpaper) -> strategy bar hidden
            await render(
                renderPicker({
                    theme: "dark",
                    resolvedScheme: "dark",
                    wallpaper: "",
                    darkWallpaper: "",
                    darkWallpaperMode: "follow",
                }),
                20,
            );
            assertEquals(
                document.body.querySelectorAll(
                    '[data-testid^="appearance-picker-dark-mode-"]',
                ).length,
                0,
            );

            // Dark mode WITH wallpaper -> shows 4-option strategy bar and emits changes
            await render(
                renderPicker({
                    theme: "dark",
                    resolvedScheme: "dark",
                    wallpaper: "/api/wallpaper/light",
                    darkWallpaperMode: "follow",
                    onDarkWallpaperModeChange: (next) => darkModes.push(next),
                }),
                20,
            );
            const modes = document.body.querySelectorAll<HTMLElement>(
                '[data-testid^="appearance-picker-dark-mode-"]',
            );
            assertEquals(modes.length, 4);
            assertEquals(
                document.body.querySelectorAll(
                    ".appearance-picker-wallpaper-item",
                ).length >= 1,
                true,
            );
            await actFlush(() => {
                modes[2].click();
            }, 10);
            assertEquals(darkModes, ["canvas"]);

            // Dark mode WITH wallpaper in canvas mode -> strategy bar stays visible, thumbnails hidden
            await render(
                renderPicker({
                    theme: "dark",
                    resolvedScheme: "dark",
                    wallpaper: "/api/wallpaper/light",
                    darkWallpaperMode: "canvas",
                }),
                20,
            );
            assertEquals(
                document.body.querySelectorAll(
                    '[data-testid^="appearance-picker-dark-mode-"]',
                ).length,
                4,
            );
            assertEquals(
                document.body.querySelectorAll(
                    ".appearance-picker-wallpaper-item",
                ).length,
                0,
            );
        })
    );
});

test("AppearancePickerBody supports four orthogonal visual styles and independent high-contrast toggle", async () => {
    await withSafeDispatchEvent(() =>
        withUi(async ({ document, render, actFlush }) => {
            const themes: ThemeId[] = [];
            const styles: VisualStyle[] = [];
            await render(
                renderPicker({
                    theme: "high-contrast-dark",
                    resolvedScheme: "dark",
                    visualStyle: "vivid",
                    onThemeChange: (next) => themes.push(next),
                    onVisualStyleChange: (next) => styles.push(next),
                }),
                20,
            );

            const styleOptions = document.body.querySelectorAll<HTMLElement>(
                "[data-picker-style]",
            );
            assertEquals(styleOptions.length, 4);
            assertEquals(
                [...styleOptions].map((el) =>
                    el.getAttribute("data-picker-style")
                ),
                ["standard", "vivid", "nocturne", "retro"],
            );
            assertEquals(
                [...styleOptions].map((el) => el.getAttribute("aria-label")),
                ["标准", "鲜明撞色", "银盐画册", "像素掌机"],
            );
            assertEquals(styleOptions[0].getAttribute("aria-checked"), "false");
            assertEquals(styleOptions[1].getAttribute("aria-checked"), "true");
            assertEquals(styleOptions[2].getAttribute("aria-checked"), "false");
            assertEquals(styleOptions[3].getAttribute("aria-checked"), "false");

            const contrastBtn = document.body.querySelector<HTMLElement>(
                "[data-picker-high-contrast]",
            );
            assertEquals(contrastBtn?.getAttribute("aria-pressed"), "true");

            const modes = document.body.querySelectorAll<HTMLElement>(
                "[data-picker-theme]",
            );
            assertEquals(modes.length, 3);
            assertEquals(modes[0].getAttribute("aria-checked"), "false");
            assertEquals(modes[1].getAttribute("aria-checked"), "false");
            assertEquals(modes[2].getAttribute("aria-checked"), "true");

            // Switching light while high-contrast is on keeps high contrast
            await actFlush(() => {
                modes[1].click();
            }, 10);
            // Selecting system exits high contrast back to system
            await actFlush(() => {
                modes[0].click();
            }, 10);
            // Switching visual style never modifies theme / high contrast
            await actFlush(() => {
                styleOptions[2].click();
            }, 10);
            await actFlush(() => {
                styleOptions[3].click();
            }, 10);
            await actFlush(() => {
                styleOptions[0].click();
            }, 10);
            assertEquals(themes, [
                "high-contrast-light",
                "system",
            ]);
            assertEquals(styles, ["nocturne", "retro", "standard"]);

            // Turning high contrast on from system preserves vivid style and returns to system on toggle off
            themes.length = 0;
            styles.length = 0;
            await render(
                renderPicker({
                    theme: "system",
                    resolvedScheme: "light",
                    visualStyle: "vivid",
                    onThemeChange: (next) => themes.push(next),
                    onVisualStyleChange: (next) => styles.push(next),
                }),
                20,
            );
            await actFlush(() => {
                document.body.querySelector<HTMLElement>(
                    "[data-picker-high-contrast]",
                )?.click();
            }, 10);
            assertEquals(themes, ["high-contrast-light"]);
            assertEquals(styles, []);

            await render(
                renderPicker({
                    theme: "high-contrast-light",
                    resolvedScheme: "light",
                    visualStyle: "vivid",
                    onThemeChange: (next) => themes.push(next),
                    onVisualStyleChange: (next) => styles.push(next),
                }),
                20,
            );
            await actFlush(() => {
                document.body.querySelector<HTMLElement>(
                    "[data-picker-high-contrast]",
                )?.click();
            }, 10);
            assertEquals(themes, ["high-contrast-light", "system"]);
            assertEquals(styles, []);

            // Turning on from system, switching mode manually, then turning off stays on that scheme
            themes.length = 0;
            await render(
                renderPicker({
                    theme: "system",
                    resolvedScheme: "light",
                    visualStyle: "vivid",
                    onThemeChange: (next) => themes.push(next),
                    onVisualStyleChange: (next) => styles.push(next),
                }),
                20,
            );
            await actFlush(() => {
                document.body.querySelector<HTMLElement>(
                    "[data-picker-high-contrast]",
                )?.click();
            }, 10);
            await render(
                renderPicker({
                    theme: "high-contrast-light",
                    resolvedScheme: "light",
                    visualStyle: "vivid",
                    onThemeChange: (next) => themes.push(next),
                    onVisualStyleChange: (next) => styles.push(next),
                }),
                20,
            );
            await actFlush(() => {
                document.body.querySelector<HTMLElement>(
                    '[data-picker-theme="dark"]',
                )?.click();
            }, 10);
            await render(
                renderPicker({
                    theme: "high-contrast-dark",
                    resolvedScheme: "dark",
                    visualStyle: "vivid",
                    onThemeChange: (next) => themes.push(next),
                    onVisualStyleChange: (next) => styles.push(next),
                }),
                20,
            );
            await actFlush(() => {
                document.body.querySelector<HTMLElement>(
                    "[data-picker-high-contrast]",
                )?.click();
            }, 10);
            assertEquals(themes, [
                "high-contrast-light",
                "high-contrast-dark",
                "dark",
            ]);
            assertEquals(styles, []);
        })
    );
});

test("computeDockAlignOffset offsets popover clear of right dock and clamps at zero", () => {
    // No right dock
    assertEquals(
        computeDockAlignOffset({
            rightInset: 0,
            innerWidth: 1440,
            triggerRight: 1420,
        }),
        0,
    );
    // Trigger sits over right dock inset: shift left to clear dock + default 12px gap
    assertEquals(
        computeDockAlignOffset({
            rightInset: 64,
            innerWidth: 1440,
            triggerRight: 1420,
        }),
        56,
    );
    // Trigger already left of desired edge: clamp to 0
    assertEquals(
        computeDockAlignOffset({
            rightInset: 64,
            innerWidth: 1440,
            triggerRight: 1300,
        }),
        0,
    );
});
