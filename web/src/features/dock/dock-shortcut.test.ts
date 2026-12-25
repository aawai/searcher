import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    canTriggerDockFocusShortcut,
    resolveDockRouteFlags,
} from "./dock-shortcut.ts";

test("resolveDockRouteFlags: mounts dock on home, AI, and all window pages", () => {
    for (
        const pathname of [
            "/",
            "/ask",
            "/ask/conv-123",
            "/settings",
            "/settings/shortcuts",
            "/settings/appearance",
            "/account",
            "/trash",
        ]
    ) {
        const flags = resolveDockRouteFlags(pathname);
        assertEquals(
            flags.isDockRoute,
            true,
            `expected dock route: ${pathname}`,
        );
    }

    for (
        const pathname of [
            "/login",
            "/register",
            "/admin",
            "/admin/users",
            "/share",
            "/unknown",
        ]
    ) {
        const flags = resolveDockRouteFlags(pathname);
        assertEquals(
            flags.isDockRoute,
            false,
            `expected non-dock route: ${pathname}`,
        );
    }
});

test("canTriggerDockFocusShortcut: enables Mod+. on every mounted dock route including settings, account, and trash", () => {
    const base = {
        hasUser: true,
        suppressed: false,
        modalActive: false,
        keyboardOpen: false,
        ready: true,
    };

    for (
        const pathname of [
            "/",
            "/ask",
            "/ask/conv-1",
            "/settings",
            "/settings/shortcuts",
            "/account",
            "/trash",
        ]
    ) {
        assertEquals(
            canTriggerDockFocusShortcut({
                ...base,
                isDockRoute: resolveDockRouteFlags(pathname).isDockRoute,
            }),
            true,
            `Mod+. should work on ${pathname}`,
        );
    }

    assertEquals(
        canTriggerDockFocusShortcut({
            ...base,
            isDockRoute: resolveDockRouteFlags("/login").isDockRoute,
        }),
        false,
    );
    assertEquals(
        canTriggerDockFocusShortcut({
            ...base,
            hasUser: false,
            isDockRoute: true,
        }),
        false,
    );
    assertEquals(
        canTriggerDockFocusShortcut({
            ...base,
            suppressed: true,
            isDockRoute: true,
        }),
        false,
    );
    assertEquals(
        canTriggerDockFocusShortcut({
            ...base,
            modalActive: true,
            isDockRoute: true,
        }),
        false,
    );
    assertEquals(
        canTriggerDockFocusShortcut({
            ...base,
            keyboardOpen: true,
            isDockRoute: true,
        }),
        false,
    );
    assertEquals(
        canTriggerDockFocusShortcut({
            ...base,
            ready: false,
            isDockRoute: true,
        }),
        false,
    );
});
