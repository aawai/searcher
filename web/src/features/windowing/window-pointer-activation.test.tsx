import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { startTransition, Suspense, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { withMounted } from "../../testing/react.ts";
import { useWindowPointerActivation } from "./window-pointer-activation.ts";

test("pointer activation keeps the committed handler during suspended navigation", () =>
    withMounted(async ({ host, render, actFlush }) => {
        const pending = new Promise<never>(() => {});
        const activations: string[] = [];
        let navigate!: () => void;
        let attempted = false;
        function Frame() {
            const [page, setPage] = useState("current");
            const frame = useRef<HTMLElement>(null);
            useWindowPointerActivation(frame, true, () => {
                activations.push(page);
            });
            if (page === "pending") {
                attempted = true;
                throw pending;
            }
            navigate = () => startTransition(() => setPage("pending"));
            return <section ref={frame} />;
        }
        await render(
            <Suspense fallback={null}>
                <Frame />
            </Suspense>,
        );
        await actFlush(navigate);
        assertEquals(attempted, true);
        host.querySelector("section")!.dispatchEvent(new Event("pointerdown"));
        assertEquals(activations, ["current"]);
    }));

test("useWindowPointerActivation: activates background frame on portaled body/toolbar and preserves dismiss guard", () =>
    withMounted(async ({ host, render, actFlush, mustQuery }) => {
        let activateCount = 0;
        let reactCaptureCount = 0;

        const Harness = ({ enabled }: { enabled: boolean }) => {
            const frameRef = useRef<HTMLElement>(null);
            const [contentNode, setContentNode] = useState<HTMLElement | null>(
                null,
            );
            const [toolbarNode, setToolbarNode] = useState<HTMLElement | null>(
                null,
            );
            useWindowPointerActivation(frameRef, enabled, () => {
                activateCount += 1;
            });
            return (
                <>
                    <section
                        ref={frameRef}
                        className="window-frame"
                        onPointerDownCapture={() => {
                            reactCaptureCount += 1;
                        }}
                    >
                        <header className="window-frame__titlebar">
                            <span className="window-frame__title">笔记</span>
                            <div
                                ref={setToolbarNode}
                                className="window-frame__toolbar"
                            />
                            <div className="window-frame__actions">
                                <button
                                    type="button"
                                    data-window-dismiss=""
                                    aria-label="最小化笔记"
                                >
                                    <span>最小化</span>
                                </button>
                                <button
                                    type="button"
                                    data-window-dismiss=""
                                    aria-label="关闭笔记"
                                >
                                    <span>关闭</span>
                                </button>
                            </div>
                        </header>
                        <div className="window-frame__content">
                            <div
                                ref={setContentNode}
                                className="window-frame__slot"
                            />
                        </div>
                    </section>
                    <div>
                        {contentNode && createPortal(
                            <div data-testid="portaled-body">
                                <button type="button">笔记内容</button>
                            </div>,
                            contentNode,
                        )}
                        {toolbarNode && createPortal(
                            <button
                                type="button"
                                data-testid="portaled-toolbar"
                            >
                                全屏编辑
                            </button>,
                            toolbarNode,
                        )}
                    </div>
                </>
            );
        };

        const dispatchPointerDown = (target: Element) => {
            const event = new PointerEvent("pointerdown", {
                bubbles: true,
                cancelable: true,
                pointerType: "mouse",
            });
            target.dispatchEvent(event);
            return event;
        };

        await render(<Harness enabled />);
        await actFlush(() => {}, 20);

        const bodyButton = mustQuery<HTMLButtonElement>(
            '[data-testid="portaled-body"] button',
            host,
        );
        const toolbarButton = mustQuery<HTMLButtonElement>(
            '[data-testid="portaled-toolbar"]',
            host,
        );
        const titlebar = mustQuery<HTMLElement>(
            ".window-frame__titlebar",
            host,
        );
        const minimizeIcon = mustQuery<HTMLElement>(
            'button[aria-label="最小化笔记"] span',
            host,
        );
        const closeButton = mustQuery<HTMLButtonElement>(
            'button[aria-label="关闭笔记"]',
            host,
        );

        // Portaled body activates via native capture even though React capture never fires
        await actFlush(() => {
            dispatchPointerDown(bodyButton);
        });
        assertEquals(activateCount, 1, "portaled body should activate");
        assertEquals(
            reactCaptureCount,
            0,
            "React onPointerDownCapture does not see portaled body",
        );

        // Portaled toolbar activates via native capture even though React capture never fires
        await actFlush(() => {
            dispatchPointerDown(toolbarButton);
        });
        assertEquals(activateCount, 2, "portaled toolbar should activate");
        assertEquals(
            reactCaptureCount,
            0,
            "React onPointerDownCapture does not see portaled toolbar",
        );

        // Direct titlebar still activates
        await actFlush(() => {
            dispatchPointerDown(titlebar);
        });
        assertEquals(activateCount, 3, "direct titlebar should activate");

        // Dismiss buttons (and their descendants) prevent default and do not activate
        let minimizeEvent!: PointerEvent;
        let closeEvent!: PointerEvent;
        await actFlush(() => {
            minimizeEvent = dispatchPointerDown(minimizeIcon);
            closeEvent = dispatchPointerDown(closeButton);
        });
        assertEquals(minimizeEvent.defaultPrevented, true);
        assertEquals(closeEvent.defaultPrevented, true);
        assertEquals(activateCount, 3, "dismiss buttons must not activate");

        // Disabled (active / minimized / closed) does not activate or preventDefault
        await render(<Harness enabled={false} />);
        let disabledDismissEvent!: PointerEvent;
        await actFlush(() => {
            dispatchPointerDown(bodyButton);
            dispatchPointerDown(titlebar);
            disabledDismissEvent = dispatchPointerDown(closeButton);
        });
        assertEquals(activateCount, 3, "disabled frame should not activate");
        assertEquals(disabledDismissEvent.defaultPrevented, false);
    }));
