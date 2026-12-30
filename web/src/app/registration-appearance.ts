import {
    normalizeAccent,
    normalizeDarkWallpaperMode,
    normalizeVisualStyle,
    type RegistrationInitialPreferences,
} from "@shared/contracts.ts";
import { normalizeUiGlassIntensity } from "./appearance-first-frame.ts";
import type { Appearance } from "./state.tsx";

/**
 * Extracts pure scalar appearance preferences to seed a newly registered
 * account from the current anonymous browser session. Intentionally excludes
 * anonymous wallpaper blobs/URLs and account-only settings.
 */
export function extractGuestRegistrationPreferences(
    appearance: Appearance,
): RegistrationInitialPreferences {
    return {
        defaultEngine: appearance.engine,
        theme: appearance.theme,
        accent: appearance.accent,
        searchShape: appearance.shape,
        glassIntensity: appearance.glassIntensity,
        visualStyle: appearance.visualStyle,
        tabIcon: appearance.tabIcon,
        darkWallpaperMode: appearance.darkWallpaperMode,
        botanicalScene: appearance.botanicalScene,
        searchTarget: appearance.target === "new_tab" ? "new" : "same",
        showHomeDate: appearance.showHomeDate,
        showHomeTime: appearance.showHomeTime,
        homeMastheadCollapsed: appearance.homeMastheadCollapsed,
    };
}

export function appearanceFromInitialPreferences(
    prefs: RegistrationInitialPreferences,
): Partial<Appearance> {
    const patch: Partial<Appearance> = {};
    if (prefs.defaultEngine !== undefined) patch.engine = prefs.defaultEngine;
    if (prefs.theme !== undefined) patch.theme = prefs.theme;
    if (prefs.accent !== undefined) {
        patch.accent = normalizeAccent(prefs.accent);
    }
    if (prefs.searchShape !== undefined) patch.shape = "rounded";
    if (prefs.glassIntensity !== undefined) {
        patch.glassIntensity = normalizeUiGlassIntensity(prefs.glassIntensity);
    }
    if (prefs.visualStyle !== undefined) {
        patch.visualStyle = normalizeVisualStyle(prefs.visualStyle);
    }
    if (prefs.tabIcon !== undefined) patch.tabIcon = prefs.tabIcon;
    if (prefs.darkWallpaperMode !== undefined) {
        patch.darkWallpaperMode = normalizeDarkWallpaperMode(
            prefs.darkWallpaperMode,
        );
    }
    if (prefs.botanicalScene !== undefined) {
        patch.botanicalScene = prefs.botanicalScene;
    }
    if (prefs.searchTarget !== undefined) {
        patch.target = prefs.searchTarget === "new" ? "new_tab" : "current";
    }
    if (prefs.showHomeDate !== undefined) {
        patch.showHomeDate = prefs.showHomeDate;
    }
    if (prefs.showHomeTime !== undefined) {
        patch.showHomeTime = prefs.showHomeTime;
    }
    if (prefs.homeMastheadCollapsed !== undefined) {
        patch.homeMastheadCollapsed = prefs.homeMastheadCollapsed;
    }
    return patch;
}
