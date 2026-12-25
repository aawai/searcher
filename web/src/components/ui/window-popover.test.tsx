import { test } from "vitest";
import { assertEquals, assertExists } from "@std/assert";
import { useMemo, useRef, useState } from "react";
import { withUi } from "./test-helpers.ts";
import { WindowPopover } from "./window-popover.tsx";
import {
    createWindowLockController,
    type WindowSurface,
    WindowSurfaceProvider,
} from "./window-surface.tsx";

function PopoverHarness({
    initialOpen = true,
    active = true,
}: {
    initialOpen?: boolean;
    active?: boolean;
}) {
    const frameRef = useRef<HTMLElement>(null);
    const anchorRef = useRef<HTMLButtonElement>(null);
    const [overlayHost, setOverlayHost] = useState<HTMLDivElement | null>(null);
    const [frameNode, setFrameNode] = useState<HTMLElement | null>(null);
    const [open, setOpen] = useState(initialOpen);
    const locks = useRef<ReturnType<typeof createWindowLockController> | null>(
        null,
    );
    if (!locks.current) {
        locks.current = createWindowLockController(() => frameRef.current);
    }
    const surface = useMemo<WindowSurface>(() => ({
        windowId: "ai",
        overlayHost,
        frameElement: frameNode,
        active,
        acquireModal: (onChange, parentId) =>
            locks.current!.acquireModal(onChange, parentId),
        acquireDrawer: () => locks.current!.acquireDrawer(),
        isTopModal: (el) => locks.current!.isTopModal(el),
    }), [overlayHost, frameNode, active]);

    return (
        <section
            ref={(node) => {
                frameRef.current = node;
                setFrameNode((prev) => (prev === node ? prev : node));
            }}
            className="window-frame"
            data-window-id="ai"
        >
            <div className="window-frame__content">
                <WindowSurfaceProvider value={surface}>
                    <button
                        ref={anchorRef}
                        type="button"
                        className="anchor-btn"
                        onClick={() => setOpen((v) => !v)}
                    >
                        Open
                    </button>
                    <WindowPopover
                        open={open}
                        onOpenChange={setOpen}
                        anchorRef={anchorRef}
                        label="系统指令"
                        width={360}
                    >
                        <textarea className="pop-input" defaultValue="hello" />
                    </WindowPopover>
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

test("window-popover: renders inside window overlayHost, closes on Escape, restores focus", () =>
    withUi(async ({ document, host, render, actFlush, keyDown, mustQuery }, ui) => {
        await render(
            <ui.EscapeLayerProvider>
                <PopoverHarness />
            </ui.EscapeLayerProvider>,
        );
        await actFlush(() => {}, 20);

        const overlay = mustQuery("[data-window-overlays]", host);
        const pop = overlay.querySelector<HTMLElement>("[data-window-popover]");
        assertExists(pop, "WindowPopover must render inside overlayHost");
        assertEquals(pop.getAttribute("role"), "dialog");
        assertEquals(pop.getAttribute("aria-label"), "系统指令");
        assertEquals(pop.style.position, "absolute");

        await actFlush(() => {
            keyDown(pop, "Escape");
        }, 20);
        assertEquals(overlay.querySelector("[data-window-popover]"), null);
        assertEquals(
            document.activeElement,
            mustQuery<HTMLButtonElement>(".anchor-btn", host),
        );
    }));

test("window-popover: outside pointerdown closes without stealing focus back to anchor", () =>
    withUi(async ({ document, host, render, actFlush, mustQuery }, ui) => {
        const OutsideHarness = () => {
            const frameRef = useRef<HTMLElement>(null);
            const anchorRef = useRef<HTMLButtonElement>(null);
            const [overlayHost, setOverlayHost] = useState<HTMLDivElement | null>(null);
            const [frameNode, setFrameNode] = useState<HTMLElement | null>(null);
            const [open, setOpen] = useState(true);
            const locks = useRef<ReturnType<typeof createWindowLockController> | null>(
                null,
            );
            if (!locks.current) {
                locks.current = createWindowLockController(() => frameRef.current);
            }
            const surface = useMemo<WindowSurface>(() => ({
                windowId: "ai",
                overlayHost,
                frameElement: frameNode,
                active: true,
                acquireModal: (onChange, parentId) =>
                    locks.current!.acquireModal(onChange, parentId),
                acquireDrawer: () => locks.current!.acquireDrawer(),
                isTopModal: (el) => locks.current!.isTopModal(el),
            }), [overlayHost, frameNode]);

            return (
                <section
                    ref={(node) => {
                        frameRef.current = node;
                        setFrameNode((prev) => (prev === node ? prev : node));
                    }}
                    className="window-frame"
                >
                    <div className="window-frame__content">
                        <WindowSurfaceProvider value={surface}>
                            <button ref={anchorRef} type="button" className="anchor-btn">
                                Open
                            </button>
                            <input type="text" className="other-input" />
                            <WindowPopover
                                open={open}
                                onOpenChange={setOpen}
                                anchorRef={anchorRef}
                                label="Test"
                            >
                                <button type="button" className="inside-btn">Inside</button>
                            </WindowPopover>
                        </WindowSurfaceProvider>
                    </div>
                    <div ref={setOverlayHost} data-window-overlays="" />
                </section>
            );
        };

        await render(
            <ui.EscapeLayerProvider>
                <OutsideHarness />
            </ui.EscapeLayerProvider>,
        );
        await actFlush(() => {}, 20);

        const otherInput = mustQuery<HTMLInputElement>(".other-input", host);
        await actFlush(() => {
            otherInput.dispatchEvent(new Event("pointerdown", { bubbles: true }));
            otherInput.focus();
        }, 20);

        assertEquals(host.querySelector("[data-window-popover]"), null);
        assertEquals(document.activeElement, otherInput);
    }));

test("window-popover: non-focusable anchor falls back to previous focus and dynamic anchorRef does not reset focus", () =>
    withUi(async ({ document, host, render, actFlush, keyDown, mustQuery }, ui) => {
        const DynamicHarness = () => {
            const frameRef = useRef<HTMLElement>(null);
            const anchorA = useRef<HTMLDivElement>(null);
            const anchorB = useRef<HTMLButtonElement>(null);
            const [overlayHost, setOverlayHost] = useState<HTMLDivElement | null>(null);
            const [frameNode, setFrameNode] = useState<HTMLElement | null>(null);
            const [open, setOpen] = useState(false);
            const [useSecondAnchor, setUseSecondAnchor] = useState(false);
            const locks = useRef<ReturnType<typeof createWindowLockController> | null>(
                null,
            );
            if (!locks.current) {
                locks.current = createWindowLockController(() => frameRef.current);
            }
            const surface = useMemo<WindowSurface>(() => ({
                windowId: "ai",
                overlayHost,
                frameElement: frameNode,
                active: true,
                acquireModal: (onChange, parentId) =>
                    locks.current!.acquireModal(onChange, parentId),
                acquireDrawer: () => locks.current!.acquireDrawer(),
                isTopModal: (el) => locks.current!.isTopModal(el),
            }), [overlayHost, frameNode]);

            return (
                <section
                    ref={(node) => {
                        frameRef.current = node;
                        setFrameNode((prev) => (prev === node ? prev : node));
                    }}
                    className="window-frame"
                >
                    <div className="window-frame__content">
                        <WindowSurfaceProvider value={surface}>
                            <button
                                type="button"
                                className="opener-btn"
                                onClick={() => setOpen(true)}
                            >
                                Opener
                            </button>
                            <div ref={anchorA} className="div-anchor">Not focusable</div>
                            <button ref={anchorB} type="button" className="btn-anchor">
                                Second anchor
                            </button>
                            <button
                                type="button"
                                className="swap-anchor"
                                onClick={() => setUseSecondAnchor(true)}
                            >
                                Swap
                            </button>
                            <WindowPopover
                                open={open}
                                onOpenChange={setOpen}
                                anchorRef={useSecondAnchor ? anchorB : anchorA}
                                label="Dynamic"
                            >
                                <textarea className="pop-textarea" defaultValue="abc" />
                            </WindowPopover>
                        </WindowSurfaceProvider>
                    </div>
                    <div ref={setOverlayHost} data-window-overlays="" />
                </section>
            );
        };

        await render(
            <ui.EscapeLayerProvider>
                <DynamicHarness />
            </ui.EscapeLayerProvider>,
        );
        await actFlush(() => {}, 20);

        const opener = mustQuery<HTMLButtonElement>(".opener-btn", host);
        await actFlush(() => {
            opener.focus();
            opener.click();
        }, 20);

        const textarea = mustQuery<HTMLTextAreaElement>(".pop-textarea", host);
        assertEquals(document.activeElement, textarea);

        // Escape with non-focusable div anchor must restore focus to opener
        await actFlush(() => {
            keyDown(textarea, "Escape");
        }, 20);
        assertEquals(host.querySelector("[data-window-popover]"), null);
        assertEquals(document.activeElement, opener);

        // Re-open, swap anchorRef while open; focus must stay on textarea inside popover
        await actFlush(() => {
            opener.focus();
            opener.click();
        }, 20);
        const reopened = mustQuery<HTMLTextAreaElement>(".pop-textarea", host);
        assertEquals(document.activeElement, reopened);
        await actFlush(() => {
            mustQuery<HTMLButtonElement>(".swap-anchor", host).click();
        }, 20);
        assertEquals(document.activeElement, reopened);
    }));
