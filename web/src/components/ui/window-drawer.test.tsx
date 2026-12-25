import { test } from "vitest";
import { assertEquals, assertExists } from "@std/assert";
import { useCallback, useMemo, useRef, useState } from "react";
import { withUi } from "./test-helpers.ts";
import { WindowDrawer } from "./window-drawer.tsx";
import {
    createWindowLockController,
    type WindowSurface,
    WindowSurfaceProvider,
} from "./window-surface.tsx";

function DrawerHarness({
    variant = "default",
    keepMounted = false,
    transparentBackdrop = false,
    title = "页面设置",
    initialFocus,
    backdropAttributes,
}: {
    variant?: "default" | "floating-sidebar";
    keepMounted?: boolean;
    transparentBackdrop?: boolean;
    title?: string;
    initialFocus?: (panel: HTMLElement) => HTMLElement | null;
    backdropAttributes?: Record<string, string | undefined>;
}) {
    const frameRef = useRef<HTMLElement>(null);
    const triggerRef = useRef<HTMLButtonElement>(null);
    const [overlayHost, setOverlayHost] = useState<HTMLDivElement | null>(null);
    const [frameNode, setFrameNode] = useState<HTMLElement | null>(null);
    const [open, setOpen] = useState(true);
    const [counter, setCounter] = useState(0);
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
        acquireDrawer: (layer) => locks.current!.acquireDrawer(layer),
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
                        side={variant === "floating-sidebar" ? "left" : "right"}
                        variant={variant}
                        keepMounted={keepMounted}
                        transparentBackdrop={transparentBackdrop}
                        label="页面设置"
                        title={title || undefined}
                        restoreFocusRef={triggerRef}
                        initialFocus={initialFocus}
                        backdropAttributes={backdropAttributes}
                    >
                        <input
                            type="text"
                            className="drawer-input"
                            aria-label="搜索"
                        />
                        <button
                            type="button"
                            className="drawer-btn"
                            onClick={() => setCounter((c) => c + 1)}
                        >
                            Count:{counter}
                        </button>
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

test("window-drawer: locks only content (keeps titlebar interactive) and closes on Escape", () =>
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

test("window-drawer: floating-sidebar omits header, preserves state when keepMounted, and respects initialFocus", () =>
    withUi(async ({ document, host, render, actFlush, keyDown, mustQuery }, ui) => {
        await render(
            <ui.EscapeLayerProvider>
                <DrawerHarness
                    variant="floating-sidebar"
                    keepMounted
                    transparentBackdrop
                    title=""
                    initialFocus={(panel) =>
                        panel.querySelector<HTMLElement>(".drawer-btn")}
                    backdropAttributes={{
                        "data-notes-action": "close-sidebar",
                    }}
                />
            </ui.EscapeLayerProvider>,
        );
        await actFlush(() => {}, 20);

        const overlay = mustQuery("[data-window-overlays]", host);
        const layer = mustQuery<HTMLElement>(".window-drawer-layer", overlay);
        const drawer = mustQuery<HTMLElement>("[data-window-drawer]", overlay);
        const btn = mustQuery<HTMLButtonElement>(".drawer-btn", drawer);
        const backdrop = mustQuery<HTMLElement>(
            '[data-notes-action="close-sidebar"]',
            overlay,
        );
        assertEquals(layer.getAttribute("data-variant"), "floating-sidebar");
        assertEquals(layer.getAttribute("data-backdrop"), "transparent");
        assertEquals(drawer.getAttribute("data-variant"), "floating-sidebar");
        assertEquals(overlay.querySelector(".window-drawer-header"), null);
        assertEquals(backdrop.getAttribute("role"), "presentation");
        assertEquals(backdrop.getAttribute("aria-hidden"), "true");
        assertEquals(document.activeElement === btn, true);

        await actFlush(() => {
            btn.click();
        }, 20);
        assertEquals(btn.textContent, "Count:1");

        await actFlush(() => {
            keyDown(drawer, "Escape");
        }, 20);
        assertEquals(layer.hidden, true);
        assertEquals(layer.inert, true);
        assertEquals(btn.textContent, "Count:1");

        // Reopening keeps previous internal state
        await actFlush(() => {
            mustQuery<HTMLButtonElement>(".drawer-toggle", host).click();
        }, 20);
        assertEquals(layer.hidden, false);
        assertEquals(layer.inert, false);
        assertEquals(btn.textContent, "Count:1");
    }));

test("window-surface: acquiring a modal locks registered drawer layers inert until released", () => {
    const fakeFrame = {
        children: [] as HTMLElement[],
    } as unknown as HTMLElement;
    const titlebar = {
        classList: { contains: (c: string) => c === "window-frame__titlebar" },
        inert: false,
    } as unknown as HTMLElement;
    const content = {
        classList: { contains: (c: string) => c === "window-frame__content" },
        inert: false,
    } as unknown as HTMLElement;
    const drawerLayer = { inert: false } as HTMLElement;
    (fakeFrame as unknown as { children: HTMLElement[] }).children = [
        titlebar,
        content,
    ];

    const controller = createWindowLockController(() => fakeFrame);
    const releaseDrawer = controller.acquireDrawer(drawerLayer);
    assertEquals(content.inert, true);
    assertEquals(titlebar.inert, false);
    assertEquals(drawerLayer.inert, false);

    const modal = controller.acquireModal();
    assertEquals(titlebar.inert, true);
    assertEquals(drawerLayer.inert, true);

    modal.release();
    assertEquals(titlebar.inert, false);
    assertEquals(drawerLayer.inert, false);
    assertEquals(content.inert, true);

    releaseDrawer();
    assertEquals(content.inert, false);
});
