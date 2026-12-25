import { readFile } from "node:fs/promises";
import { test } from "vitest";
import { assertEquals, assertMatch, assertNotMatch } from "@std/assert";

const read = (file: string) =>
    readFile(new URL(file, import.meta.url), "utf8");

test("windowing contracts: global coordinator, DesktopCoordinator SWR/stable widthReporters, WindowFrame GPU drag & idle glass preservation", async () => {
    const [coordinator, desktop, frame, css] = await Promise.all([
        read("./window-global-coordinator.ts"),
        read("./DesktopCoordinator.tsx"),
        read("./WindowFrame.tsx"),
        read("./window-frame.css"),
    ]);

    // No module-level mutable let in coordinator.
    assertNotMatch(coordinator, /^let\s+/m);
    assertNotMatch(coordinator, /^export\s+let\s+/m);
    assertMatch(coordinator, /export class WindowGlobalCoordinator/);
    assertMatch(coordinator, /if \(this\.listeners\.size === 1\) this\.connect\(\)/);
    assertMatch(coordinator, /if \(this\.listeners\.delete\(listener\) && !this\.listeners\.size\)/);

    // DesktopCoordinator mounts immediately (no !ready lock), caches widthReporters, gates occlusion observer.
    assertNotMatch(desktop, /if\s*\(!ready\)/);
    assertMatch(desktop, /const widthReporters = useMemo\(/);
    assertMatch(desktop, /onHostWidthChange=\{widthReporters\[id\]\}/);
    assertMatch(
        desktop,
        /const hasVisibleWindow = state\.windows\.some\(/,
    );
    assertMatch(desktop, /if\s*\(!visible\s*\|\|\s*!hasVisibleWindow\)/);

    // WindowFrame delegates chrome observation to windowGlobalCoordinator only when open && !minimized.
    assertMatch(frame, /if\s*\(!open\s*\|\|\s*minimized\)\s*\{\s*measureRef\.current = \(\) => \{\};/);
    assertMatch(frame, /return windowGlobalCoordinator\.subscribe\(measure\);/);
    assertNotMatch(frame, /new MutationObserver\(/);
    assertNotMatch(frame, /addEventListener\("resize"/);

    // WindowFrame tracks pointer events dynamically, translates on GPU during move, and commits once on end.
    assertMatch(frame, /dataset\.interacting = "true"/);
    assertMatch(frame, /node\.style\.transform = `translate3d\(/);
    assertMatch(frame, /globalThis\.removeEventListener\("pointermove", move\)/);
    assertMatch(frame, /globalThis\.removeEventListener\("pointerup", end\)/);
    assertMatch(frame, /globalThis\.removeEventListener\("pointercancel", end\)/);

    // window-frame.css disables transition & backdrop-filter ONLY during interacting/motion/ending, preserving idle glass.
    assertMatch(
        css,
        /&\[data-interacting="true"\]\s*\{\s*transition:\s*none;\s*will-change:\s*transform;\s*\}/,
    );
    assertMatch(
        css,
        /&::before\s*\{[^}]*-webkit-backdrop-filter:\s*var\(--window-shell-glass-filter\);[^}]*backdrop-filter:\s*var\(--window-shell-glass-filter\);/,
    );
    assertMatch(
        css,
        /&\[data-active="false"\]::before\s*\{[^}]*-webkit-backdrop-filter:\s*var\(--window-shell-inactive-glass-filter\);[^}]*backdrop-filter:\s*var\(--window-shell-inactive-glass-filter\);/,
    );
    assertMatch(
        css,
        /&:is\(\[data-origin-motion="true"\],\s*\[data-ending-style\],\s*\[data-interacting="true"\]\)::before\s*\{\s*background:\s*var\(--window-shell-solid-bg\);\s*-webkit-backdrop-filter:\s*none;\s*backdrop-filter:\s*none;\s*\}/,
    );
    assertMatch(
        css,
        /&\[data-active="false"\]:is\(\[data-origin-motion="true"\],\s*\[data-ending-style\],\s*\[data-interacting="true"\]\)::before\s*\{\s*background:\s*var\(--window-shell-inactive-bg\);\s*\}/,
    );
    assertMatch(
        css,
        /&\[data-window-id="apps"\]:is\(\[data-origin-motion="true"\],\s*\[data-ending-style\],\s*\[data-interacting="true"\]\)::before\s*\{\s*background:\s*var\(--apps-window-canvas\);\s*\}/,
    );

    // Zero duplicate CHROME_SELECTOR left in WindowFrame.tsx.
    assertEquals(frame.includes("const CHROME_SELECTOR"), false);
});
