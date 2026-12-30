import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { startTransition, Suspense, useRef, useState } from "react";
import { WindowOverlay } from "./window-overlay.tsx";
import { hoverMouse, withUi } from "./test-helpers.ts";

test("WindowOverlay: Escape ignores an uncommitted replacement handler", () =>
    withUi(async ({ render, root, actFlush, keyDown, mustQuery }, ui) => {
        const calls: string[] = [];
        const pending = new Promise<never>(() => {});
        function Suspend(): never {
            throw pending;
        }
        const view = (label: string) => (
            <ui.EscapeLayerProvider>
                <Suspense fallback={null}>
                    <WindowOverlay open label={label} onOpenChange={() => calls.push(label)}>
                        <button>{label}</button>
                        {label === "pending" && <Suspend />}
                    </WindowOverlay>
                </Suspense>
            </ui.EscapeLayerProvider>
        );
        await render(view("first"));
        await actFlush(() => startTransition(() => root.render(view("pending"))));
        keyDown(mustQuery("button"), "Escape");
        await render(view("second"));
        keyDown(mustQuery("button"), "Escape");
        assertEquals(calls, ["first", "second"]);
    }));

test("Phase 2 overlays: Tooltip Escape layer and recent-escape suppression", () =>
    withUi(
        async (
            { document, host, render, actFlush, keyDown, query, mustQuery },
            ui,
        ) => {
            await render(
                <ui.EscapeLayerProvider>
                    <ui.TooltipProvider delay={0}>
                        <ui.Tooltip delay={0}>
                            <ui.TooltipTrigger
                                render={
                                    <ui.Button
                                        variant="ghost"
                                        className="tip-trigger"
                                    />
                                }
                            >
                                Info
                            </ui.TooltipTrigger>
                            <ui.TooltipContent>Tooltip copy</ui.TooltipContent>
                        </ui.Tooltip>
                        <ui.Tooltip disabled delay={0}>
                            <ui.TooltipTrigger
                                render={
                                    <ui.Button
                                        variant="ghost"
                                        className="disabled-tip-trigger"
                                    />
                                }
                            >
                                Muted
                            </ui.TooltipTrigger>
                            <ui.TooltipContent>Never shown</ui.TooltipContent>
                        </ui.Tooltip>
                    </ui.TooltipProvider>
                </ui.EscapeLayerProvider>,
            );

            const trigger = mustQuery<HTMLButtonElement>(".tip-trigger", host);
            const disabledTrigger = mustQuery<HTMLButtonElement>(
                ".disabled-tip-trigger",
                host,
            );

            await actFlush(() => {
                keyDown(document.body, "Tab");
                trigger.focus();
            }, 10);
            const tip = mustQuery('[data-slot="tooltip-content"]');
            assertEquals(tip.getAttribute("role"), "tooltip");
            assertEquals(tip.hasAttribute("data-open"), true);
            assertEquals(tip.textContent, "Tooltip copy");

            await actFlush(() => {
                keyDown(trigger, "Escape");
            }, 10);
            const isTipOpen = () =>
                query('[data-slot="tooltip-content"]')?.hasAttribute(
                    "data-open",
                ) ??
                    false;
            assertEquals(isTipOpen(), false);

            // Immediate hover/focus after Escape must be suppressed by stack.isRecentEscape().
            await actFlush(() => hoverMouse(trigger), 10);
            assertEquals(isTipOpen(), false);

            await actFlush(() => disabledTrigger.focus(), 10);
            assertEquals(
                document.querySelectorAll(
                    '[data-slot="tooltip-content"][data-open]',
                )
                    .length,
                0,
            );
        },
    ));

