import { test } from "vitest";
import { assertEquals, assertExists } from "@std/assert";
import { act, useState } from "react";
import { withMounted } from "../../testing/react.ts";
import { setupUiSdkDom } from "./test-dom.ts";

test("setupUiSdkDom installs ui-sdk DOM stubs, strict mode, Document prototype, and restores globals", () => {
    const prevStrict = globalThis.__UI_SDK_STRICT__;
    const prevDocument = (globalThis as Record<string, unknown>).document;
    const env = setupUiSdkDom();
    try {
        assertEquals(globalThis.__UI_SDK_STRICT__, true);
        assertEquals(env.document instanceof Document, true);
        for (const fn of ["showPopover", "hidePopover"] as const) {
            assertEquals(typeof HTMLElement.prototype[fn], "function");
        }
        for (
            const fn of [
                "getAnimations",
                "scrollIntoView",
                "checkVisibility",
                "getClientRects",
            ] as const
        ) {
            assertEquals(typeof Element.prototype[fn], "function");
        }
        assertEquals(typeof env.document.elementFromPoint, "function");
        assertEquals(typeof env.document.elementsFromPoint, "function");
        assertEquals(typeof globalThis.ResizeObserver, "function");
        const styleEl = env.document.head.querySelector("style");
        assertExists(styleEl);
        assertEquals(
            styleEl.textContent?.includes(
                "[popover] { display: block !important }",
            ),
            true,
        );
    } finally {
        env.restore();
    }
    assertEquals(globalThis.__UI_SDK_STRICT__, prevStrict);
    assertEquals(
        (globalThis as Record<string, unknown>).document,
        prevDocument,
    );
});

