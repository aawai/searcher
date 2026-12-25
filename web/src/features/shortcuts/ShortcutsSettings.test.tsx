import { test } from "vitest";
import { assertEquals, assertStringIncludes } from "@std/assert";
import ReactDOMServer from "react-dom/server";
import { routes, settingsTab } from "../../app/routes.ts";
import {
    commandTakesQuery,
    KEYBOARD_SHORTCUTS,
    SEARCH_QUICK_COMMANDS,
} from "./shortcut-catalog.ts";
import { ShortcutsSettings } from "./ShortcutsSettings.tsx";
import { BookmarkletSection } from "../share/BookmarkletSection.tsx";

test("routes: settings tab routes and resolution contract", () => {
    assertEquals(routes.settings("general"), "/settings/general");
    assertEquals(settingsTab("/settings"), "general");
    assertEquals(settingsTab("/settings/general"), "general");
    assertEquals(settingsTab("/settings/search"), "general");
    assertEquals(routes.settings("shortcuts"), "/settings/shortcuts");
    assertEquals(settingsTab("/settings/shortcuts"), "shortcuts");
    assertEquals(settingsTab("/settings/shortcuts/extra"), null);
    assertEquals(settingsTab("/settings/unknown"), null);
});

test("ShortcutsSettings: renders catalog, keeps / for focus-search and Mod+K for command-palette, formats macOS keycaps & sr-only, and BookmarkletSection works standalone", () => {
    const otherHtml = ReactDOMServer.renderToString(
        <ShortcutsSettings platform="other" />,
    );
    for (const item of KEYBOARD_SHORTCUTS) {
        assertStringIncludes(otherHtml, item.action);
    }
    assertStringIncludes(otherHtml, "文档正文中用于插入链接");

    for (const cmd of SEARCH_QUICK_COMMANDS) {
        assertStringIncludes(otherHtml, cmd.action);
        assertStringIncludes(otherHtml, cmd.prefix);
        if (commandTakesQuery(cmd)) {
            assertStringIncludes(otherHtml, `${cmd.prefix} 关键词`);
        }
    }

    const focusTitleMatches =
        otherHtml.match(/class="settings-row-title"[^>]*>聚焦主搜索框</g) ?? [];
    assertEquals(focusTitleMatches.length, 1);
    for (
        const expected of [
            ">/<",
            ">Ctrl + K<",
            "需要登录",
        ]
    ) {
        assertStringIncludes(otherHtml, expected);
    }
    assertEquals(otherHtml.includes("网页剪藏书签"), false);
    assertEquals(otherHtml.includes(">或<"), false);
    assertEquals(
        (otherHtml.match(/<kbd[^>]*>Ctrl \+ K<\/kbd>/g) ?? []).length,
        2,
    );
    assertEquals(
        otherHtml.includes("首页非可编辑区域 · 全局，需要登录"),
        false,
    );

    const macHtml = ReactDOMServer.renderToString(
        <ShortcutsSettings platform="mac" />,
    );
    for (
        const expected of [
            "⌘ K",
            "⌘ ⇧ X",
            "⌘ Enter",
            "Command K",
            "Command Shift X",
            "Command Enter",
            'data-platform="mac"',
        ]
    ) {
        assertStringIncludes(macHtml, expected);
    }
    assertEquals(
        (macHtml.match(/class="sr-only"[^>]*>快捷键：/g) ?? []).length,
        KEYBOARD_SHORTCUTS.length,
    );
    assertEquals(
        (macHtml.match(/class="sr-only"[^>]*>快捷命令：/g) ?? []).length,
        SEARCH_QUICK_COMMANDS.length,
    );

    const withOrigin = ReactDOMServer.renderToString(
        <BookmarkletSection origin="https://searcher.example.com" />,
    );
    assertStringIncludes(withOrigin, "剪藏到 Searcher");
    assertEquals(withOrigin.includes("javascript:"), false);

    const invalidOrigin = ReactDOMServer.renderToString(
        <BookmarkletSection origin="javascript:alert(1)" />,
    );
    assertStringIncludes(invalidOrigin, "暂不可用");
});