test("Phase 2 overlays: uncontrolled Tooltip toggling disabled keeps working without switching to controlled", () =>
    withUi(
        async ({ document, host, render, actFlush, mustQuery }, ui) => {
            let setBlocked: ((next: boolean) => void) | null = null;
            const Harness = () => {
                const [blocked, _setBlocked] = useState(false);
                setBlocked = _setBlocked;
                return (
                    <ui.EscapeLayerProvider>
                        <ui.TooltipProvider delay={0}>
                            <ui.Tooltip disabled={blocked} delay={0}>
                                <ui.TooltipTrigger
                                    render={
                                        <ui.Button
                                            variant="ghost"
                                            className="toggle-disabled-tip"
                                        />
                                    }
                                >
                                    Menu
                                </ui.TooltipTrigger>
                                <ui.TooltipContent>
                                    Window menu
                                </ui.TooltipContent>
                            </ui.Tooltip>
                        </ui.TooltipProvider>
                    </ui.EscapeLayerProvider>
                );
            };

            await render(<Harness />);
            const trigger = mustQuery<HTMLButtonElement>(
                ".toggle-disabled-tip",
                host,
            );
            const openCount = () =>
                document.querySelectorAll(
                    '[data-slot="tooltip-content"][data-open]',
                ).length;

            await actFlush(() => {
                hoverMouse(trigger);
            }, 10);
            assertEquals(openCount(), 1);

            await actFlush(() => setBlocked?.(true), 10);
            assertEquals(openCount(), 0);
            await actFlush(() => {
                trigger.blur();
                hoverMouse(trigger);
            }, 10);
            assertEquals(openCount(), 0);

            await actFlush(() => setBlocked?.(false), 10);
            await actFlush(() => {
                hoverMouse(trigger);
            }, 10);
            assertEquals(openCount(), 1);
        },
    ));

test("Phase 2 overlays: Popover triple-nested trigger, data-open, and Escape order", () =>
    withUi(
        async (
            { document, host, render, actFlush, keyDown, query, mustQuery },
            ui,
        ) => {
            let windowClosed = false;
            const Harness = () => {
                ui.useEscapeLayer(true, () => {
                    windowClosed = true;
                }, "overlay");
                return (
                    <ui.Popover>
                        <ui.Tooltip delay={0}>
                            <ui.TooltipTrigger
                                render={
                                    <ui.PopoverTrigger
                                        render={
                                            <ui.Button
                                                variant="ghost"
                                                className="pop-btn"
                                            />
                                        }
                                    />
                                }
                            >
                                Settings
                            </ui.TooltipTrigger>
                            <ui.TooltipContent>Open settings</ui.TooltipContent>
                        </ui.Tooltip>
                        <ui.PopoverContent side="bottom" align="end">
                            <p>Popover details</p>
                            <ui.PopoverClose
                                render={
                                    <ui.Button
                                        size="sm"
                                        className="pop-close-btn"
                                    />
                                }
                            >
                                Close
                            </ui.PopoverClose>
                        </ui.PopoverContent>
                    </ui.Popover>
                );
            };

            await render(
                <ui.EscapeLayerProvider>
                    <Harness />
                </ui.EscapeLayerProvider>,
            );

            const btn = mustQuery<HTMLButtonElement>(".pop-btn", host);
            assertEquals(btn.hasAttribute("data-open"), false);

            await actFlush(() => btn.click(), 10);
            assertEquals(btn.hasAttribute("data-open"), true);
            const content = mustQuery('[data-slot="popover-content"]');
            assertEquals(
                content.textContent?.includes("Popover details"),
                true,
            );

            await actFlush(() => {
                keyDown(document, "Escape");
            }, 20);
            assertEquals(query('[data-slot="popover-content"]'), null);
            assertEquals(windowClosed, false);

            await actFlush(() => btn.click(), 10);
            const closeBtn = mustQuery<HTMLButtonElement>(".pop-close-btn");
            await actFlush(() => closeBtn.click(), 20);
            assertEquals(query('[data-slot="popover-content"]'), null);
        },
    ));

