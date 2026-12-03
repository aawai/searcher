import { assertEquals, assertExists } from "@std/assert";
import { setupUiSdkDom } from "./test-dom.ts";

function flush(ms = 0): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

Deno.test("Phase 3 menus: DropdownMenu click/Enter onClick bridge, closeOnClick=false, radio, and highlight", async () => {
    const env = setupUiSdkDom();
    const React = await import("react");
    const { act, useState } = React;
    const { createRoot } = await import("react-dom/client");
    const { EscapeLayerProvider } = await import("./escape-layer-stack.tsx");
    const {
        DropdownMenu,
        DropdownMenuContent,
        DropdownMenuItem,
        DropdownMenuRadioGroup,
        DropdownMenuRadioItem,
        DropdownMenuSeparator,
        DropdownMenuTrigger,
    } = await import("./dropdown-menu.tsx");
    const { Button } = await import("./button.tsx");

    const host = env.document.createElement("div");
    env.document.body.appendChild(host);
    const root = createRoot(host);

    const log: string[] = [];

    const Harness = () => {
        const [radio, setRadio] = useState("a");
        return (
            <DropdownMenu>
                <DropdownMenuTrigger
                    render={<Button variant="outline" className="menu-btn" />}
                >
                    Actions
                </DropdownMenuTrigger>
                <DropdownMenuContent>
                    <DropdownMenuItem
                        onClick={() => log.push("primary")}
                    >
                        Primary
                    </DropdownMenuItem>
                    <DropdownMenuItem
                        closeOnClick={false}
                        onClick={(e) => {
                            e.preventDefault();
                            log.push("stay");
                        }}
                    >
                        Stay Open
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuRadioGroup
                        value={radio}
                        onValueChange={(next) => {
                            setRadio(next);
                            log.push(`radio:${next}`);
                        }}
                    >
                        <DropdownMenuRadioItem value="a" closeOnClick>
                            Opt A
                        </DropdownMenuRadioItem>
                        <DropdownMenuRadioItem value="b" closeOnClick>
                            Opt B
                        </DropdownMenuRadioItem>
                    </DropdownMenuRadioGroup>
                </DropdownMenuContent>
            </DropdownMenu>
        );
    };

    try {
        await act(async () => {
            root.render(
                <EscapeLayerProvider>
                    <Harness />
                </EscapeLayerProvider>,
            );
            await flush();
        });

        const trigger = host.querySelector<HTMLButtonElement>(".menu-btn");
        assertExists(trigger);

        // Open menu and click "Stay Open" (closeOnClick={false}): fires once and stays open.
        await act(async () => {
            trigger.click();
            await flush(10);
        });
        assertEquals(trigger.hasAttribute("data-open"), true);
        const items = Array.from(
            env.document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
        );
        assertEquals(items.length, 2);
        await act(async () => {
            items[1].click();
            await flush(10);
        });
        assertEquals(log, ["stay"]);
        assertExists(env.document.querySelector('[role="menu"]'));

        // Keyboard highlight + Enter on first item ("Primary"): fires onClick once and closes.
        await act(async () => {
            items[0].focus();
            items[0].dispatchEvent(
                new KeyboardEvent("keydown", {
                    key: "Enter",
                    bubbles: true,
                    cancelable: true,
                }),
            );
            await flush(20);
        });
        assertEquals(log, ["stay", "primary"]);
        assertEquals(env.document.querySelector('[role="menu"]'), null);

        // Re-open and select radio item "Opt B" (closeOnClick): updates value and closes.
        await act(async () => {
            trigger.click();
            await flush(10);
        });
        const radioItems = Array.from(
            env.document.querySelectorAll<HTMLElement>(
                '[role="menuitemradio"]',
            ),
        );
        assertEquals(radioItems.length, 2);
        assertEquals(radioItems[0].getAttribute("aria-checked"), "true");
        await act(async () => {
            radioItems[1].click();
            await flush(20);
        });
        assertEquals(log, ["stay", "primary", "radio:b"]);
        assertEquals(env.document.querySelector('[role="menu"]'), null);
    } finally {
        await act(async () => {
            root.unmount();
            await flush(20);
        });
        env.restore();
    }
});