test("EscapeLayerProvider coordinates WindowOverlay and ui-sdk Menu/Select/Dialog/Tooltip Escape order", () =>
    withMounted(async ({ env, document, root, keyDown, query }) => {
        const [
            { settle },
            {
                Dialog,
                DialogBackdrop,
                DialogClose,
                DialogContent,
                DialogTitle,
                DialogTrigger,
            },
            { Menu, MenuContent, MenuItem, MenuTrigger },
            { Select, SelectContent, SelectItem, SelectTrigger, SelectValue },
            { Tooltip, TooltipContent, TooltipTrigger },
            {
                EscapeLayerProvider,
                useEscapeLayer,
                useEscapeLayerForOpenState,
                useOptionalEscapeLayerStack,
            },
            { WindowOverlay },
        ] = await Promise.all([
            import("@ui-sdk/core/testing"),
            import("@ui-sdk/react/dialog"),
            import("@ui-sdk/react/menu"),
            import("@ui-sdk/react/select"),
            import("@ui-sdk/react/tooltip"),
            import("./escape-layer-stack.tsx"),
            import("./window-overlay.tsx"),
        ]);

        const log: string[] = [];

        function Harness() {
            const stack = useOptionalEscapeLayerStack();
            const [overlayOpen, setOverlayOpen] = useState(true);
            const [menuOpen, setMenuOpen] = useState(false);
            const [selectOpen, setSelectOpen] = useState(false);
            const [dialogOpen, setDialogOpen] = useState(false);
            const [tipOpen, setTipOpen] = useState(false);

            useEscapeLayer(true, () => {
                log.push("host-escape");
            }, "host");

            const overlayHandler = (
                name: string,
                open: boolean,
                setter: (next: boolean) => void,
            ) => useEscapeLayerForOpenState(
                open,
                undefined,
                (next: boolean, details: { reason: string }) => {
                    log.push(`${name}:${next}:${details.reason}`);
                    setter(next);
                },
                "overlay",
            );

            const handleMenuOpen = overlayHandler(
                "menu",
                menuOpen,
                setMenuOpen,
            );
            const handleSelectOpen = overlayHandler(
                "select",
                selectOpen,
                setSelectOpen,
            );
            const handleDialogOpen = overlayHandler(
                "dialog",
                dialogOpen,
                setDialogOpen,
            );

            const handleTipOpen = useEscapeLayerForOpenState(
                tipOpen,
                undefined,
                (
                    next: boolean,
                    details: { reason: string; cancel: () => void },
                ) => {
                    if (
                        next &&
                        (details.reason === "trigger-focus" ||
                            details.reason === "trigger-hover") &&
                        stack?.isRecentEscape()
                    ) {
                        log.push(`tip-blocked:${details.reason}`);
                        details.cancel();
                        return;
                    }
                    log.push(`tip:${next}:${details.reason}`);
                    setTipOpen(next);
                },
                "tooltip",
            );

            return (
                <WindowOverlay
                    open={overlayOpen}
                    onOpenChange={(next) => {
                        log.push(`window-overlay:${next}`);
                        setOverlayOpen(next);
                    }}
                    label="Sidebar"
                >
                    <Menu open={menuOpen} onOpenChange={handleMenuOpen}>
                        <MenuTrigger id="t-menu">Open Menu</MenuTrigger>
                        <MenuContent>
                            <MenuItem value="a">Item A</MenuItem>
                        </MenuContent>
                    </Menu>

                    <Select
                        items={[
                            { value: "one", label: "One" },
                            { value: "two", label: "Two" },
                        ]}
                        open={selectOpen}
                        onOpenChange={handleSelectOpen}
                    >
                        <SelectTrigger id="t-select" aria-label="Choose">
                            <SelectValue placeholder="Pick" />
                        </SelectTrigger>
                        <SelectContent>
                            <SelectItem value="one">One</SelectItem>
                            <SelectItem value="two">Two</SelectItem>
                        </SelectContent>
                    </Select>

                    <Dialog open={dialogOpen} onOpenChange={handleDialogOpen}>
                        <DialogTrigger id="t-dialog">Open Dialog</DialogTrigger>
                        <DialogBackdrop />
                        <DialogContent>
                            <DialogTitle>Inner Dialog</DialogTitle>
                            <DialogClose>Close</DialogClose>
                        </DialogContent>
                    </Dialog>

                    <Tooltip
                        open={tipOpen}
                        onOpenChange={handleTipOpen}
                        delay={0}
                    >
                        <TooltipTrigger id="t-tip">Info</TooltipTrigger>
                        <TooltipContent>Helpful tip</TooltipContent>
                    </Tooltip>
                </WindowOverlay>
            );
        }

        const actSettle = async (fn: () => void) => {
            await act(async () => {
                fn();
                await settle();
            });
        };
        const pressEscape = () =>
            actSettle(() => {
                keyDown(document.activeElement ?? document.body, "Escape");
            });

        await actSettle(() => {
            root.render(
                <EscapeLayerProvider>
                    <Harness />
                </EscapeLayerProvider>,
            );
        });

        const tipTrigger = document.getElementById("t-tip")!;
        await actSettle(() => {
            keyDown(document.body, "Tab");
            tipTrigger.focus();
        });
        assertEquals(
            query('[data-slot="tooltip-content"]')?.hasAttribute("data-open"),
            true,
        );
        log.length = 0;
        await pressEscape();
        assertEquals(log, ["tip:false:escape-key"]);

        log.length = 0;
        await actSettle(() => {
            tipTrigger.dispatchEvent(
                new env.win.PointerEvent("pointerenter", {
                    bubbles: false,
                    pointerType: "mouse",
                }) as unknown as Event,
            );
            tipTrigger.dispatchEvent(
                new env.win.PointerEvent("pointerover", {
                    bubbles: true,
                    pointerType: "mouse",
                }) as unknown as Event,
            );
        });
        assertEquals(log.includes("tip-blocked:trigger-hover"), true);
        assertEquals(
            query('[data-slot="tooltip-content"]')?.hasAttribute("data-open"),
            false,
        );

        for (
            const [id, expected] of [
                ["t-menu", "menu:false:escape-key"],
                ["t-select", "select:false:escape-key"],
                ["t-dialog", "dialog:false:escape-key"],
            ] as const
        ) {
            const trigger = document.getElementById(id)!;
            await actSettle(() => {
                trigger.focus();
                trigger.click();
            });
            log.length = 0;
            await pressEscape();
            assertEquals(log, [expected]);
            assertEquals(document.activeElement?.id, id);
        }

        log.length = 0;
        await pressEscape();
        assertEquals(log, ["window-overlay:false"]);

        log.length = 0;
        await pressEscape();
        assertEquals(log, ["host-escape"]);
    }));
