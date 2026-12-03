import { assertEquals, assertExists } from "@std/assert";
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { setupUiSdkDom } from "./test-dom.ts";

Deno.test("setupUiSdkDom installs ui-sdk DOM stubs, strict mode, Document prototype, and restores globals", () => {
    const prevStrict = globalThis.__UI_SDK_STRICT__;
    const prevDocument = (globalThis as Record<string, unknown>).document;
    const env = setupUiSdkDom();
    try {
        assertEquals(globalThis.__UI_SDK_STRICT__, true);
        assertEquals(env.document instanceof Document, true);
        assertEquals(typeof HTMLElement.prototype.showPopover, "function");
        assertEquals(typeof HTMLElement.prototype.hidePopover, "function");
        assertEquals(typeof Element.prototype.getAnimations, "function");
        assertEquals(typeof Element.prototype.scrollIntoView, "function");
        assertEquals(typeof Element.prototype.checkVisibility, "function");
        assertEquals(typeof Element.prototype.getClientRects, "function");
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

Deno.test("EscapeLayerProvider coordinates WindowOverlay and ui-sdk Menu/Select/Dialog/Tooltip Escape order", async () => {
    const env = setupUiSdkDom();
    const { settle } = await import("@ui-sdk/core/testing");
    const {
        Dialog,
        DialogBackdrop,
        DialogClose,
        DialogContent,
        DialogTitle,
        DialogTrigger,
    } = await import("@ui-sdk/react/dialog");
    const { Menu, MenuContent, MenuItem, MenuTrigger } = await import(
        "@ui-sdk/react/menu"
    );
    const { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } =
        await import("@ui-sdk/react/select");
    const { Tooltip, TooltipContent, TooltipTrigger } = await import(
        "@ui-sdk/react/tooltip"
    );
    const {
        EscapeLayerProvider,
        useEscapeLayer,
        useEscapeLayerForOpenState,
        useOptionalEscapeLayerStack,
    } = await import("./escape-layer-stack.tsx");
    const { WindowOverlay } = await import("./window-overlay.tsx");

    const host = env.document.createElement("div");
    env.document.body.appendChild(host);
    const root = createRoot(host);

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

        const handleMenuOpen = useEscapeLayerForOpenState(
            menuOpen,
            undefined,
            (next: boolean, details: { reason: string }) => {
                log.push(`menu:${next}:${details.reason}`);
                setMenuOpen(next);
            },
            "overlay",
        );

        const handleSelectOpen = useEscapeLayerForOpenState(
            selectOpen,
            undefined,
            (next: boolean, details: { reason: string }) => {
                log.push(`select:${next}:${details.reason}`);
                setSelectOpen(next);
            },
            "overlay",
        );

        const handleDialogOpen = useEscapeLayerForOpenState(
            dialogOpen,
            undefined,
            (next: boolean, details: { reason: string }) => {
                log.push(`dialog:${next}:${details.reason}`);
                setDialogOpen(next);
            },
            "overlay",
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

                <Tooltip open={tipOpen} onOpenChange={handleTipOpen} delay={0}>
                    <TooltipTrigger id="t-tip">Info</TooltipTrigger>
                    <TooltipContent>Helpful tip</TooltipContent>
                </Tooltip>
            </WindowOverlay>
        );
    }

    const pressEscape = async () => {
        await act(async () => {
            (env.document.activeElement ?? env.document.body).dispatchEvent(
                new env.win.KeyboardEvent("keydown", {
                    key: "Escape",
                    bubbles: true,
                    cancelable: true,
                }) as unknown as Event,
            );
            await settle();
        });
    };

    try {
        await act(async () => {
            root.render(
                <EscapeLayerProvider>
                    <Harness />
                </EscapeLayerProvider>,
            );
            await settle();
        });

        const tipTrigger = env.document.getElementById("t-tip")!;
        await act(async () => {
            env.document.body.dispatchEvent(
                new env.win.KeyboardEvent("keydown", {
                    key: "Tab",
                    bubbles: true,
                }) as unknown as Event,
            );
            tipTrigger.focus();
            await settle();
        });
        assertEquals(
            env.document.querySelector('[data-slot="tooltip-content"]')
                ?.hasAttribute("data-open"),
            true,
        );
        log.length = 0;
        await pressEscape();
        assertEquals(log, ["tip:false:escape-key"]);

        log.length = 0;
        await act(async () => {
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
            await settle();
        });
        assertEquals(log.includes("tip-blocked:trigger-hover"), true);
        assertEquals(
            env.document.querySelector('[data-slot="tooltip-content"]')
                ?.hasAttribute("data-open"),
            false,
        );

        for (
            const [id, expected] of [
                ["t-menu", "menu:false:escape-key"],
                ["t-select", "select:false:escape-key"],
                ["t-dialog", "dialog:false:escape-key"],
            ] as const
        ) {
            const trigger = env.document.getElementById(id)!;
            await act(async () => {
                trigger.focus();
                trigger.click();
                await settle();
            });
            log.length = 0;
            await pressEscape();
            assertEquals(log, [expected]);
            assertEquals(env.document.activeElement?.id, id);
        }

        log.length = 0;
        await pressEscape();
        assertEquals(log, ["window-overlay:false"]);

        log.length = 0;
        await pressEscape();
        assertEquals(log, ["host-escape"]);
    } finally {
        await act(() => {
            root.unmount();
        });
        env.restore();
    }
});
