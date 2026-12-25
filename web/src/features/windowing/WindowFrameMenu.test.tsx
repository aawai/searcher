import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { useState } from "react";
import { withUi } from "../../components/ui/test-helpers.ts";
import type { Direction, WindowPreset } from "./window-geometry.ts";

test("WindowFrameMenu: top-level keeps 4 layout presets and nests all 9 WCAG move/resize operations in submenu", () =>
    withUi(
        async (
            { document, host, render, actFlush, keyDown, mustQuery },
            ui,
        ) => {
            const { WindowFrameMenu } = await import("./WindowFrameMenu.tsx");

            const calls: string[] = [];
            const Harness = ({ resizeDisabled = false }: {
                resizeDisabled?: boolean;
            }) => {
                const [open, setOpen] = useState(false);
                return (
                    <ui.EscapeLayerProvider>
                        <WindowFrameMenu
                            title="设置"
                            open={open}
                            onOpenChange={setOpen}
                            resizeDisabled={resizeDisabled}
                            onApplyPreset={(
                                preset: WindowPreset,
                                message: string,
                            ) => {
                                calls.push(`preset:${preset}:${message}`);
                                setOpen(false);
                            }}
                            onBeginOperation={(
                                kind: "move" | "resize",
                                direction?: Direction,
                            ) => {
                                calls.push(
                                    direction
                                        ? `op:${kind}:${direction}`
                                        : `op:${kind}`,
                                );
                                setOpen(false);
                            }}
                        />
                    </ui.EscapeLayerProvider>
                );
            };

            await render(<Harness />);
            const trigger = mustQuery<HTMLButtonElement>(
                'button[aria-label="设置窗口菜单"]',
                host,
            );

            // Open top-level menu: 4 presets + 1 submenu trigger = 5 menuitems
            await actFlush(() => trigger.click(), 20);
            const topMenu = mustQuery<HTMLElement>('[role="menu"]');
            const topItems = Array.from(
                topMenu.querySelectorAll<HTMLElement>('[role="menuitem"]'),
            );
            assertEquals(
                topItems.map((el) => el.textContent?.trim()),
                [
                    "左半屏",
                    "右半屏",
                    "居中",
                    "默认大小",
                    "移动与缩放",
                ],
            );

            // Open submenu via keyboard ArrowRight on the subtrigger
            const subTrigger = topItems[4];
            assertEquals(subTrigger.getAttribute("aria-haspopup"), "menu");
            await actFlush(() => {
                subTrigger.focus();
                keyDown(subTrigger, "ArrowRight");
            }, 30);

            const subMenu = mustQuery<HTMLElement>(
                '[role="menu"][aria-label="移动与缩放"]',
            );
            const subItems = Array.from(
                subMenu.querySelectorAll<HTMLElement>('[role="menuitem"]'),
            );
            assertEquals(
                subItems.map((el) => el.textContent?.trim()),
                [
                    "移动",
                    "上边",
                    "下边",
                    "左边",
                    "右边",
                    "左上角",
                    "右上角",
                    "左下角",
                    "右下角",
                ],
            );

            // Trigger a keyboard move from submenu
            await actFlush(() => {
                subItems[0].focus();
                keyDown(subItems[0], "Enter");
            }, 30);
            assertEquals(calls, ["op:move"]);
            assertEquals(document.querySelector('[role="menu"]'), null);

            // Reopen and trigger a corner resize from submenu
            await actFlush(() => trigger.click(), 20);
            const reopenedSubTrigger = Array.from(
                document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
            )[4];
            await actFlush(() => {
                reopenedSubTrigger.focus();
                keyDown(reopenedSubTrigger, "Enter");
            }, 30);
            const seItem = Array.from(
                mustQuery<HTMLElement>(
                    '[role="menu"][aria-label="移动与缩放"]',
                ).querySelectorAll<HTMLElement>('[role="menuitem"]'),
            )[8];
            await actFlush(() => seItem.click(), 30);
            assertEquals(calls, ["op:move", "op:resize:se"]);

            // Reopen and click a layout preset
            await actFlush(() => trigger.click(), 20);
            const leftPreset = Array.from(
                document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
            )[0];
            await actFlush(() => leftPreset.click(), 30);
            assertEquals(calls, [
                "op:move",
                "op:resize:se",
                "preset:left:窗口已移到左半屏",
            ]);

            // Maximized state disables the submenu trigger while keeping presets enabled
            await render(<Harness resizeDisabled />);
            const maxTrigger = mustQuery<HTMLButtonElement>(
                'button[aria-label="设置窗口菜单"]',
                host,
            );
            await actFlush(() => maxTrigger.click(), 20);
            const maxItems = Array.from(
                document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
            );
            assertEquals(maxItems[0].hasAttribute("data-disabled"), false);
            assertEquals(maxItems[4].getAttribute("aria-disabled"), "true");
        },
    ));
