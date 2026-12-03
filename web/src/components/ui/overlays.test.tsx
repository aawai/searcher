import { assertEquals, assertExists } from "@std/assert";
import { setupUiSdkDom } from "./test-dom.ts";

function flush(ms = 0): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

Deno.test("Phase 2 overlays: Tooltip Escape layer and recent-escape suppression", async () => {
    const env = setupUiSdkDom();
    const React = await import("react");
    const { act } = React;
    const { createRoot } = await import("react-dom/client");
    const { EscapeLayerProvider } = await import("./escape-layer-stack.tsx");
    const {
        Tooltip,
        TooltipContent,
        TooltipProvider,
        TooltipTrigger,
    } = await import("./tooltip.tsx");
    const { Button } = await import("./button.tsx");

    const host = env.document.createElement("div");
    env.document.body.appendChild(host);
    const root = createRoot(host);

    try {
        await act(async () => {
            root.render(
                <EscapeLayerProvider>
                    <TooltipProvider delay={0}>
                        <Tooltip delay={0}>
                            <TooltipTrigger
                                render={
                                    <Button
                                        variant="ghost"
                                        className="tip-trigger"
                                    />
                                }
                            >
                                Info
                            </TooltipTrigger>
                            <TooltipContent>Tooltip copy</TooltipContent>
                        </Tooltip>
                        <Tooltip disabled delay={0}>
                            <TooltipTrigger
                                render={
                                    <Button
                                        variant="ghost"
                                        className="disabled-tip-trigger"
                                    />
                                }
                            >
                                Muted
                            </TooltipTrigger>
                            <TooltipContent>Never shown</TooltipContent>
                        </Tooltip>
                    </TooltipProvider>
                </EscapeLayerProvider>,
            );
            await flush();
        });

        const trigger = host.querySelector<HTMLButtonElement>(".tip-trigger");
        const disabledTrigger = host.querySelector<HTMLButtonElement>(
            ".disabled-tip-trigger",
        );
        assertExists(trigger);
        assertExists(disabledTrigger);

        await act(async () => {
            env.document.body.dispatchEvent(
                new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
            );
            trigger.focus();
            await flush(10);
        });
        const tip = env.document.querySelector('[data-slot="tooltip-content"]');
        assertExists(tip);
        assertEquals(tip.getAttribute("role"), "tooltip");
        assertEquals(tip.hasAttribute("data-open"), true);
        assertEquals(tip.textContent, "Tooltip copy");

        await act(async () => {
            trigger.dispatchEvent(
                new KeyboardEvent("keydown", {
                    key: "Escape",
                    bubbles: true,
                    cancelable: true,
                }),
            );
            await flush(10);
        });
        assertEquals(
            env.document.querySelector('[data-slot="tooltip-content"]')
                ?.hasAttribute("data-open") ?? false,
            false,
        );

        // Immediate hover/focus after Escape must be suppressed by stack.isRecentEscape().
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
            await flush(10);
        });
        assertEquals(
            env.document.querySelector('[data-slot="tooltip-content"]')
                ?.hasAttribute("data-open") ?? false,
            false,
        );

        await act(async () => {
            disabledTrigger.focus();
            await flush(10);
        });
        assertEquals(
            env.document.querySelectorAll(
                '[data-slot="tooltip-content"][data-open]',
            ).length,
            0,
        );
    } finally {
        await act(async () => {
            root.unmount();
            await flush(20);
        });
        env.restore();
    }
});

