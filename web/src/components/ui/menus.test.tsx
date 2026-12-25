import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { useState } from "react";
import { flush } from "../../testing/react.ts";
import {
    contextMenuAt,
    hoverMouse,
    mousePointer,
    touchPointer,
    withUi,
} from "./test-helpers.ts";

test("Phase 3 menus: DropdownMenu click/Enter onClick bridge, closeOnClick=false, radio, and highlight", () =>
    withUi(
        async (
            { document, host, render, actFlush, keyDown, query, mustQuery },
            ui,
        ) => {
            const log: string[] = [];
            const Harness = () => {
                const [radio, setRadio] = useState("a");
                return (
                    <ui.DropdownMenu>
                        <ui.DropdownMenuTrigger
                            render={
                                <ui.Button
                                    variant="outline"
                                    className="menu-btn"
                                />
                            }
                        >
                            Actions
                        </ui.DropdownMenuTrigger>
                        <ui.DropdownMenuContent>
                            <ui.DropdownMenuItem
                                onClick={() => log.push("primary")}
                            >
                                Primary
                            </ui.DropdownMenuItem>
                            <ui.DropdownMenuItem
                                closeOnClick={false}
                                onClick={(e) => {
                                    e.preventDefault();
                                    log.push("stay");
                                }}
                            >
                                Stay Open
                            </ui.DropdownMenuItem>
                            <ui.DropdownMenuSeparator />
                            <ui.DropdownMenuRadioGroup
                                value={radio}
                                onValueChange={(next) => {
                                    setRadio(next);
                                    log.push(`radio:${next}`);
                                }}
                            >
                                <ui.DropdownMenuRadioItem
                                    value="a"
                                    closeOnClick
                                >
                                    Opt A
                                </ui.DropdownMenuRadioItem>
                                <ui.DropdownMenuRadioItem
                                    value="b"
                                    closeOnClick
                                >
                                    Opt B
                                </ui.DropdownMenuRadioItem>
                            </ui.DropdownMenuRadioGroup>
                        </ui.DropdownMenuContent>
                    </ui.DropdownMenu>
                );
            };

            await render(
                <ui.EscapeLayerProvider>
                    <Harness />
                </ui.EscapeLayerProvider>,
            );

            const trigger = mustQuery<HTMLButtonElement>(".menu-btn", host);

            // Open menu and click "Stay Open" (closeOnClick={false}): fires once and stays open.
            await actFlush(() => trigger.click(), 10);
            assertEquals(trigger.hasAttribute("data-open"), true);
            const items = Array.from(
                document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
            );
            assertEquals(items.length, 2);
            await actFlush(() => items[1].click(), 10);
            assertEquals(log, ["stay"]);
            mustQuery('[role="menu"]');

            // Keyboard highlight + Enter on first item ("Primary"): fires onClick once and closes.
            await actFlush(() => {
                items[0].focus();
                keyDown(items[0], "Enter");
            }, 20);
            assertEquals(log, ["stay", "primary"]);
            assertEquals(query('[role="menu"]'), null);

            // Re-open and select radio item "Opt B" (closeOnClick): updates value and closes.
            await actFlush(() => trigger.click(), 10);
            const radioItems = Array.from(
                document.querySelectorAll<HTMLElement>(
                    '[role="menuitemradio"]',
                ),
            );
            assertEquals(radioItems.length, 2);
            assertEquals(radioItems[0].getAttribute("aria-checked"), "true");
            await actFlush(() => radioItems[1].click(), 20);
            assertEquals(log, ["stay", "primary", "radio:b"]);
            assertEquals(query('[role="menu"]'), null);
        },
    ));

