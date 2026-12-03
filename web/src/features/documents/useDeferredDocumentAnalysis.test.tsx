import { assertEquals } from "@std/assert";
import { Window } from "happy-dom";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { DocumentAnalysis } from "./editor-content.ts";
import {
    SYNC_ANALYSIS_MAX_LENGTH,
    useDeferredDocumentAnalysis,
} from "./useDeferredDocumentAnalysis.ts";

function setupDom() {
    const win = new Window();
    const props = [
        "window",
        "document",
        "HTMLElement",
        "HTMLDivElement",
        "Element",
        "Node",
    ] as const;
    const originals = new Map<string, PropertyDescriptor | undefined>();
    for (const key of props) {
        originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        Object.defineProperty(globalThis, key, {
            value: (win as unknown as Record<string, unknown>)[
                key === "window" ? "self" : key
            ],
            configurable: true,
            writable: true,
        });
    }
    const originalAct =
        (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

    return {
        document: win.document,
        restore() {
            for (const [key, desc] of originals) {
                if (desc) {
                    Object.defineProperty(globalThis, key, desc);
                } else {
                    delete (globalThis as Record<string, unknown>)[key];
                }
            }
            if (originalAct !== undefined) {
                (globalThis as Record<string, unknown>)
                    .IS_REACT_ACT_ENVIRONMENT = originalAct;
            } else {
                delete (globalThis as Record<string, unknown>)
                    .IS_REACT_ACT_ENVIRONMENT;
            }
            void win.close();
        },
    };
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

Deno.test("useDeferredDocumentAnalysis: computes short documents synchronously", async () => {
    const dom = setupDom();
    try {
        const container = dom.document.createElement("div");
        dom.document.body.appendChild(container);
        const root = createRoot(container as unknown as Element);

        let latest: DocumentAnalysis | null = null;
        const Probe = ({ body }: { body: string }) => {
            latest = useDeferredDocumentAnalysis(body);
            return null;
        };

        const shortBody = "# 标题\n\n你好世界 hello world";
        await act(() => {
            root.render(<Probe body={shortBody} />);
        });

        assertEquals(latest !== null, true);
        assertEquals(latest!.wordCount, 8);
        assertEquals(latest!.readingMinutes, 1);
        assertEquals(latest!.outline.length, 1);
        assertEquals(latest!.outline[0]?.text, "标题");

        await act(() => {
            root.unmount();
        });
    } finally {
        dom.restore();
    }
});

Deno.test("useDeferredDocumentAnalysis: defers and debounces long documents via requestIdleCallback", async () => {
    const dom = setupDom();
    const originalRic = Object.getOwnPropertyDescriptor(
        globalThis,
        "requestIdleCallback",
    );
    const originalCic = Object.getOwnPropertyDescriptor(
        globalThis,
        "cancelIdleCallback",
    );

    const idleQueue = new Map<number, () => void>();
    let nextIdleId = 1;
    let cancelledCount = 0;

    Object.defineProperty(globalThis, "requestIdleCallback", {
        value: (cb: () => void) => {
            const id = nextIdleId++;
            idleQueue.set(id, cb);
            return id;
        },
        configurable: true,
        writable: true,
    });
    Object.defineProperty(globalThis, "cancelIdleCallback", {
        value: (id: number) => {
            if (idleQueue.delete(id)) cancelledCount += 1;
        },
        configurable: true,
        writable: true,
    });

    try {
        const container = dom.document.createElement("div");
        dom.document.body.appendChild(container);
        const root = createRoot(container as unknown as Element);

        let latest: DocumentAnalysis | null = null;
        const Probe = ({ body }: { body: string }) => {
            latest = useDeferredDocumentAnalysis(body, { debounceMs: 25 });
            return null;
        };

        const longBodyA = "# 第一章\n\n" + "字".repeat(SYNC_ANALYSIS_MAX_LENGTH);
        const longBodyB = "# 第一章\n\n## 第二节\n\n" +
            "字".repeat(SYNC_ANALYSIS_MAX_LENGTH + 50);

        await act(() => {
            root.render(<Probe body={longBodyA} />);
        });

        // Not synchronously computed on first render
        assertEquals(latest!.wordCount, 0);
        assertEquals(latest!.outline.length, 0);

        // Rapid edit before debounce elapses cancels previous timer
        await act(() => {
            root.render(<Probe body={longBodyB} />);
        });

        // Wait for debounce to schedule idle callback
        await act(async () => {
            await sleep(45);
        });
        assertEquals(idleQueue.size, 1);
        // Still waiting for idle callback to run
        assertEquals(latest!.wordCount, 0);

        // Flush idle callback
        await act(() => {
            for (const [id, cb] of idleQueue) {
                idleQueue.delete(id);
                cb();
            }
        });

        assertEquals(latest!.outline.length, 2);
        assertEquals(latest!.outline[1]?.text, "第二节");
        assertEquals(latest!.wordCount > SYNC_ANALYSIS_MAX_LENGTH, true);

        // Unmount cancels pending idle callback cleanly
        const longBodyC = "# 第三章\n\n" +
            "字".repeat(SYNC_ANALYSIS_MAX_LENGTH + 100);
        await act(() => {
            root.render(<Probe body={longBodyC} />);
        });
        await act(async () => {
            await sleep(45);
        });
        assertEquals(idleQueue.size, 1);

        await act(() => {
            root.unmount();
        });
        assertEquals(cancelledCount, 1);
    } finally {
        if (originalRic) {
            Object.defineProperty(
                globalThis,
                "requestIdleCallback",
                originalRic,
            );
        } else {
            delete (globalThis as Record<string, unknown>).requestIdleCallback;
        }
        if (originalCic) {
            Object.defineProperty(
                globalThis,
                "cancelIdleCallback",
                originalCic,
            );
        } else {
            delete (globalThis as Record<string, unknown>).cancelIdleCallback;
        }
        dom.restore();
    }
});

Deno.test("useDeferredDocumentAnalysis: falls back to setTimeout when requestIdleCallback is absent", async () => {
    const dom = setupDom();
    const originalRic = Object.getOwnPropertyDescriptor(
        globalThis,
        "requestIdleCallback",
    );
    delete (globalThis as Record<string, unknown>).requestIdleCallback;

    try {
        const container = dom.document.createElement("div");
        dom.document.body.appendChild(container);
        const root = createRoot(container as unknown as Element);

        let latest: DocumentAnalysis | null = null;
        const Probe = ({ body }: { body: string }) => {
            latest = useDeferredDocumentAnalysis(body, { debounceMs: 20 });
            return null;
        };

        const longBody = "# 回退章节\n\n" +
            "文".repeat(SYNC_ANALYSIS_MAX_LENGTH + 10);

        await act(() => {
            root.render(<Probe body={longBody} />);
        });
        assertEquals(latest!.wordCount, 0);

        await act(async () => {
            await sleep(55);
        });

        assertEquals(latest!.outline.length, 1);
        assertEquals(latest!.outline[0]?.text, "回退章节");
        assertEquals(latest!.wordCount > SYNC_ANALYSIS_MAX_LENGTH, true);

        await act(() => {
            root.unmount();
        });
    } finally {
        if (originalRic) {
            Object.defineProperty(
                globalThis,
                "requestIdleCallback",
                originalRic,
            );
        }
        dom.restore();
    }
});
