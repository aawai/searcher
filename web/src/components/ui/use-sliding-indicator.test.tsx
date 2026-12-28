import { test } from "vitest";
import { act, useRef } from "react";
import { assertEquals } from "@std/assert";
import { createRoot } from "react-dom/client";
import { withHappyDomRoot } from "../../testing/helpers.ts";
import {
    measureIndicator,
    useSlidingIndicator,
} from "./use-sliding-indicator.ts";

function mockRect(el: Element, rect: { left: number; top: number; width: number; height: number }) {
    Object.defineProperty(el, "getBoundingClientRect", {
        configurable: true,
        value: () => ({
            ...rect,
            x: rect.left,
            y: rect.top,
            right: rect.left + rect.width,
            bottom: rect.top + rect.height,
            toJSON() {
                return this;
            },
        }),
    });
}

test("measureIndicator computes inner box coordinates including scroll and border offsets", () => {
    const container = {
        scrollLeft: 12,
        scrollTop: 4,
        clientLeft: 1,
        clientTop: 2,
        getBoundingClientRect: () => ({ left: 100, top: 50, width: 300, height: 40 }),
        querySelector: () => ({
            getBoundingClientRect: () => ({ left: 196, top: 54, width: 90, height: 28 }),
        }),
    } as unknown as HTMLElement;

    assertEquals(measureIndicator(container, "[data-checked]"), {
        x: 107,
        y: 6,
        w: 90,
        h: 28,
    });

    const missing = {
        querySelector: () => null,
    } as unknown as HTMLElement;
    assertEquals(measureIndicator(missing, "[data-checked]"), null);
});

test("measureIndicator tracks aria-pressed items inside a scrolled vertical container", () => {
    const container = {
        scrollLeft: 0,
        scrollTop: 80,
        clientLeft: 0,
        clientTop: 0,
        getBoundingClientRect: () => ({ left: 20, top: 60, width: 220, height: 300 }),
        querySelector: (selector: string) =>
            selector === '[aria-pressed="true"]'
                ? {
                    getBoundingClientRect: () => ({
                        left: 32,
                        top: 100,
                        width: 196,
                        height: 48,
                    }),
                }
                : null,
    } as unknown as HTMLElement;

    assertEquals(measureIndicator(container, '[aria-pressed="true"]'), {
        x: 12,
        y: 120,
        w: 196,
        h: 48,
    });
});

test("measureIndicator compensates for ancestor Origin Morph scale and rejects near-zero scale", () => {
    const scale = 0.22;
    const container = {
        offsetWidth: 207,
        offsetHeight: 640,
        scrollLeft: 0,
        scrollTop: 0,
        clientLeft: 0,
        clientTop: 0,
        getBoundingClientRect: () => ({
            left: 100,
            top: 200,
            width: 207 * scale,
            height: 640 * scale,
        }),
        querySelector: () => ({
            getBoundingClientRect: () => ({
                left: 100 + 12 * scale,
                top: 200 + 221 * scale,
                width: 183 * scale,
                height: 34 * scale,
            }),
        }),
    } as unknown as HTMLElement;

    assertEquals(measureIndicator(container, '[aria-current="page"]'), {
        x: 12,
        y: 221,
        w: 183,
        h: 34,
    });

    const collapsed = {
        offsetWidth: 207,
        offsetHeight: 640,
        scrollLeft: 0,
        scrollTop: 0,
        clientLeft: 0,
        clientTop: 0,
        getBoundingClientRect: () => ({
            left: 0,
            top: 0,
            width: 1,
            height: 1,
        }),
        querySelector: () => ({
            getBoundingClientRect: () => ({
                left: 0,
                top: 0,
                width: 0.8,
                height: 0.2,
            }),
        }),
    } as unknown as HTMLElement;

    assertEquals(measureIndicator(collapsed, '[aria-current="page"]'), null);
});

