import { test } from "vitest";
import { assertEquals, assertExists } from "@std/assert";
import { useCallback, useMemo, useRef, useState } from "react";
import { withUi } from "./test-helpers.ts";
import {
    createWindowLockController,
    type WindowSurface,
    WindowSurfaceProvider,
} from "./window-surface.tsx";

function TestWindow({
    id,
    active,
    children,
}: {
    id: string;
    active: boolean;
    children: React.ReactNode;
}) {
    const frameRef = useRef<HTMLElement>(null);
    const [overlayHost, setOverlayHost] = useState<HTMLDivElement | null>(null);
    const [frameNode, setFrameNode] = useState<HTMLElement | null>(null);
    const locks = useRef<ReturnType<typeof createWindowLockController> | null>(
        null,
    );
    if (!locks.current) {
        locks.current = createWindowLockController(() => frameRef.current);
    }
    const surface = useMemo<WindowSurface>(() => ({
        windowId: id,
        overlayHost,
        frameElement: frameNode,
        active,
        acquireModal: (onChange, parentId) =>
            locks.current!.acquireModal(onChange, parentId),
        acquireDrawer: () => locks.current!.acquireDrawer(),
        isTopModal: (el) => locks.current!.isTopModal(el),
    }), [id, overlayHost, frameNode, active]);

    const setFrameRef = useCallback((node: HTMLElement | null) => {
        frameRef.current = node;
        setFrameNode((prev) => (prev === node ? prev : node));
    }, []);

    return (
        <section
            ref={setFrameRef}
            className="window-frame"
            data-window-id={id}
        >
            <header className="window-frame__titlebar">
                <button type="button" className="title-btn">Title {id}</button>
            </header>
            <div className="window-frame__content">
                <WindowSurfaceProvider value={surface}>
                    {children}
                </WindowSurfaceProvider>
            </div>
            <div
                ref={setOverlayHost}
                className="window-frame__overlays"
                data-window-overlays=""
            />
        </section>
    );
}

test("window-modal: Dialog portals inside owning window overlayHost and locks only that window", () =>
    withUi(async ({ document, host, render, actFlush, keyDown, mustQuery }, ui) => {
        const Harness = () => {
            const [open, setOpen] = useState(true);
            return (
                <ui.EscapeLayerProvider>
                    <TestWindow id="notes" active>
                        <button type="button" className="notes-bg-btn">Notes Bg</button>
                        <ui.Dialog open={open} onOpenChange={setOpen}>
                            <ui.DialogContent>
                                <ui.DialogHeader>
                                    <ui.DialogTitle>Edit Note</ui.DialogTitle>
                                    <ui.DialogDescription>Details</ui.DialogDescription>
                                </ui.DialogHeader>
                                <button type="button" className="save-btn">Save</button>
                            </ui.DialogContent>
                        </ui.Dialog>
                    </TestWindow>
                    <TestWindow id="ai" active={false}>
                        <button type="button" className="ai-bg-btn">AI Bg</button>
                    </TestWindow>
                </ui.EscapeLayerProvider>
            );
        };

        await render(<Harness />);
        await actFlush(() => {}, 20);

        const notesOverlay = mustQuery('[data-window-id="notes"] [data-window-overlays]', host);
        const dialog = notesOverlay.querySelector<HTMLElement>('[role="dialog"]');
        assertExists(dialog, "Dialog should portal into notes window overlayHost");
        assertEquals(document.body.querySelector(':scope > [role="dialog"]'), null);

        // ARIA auto-wiring
        const labelledBy = dialog.getAttribute("aria-labelledby");
        const describedBy = dialog.getAttribute("aria-describedby");
        assertExists(labelledBy);
        assertExists(describedBy);
        assertEquals(document.getElementById(labelledBy)?.textContent, "Edit Note");
        assertEquals(document.getElementById(describedBy)?.textContent, "Details");

        // Only notes content & titlebar are inert; sibling ai window stays interactive
        const notesTitlebar = mustQuery('[data-window-id="notes"] > .window-frame__titlebar', host);
        const notesContent = mustQuery('[data-window-id="notes"] > .window-frame__content', host);
        const aiContent = mustQuery('[data-window-id="ai"] > .window-frame__content', host);
        assertEquals(notesTitlebar.inert, true);
        assertEquals(notesContent.inert, true);
        assertEquals(aiContent.inert, false);

        // Escape closes dialog and lifts local inert
        await actFlush(() => {
            keyDown(dialog, "Escape");
        }, 20);
        assertEquals(notesOverlay.querySelector('[role="dialog"]'), null);
        assertEquals(notesTitlebar.inert, false);
        assertEquals(notesContent.inert, false);
    }));