Deno.test("Phase 3 menus: ContextMenu right-click, data-slot=context-menu-content, and touch guard", async () => {
    const env = setupUiSdkDom();
    const React = await import("react");
    const { act } = React;
    const { createRoot } = await import("react-dom/client");
    const { EscapeLayerProvider } = await import("./escape-layer-stack.tsx");
    const {
        ContextMenu,
        ContextMenuContent,
        ContextMenuItem,
        ContextMenuTrigger,
    } = await import("./context-menu.tsx");

    const host = env.document.createElement("div");
    env.document.body.appendChild(host);
    const root = createRoot(host);

    const log: string[] = [];

    try {
        await act(async () => {
            root.render(
                <EscapeLayerProvider>
                    <ContextMenu>
                        <ContextMenuTrigger
                            render={<div className="ctx-target" />}
                        >
                            Tile
                        </ContextMenuTrigger>
                        <ContextMenuContent aria-label="Tile actions">
                            <ContextMenuItem onClick={() => log.push("rename")}>
                                Rename
                            </ContextMenuItem>
                            <ContextMenuItem
                                variant="destructive"
                                onClick={() => log.push("delete")}
                            >
                                Delete
                            </ContextMenuItem>
                        </ContextMenuContent>
                    </ContextMenu>
                </EscapeLayerProvider>,
            );
            await flush();
        });

        const target = host.querySelector<HTMLElement>(".ctx-target");
        assertExists(target);

        await act(async () => {
            target.dispatchEvent(
                new MouseEvent("contextmenu", {
                    bubbles: true,
                    cancelable: true,
                    clientX: 40,
                    clientY: 60,
                }),
            );
            await flush(10);
        });

        assertEquals(target.hasAttribute("data-open"), true);
        const content = env.document.querySelector(
            '[data-slot="context-menu-content"]',
        );
        assertExists(content);
        assertEquals(content.getAttribute("role"), "menu");
        assertEquals(content.getAttribute("popover"), "manual");

        const touchEnd = new Event("touchend", {
            bubbles: true,
            cancelable: true,
        });
        target.dispatchEvent(touchEnd);
        assertEquals(touchEnd.defaultPrevented, true);

        const renameItem = env.document.querySelector<HTMLElement>(
            '[role="menuitem"]',
        );
        assertExists(renameItem);
        await act(async () => {
            renameItem.focus();
            renameItem.dispatchEvent(
                new KeyboardEvent("keydown", {
                    key: "Enter",
                    bubbles: true,
                    cancelable: true,
                }),
            );
            await flush(20);
        });

        assertEquals(log, ["rename"]);
        assertEquals(
            env.document.querySelector('[data-slot="context-menu-content"]'),
            null,
        );
    } finally {
        await act(async () => {
            root.unmount();
            await flush(20);
        });
        env.restore();
    }
});

