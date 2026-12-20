import { assertEquals } from "@std/assert";
import { MemoryRouter } from "react-router-dom";
import type { ThemeId } from "@shared/contracts.ts";
import { withUi } from "../ui/test-helpers.ts";
import { EscapeLayerProvider } from "../ui/escape-layer-stack.tsx";
import { Popover, PopoverContent } from "../ui/popover.tsx";
import type { AppearancePresetMatchable } from "./appearance-presets.ts";
import AppearancePickerBody from "./AppearancePickerBody.tsx";

function renderPicker(overrides?: Partial<{
    theme: ThemeId;
    resolvedScheme: "light" | "dark";
    accent: AppearancePresetMatchable["accent"];
    botanicalScene: AppearancePresetMatchable["botanicalScene"];
    glassIntensity: AppearancePresetMatchable["glassIntensity"];
    shape: AppearancePresetMatchable["shape"];
    wallpaper: string;
    onThemeChange: (next: ThemeId) => void;
    onPatchAppearance: (patch: Partial<AppearancePresetMatchable>) => void;
}>) {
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
                            glassIntensity={overrides?.glassIntensity ??
                                "regular"}
                            shape={overrides?.shape ?? "rounded"}
                            wallpaper={overrides?.wallpaper ?? ""}
                            darkWallpaperMode="follow"
                            darkWallpaper=""
                            wallpaperPresentations={{}}
                            canLoadWallpaperHistory={false}
                            historyOwnerKey={null}
                            onThemeChange={overrides?.onThemeChange ??
                                (() => {})}
                            onPatchAppearance={overrides?.onPatchAppearance ??
                                (() => {})}
                            onWallpaperChange={() => {}}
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

Deno.test("AppearancePickerBody streamlines to 3 curated presets, 3 mode options, and more link", async () => {
    await withSafeDispatchEvent(() =>
        withUi(async ({ document, render, actFlush }) => {
        const patches: Array<Partial<AppearancePresetMatchable>> = [];
        const themes: ThemeId[] = [];
        await render(
            renderPicker({
                wallpaper: "/api/wallpaper/custom",
                onThemeChange: (next) => themes.push(next),
                onPatchAppearance: (patch) => patches.push(patch),
            }),
            20,
        );

        const presets = document.body.querySelectorAll<HTMLButtonElement>(
            "[data-picker-preset]",
        );
        assertEquals(presets.length, 3);
        assertEquals(presets[0].getAttribute("aria-pressed"), "true");
        assertEquals(presets[1].getAttribute("aria-pressed"), "false");
        assertEquals(presets[2].getAttribute("aria-pressed"), "false");

        // No flat accent swatches, botanical species grid, or 4-tier dark mode selector
        assertEquals(
            document.body.querySelectorAll(".accent-swatch-color").length,
            0,
        );
        assertEquals(
            document.body.querySelectorAll(".botanical-choice").length,
            0,
        );
        assertEquals(
            document.body.querySelectorAll(
                '[data-testid^="appearance-picker-dark-mode-"]',
            ).length,
            0,
        );

        // Applying a preset updates appearance fields without touching custom wallpapers
        await actFlush(() => {
            presets[1].click();
        }, 10);
        assertEquals(patches.length, 1);
        assertEquals(patches[0], {
            theme: "light",
            accent: "mono",
            botanicalScene: null,
            glassIntensity: "soft",
            shape: "rounded",
        });
        assertEquals(
            "wallpaper" in (patches[0] as Record<string, unknown>),
            false,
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

        const moreLink = document.body.querySelector<HTMLAnchorElement>(
            ".appearance-picker-more",
        );
        assertEquals(moreLink?.getAttribute("href"), "/settings/appearance");
        })
    );
});

Deno.test("AppearancePickerBody indicates high-contrast theme and lets user exit to standard mode", async () => {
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

        assertEquals(
            document.body.textContent?.includes("高对比"),
            true,
        );
        const modes = document.body.querySelectorAll<HTMLElement>(
            "[data-picker-theme]",
        );
        assertEquals(modes.length, 3);
        for (const mode of modes) {
            assertEquals(mode.getAttribute("aria-checked"), "false");
        }

        await actFlush(() => {
            modes[1].click();
        }, 10);
        assertEquals(themes, ["light"]);
        })
    );
});
