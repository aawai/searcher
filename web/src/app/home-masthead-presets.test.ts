import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    describeHomeMasthead,
    HOME_MASTHEAD_PRESETS,
    homeMastheadPresetPatch,
    resolveHomeMastheadMode,
} from "./home-masthead-presets.ts";

test("home-masthead-presets: lossless round-trip across all three semantic tiers", () => {
    for (const preset of ["minimal", "standard", "full"] as const) {
        const fields = HOME_MASTHEAD_PRESETS[preset];
        assertEquals(resolveHomeMastheadMode(fields, true), preset);
        assertEquals(resolveHomeMastheadMode(fields, false), preset);
        assertEquals(homeMastheadPresetPatch(preset, true), fields);
    }

    // Signed-in default appearance maps directly to standard.
    assertEquals(
        resolveHomeMastheadMode(
            {
                showHomeDate: true,
                showHomeTime: false,
                showHomeContinue: true,
                homeMastheadCollapsed: true,
            },
            true,
        ),
        "standard",
    );

    // Non-preset combinations preserve all persisted booleans and report "custom".
    assertEquals(
        resolveHomeMastheadMode(
            {
                showHomeDate: true,
                showHomeTime: true,
                showHomeContinue: false,
                homeMastheadCollapsed: true,
            },
            true,
        ),
        "custom",
    );

    // Guests ignore showHomeContinue when matching and do not overwrite it in patches.
    assertEquals(
        resolveHomeMastheadMode(
            {
                showHomeDate: true,
                showHomeTime: false,
                showHomeContinue: false,
                homeMastheadCollapsed: true,
            },
            false,
        ),
        "standard",
    );
    const guestPatch = homeMastheadPresetPatch("minimal", false);
    assertEquals("showHomeContinue" in guestPatch, false);
    assertEquals(guestPatch, {
        showHomeDate: false,
        showHomeTime: false,
        homeMastheadCollapsed: true,
    });

    assertEquals(
        describeHomeMasthead(HOME_MASTHEAD_PRESETS.standard, true),
        "显示日期、继续 · 小屏收起",
    );
    assertEquals(
        describeHomeMasthead(HOME_MASTHEAD_PRESETS.minimal, true),
        "仅搜索框与置顶 · 小屏收起",
    );
});