test("window-modal: AlertDialog ignores backdrop click and focuses cancel button first", () =>
    withUi(async ({ host, render, actFlush, keyDown, mustQuery }, ui) => {
        const Harness = () => {
            const [open, setOpen] = useState(true);
            return (
                <ui.EscapeLayerProvider>
                    <TestWindow id="trash" active>
                        <ui.AlertDialog open={open} onOpenChange={setOpen}>
                            <ui.AlertDialogContent>
                                <ui.AlertDialogHeader>
                                    <ui.AlertDialogTitle>Delete?</ui.AlertDialogTitle>
                                    <ui.AlertDialogDescription>Irreversible</ui.AlertDialogDescription>
                                </ui.AlertDialogHeader>
                                <ui.AlertDialogFooter>
                                    <ui.AlertDialogCancel className="cancel-btn">Cancel</ui.AlertDialogCancel>
                                    <ui.AlertDialogAction className="confirm-btn">Delete</ui.AlertDialogAction>
                                </ui.AlertDialogFooter>
                            </ui.AlertDialogContent>
                        </ui.AlertDialog>
                    </TestWindow>
                </ui.EscapeLayerProvider>
            );
        };

        await render(<Harness />);
        await actFlush(() => {}, 20);

        const overlay = mustQuery('[data-window-overlays]', host);
        const alertDialog = overlay.querySelector<HTMLElement>('[role="alertdialog"]');
        assertExists(alertDialog);
        const backdrop = overlay.querySelector<HTMLElement>('[data-window-modal-backdrop]');
        assertExists(backdrop);
        assertEquals(
            alertDialog.ownerDocument.activeElement?.getAttribute("data-slot"),
            "alert-dialog-cancel",
        );

        // Backdrop click must NOT dismiss AlertDialog
        await actFlush(() => {
            backdrop.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
            backdrop.click();
        }, 20);
        assertExists(overlay.querySelector('[role="alertdialog"]'));

        // Escape still closes it
        await actFlush(() => {
            keyDown(alertDialog, "Escape");
        }, 20);
        assertEquals(overlay.querySelector('[role="alertdialog"]'), null);
    }));

test("window-modal: nested modals mark inner data-nested and pop one layer per Escape", () =>
    withUi(async ({ host, render, actFlush, keyDown, mustQuery }, ui) => {
        const Harness = () => {
            const [outer, setOuter] = useState(true);
            const [inner, setInner] = useState(true);
            return (
                <ui.EscapeLayerProvider>
                    <TestWindow id="settings" active>
                        <ui.Dialog open={outer} onOpenChange={setOuter}>
                            <ui.DialogContent className="outer-dialog">
                                <ui.DialogTitle>Outer</ui.DialogTitle>
                                <button type="button">Outer Btn</button>
                                <ui.AlertDialog open={inner} onOpenChange={setInner}>
                                    <ui.AlertDialogContent className="inner-alert">
                                        <ui.AlertDialogTitle>Inner</ui.AlertDialogTitle>
                                        <ui.AlertDialogCancel>Cancel</ui.AlertDialogCancel>
                                    </ui.AlertDialogContent>
                                </ui.AlertDialog>
                            </ui.DialogContent>
                        </ui.Dialog>
                    </TestWindow>
                </ui.EscapeLayerProvider>
            );
        };

        await render(<Harness />);
        await actFlush(() => {}, 20);

        const outer = mustQuery<HTMLElement>(".outer-dialog", host);
        const inner = mustQuery<HTMLElement>(".inner-alert", host);
        assertEquals(inner.getAttribute("data-nested"), "true");
        assertEquals(outer.inert, true);
        assertEquals(inner.inert, false);

        // First Escape closes only inner AlertDialog
        await actFlush(() => {
            keyDown(inner, "Escape");
        }, 20);
        assertEquals(host.querySelector(".inner-alert"), null);
        assertExists(host.querySelector(".outer-dialog"));
        assertEquals(outer.inert, false);

        // Second Escape closes outer Dialog
        await actFlush(() => {
            keyDown(outer, "Escape");
        }, 20);
        assertEquals(host.querySelector(".outer-dialog"), null);
    }));

