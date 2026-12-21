import { assertEquals, assertExists } from "@std/assert";
import { useCallback, useMemo, useRef, useState } from "react";
import { withUi } from "./test-helpers.ts";
import { WindowDrawer } from "./window-drawer.tsx";
import {
    createWindowLockController,
    type WindowSurface,
    WindowSurfaceProvider,
} from "./window-surface.tsx";

function DrawerHarness() {
    const frameRef = useRef<HTMLElement>(null);
    const triggerRef = useRef<HTMLButtonElement>(null);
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
        windowId: "notes",
        overlayHost,
        frameElement: frameNode,
        active: true,
        acquireModal: (onChange, parentId) =>
            locks.current!.acquireModal(onChange, parentId),
        acquireDrawer: () => locks.current!.acquireDrawer(),
        isTopModal: (el) => locks.current!.isTopModal(el),
    }), [overlayHost, frameNode]);

    const setFrameRef = useCallback((node: HTMLElement | null) => {
        frameRef.current = node;
        setFrameNode((prev) => (prev === node ? prev : node));
    }, []);

    return (
        <section
            ref={setFrameRef}
            className="window-frame"
            data-window-id="notes"
        >
            <header className="window-frame__titlebar">
                <button
                    ref={triggerRef}
                    type="button"
                    className="drawer-toggle"
                    onClick={() => setOpen((v) => !v)}
                >
                    Toggle
                </button>
            </header>
            <div className="window-frame__content">
                <WindowSurfaceProvider value={surface}>
                    <button type="button" className="body-btn">Body</button>
                    <WindowDrawer
                        open={open}
                        onOpenChange={setOpen}
                        side="right"
                        label="页面设置"
                        title="页面设置"
                        restoreFocusRef={triggerRef}
                    >
                        <button type="button" className="drawer-btn">A4</button>
                    </WindowDrawer>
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

Deno.test("window-drawer: locks only content (keeps titlebar interactive) and closes on Escape", () =>
    withUi(async ({ document, host, render, actFlush, keyDown, mustQuery }, ui) => {
        await render(
            <ui.EscapeLayerProvider>
                <DrawerHarness />
            </ui.EscapeLayerProvider>,
        );
        await actFlush(() => {}, 20);

        const overlay = mustQuery("[data-window-overlays]", host);
        const drawer = overlay.querySelector<HTMLElement>("[data-window-drawer]");
        assertExists(drawer);
        assertEquals(drawer.getAttribute("data-side"), "right");

        // Content is inert, titlebar remains interactive
        const titlebar = mustQuery(".window-frame__titlebar", host);
        const content = mustQuery(".window-frame__content", host);
        assertEquals(titlebar.inert, false);
        assertEquals(content.inert, true);

        await actFlush(() => {
            keyDown(drawer, "Escape");
        }, 20);
        assertEquals(overlay.querySelector("[data-window-drawer]"), null);
        assertEquals(content.inert, false);
        assertEquals(
            document.activeElement,
            mustQuery<HTMLButtonElement>(".drawer-toggle", host),
        );
    }));