test("Phase 2 overlays: Dialog variants, DialogPortal/DialogPopup compat, and initialFocus/finalFocus", () =>
    withUi(
        async ({ document, host, render, actFlush, query, mustQuery }, ui) => {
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
                        <ui.Dialog open={openA} onOpenChange={_setOpenA}>
                            <ui.DialogContent
                                surface="grouped"
                                size="lg"
                                placement="top"
                                scrollable
                                initialFocus={inputRef}
                                finalFocus={restoreFinalFocus
                                    ? triggerRef
                                    : false}
                            >
                                <ui.DialogHeader>
                                    <ui.DialogTitle>Edit item</ui.DialogTitle>
                                    <ui.DialogDescription>
                                        Update fields
                                    </ui.DialogDescription>
                                </ui.DialogHeader>
                                <input
                                    ref={inputRef}
                                    className="dlg-input"
                                    type="text"
                                />
                                <ui.DialogFooter bordered>
                                    <button type="button">OK</button>
                                </ui.DialogFooter>
                            </ui.DialogContent>
                        </ui.Dialog>
                        <ui.Dialog open={openB} onOpenChange={_setOpenB}>
                            <ui.DialogPortal>
                                <ui.DialogBackdrop className="custom-backdrop" />
                                <ui.DialogPopup
                                    className="custom-popup"
                                    finalFocus={false}
                                >
                                    <ui.DialogTitle>
                                        Popup compat
                                    </ui.DialogTitle>
                                    <button type="button" className="popup-btn">
                                        Action
                                    </button>
                                </ui.DialogPopup>
                            </ui.DialogPortal>
                        </ui.Dialog>
                    </>
                );
            };

            await render(
                <ui.EscapeLayerProvider>
                    <Harness />
                </ui.EscapeLayerProvider>,
            );

            const trigger = mustQuery<HTMLButtonElement>(".dlg-trigger", host);

            await actFlush(() => setOpenA?.(true), 10);
            const panel = mustQuery('[data-slot="dialog-content"]');
            mustQuery('[data-slot="dialog-backdrop"]');
            const input = mustQuery<HTMLInputElement>(".dlg-input");
            assertEquals(panel.getAttribute("data-surface"), "grouped");
            assertEquals(panel.getAttribute("data-size"), "lg");
            assertEquals(panel.getAttribute("data-placement"), "top");
            assertEquals(panel.hasAttribute("data-scrollable"), true);
            assertEquals(document.activeElement, input);

            // Close dialog A with restoreFinalFocus=true -> restores focus to triggerRef.
            await actFlush(() => setOpenA?.(false), 20);
            assertEquals(document.activeElement, trigger);

            // Close dialog A with finalFocus={false} ("none") -> does not steal focus back to trigger.
            await actFlush(() => setOpenA?.(true), 10);
            await actFlush(() => {
                setRestore?.(false);
                setOpenA?.(false);
            }, 20);
            assertEquals(document.activeElement === trigger, false);

            // DialogPortal + DialogBackdrop + DialogPopup compatibility.
            await actFlush(() => setOpenB?.(true), 10);
            mustQuery(".custom-backdrop");
            mustQuery(".custom-popup");
            await actFlush(() => setOpenB?.(false), 20);
            assertEquals(query(".custom-popup"), null);
        },
    ));

test("Phase 2 overlays: AlertDialog action data-slot, async confirm, cancel, and finalFocus", () =>
    withUi(
        async ({ document, host, render, actFlush, query, mustQuery }, ui) => {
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
                        <ui.AlertDialog
                            open={open}
                            onOpenChange={(next) => {
                                if (!busy) _setOpen(next);
                            }}
                        >
                            <ui.AlertDialogContent finalFocus={triggerRef}>
                                <ui.AlertDialogHeader>
                                    <ui.AlertDialogTitle>
                                        Delete item?
                                    </ui.AlertDialogTitle>
                                    <ui.AlertDialogDescription>
                                        This cannot be undone.
                                    </ui.AlertDialogDescription>
                                </ui.AlertDialogHeader>
                                <ui.AlertDialogFooter>
                                    <ui.AlertDialogCancel disabled={busy}>
                                        Cancel
                                    </ui.AlertDialogCancel>
                                    <ui.AlertDialogAction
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
                                    </ui.AlertDialogAction>
                                </ui.AlertDialogFooter>
                            </ui.AlertDialogContent>
                        </ui.AlertDialog>
                    </>
                );
            };

            await render(
                <ui.EscapeLayerProvider>
                    <Harness />
                </ui.EscapeLayerProvider>,
            );

            const trigger = mustQuery<HTMLButtonElement>(
                ".alert-trigger",
                host,
            );

            await actFlush(() => setOpen?.(true), 10);
            const content = mustQuery('[data-slot="alert-dialog-content"]');
            mustQuery('[data-slot="alert-dialog-backdrop"]');
            const actionBtn = mustQuery<HTMLButtonElement>(
                'button[data-slot="alert-dialog-action"]',
            );
            const cancelBtn = mustQuery<HTMLButtonElement>(
                '[data-slot="alert-dialog-close"]',
            );
            assertEquals(content.getAttribute("role"), "alertdialog");
            assertEquals(
                actionBtn.getAttribute("data-agent-confirm"),
                "delete-item",
            );
            assertEquals(document.activeElement, cancelBtn);

            await actFlush(() => actionBtn.click(), 10);
            mustQuery('[data-slot="alert-dialog-content"]');
            assertEquals(actionBtn.disabled, true);

            await actFlush(() => resolveConfirm?.(), 20);
            assertEquals(query('[data-slot="alert-dialog-content"]'), null);
            assertEquals(document.activeElement, trigger);

            await actFlush(() => setOpen?.(true), 10);
            const cancelAgain = mustQuery<HTMLButtonElement>(
                '[data-slot="alert-dialog-close"]',
            );
            await actFlush(() => cancelAgain.click(), 20);
            assertEquals(query('[data-slot="alert-dialog-content"]'), null);
        },
    ));