test("Phase 3 menus: ContextMenu right-click, data-slot=context-menu-content, and touch guard", () =>
    withUi(
        async ({ host, render, actFlush, keyDown, query, mustQuery }, ui) => {
            const log: string[] = [];
            await render(
                <ui.EscapeLayerProvider>
                    <ui.ContextMenu>
                        <ui.ContextMenuTrigger
                            render={<div className="ctx-target" />}
                        >
                            Tile
                        </ui.ContextMenuTrigger>
                        <ui.ContextMenuContent aria-label="Tile actions">
                            <ui.ContextMenuItem
                                onClick={() => log.push("rename")}
                            >
                                Rename
                            </ui.ContextMenuItem>
                            <ui.ContextMenuItem
                                variant="destructive"
                                onClick={() => log.push("delete")}
                            >
                                Delete
                            </ui.ContextMenuItem>
                        </ui.ContextMenuContent>
                    </ui.ContextMenu>
                </ui.EscapeLayerProvider>,
            );

            const target = mustQuery<HTMLElement>(".ctx-target", host);
            await actFlush(() => contextMenuAt(target, 40, 60), 10);

            assertEquals(target.hasAttribute("data-open"), true);
            const content = mustQuery('[data-slot="context-menu-content"]');
            assertEquals(content.getAttribute("role"), "menu");
            assertEquals(content.getAttribute("popover"), "manual");

            const touchEnd = new Event("touchend", {
                bubbles: true,
                cancelable: true,
            });
            target.dispatchEvent(touchEnd);
            assertEquals(touchEnd.defaultPrevented, true);

            const renameItem = mustQuery<HTMLElement>('[role="menuitem"]');
            await actFlush(() => {
                renameItem.focus();
                keyDown(renameItem, "Enter");
            }, 20);
            assertEquals(log, ["rename"]);
            assertEquals(query('[data-slot="context-menu-content"]'), null);
        },
    ));

test("Phase 3 menus: DocumentModeSwitch hover open keeps editor focus and restores focus cleanly", () =>
    withUi(
        async (
            { document, host, render, actFlush, keyDown, query, mustQuery },
            ui,
        ) => {
            const { DocumentModeSwitch } = await import(
                "../../features/documents/DocumentModeSwitch.tsx"
            );

            const editorEl = document.createElement("div");
            editorEl.tabIndex = 0;
            editorEl.className = "fake-prosemirror";
            document.body.appendChild(editorEl);

            const modeLog: string[] = [];
            const Harness = () => {
                const [mode, setMode] = useState<
                    "continuous" | "page" | "source"
                >(
                    "continuous",
                );
                return (
                    <DocumentModeSwitch
                        mode={mode}
                        pageDisabled={false}
                        editorOwner="doc-1"
                        hasRichEditorFocus={() =>
                            document.activeElement === editorEl}
                        getRichEditorElement={() => editorEl}
                        onChange={(next) => {
                            modeLog.push(next);
                            setMode(next);
                        }}
                    />
                );
            };

            await render(
                <ui.EscapeLayerProvider>
                    <Harness />
                </ui.EscapeLayerProvider>,
            );

            const trigger = mustQuery<HTMLButtonElement>(
                ".document-mode-trigger",
                host,
            );
            // Trigger omits native title tooltip to avoid overlapping the expanded inline pill.
            assertEquals(trigger.hasAttribute("title"), false);
            assertEquals(
                trigger.getAttribute("aria-label"),
                "视图模式，当前：连续",
            );
            editorEl.focus();
            assertEquals(document.activeElement, editorEl);

            // Mouse hover opens non-modal inline pill after 60ms without stealing editor focus.
            await actFlush(() => hoverMouse(trigger), 90);
            const popup = mustQuery<HTMLElement>(".document-view-switch");
            assertEquals(popup.dataset.docModeLayout, "inline");
            assertEquals(document.activeElement, editorEl);

            // Selecting "分页" closes menu and preserves focus on editorEl.
            const radios = Array.from(
                document.querySelectorAll<HTMLElement>(
                    '[role="menuitemradio"]',
                ),
            );
            assertEquals(radios.length, 3);
            await actFlush(() => radios[1].click(), 30);
            assertEquals(modeLog, ["page"]);
            assertEquals(query(".document-view-switch"), null);
            assertEquals(document.activeElement, editorEl);

            // Opening via keyboard ArrowDown supports ArrowRight/ArrowLeft navigation and Escape restores focus.
            await actFlush(() => {
                trigger.focus();
                keyDown(trigger, "ArrowDown");
            }, 20);
            const reopened = mustQuery<HTMLElement>(".document-view-switch");
            const navRadios = Array.from(
                reopened.querySelectorAll<HTMLElement>(
                    '[role="menuitemradio"]',
                ),
            );
            await actFlush(() => {
                navRadios[0].focus();
                keyDown(navRadios[0], "ArrowRight");
            }, 20);
            assertEquals(document.activeElement, navRadios[1]);
            await actFlush(() => {
                keyDown(navRadios[1], "ArrowLeft");
            }, 20);
            assertEquals(document.activeElement, navRadios[0]);
            await actFlush(() => {
                keyDown(document, "Escape");
            }, 30);
            assertEquals(query(".document-view-switch"), null);
            assertEquals(document.activeElement, trigger);

            // Hover-open followed by click promotes to click-opened and does not close on pointerleave.
            await actFlush(() => mousePointer(trigger, "pointerover"), 90);
            mustQuery(".document-view-switch");
            await actFlush(() => {
                trigger.click();
                mousePointer(trigger, "pointerout");
            }, 180);
            mustQuery(".document-view-switch");
        },
    ));