Deno.test("Phase 2 overlays: Popover triple-nested trigger, data-open, and Escape order", async () => {
    const env = setupUiSdkDom();
    const React = await import("react");
    const { act } = React;
    const { createRoot } = await import("react-dom/client");
    const { EscapeLayerProvider, useEscapeLayer } = await import(
        "./escape-layer-stack.tsx"
    );
    const {
        Popover,
        PopoverClose,
        PopoverContent,
        PopoverTrigger,
    } = await import("./popover.tsx");
    const { Tooltip, TooltipContent, TooltipTrigger } = await import(
        "./tooltip.tsx"
    );
    const { Button } = await import("./button.tsx");

    const host = env.document.createElement("div");
    env.document.body.appendChild(host);
    const root = createRoot(host);

    try {
        let windowClosed = false;

        const Harness = () => {
            useEscapeLayer(true, () => {
                windowClosed = true;
            }, "overlay");
            return (
                <Popover>
                    <Tooltip delay={0}>
                        <TooltipTrigger
                            render={
                                <PopoverTrigger
                                    render={
                                        <Button
                                            variant="ghost"
                                            className="pop-btn"
                                        />
                                    }
                                />
                            }
                        >
                            Settings
                        </TooltipTrigger>
                        <TooltipContent>Open settings</TooltipContent>
                    </Tooltip>
                    <PopoverContent side="bottom" align="end">
                        <p>Popover details</p>
                        <PopoverClose
                            render={
                                <Button
                                    size="sm"
                                    className="pop-close-btn"
                                />
                            }
                        >
                            Close
                        </PopoverClose>
                    </PopoverContent>
                </Popover>
            );
        };

        await act(async () => {
            root.render(
                <EscapeLayerProvider>
                    <Harness />
                </EscapeLayerProvider>,
            );
            await flush();
        });

        const btn = host.querySelector<HTMLButtonElement>(".pop-btn");
        assertExists(btn);
        assertEquals(btn.hasAttribute("data-open"), false);

        await act(async () => {
            btn.click();
            await flush(10);
        });

        assertEquals(btn.hasAttribute("data-open"), true);
        const content = env.document.querySelector(
            '[data-slot="popover-content"]',
        );
        assertExists(content);
        assertEquals(content.textContent?.includes("Popover details"), true);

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
            env.document.querySelector('[data-slot="popover-content"]'),
            null,
        );
        assertEquals(windowClosed, false);

        await act(async () => {
            btn.click();
            await flush(10);
        });
        const closeBtn = env.document.querySelector<HTMLButtonElement>(
            ".pop-close-btn",
        );
        assertExists(closeBtn);
        await act(async () => {
            closeBtn.click();
            await flush(20);
        });
        assertEquals(
            env.document.querySelector('[data-slot="popover-content"]'),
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

Deno.test("Phase 2 overlays: Dialog variants, DialogPortal/DialogPopup compat, and initialFocus/finalFocus", async () => {
    const env = setupUiSdkDom();
    const React = await import("react");
    const { act, useRef, useState } = React;
    const { createRoot } = await import("react-dom/client");
    const { EscapeLayerProvider } = await import("./escape-layer-stack.tsx");
    const {
        Dialog,
        DialogBackdrop,
        DialogContent,
        DialogDescription,
        DialogFooter,
        DialogHeader,
        DialogPopup,
        DialogPortal,
        DialogTitle,
    } = await import("./dialog.tsx");

    const host = env.document.createElement("div");
    env.document.body.appendChild(host);
    const root = createRoot(host);

    try {
        let setOpenA: ((open: boolean) => void) | null = null;
        let setOpenB: ((open: boolean) => void) | null = null;
        let setRestore: ((restore: boolean) => void) | null = null;

        const Harness = () => {
            const [openA, _setOpenA] = useState(false);
            const [openB, _setOpenB] = useState(false);
            const [restoreFinalFocus, _setRestore] = useState(true);
            setOpenA = _setOpenA;
            setOpenB = _setOpenB;
            setRestore = _setRestore;

            const triggerRef = useRef<HTMLButtonElement>(null);
            const inputRef = useRef<HTMLInputElement>(null);

            return (
                <>
                    <button
                        ref={triggerRef}
                        type="button"
                        className="dlg-trigger"
                    >
                        Trigger
                    </button>
                    <Dialog open={openA} onOpenChange={_setOpenA}>
                        <DialogContent
                            surface="grouped"
                            size="lg"
                            placement="top"
                            scrollable
                            initialFocus={inputRef}
                            finalFocus={restoreFinalFocus ? triggerRef : false}
                        >
                            <DialogHeader>
                                <DialogTitle>Edit item</DialogTitle>
                                <DialogDescription>
                                    Update fields
                                </DialogDescription>
                            </DialogHeader>
                            <input
                                ref={inputRef}
                                className="dlg-input"
                                type="text"
                            />
                            <DialogFooter bordered>
                                <button type="button">OK</button>
                            </DialogFooter>
                        </DialogContent>
                    </Dialog>
                    <Dialog open={openB} onOpenChange={_setOpenB}>
                        <DialogPortal>
                            <DialogBackdrop className="custom-backdrop" />
                            <DialogPopup
                                className="custom-popup"
                                finalFocus={false}
                            >
                                <DialogTitle>Popup compat</DialogTitle>
                                <button type="button" className="popup-btn">
                                    Action
                                </button>
                            </DialogPopup>
                        </DialogPortal>
                    </Dialog>
                </>
            );
        };

        await act(async () => {
            root.render(
                <EscapeLayerProvider>
                    <Harness />
                </EscapeLayerProvider>,
            );
            await flush();
        });

        const trigger = host.querySelector<HTMLButtonElement>(".dlg-trigger");
        assertExists(trigger);

        await act(async () => {
            setOpenA?.(true);
            await flush(10);
        });

        const panel = env.document.querySelector(
            '[data-slot="dialog-content"]',
        );
        const backdrop = env.document.querySelector(
            '[data-slot="dialog-backdrop"]',
        );
        const input = env.document.querySelector<HTMLInputElement>(
            ".dlg-input",
        );
        assertExists(panel);
        assertExists(backdrop);
        assertExists(input);
        assertEquals(panel.getAttribute("data-surface"), "grouped");
        assertEquals(panel.getAttribute("data-size"), "lg");
        assertEquals(panel.getAttribute("data-placement"), "top");
        assertEquals(panel.hasAttribute("data-scrollable"), true);
        assertEquals(env.document.activeElement, input);

        // Close dialog A with restoreFinalFocus=true -> restores focus to triggerRef.
        await act(async () => {
            setOpenA?.(false);
            await flush(20);
        });
        assertEquals(env.document.activeElement, trigger);

        // Close dialog A with finalFocus={false} ("none") -> does not steal focus back to trigger.
        await act(async () => {
            setOpenA?.(true);
            await flush(10);
        });
        await act(async () => {
            setRestore?.(false);
            setOpenA?.(false);
            await flush(20);
        });
        assertEquals(env.document.activeElement === trigger, false);

        // DialogPortal + DialogBackdrop + DialogPopup compatibility.
        await act(async () => {
            setOpenB?.(true);
            await flush(10);
        });
        assertExists(env.document.querySelector(".custom-backdrop"));
        assertExists(env.document.querySelector(".custom-popup"));
        await act(async () => {
            setOpenB?.(false);
            await flush(20);
        });
        assertEquals(env.document.querySelector(".custom-popup"), null);
    } finally {
        await act(async () => {
            root.unmount();
            await flush(20);
        });
        env.restore();
    }
});

Deno.test("Phase 2 overlays: AlertDialog action data-slot, async confirm, cancel, and finalFocus", async () => {
    const env = setupUiSdkDom();
    const React = await import("react");
    const { act, useRef, useState } = React;
    const { createRoot } = await import("react-dom/client");
    const { EscapeLayerProvider } = await import("./escape-layer-stack.tsx");
    const {
        AlertDialog,
        AlertDialogAction,
        AlertDialogCancel,
        AlertDialogContent,
        AlertDialogDescription,
        AlertDialogFooter,
        AlertDialogHeader,
        AlertDialogTitle,
    } = await import("./alert-dialog.tsx");

    const host = env.document.createElement("div");
    env.document.body.appendChild(host);
    const root = createRoot(host);

    try {
        let setOpen: ((open: boolean) => void) | null = null;
        let resolveConfirm: (() => void) | null = null;

        const Harness = () => {
            const [open, _setOpen] = useState(false);
            const [busy, setBusy] = useState(false);
            const triggerRef = useRef<HTMLButtonElement>(null);
            setOpen = _setOpen;

            return (
                <>
                    <button
                        ref={triggerRef}
                        type="button"
                        className="alert-trigger"
                    >
                        Delete
                    </button>
                    <AlertDialog
                        open={open}
                        onOpenChange={(next) => {
                            if (!busy) _setOpen(next);
                        }}
                    >
                        <AlertDialogContent finalFocus={triggerRef}>
                            <AlertDialogHeader>
                                <AlertDialogTitle>
                                    Delete item?
                                </AlertDialogTitle>
                                <AlertDialogDescription>
                                    This cannot be undone.
                                </AlertDialogDescription>
                            </AlertDialogHeader>
                            <AlertDialogFooter>
                                <AlertDialogCancel disabled={busy}>
                                    Cancel
                                </AlertDialogCancel>
                                <AlertDialogAction
                                    disabled={busy}
                                    data-agent-confirm="delete-item"
                                    onClick={() => {
                                        setBusy(true);
                                        new Promise<void>((resolve) => {
                                            resolveConfirm = resolve;
                                        }).then(() => {
                                            setBusy(false);
                                            _setOpen(false);
                                        });
                                    }}
                                >
                                    Confirm
                                </AlertDialogAction>
                            </AlertDialogFooter>
                        </AlertDialogContent>
                    </AlertDialog>
                </>
            );
        };

        await act(async () => {
            root.render(
                <EscapeLayerProvider>
                    <Harness />
                </EscapeLayerProvider>,
            );
            await flush();
        });

        const trigger = host.querySelector<HTMLButtonElement>(".alert-trigger");
        assertExists(trigger);

        await act(async () => {
            setOpen?.(true);
            await flush(10);
        });

        const content = env.document.querySelector(
            '[data-slot="alert-dialog-content"]',
        );
        const backdrop = env.document.querySelector(
            '[data-slot="alert-dialog-backdrop"]',
        );
        const actionBtn = env.document.querySelector<HTMLButtonElement>(
            'button[data-slot="alert-dialog-action"]',
        );
        const cancelBtn = env.document.querySelector<HTMLButtonElement>(
            '[data-slot="alert-dialog-close"]',
        );
        assertExists(content);
        assertExists(backdrop);
        assertExists(actionBtn);
        assertExists(cancelBtn);
        assertEquals(content.getAttribute("role"), "alertdialog");
        assertEquals(
            actionBtn.getAttribute("data-agent-confirm"),
            "delete-item",
        );
        assertEquals(env.document.activeElement, cancelBtn);

        await act(async () => {
            actionBtn.click();
            await flush(10);
        });
        assertExists(
            env.document.querySelector('[data-slot="alert-dialog-content"]'),
        );
        assertEquals(actionBtn.disabled, true);

        await act(async () => {
            resolveConfirm?.();
            await flush(20);
        });
        assertEquals(
            env.document.querySelector('[data-slot="alert-dialog-content"]'),
            null,
        );
        assertEquals(env.document.activeElement, trigger);

        await act(async () => {
            setOpen?.(true);
            await flush(10);
        });
        const cancelAgain = env.document.querySelector<HTMLButtonElement>(
            '[data-slot="alert-dialog-close"]',
        );
        assertExists(cancelAgain);
        await act(async () => {
            cancelAgain.click();
            await flush(20);
        });
        assertEquals(
            env.document.querySelector('[data-slot="alert-dialog-content"]'),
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

Deno.test("Phase 2 overlays: Sheet (Drawer) opens, respects EscapeLayer, and unmounts cleanly", async () => {
    const env = setupUiSdkDom();
    const React = await import("react");
    const { act, useState } = React;
    const { createRoot } = await import("react-dom/client");
    const { EscapeLayerProvider, useEscapeLayer } = await import(
        "./escape-layer-stack.tsx"
    );
    const {
        Sheet,
        SheetClose,
        SheetContent,
        SheetDescription,
        SheetHeader,
        SheetTitle,
    } = await import("./sheet.tsx");
    const { Button } = await import("./button.tsx");

    const host = env.document.createElement("div");
    env.document.body.appendChild(host);
    const root = createRoot(host);

    try {
        let setOpen: ((open: boolean) => void) | null = null;
        let windowClosed = false;

        const Harness = () => {
            const [open, _setOpen] = useState(false);
            setOpen = _setOpen;
            useEscapeLayer(true, () => {
                windowClosed = true;
            }, "overlay");
            return (
                <Sheet open={open} onOpenChange={_setOpen}>
                    <SheetContent className="ask-history-sheet">
                        <SheetHeader>
                            <SheetTitle>History</SheetTitle>
                            <SheetDescription>Recent threads</SheetDescription>
                            <SheetClose
                                render={
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        className="sheet-close-btn"
                                        aria-label="Close"
                                    />
                                }
                            >
                                X
                            </SheetClose>
                        </SheetHeader>
                        <p>Thread list</p>
                    </SheetContent>
                </Sheet>
            );
        };

        await act(async () => {
            root.render(
                <EscapeLayerProvider>
                    <Harness />
                </EscapeLayerProvider>,
            );
            await flush();
        });

        await act(async () => {
            setOpen?.(true);
            await flush(10);
        });

        const sheet = env.document.querySelector(".sheet.ask-history-sheet");
        const backdrop = env.document.querySelector(".sheet-backdrop");
        assertExists(sheet);
        assertExists(backdrop);
        assertEquals(sheet.getAttribute("role"), "dialog");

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

        assertEquals(env.document.querySelector(".sheet"), null);
        assertEquals(env.document.querySelector(".sheet-backdrop"), null);
        assertEquals(windowClosed, false);
    } finally {
        await act(async () => {
            root.unmount();
            await flush(20);
        });
        env.restore();
    }
});

Deno.test("Overlays portal content to document.body by default to isolate from ancestor selectors", async () => {
    const env = setupUiSdkDom();
    const { act } = await import("react");
    const { createRoot } = await import("react-dom/client");
    const { Popover, PopoverContent, PopoverTrigger } = await import(
        "./popover.tsx"
    );
    const { Switch } = await import("./switch.tsx");
    const { EscapeLayerProvider } = await import("./escape-layer-stack.tsx");

    const host = env.document.createElement("div");
    env.document.body.appendChild(host);
    const root = createRoot(host);

    try {
        await act(async () => {
            root.render(
                <EscapeLayerProvider>
                    <div className="top-actions">
                        <Popover defaultOpen>
                            <PopoverTrigger
                                render={
                                    <button
                                        type="button"
                                        className="appearance-picker-trigger"
                                    />
                                }
                            >
                                外观
                            </PopoverTrigger>
                            <PopoverContent className="appearance-picker">
                                <Switch
                                    size="sm"
                                    aria-label="启用内置插画"
                                />
                            </PopoverContent>
                        </Popover>
                    </div>
                </EscapeLayerProvider>,
            );
            await flush(20);
        });

        const topActions = host.querySelector(".top-actions");
        const content = env.document.querySelector(
            '[data-slot="popover-content"].appearance-picker',
        );
        const switchEl = env.document.querySelector('[role="switch"]');
        assertExists(topActions);
        assertExists(content);
        assertExists(switchEl);
        assertEquals(content.parentElement, env.document.body);
        assertEquals(topActions.contains(content), false);
        assertEquals(topActions.contains(switchEl), false);
    } finally {
        await act(async () => {
            root.unmount();
            await flush(20);
        });
        env.restore();
    }
});