Deno.test("Phase 3 menus: DocumentModeSwitch hover open keeps editor focus and restores focus cleanly", async () => {
    const env = setupUiSdkDom();
    const React = await import("react");
    const { act, useState } = React;
    const { createRoot } = await import("react-dom/client");
    const { EscapeLayerProvider } = await import("./escape-layer-stack.tsx");
    const { DocumentModeSwitch } = await import(
        "../../features/documents/DocumentModeSwitch.tsx"
    );

    const host = env.document.createElement("div");
    env.document.body.appendChild(host);
    const root = createRoot(host);

    const editorEl = env.document.createElement("div");
    editorEl.tabIndex = 0;
    editorEl.className = "fake-prosemirror";
    env.document.body.appendChild(editorEl);

    const modeLog: string[] = [];

    const Harness = () => {
        const [mode, setMode] = useState<"continuous" | "page" | "source">(
            "continuous",
        );
        return (
            <DocumentModeSwitch
                mode={mode}
                pageDisabled={false}
                editorOwner="doc-1"
                hasRichEditorFocus={() =>
                    env.document.activeElement === editorEl}
                getRichEditorElement={() => editorEl}
                onChange={(next) => {
                    modeLog.push(next);
                    setMode(next);
                }}
            />
        );
    };

    try {
        await act(async () => {
            root.render(
                <EscapeLayerProvider>
                    <Harness />
                </EscapeLayerProvider>,
            );
            await flush();
        });

        const trigger = host.querySelector<HTMLButtonElement>(
            ".document-mode-trigger",
        );
        assertExists(trigger);

        editorEl.focus();
        assertEquals(env.document.activeElement, editorEl);

        // Mouse hover opens non-modal menu after 60ms without stealing editor focus.
        await act(async () => {
            trigger.dispatchEvent(
                new PointerEvent("pointerenter", {
                    bubbles: false,
                    pointerType: "mouse",
                }),
            );
            trigger.dispatchEvent(
                new PointerEvent("pointerover", {
                    bubbles: true,
                    pointerType: "mouse",
                }),
            );
            await flush(90);
        });

        const menu = env.document.querySelector(".document-view-switch");
        assertExists(menu);
        assertEquals(env.document.activeElement, editorEl);

        // Selecting "分页" closes menu and preserves focus on editorEl.
        const radios = Array.from(
            env.document.querySelectorAll<HTMLElement>(
                '[role="menuitemradio"]',
            ),
        );
        assertEquals(radios.length, 3);
        await act(async () => {
            radios[1].click();
            await flush(30);
        });
        assertEquals(modeLog, ["page"]);
        assertEquals(env.document.querySelector(".document-view-switch"), null);
        assertEquals(env.document.activeElement, editorEl);

        // Opening via keyboard ArrowDown and closing via Escape returns focus to trigger.
        await act(async () => {
            trigger.focus();
            trigger.dispatchEvent(
                new KeyboardEvent("keydown", {
                    key: "ArrowDown",
                    bubbles: true,
                    cancelable: true,
                }),
            );
            await flush(20);
        });
        assertExists(env.document.querySelector(".document-view-switch"));
        await act(async () => {
            env.document.dispatchEvent(
                new KeyboardEvent("keydown", {
                    key: "Escape",
                    bubbles: true,
                    cancelable: true,
                }),
            );
            await flush(30);
        });
        assertEquals(env.document.querySelector(".document-view-switch"), null);
        assertEquals(env.document.activeElement, trigger);

        // Hover-open followed by click promotes to click-opened and does not close on pointerleave.
        await act(async () => {
            trigger.dispatchEvent(
                new PointerEvent("pointerover", {
                    bubbles: true,
                    pointerType: "mouse",
                }),
            );
            await flush(90);
        });
        assertExists(env.document.querySelector(".document-view-switch"));
        await act(async () => {
            trigger.click();
            trigger.dispatchEvent(
                new PointerEvent("pointerout", {
                    bubbles: true,
                    pointerType: "mouse",
                }),
            );
            await flush(180);
        });
        assertExists(env.document.querySelector(".document-view-switch"));
    } finally {
        await act(async () => {
            root.unmount();
            await flush(20);
        });
        env.restore();
    }
});