test("Phase 3 menus: DocumentModeSwitch falls back to vertical top menu when compact", () =>
    withUi(
        async ({ document, host, render, actFlush, mustQuery }, ui) => {
            const { DocumentModeSwitch } = await import(
                "../../features/documents/DocumentModeSwitch.tsx"
            );
            await render(
                <ui.EscapeLayerProvider>
                    <DocumentModeSwitch
                        mode="continuous"
                        pageDisabled={false}
                        compact
                        editorOwner="doc-compact"
                        hasRichEditorFocus={() => false}
                        getRichEditorElement={() => null}
                        onChange={() => {}}
                    />
                </ui.EscapeLayerProvider>,
            );
            const trigger = mustQuery<HTMLButtonElement>(
                ".document-mode-trigger",
                host,
            );
            await actFlush(() => trigger.click(), 30);
            const popup = mustQuery<HTMLElement>(".document-view-switch");
            assertEquals(popup.dataset.docModeLayout, "menu");
            assertEquals(
                popup.classList.contains("document-view-switch--inline"),
                false,
            );
            assertEquals(
                document.querySelectorAll('[role="menuitemradio"]').length,
                3,
            );
        },
    ));

test("Phase 3 menus: nested ContextMenu opens only innermost menu on right-click and touch long-press", () =>
    withUi(
        async (
            { document, host, render, actFlush, keyDown, mustQuery },
            ui,
        ) => {
            let outerPointerDownCount = 0;
            await render(
                <ui.EscapeLayerProvider>
                    <div onPointerDown={() => outerPointerDownCount++}>
                        <ui.ContextMenu>
                            <ui.ContextMenuTrigger
                                render={<div className="surface-target" />}
                            >
                                <ui.ContextMenu>
                                    <ui.ContextMenuTrigger
                                        render={<div className="tile-target" />}
                                    >
                                        Tile
                                    </ui.ContextMenuTrigger>
                                    <ui.ContextMenuContent aria-label="Tile actions">
                                        <ui.ContextMenuItem>
                                            Edit Tile
                                        </ui.ContextMenuItem>
                                    </ui.ContextMenuContent>
                                </ui.ContextMenu>
                            </ui.ContextMenuTrigger>
                            <ui.ContextMenuContent aria-label="Surface actions">
                                <ui.ContextMenuItem>
                                    New Folder
                                </ui.ContextMenuItem>
                            </ui.ContextMenuContent>
                        </ui.ContextMenu>
                    </div>
                </ui.EscapeLayerProvider>,
            );

            const surface = mustQuery<HTMLElement>(".surface-target", host);
            const tile = mustQuery<HTMLElement>(".tile-target", host);

            const assertSingleMenu = (label: string) => {
                const menus = Array.from(
                    document.querySelectorAll(
                        '[data-slot="context-menu-content"]',
                    ),
                );
                assertEquals(menus.length, 1);
                assertEquals(menus[0].getAttribute("aria-label"), label);
            };

            // Touch long-press on inner tile opens ONLY the tile menu and never blocks pointerdown propagation.
            await actFlush(async () => {
                touchPointer(tile, "pointerdown", 30, 40);
                await flush(600);
                touchPointer(tile, "pointerup", 30, 40);
            }, 20);
            assertEquals(outerPointerDownCount, 1);
            assertSingleMenu("Tile actions");

            await actFlush(() => {
                keyDown(document, "Escape");
            }, 20);
            assertEquals(
                document.querySelectorAll('[data-slot="context-menu-content"]')
                    .length,
                0,
            );

            // Right-click on inner tile opens ONLY the tile menu.
            await actFlush(() => contextMenuAt(tile, 30, 40), 10);
            assertSingleMenu("Tile actions");

            await actFlush(() => {
                keyDown(document, "Escape");
            }, 20);

            // Right-click on outer blank surface opens the surface menu.
            await actFlush(() => contextMenuAt(surface, 10, 10), 10);
            assertSingleMenu("Surface actions");
        },
    ));
