import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    formatShortcut,
    formatShortcutAccessible,
    KEYBOARD_SHORTCUTS,
    matchesShortcut,
    matchSearchCommands,
    parseCommandPrefix,
    SEARCH_QUICK_COMMANDS,
    SHORTCUTS,
} from "./shortcut-catalog.ts";

test("catalog invariants, platform formatting, and shortcut matching", () => {
    assertEquals(
        new Set(KEYBOARD_SHORTCUTS.map((e) => e.id)).size,
        KEYBOARD_SHORTCUTS.length,
    );
    assertEquals(
        new Set(SEARCH_QUICK_COMMANDS.map((e) => e.prefix)).size,
        SEARCH_QUICK_COMMANDS.length,
    );
    for (const entry of SEARCH_QUICK_COMMANDS) {
        assertEquals(/^\/\S+$/u.test(entry.prefix), true);
    }

    assertEquals("focusSearch" in SHORTCUTS, false);
    assertEquals(
        KEYBOARD_SHORTCUTS.some((e) => e.id === "focus-search"),
        false,
    );
    assertEquals(
        KEYBOARD_SHORTCUTS.filter(
            (e) =>
                e.section === "global" &&
                e.binding.key.toLowerCase() === "k" &&
                Boolean(e.binding.modifiers?.includes("mod")),
        ).map((e) => e.id),
        ["command-palette"],
    );

    assertEquals(
        formatShortcut(SHORTCUTS.commandPalette.binding, "mac"),
        "⌘ K",
    );
    assertEquals(
        formatShortcut(SHORTCUTS.commandPalette.binding, "other"),
        "Ctrl + K",
    );
    assertEquals(formatShortcut(SHORTCUTS.noteStrike.binding, "mac"), "⌘ ⇧ X");
    assertEquals(
        formatShortcut(SHORTCUTS.noteStrike.binding, "other"),
        "Ctrl + Shift + X",
    );
    assertEquals(
        formatShortcut(SHORTCUTS.searchNewTab.binding, "mac"),
        "⌘ Enter",
    );
    assertEquals(
        formatShortcut(
            { key: "x", modifiers: ["shift", "alt", "mod"] },
            "other",
        ),
        "Ctrl + Alt + Shift + X",
    );
    assertEquals(
        formatShortcutAccessible(SHORTCUTS.noteStrike.binding, "mac"),
        "Command Shift X",
    );

    const event = {
        key: "K",
        ctrlKey: true,
        metaKey: false,
        shiftKey: false,
        altKey: false,
    };
    assertEquals(
        matchesShortcut(event, SHORTCUTS.commandPalette.binding),
        true,
    );
    assertEquals(
        matchesShortcut(
            { ...event, ctrlKey: false, metaKey: true },
            SHORTCUTS.noteLink.binding,
        ),
        true,
    );
    for (
        const extra of [
            { shiftKey: true },
            { altKey: true },
            { metaKey: true },
            { defaultPrevented: true },
            { isComposing: true },
            { ctrlKey: false },
        ]
    ) {
        assertEquals(
            matchesShortcut(
                { ...event, ...extra },
                SHORTCUTS.commandPalette.binding,
            ),
            false,
        );
    }
    assertEquals(
        matchesShortcut(
            { ...event, key: "X", shiftKey: true },
            SHORTCUTS.noteStrike.binding,
        ),
        true,
    );
    assertEquals(
        matchesShortcut(
            { ...event, key: "/", ctrlKey: false },
            SHORTCUTS.focusSearchSlash.binding,
        ),
        true,
    );
    assertEquals(
        matchesShortcut(
            { ...event, key: "/" },
            SHORTCUTS.focusSearchSlash.binding,
        ),
        false,
    );
});

test("parseCommandPrefix extracts command, engine, AI mode, and rest without pollution", () => {
    for (const entry of SEARCH_QUICK_COMMANDS) {
        const parsed = parseCommandPrefix(
            `  ${entry.prefix.toUpperCase()}\t query  `,
        );
        assertEquals([parsed?.rest, parsed?.hasSpace], ["query", true]);
        assertEquals(
            parsed?.targetEngine,
            entry.target.type === "engine" ? entry.target.engine : undefined,
        );
        assertEquals(parsed?.isAi, entry.target.type === "mode");
        assertEquals(parseCommandPrefix(`${entry.prefix}extra query`), null);
    }

    for (
        const raw of [
            "/unknown query",
            "query /g",
            "rust 教程",
            "https://example.com",
        ]
    ) {
        assertEquals(parseCommandPrefix(raw), null);
    }

    const expectPrefix = (
        input: string,
        command: string,
        rest: string,
        targetEngine: "google" | "baidu" | "bing" | "duckduckgo" | undefined,
        hasSpace: boolean,
        prefix: string,
        isAi = false,
    ) => assertEquals(parseCommandPrefix(input), {
        command,
        rest,
        isAi,
        targetEngine,
        hasSpace,
        prefix,
    });

    expectPrefix("/g", "g", "", "google", false, "/g");
    expectPrefix("/ba", "ba", "", "baidu", false, "/ba");
    expectPrefix("/b ", "b", "", "bing", true, "/b ");
    expectPrefix(
        "/g rust language",
        "g",
        "rust language",
        "google",
        true,
        "/g ",
    );
    expectPrefix("/d deno 2.0", "d", "deno 2.0", "duckduckgo", true, "/d ");
    expectPrefix(
        "/ai 今天天气怎么样",
        "ai",
        "今天天气怎么样",
        undefined,
        true,
        "/ai ",
        true,
    );
});

test("matchSearchCommands filters by prefix/action and capability scope", () => {
    const all = { aiAvailable: true, signedIn: true };
    const guestCtx = { aiAvailable: false, signedIn: false };
    const ids = (raw: string, context = all) =>
        matchSearchCommands(raw, context).map((e) => e.id);

    assertEquals(ids("hello"), []);
    assertEquals(ids("/g rust"), []);
    assertEquals(ids("/g "), []);
    assertEquals(ids("/").length, SEARCH_QUICK_COMMANDS.length);
    assertEquals(ids("/b"), ["bing", "baidu"]);
    assertEquals(ids("  /DARK"), ["theme-dark"]);
    assertEquals(ids("/壁纸"), ["wallpaper"]);
    assertEquals(ids("/ai", all), ["ai"]);
    assertEquals(ids("/ai", { aiAvailable: false, signedIn: true }), []);
    assertEquals(ids("/设置", guestCtx), ["settings"]);
    assertEquals(ids("/快捷键", guestCtx), ["shortcuts"]);

    const guest = ids("/", guestCtx);
    for (const hidden of ["ai", "trash", "notes", "apps"]) {
        assertEquals(guest.includes(hidden), false);
    }
    for (
        const kept of [
            "google",
            "theme-dark",
            "wallpaper",
            "settings",
            "shortcuts",
        ]
    ) {
        assertEquals(guest.includes(kept), true);
    }
});
