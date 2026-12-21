import { assertEquals } from "@std/assert";
import { MemoryRouter } from "react-router-dom";
import type {
    AccentPreference,
    DarkWallpaperMode,
    ThemeId,
} from "@shared/contracts.ts";
import type { BotanicalSpecies } from "@shared/wallpaper.ts";
import { withUi } from "../ui/test-helpers.ts";
import { EscapeLayerProvider } from "../ui/escape-layer-stack.tsx";
import { Popover, PopoverContent } from "../ui/popover.tsx";
import { computeDockAlignOffset } from "./AppearancePicker.tsx";
import AppearancePickerBody from "./AppearancePickerBody.tsx";

function renderPicker(
    overrides?: Partial<{
        theme: ThemeId;
        resolvedScheme: "light" | "dark";
        accent: AccentPreference;
        botanicalScene: BotanicalSpecies | null;
        wallpaper: string;
        darkWallpaperMode: DarkWallpaperMode;
        darkWallpaper: string;
        onThemeChange: (next: ThemeId) => void;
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

Deno.test("AppearancePickerBody renders mode, 7 accents with fallback title, botanical controls, and more link without presets", async () => {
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

Deno.test("AppearancePickerBody hides dark wallpaper strategy without wallpaper and keeps it visible in canvas mode when wallpaper exists", async () => {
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

Deno.test("AppearancePickerBody supports orthogonal high-contrast toggle and preserves contrast when switching light/dark", async () => {
    await withSafeDispatchEvent(() =>
        withUi(async ({ document, render, actFlush }) => {
            const themes: ThemeId[] = [];
            await render(
                renderPicker({
                    theme: "high-contrast-dark",
                    resolvedScheme: "dark",
                    onThemeChange: (next) => themes.push(next),
                }),
                20,
            );

            const contrastBtn = document.body.querySelector<HTMLButtonElement>(
                "[data-picker-high-contrast]",
            );
            assertEquals(Boolean(contrastBtn), true);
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
            // Clicking contrast toggle turns high contrast off to resolved scheme
            await actFlush(() => {
                contrastBtn?.click();
            }, 10);
            assertEquals(themes, [
                "high-contrast-light",
                "system",
                "dark",
            ]);

            // When in standard mode (system resolved light), contrast toggle enables high-contrast-light
            // and immediately toggling it off returns to "system".
            themes.length = 0;
            await render(
                renderPicker({
                    theme: "system",
                    resolvedScheme: "light",
                    onThemeChange: (next) => themes.push(next),
                }),
                20,
            );
            const contrastOff = document.body.querySelector<HTMLButtonElement>(
                "[data-picker-high-contrast]",
            );
            assertEquals(contrastOff?.getAttribute("aria-pressed"), "false");
            await actFlush(() => {
                contrastOff?.click();
            }, 10);
            assertEquals(themes, ["high-contrast-light"]);

            await render(
                renderPicker({
                    theme: "high-contrast-light",
                    resolvedScheme: "light",
                    onThemeChange: (next) => themes.push(next),
                }),
                20,
            );
            await actFlush(() => {
                document.body.querySelector<HTMLButtonElement>(
                    "[data-picker-high-contrast]",
                )?.click();
            }, 10);
            assertEquals(themes, ["high-contrast-light", "system"]);

            // Turning on from system, switching mode manually, then turning off stays on that scheme
            themes.length = 0;
            await render(
                renderPicker({
                    theme: "system",
                    resolvedScheme: "light",
                    onThemeChange: (next) => themes.push(next),
                }),
                20,
            );
            await actFlush(() => {
                document.body.querySelector<HTMLButtonElement>(
                    "[data-picker-high-contrast]",
                )?.click();
            }, 10);
            await render(
                renderPicker({
                    theme: "high-contrast-light",
                    resolvedScheme: "light",
                    onThemeChange: (next) => themes.push(next),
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
                    onThemeChange: (next) => themes.push(next),
                }),
                20,
            );
            await actFlush(() => {
                document.body.querySelector<HTMLButtonElement>(
                    "[data-picker-high-contrast]",
                )?.click();
            }, 10);
            assertEquals(themes, [
                "high-contrast-light",
                "high-contrast-dark",
                "dark",
            ]);
        })
    );
});

Deno.test("computeDockAlignOffset offsets popover clear of right dock and clamps at zero", () => {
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
