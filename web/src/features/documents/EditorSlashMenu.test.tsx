import { test } from "vitest";
import { assertEquals, assertNotEquals } from "@std/assert";
import { withMounted } from "../../testing/react.ts";
import {
    EditorSlashMenu,
    SLASH_MENU_ITEM_ICONS,
} from "./EditorSlashMenu.tsx";
import {
    filterSlashMenuItems,
    SLASH_MENU_GROUP_LABELS,
    SLASH_MENU_ITEMS,
} from "./slash-menu.ts";

test("EditorSlashMenu: renders all groups, contiguous flat indices, shortcut hints, and distinct attachment icon", () =>
    withMounted(async ({ host, render }) => {
        const portal = host.ownerDocument.createElement("div");
        host.appendChild(portal);
        await render(
            <EditorSlashMenu
                items={SLASH_MENU_ITEMS}
                activeIndex={5}
                position={{ top: 120, left: 80 }}
                portalContainer={portal}
                onHoverIndex={() => {}}
                onSelect={() => {}}
            />,
        );

        const groupLabels = [
            ...portal.querySelectorAll(".editor-slash-menu__group-label"),
        ].map((el) => el.textContent);
        assertEquals(groupLabels, [
            SLASH_MENU_GROUP_LABELS.text,
            SLASH_MENU_GROUP_LABELS.list,
            SLASH_MENU_GROUP_LABELS.insert,
        ]);

        const separators = portal.querySelectorAll(
            ".editor-slash-menu__separator",
        );
        assertEquals(separators.length, 2);

        const options = [
            ...portal.querySelectorAll<HTMLButtonElement>('[role="option"]'),
        ];
        assertEquals(options.length, SLASH_MENU_ITEMS.length);
        assertEquals(
            options.map((el) => el.getAttribute("data-slash-index")),
            SLASH_MENU_ITEMS.map((_, idx) => String(idx)),
        );
        assertEquals(options[5].getAttribute("aria-selected"), "true");
        assertEquals(options[5].classList.contains("is-active"), true);
        assertEquals(
            options[5].querySelector(".editor-slash-menu__hint")?.textContent,
            "1.",
        );

        assertNotEquals(
            SLASH_MENU_ITEM_ICONS.attachment,
            SLASH_MENU_ITEM_ICONS.paragraph,
        );
        for (const item of SLASH_MENU_ITEMS) {
            assertEquals(Boolean(SLASH_MENU_ITEM_ICONS[item.id]), true);
        }
    }));

test("EditorSlashMenu: renders only matching group when filtered and empty state when unmatched", () =>
    withMounted(async ({ host, render }) => {
        const portal = host.ownerDocument.createElement("div");
        host.appendChild(portal);
        const filtered = filterSlashMenuItems("table");
        await render(
            <EditorSlashMenu
                items={filtered}
                activeIndex={0}
                position={{ top: 600, left: 80 }}
                portalContainer={portal}
                onHoverIndex={() => {}}
                onSelect={() => {}}
            />,
        );

        assertEquals(filtered.length, 1);
        assertEquals(
            portal.querySelectorAll(".editor-slash-menu__group-label").length,
            1,
        );
        assertEquals(
            portal.querySelectorAll(".editor-slash-menu__separator").length,
            0,
        );
        assertEquals(
            portal.querySelector('[role="option"]')?.getAttribute(
                "data-slash-id",
            ),
            "table",
        );

        await render(
            <EditorSlashMenu
                items={[]}
                activeIndex={0}
                position={{ top: 600, left: 80 }}
                portalContainer={portal}
                onHoverIndex={() => {}}
                onSelect={() => {}}
            />,
        );

        assertEquals(portal.querySelectorAll('[role="option"]').length, 0);
        assertEquals(
            portal.querySelector(".editor-slash-menu")?.textContent?.trim(),
            "没有匹配的命令",
        );
    }));