Deno.test("Phase 3 menus: nested ContextMenu opens only innermost menu on right-click and touch long-press", async () => {
    const env = setupUiSdkDom();
    const React = await import("react");
    const { act } = React;
    const { createRoot } = await import("react-dom/client");
    const { EscapeLayerProvider } = await import("./escape-layer-stack.tsx");
    const {
        ContextMenu,
        ContextMenuContent,
        ContextMenuItem,
        ContextMenuTrigger,
    } = await import("./context-menu.tsx");

    const host = env.document.createElement("div");
    env.document.body.appendChild(host);
    const root = createRoot(host);

    let outerPointerDownCount = 0;

    try {
        await act(async () => {
            root.render(
                <EscapeLayerProvider>
                    <div onPointerDown={() => outerPointerDownCount++}>
                        <ContextMenu>
                            <ContextMenuTrigger
                                render={<div className="surface-target" />}
                            >
                                <ContextMenu>
                                    <ContextMenuTrigger
                                        render={<div className="tile-target" />}
                                    >
                                        Tile
                                    </ContextMenuTrigger>
                                    <ContextMenuContent aria-label="Tile actions">
                                        <ContextMenuItem>
                                            Edit Tile
                                        </ContextMenuItem>
                                    </ContextMenuContent>
                                </ContextMenu>
                            </ContextMenuTrigger>
                            <ContextMenuContent aria-label="Surface actions">
                                <ContextMenuItem>New Folder</ContextMenuItem>
                            </ContextMenuContent>
                        </ContextMenu>
                    </div>
                </EscapeLayerProvider>,
            );
            await flush();
        });

        const surface = host.querySelector<HTMLElement>(".surface-target");
        const tile = host.querySelector<HTMLElement>(".tile-target");
        assertExists(surface);
        assertExists(tile);

        // Touch long-press on inner tile opens ONLY the tile menu and never blocks pointerdown propagation.
        await act(async () => {
            tile.dispatchEvent(
                new PointerEvent("pointerdown", {
                    bubbles: true,
                    cancelable: true,
                    pointerType: "touch",
                    isPrimary: true,
                    button: 0,
                    clientX: 30,
                    clientY: 40,
                }),
            );
            await flush(600);
            tile.dispatchEvent(
                new PointerEvent("pointerup", {
                    bubbles: true,
                    cancelable: true,
                    pointerType: "touch",
                    isPrimary: true,
                    button: 0,
                    clientX: 30,
                    clientY: 40,
                }),
            );
            await flush(20);
        });

        assertEquals(outerPointerDownCount, 1);
        const menusAfterLongPress = Array.from(
            env.document.querySelectorAll('[data-slot="context-menu-content"]'),
        );
        assertEquals(menusAfterLongPress.length, 1);
        assertEquals(
            menusAfterLongPress[0].getAttribute("aria-label"),
            "Tile actions",
        );

        await act(async () => {
            env.document.dispatchEvent(
                new KeyboardEvent("keydown", {
                    key: "Escape",
                    bubbles: true,
                    cancelable: true,
                }),
            );
            await flush(20);
        });
        assertEquals(
            env.document.querySelectorAll('[data-slot="context-menu-content"]')
                .length,
            0,
        );

        // Right-click on inner tile opens ONLY the tile menu.
        await act(async () => {
            tile.dispatchEvent(
                new MouseEvent("contextmenu", {
                    bubbles: true,
                    cancelable: true,
                    clientX: 30,
                    clientY: 40,
                }),
            );
            await flush(10);
        });
        const menusAfterInnerCtx = Array.from(
            env.document.querySelectorAll('[data-slot="context-menu-content"]'),
        );
        assertEquals(menusAfterInnerCtx.length, 1);
        assertEquals(
            menusAfterInnerCtx[0].getAttribute("aria-label"),
            "Tile actions",
        );

        await act(async () => {
            env.document.dispatchEvent(
                new KeyboardEvent("keydown", {
                    key: "Escape",
                    bubbles: true,
                    cancelable: true,
                }),
            );
            await flush(20);
        });

        // Right-click on outer blank surface opens the surface menu.
        await act(async () => {
            surface.dispatchEvent(
                new MouseEvent("contextmenu", {
                    bubbles: true,
                    cancelable: true,
                    clientX: 10,
                    clientY: 10,
                }),
            );
            await flush(10);
        });
        const menusAfterSurfaceCtx = Array.from(
            env.document.querySelectorAll('[data-slot="context-menu-content"]'),
        );
        assertEquals(menusAfterSurfaceCtx.length, 1);
        assertEquals(
            menusAfterSurfaceCtx[0].getAttribute("aria-label"),
            "Surface actions",
        );
    } finally {
        await act(async () => {
            root.unmount();
            await flush(20);
        });
        env.restore();
    }
});
