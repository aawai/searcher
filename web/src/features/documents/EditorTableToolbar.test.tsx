import { test } from "vitest";
import { assert, assertEquals } from "@std/assert";
import { EscapeLayerProvider } from "../../components/ui/escape-layer-stack.tsx";
import { withMounted } from "../../testing/react.ts";
import type { ActiveTableInfo } from "../markdown-editor/commands.ts";
import { EditorTableToolbar } from "./EditorTableToolbar.tsx";

function makeTableInfo(
    overrides: Partial<ActiveTableInfo> = {},
): ActiveTableInfo {
    return {
        tablePos: 0,
        align: "left",
        rowIndex: 1,
        colIndex: 0,
        rowCount: 3,
        colCount: 3,
        canDeleteRow: true,
        canDeleteCol: true,
        canMergeCells: false,
        canSplitCell: false,
        canMoveRowUp: true,
        canMoveRowDown: true,
        canMoveColLeft: false,
        canMoveColRight: true,
        isHeaderRow: true,
        isHeaderCol: false,
        hasCustomColWidths: false,
        currentColWidth: null,
        canWidenCol: true,
        canNarrowCol: true,
        canClearCells: true,
        isCellSelection: false,
        isResizing: false,
        ...overrides,
    };
}

function mockRect(
    el: HTMLElement,
    rect: { top: number; left: number; width: number; height: number },
) {
    Object.defineProperty(el, "getBoundingClientRect", {
        configurable: true,
        value: () => ({
            ...rect,
            right: rect.left + rect.width,
            bottom: rect.top + rect.height,
            x: rect.left,
            y: rect.top,
            toJSON: () => ({}),
        }),
    });
}

test("EditorTableToolbar: wide host shows alignment buttons directly on the toolbar", () =>
    withMounted(async ({ host, render }) => {
        const portalHost = document.createElement("div");
        const clipEl = document.createElement("div");
        mockRect(portalHost, { top: 0, left: 0, width: 800, height: 600 });
        mockRect(clipEl, { top: 120, left: 0, width: 800, height: 440 });
        host.appendChild(portalHost);
        host.appendChild(clipEl);

        await render(
            <EditorTableToolbar
                anchorRect={{ top: 240, bottom: 380, left: 80, right: 560 }}
                portalContainer={portalHost}
                clipContainer={clipEl}
                tableInfo={makeTableInfo()}
                onCommand={() => {}}
            />,
        );

        const toolbar = portalHost.querySelector<HTMLElement>(
            ".editor-table-toolbar",
        );
        assert(toolbar);
        assert(toolbar.querySelector('button[aria-label="左对齐"]'));
        assert(toolbar.querySelector('button[aria-label="居中对齐"]'));
        assert(toolbar.querySelector('button[aria-label="右对齐"]'));
    }));

test("EditorTableToolbar: narrow host folds alignment into overflow menu, keeps merge visible, and stays below clipRect.top", () =>
    withMounted(async ({ host, render, actFlush }) => {
        const portalHost = document.createElement("div");
        const clipEl = document.createElement("div");
        mockRect(portalHost, { top: 0, left: 0, width: 360, height: 640 });
        mockRect(clipEl, { top: 140, left: 0, width: 360, height: 460 });
        host.appendChild(portalHost);
        host.appendChild(clipEl);

        const commands: string[] = [];
        await render(
            <EscapeLayerProvider>
                <EditorTableToolbar
                    anchorRect={{ top: 152, bottom: 320, left: 16, right: 344 }}
                    portalContainer={portalHost}
                    clipContainer={clipEl}
                    tableInfo={makeTableInfo({
                        canMergeCells: true,
                        isCellSelection: true,
                    })}
                    onCommand={(cmd) => {
                        commands.push(cmd);
                    }}
                />
            </EscapeLayerProvider>,
        );

        const toolbar = portalHost.querySelector<HTMLElement>(
            ".editor-table-toolbar",
        );
        assert(toolbar);

        // Flipped below anchor rather than overlapping clipRect.top (140)
        const computedTop = Number.parseFloat(toolbar.style.top);
        assert(
            computedTop >= 148,
            `Expected toolbar top >= 148, got ${computedTop}`,
        );
        assertEquals(toolbar.style.left, "8px");

        // Primary row keeps merge, row/col controls, overflow, delete; hides alignment
        assert(toolbar.querySelector('button[aria-label="合并单元格"]'));
        assert(toolbar.querySelector('button[aria-label="上方插入行"]'));
        assert(toolbar.querySelector('button[aria-label="删除表格"]'));
        assertEquals(
            toolbar.querySelector('button[aria-label="左对齐"]'),
            null,
        );
        assertEquals(
            toolbar.querySelector('button[aria-label="居中对齐"]'),
            null,
        );
        assertEquals(
            toolbar.querySelector('button[aria-label="右对齐"]'),
            null,
        );

        // Opening overflow menu reveals alignment menu items
        const moreBtn = toolbar.querySelector<HTMLButtonElement>(
            'button[aria-label="更多表格操作"]',
        );
        assert(moreBtn);
        await actFlush(() => moreBtn.click());

        const menu = document.querySelector<HTMLElement>(
            '[aria-label="更多表格操作"][role="menu"]',
        );
        assert(menu, "Overflow menu should render");
        const menuText = menu.textContent ?? "";
        assert(menuText.includes("左对齐"));
        assert(menuText.includes("居中对齐"));
        assert(menuText.includes("右对齐"));

        const alignItems = Array.from(
            menu.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
        );
        assertEquals(alignItems.length, 3);
        assertEquals(alignItems[0].getAttribute("aria-checked"), "true");
        assertEquals(alignItems[2].getAttribute("aria-checked"), "false");
        await actFlush(() => alignItems[2].click());
        assertEquals(commands, ["alignRight"]);
    }));

test("EditorTableToolbar: prevents focus loss only for primary mouse pointerdown, not touch scrolling", () =>
    withMounted(async ({ host, render }) => {
        const portalHost = document.createElement("div");
        mockRect(portalHost, { top: 0, left: 0, width: 800, height: 600 });
        host.appendChild(portalHost);

        await render(
            <EditorTableToolbar
                anchorRect={{ top: 240, bottom: 380, left: 80, right: 560 }}
                portalContainer={portalHost}
                tableInfo={makeTableInfo()}
                onCommand={() => {}}
            />,
        );

        const toolbar = portalHost.querySelector<HTMLElement>(
            ".editor-table-toolbar",
        );
        assert(toolbar);

        const PointerEventCtor = globalThis.PointerEvent ?? globalThis.Event;
        const touchEvent = new PointerEventCtor("pointerdown", {
            bubbles: true,
            cancelable: true,
        });
        Object.defineProperty(touchEvent, "pointerType", { value: "touch" });
        Object.defineProperty(touchEvent, "button", { value: 0 });
        toolbar.dispatchEvent(touchEvent);
        assertEquals(touchEvent.defaultPrevented, false);

        const mouseEvent = new PointerEventCtor("pointerdown", {
            bubbles: true,
            cancelable: true,
        });
        Object.defineProperty(mouseEvent, "pointerType", { value: "mouse" });
        Object.defineProperty(mouseEvent, "button", { value: 0 });
        toolbar.dispatchEvent(mouseEvent);
        assertEquals(mouseEvent.defaultPrevented, true);
    }));