test("Phase 2 overlays: Sheet (Drawer) opens, respects EscapeLayer, and unmounts cleanly", () =>
    withUi(
        async (
            { document, render, actFlush, keyDown, query, mustQuery },
            ui,
        ) => {
            let setOpen: ((open: boolean) => void) | null = null;
            let windowClosed = false;

            const Harness = () => {
                const [open, _setOpen] = useState(false);
                setOpen = _setOpen;
                ui.useEscapeLayer(true, () => {
                    windowClosed = true;
                }, "overlay");
                return (
                    <ui.Sheet open={open} onOpenChange={_setOpen}>
                        <ui.SheetContent className="ask-history-sheet">
                            <ui.SheetHeader>
                                <ui.SheetTitle>History</ui.SheetTitle>
                                <ui.SheetDescription>
                                    Recent threads
                                </ui.SheetDescription>
                                <ui.SheetClose
                                    render={
                                        <ui.Button
                                            variant="ghost"
                                            size="icon"
                                            className="sheet-close-btn"
                                            aria-label="Close"
                                        />
                                    }
                                >
                                    X
                                </ui.SheetClose>
                            </ui.SheetHeader>
                            <p>Thread list</p>
                        </ui.SheetContent>
                    </ui.Sheet>
                );
            };

            await render(
                <ui.EscapeLayerProvider>
                    <Harness />
                </ui.EscapeLayerProvider>,
            );

            await actFlush(() => setOpen?.(true), 10);
            const sheet = mustQuery(".sheet.ask-history-sheet");
            mustQuery(".sheet-backdrop");
            assertEquals(sheet.getAttribute("role"), "dialog");

            await actFlush(() => {
                keyDown(document, "Escape");
            }, 20);
            assertEquals(query(".sheet"), null);
            assertEquals(query(".sheet-backdrop"), null);
            assertEquals(windowClosed, false);
        },
    ));

test("Overlays portal content to document.body by default to isolate from ancestor selectors", () =>
    withUi(async ({ document, host, render, mustQuery }, ui) => {
        await render(
            <ui.EscapeLayerProvider>
                <div className="top-actions">
                    <ui.Popover defaultOpen>
                        <ui.PopoverTrigger
                            render={
                                <button
                                    type="button"
                                    className="appearance-picker-trigger"
                                />
                            }
                        >
                            外观
                        </ui.PopoverTrigger>
                        <ui.PopoverContent className="appearance-picker">
                            <ui.Switch size="sm" aria-label="启用内置插画" />
                        </ui.PopoverContent>
                    </ui.Popover>
                </div>
            </ui.EscapeLayerProvider>,
            20,
        );

        const topActions = mustQuery(".top-actions", host);
        const content = mustQuery(
            '[data-slot="popover-content"].appearance-picker',
        );
        const switchEl = mustQuery('[role="switch"]');
        assertEquals(content.parentElement, document.body);
        assertEquals(topActions.contains(content), false);
        assertEquals(topActions.contains(switchEl), false);
    }));