test("window-modal: background window ignores Escape and first backdrop click", () =>
    withUi(async ({ host, render, actFlush, keyDown, mustQuery }, ui) => {
        const Harness = () => {
            const [active, setActive] = useState(false);
            const [open, setOpen] = useState(true);
            return (
                <ui.EscapeLayerProvider>
                    <button
                        type="button"
                        className="activate-btn"
                        onClick={() => setActive(true)}
                    >
                        Activate
                    </button>
                    <TestWindow id="notes" active={active}>
                        <ui.Dialog open={open} onOpenChange={setOpen}>
                            <ui.DialogContent className="bg-dialog">
                                <ui.DialogTitle>BG Dialog</ui.DialogTitle>
                                <button type="button">OK</button>
                            </ui.DialogContent>
                        </ui.Dialog>
                    </TestWindow>
                </ui.EscapeLayerProvider>
            );
        };

        await render(<Harness />);
        await actFlush(() => {}, 20);

        const dialog = mustQuery<HTMLElement>(".bg-dialog", host);
        const backdrop = mustQuery<HTMLElement>("[data-window-modal-backdrop]", host);

        // Inactive window ignores Escape
        await actFlush(() => {
            keyDown(dialog, "Escape");
        }, 20);
        assertExists(host.querySelector(".bg-dialog"));

        // First click on inactive window backdrop must NOT close dialog
        await actFlush(() => {
            backdrop.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
            backdrop.click();
        }, 20);
        assertExists(host.querySelector(".bg-dialog"));

        // Once active, clicking backdrop closes dialog
        await actFlush(() => {
            mustQuery<HTMLButtonElement>(".activate-btn", host).click();
        }, 20);
        await actFlush(() => {
            backdrop.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
            backdrop.click();
        }, 20);
        assertEquals(host.querySelector(".bg-dialog"), null);
    }));

test("window-modal: presence.ref is bound so exit animation holds mount until finished", () =>
    withUi(async ({ env, host, render, actFlush, mustQuery }, ui) => {
        let finishAnimation: (() => void) | null = null;
        const proto = env.win.Element.prototype as unknown as {
            getAnimations?: () => Animation[];
        };
        const origGetAnimations = proto.getAnimations;
        proto.getAnimations = function (this: Element) {
            if (this.hasAttribute("data-ending-style")) {
                const finished = new Promise<void>((resolve) => {
                    finishAnimation = resolve;
                });
                return [{
                    effect: {
                        getComputedTiming: () => ({ endTime: 180 }),
                    },
                    finished,
                } as unknown as Animation];
            }
            return [];
        };

        try {
            const Harness = () => {
                const [open, setOpen] = useState(true);
                return (
                    <ui.EscapeLayerProvider>
                        <TestWindow id="notes" active>
                            <button
                                type="button"
                                className="close-btn"
                                onClick={() => setOpen(false)}
                            >
                                Close
                            </button>
                            <ui.Dialog open={open} onOpenChange={setOpen}>
                                <ui.DialogContent className="anim-dialog">
                                    <ui.DialogTitle>Animated</ui.DialogTitle>
                                    <button type="button">OK</button>
                                </ui.DialogContent>
                            </ui.Dialog>
                        </TestWindow>
                    </ui.EscapeLayerProvider>
                );
            };

            await render(<Harness />);
            await actFlush(() => {}, 20);
            assertExists(host.querySelector(".anim-dialog"));

            await actFlush(() => {
                mustQuery<HTMLButtonElement>(".close-btn", host).click();
            }, 20);

            const endingDialog = host.querySelector<HTMLElement>(".anim-dialog");
            assertExists(endingDialog, "Dialog should stay mounted during exit animation");
            assertEquals(endingDialog.hasAttribute("data-ending-style"), true);
            assertExists(finishAnimation);

            await actFlush(() => {
                finishAnimation?.();
            }, 20);
            assertEquals(host.querySelector(".anim-dialog"), null);
        } finally {
            proto.getAnimations = origGetAnimations;
        }
    }));

test("window-modal: Sheet forwards dismissible=false and escapeLayer=false in window mode", () =>
    withUi(async ({ host, render, actFlush, keyDown, mustQuery }, ui) => {
        const Harness = () => {
            const [open, setOpen] = useState(true);
            return (
                <ui.EscapeLayerProvider>
                    <TestWindow id="notes" active>
                        <ui.Sheet
                            open={open}
                            onOpenChange={setOpen}
                            side="right"
                            dismissible={false}
                            escapeLayer={false}
                        >
                            <ui.SheetContent className="locked-sheet">
                                <ui.SheetTitle>Locked Sheet</ui.SheetTitle>
                                <button type="button">Stay</button>
                            </ui.SheetContent>
                        </ui.Sheet>
                    </TestWindow>
                </ui.EscapeLayerProvider>
            );
        };

        await render(<Harness />);
        await actFlush(() => {}, 20);

        const sheet = mustQuery<HTMLElement>(".locked-sheet", host);
        const backdrop = mustQuery<HTMLElement>("[data-window-modal-backdrop]", host);
        assertEquals(sheet.getAttribute("data-side"), "right");

        await actFlush(() => {
            keyDown(sheet, "Escape");
            backdrop.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
            backdrop.click();
        }, 20);
        assertExists(host.querySelector(".locked-sheet"));
    }));