test("useSlidingIndicator re-measures when ancestor .window-frame clears data-origin-motion", async () => {
    await withHappyDomRoot(async ({ root: host }) => {
        const root = createRoot(host);
        let frameEl: HTMLDivElement | null = null;
        let containerEl: HTMLElement | null = null;
        let scale = 0.22;

        function Harness() {
            const ref = useRef<HTMLElement>(null);
            useSlidingIndicator(ref, '[aria-current="page"]', true);
            return (
                <div
                    ref={(node) => {
                        frameEl = node;
                    }}
                    className="window-frame"
                    data-origin-motion="true"
                >
                    <nav
                        ref={(node) => {
                            ref.current = node;
                            containerEl = node;
                            if (node) {
                                Object.defineProperty(node, "offsetWidth", {
                                    configurable: true,
                                    get: () => 207,
                                });
                                Object.defineProperty(node, "offsetHeight", {
                                    configurable: true,
                                    get: () => 640,
                                });
                                Object.defineProperty(
                                    node,
                                    "getBoundingClientRect",
                                    {
                                        configurable: true,
                                        value: () => ({
                                            left: 100,
                                            top: 200,
                                            width: 207 * scale,
                                            height: 640 * scale,
                                            x: 100,
                                            y: 200,
                                            right: 100 + 207 * scale,
                                            bottom: 200 + 640 * scale,
                                            toJSON() {
                                                return this;
                                            },
                                        }),
                                    },
                                );
                                const btn = node.querySelector("a");
                                if (btn) {
                                    Object.defineProperty(
                                        btn,
                                        "getBoundingClientRect",
                                        {
                                            configurable: true,
                                            value: () => ({
                                                left: 100 + 12 * scale,
                                                top: 200 + 221 * scale,
                                                width: 183 * scale,
                                                height: 34 * scale,
                                                x: 100 + 12 * scale,
                                                y: 200 + 221 * scale,
                                                right: 100 + 195 * scale,
                                                bottom: 200 + 255 * scale,
                                                toJSON() {
                                                    return this;
                                                },
                                            }),
                                        },
                                    );
                                }
                            }
                        }}
                    >
                        <a aria-current="page">快捷键</a>
                    </nav>
                </div>
            );
        }

        try {
            act(() => {
                root.render(<Harness />);
            });
            assertEquals(
                containerEl!.style.getPropertyValue("--indicator-w"),
                "183px",
            );
            scale = 1;
            act(() => {
                frameEl!.removeAttribute("data-origin-motion");
            });
            await new Promise((resolve) => setTimeout(resolve, 0));
            assertEquals(
                containerEl!.style.getPropertyValue("--indicator-x"),
                "12px",
            );
            assertEquals(
                containerEl!.style.getPropertyValue("--indicator-y"),
                "221px",
            );
            assertEquals(
                containerEl!.style.getPropertyValue("--indicator-w"),
                "183px",
            );
            assertEquals(
                containerEl!.style.getPropertyValue("--indicator-h"),
                "34px",
            );
        } finally {
            act(() => {
                root.unmount();
            });
        }
    });
});

test("useSlidingIndicator snaps ready state on mount and clears attributes when disabled or missing", async () => {
    await withHappyDomRoot(({ root: host }) => {
        const root = createRoot(host);
        let containerEl: HTMLDivElement | null = null;

        let secondRow = false;
        function Harness({ active, enabled }: { active: number | null; enabled: boolean }) {
            const ref = useRef<HTMLDivElement>(null);
            useSlidingIndicator(ref, "[data-checked='true']", enabled, [active]);
            return (
                <div
                    data-variant="segmented"
                    ref={(node) => {
                        ref.current = node;
                        containerEl = node;
                        if (node) {
                            mockRect(node, { left: 10, top: 10, width: 200, height: 32 });
                            node.querySelectorAll("button").forEach((btn, idx) => {
                                mockRect(btn, {
                                    left: 14 + idx * 96,
                                    top: secondRow && idx === 1 ? 46 : 14,
                                    width: 92,
                                    height: 24,
                                });
                            });
                        }
                    }}
                >
                    <button type="button" data-checked={active === 0 ? "true" : undefined}>A</button>
                    <button type="button" data-checked={active === 1 ? "true" : undefined}>B</button>
                </div>
            );
        }

        try {
            act(() => {
                root.render(<Harness active={0} enabled />);
            });
            assertEquals(containerEl!.dataset.indicatorReady, "true");
            assertEquals(containerEl!.style.getPropertyValue("--indicator-x"), "4px");
            assertEquals(containerEl!.style.getPropertyValue("--indicator-w"), "92px");

            act(() => {
                root.render(<Harness active={1} enabled />);
            });
            assertEquals(containerEl!.style.getPropertyValue("--indicator-x"), "100px");

            secondRow = true;
            act(() => {
                root.render(<Harness active={0} enabled />);
            });
            assertEquals(containerEl!.dataset.indicatorAnimated, "true");
            act(() => {
                root.render(<Harness active={1} enabled />);
            });
            assertEquals(containerEl!.style.getPropertyValue("--indicator-y"), "36px");
            assertEquals(containerEl!.dataset.indicatorAnimated, undefined);

            act(() => {
                root.render(<Harness active={null} enabled />);
            });
            assertEquals(containerEl!.dataset.indicatorReady, undefined);
            assertEquals(containerEl!.dataset.indicatorAnimated, undefined);

            act(() => {
                root.render(<Harness active={1} enabled={false} />);
            });
            assertEquals(containerEl!.dataset.indicatorReady, undefined);
        } finally {
            act(() => {
                root.unmount();
            });
        }
    });
});
