import { test } from "vitest";
import { assertEquals } from "@std/assert";
import type { DocumentAnalysis } from "./editor-content.ts";
import { withMounted } from "../../testing/react.ts";
import {
    SYNC_ANALYSIS_MAX_LENGTH,
    useDeferredDocumentAnalysis,
} from "./useDeferredDocumentAnalysis.ts";

async function withGlobalOverrides<T>(
    overrides: Record<string, unknown>,
    fn: () => Promise<T>,
): Promise<T> {
    const originals = new Map<string, PropertyDescriptor | undefined>();
    const g = globalThis as Record<string, unknown>;
    for (const [key, val] of Object.entries(overrides)) {
        originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
        if (val === undefined) {
            delete g[key];
        } else {
            Object.defineProperty(globalThis, key, {
                value: val,
                configurable: true,
                writable: true,
            });
        }
    }
    try {
        return await fn();
    } finally {
        for (const [key, desc] of originals) {
            if (desc) Object.defineProperty(globalThis, key, desc);
            else delete g[key];
        }
    }
}

test("useDeferredDocumentAnalysis: computes short documents synchronously", () =>
    withMounted(async ({ render }) => {
        let latest: DocumentAnalysis | null = null;
        const Probe = ({ body }: { body: string }) => {
            latest = useDeferredDocumentAnalysis(body);
            return null;
        };

        const shortBody = "# 标题\n\n你好世界 hello world";
        await render(<Probe body={shortBody} />);
        assertEquals(latest !== null, true);
        assertEquals(latest!.wordCount, 8);
        assertEquals(latest!.readingMinutes, 1);
        assertEquals(latest!.outline.length, 1);
        assertEquals(latest!.outline[0]?.text, "标题");
    }));

test("useDeferredDocumentAnalysis: defers and debounces long documents via requestIdleCallback", () => {
    const idleQueue = new Map<number, () => void>();
    let nextIdleId = 1;
    let cancelledCount = 0;

    return withGlobalOverrides(
        {
            requestIdleCallback: (cb: () => void) => {
                const id = nextIdleId++;
                idleQueue.set(id, cb);
                return id;
            },
            cancelIdleCallback: (id: number) => {
                if (idleQueue.delete(id)) cancelledCount += 1;
            },
        },
        async () => {
            await withMounted(async ({ render, actFlush }) => {
                let latest: DocumentAnalysis | null = null;
                const Probe = ({ body }: { body: string }) => {
                    latest = useDeferredDocumentAnalysis(body, {
                        debounceMs: 25,
                    });
                    return null;
                };

                const longBodyA = "# 第一章\n\n" +
                    "字".repeat(SYNC_ANALYSIS_MAX_LENGTH);
                const longBodyB = "# 第一章\n\n## 第二节\n\n" +
                    "字".repeat(SYNC_ANALYSIS_MAX_LENGTH + 50);

                await render(<Probe body={longBodyA} />);
                assertEquals(latest!.wordCount, 0);
                assertEquals(latest!.outline.length, 0);

                await render(<Probe body={longBodyB} />);
                await actFlush(() => {}, 45);
                assertEquals(idleQueue.size, 1);
                assertEquals(latest!.wordCount, 0);

                await actFlush(() => {
                    for (const [id, cb] of idleQueue) {
                        idleQueue.delete(id);
                        cb();
                    }
                });
                assertEquals(latest!.outline.length, 2);
                assertEquals(latest!.outline[1]?.text, "第二节");
                assertEquals(
                    latest!.wordCount > SYNC_ANALYSIS_MAX_LENGTH,
                    true,
                );

                const longBodyC = "# 第三章\n\n" +
                    "字".repeat(SYNC_ANALYSIS_MAX_LENGTH + 100);
                await render(<Probe body={longBodyC} />);
                await actFlush(() => {}, 45);
                assertEquals(idleQueue.size, 1);
            });
            assertEquals(cancelledCount, 1);
        },
    );
});

test("useDeferredDocumentAnalysis: falls back to setTimeout when requestIdleCallback is absent", () =>
    withGlobalOverrides(
        { requestIdleCallback: undefined },
        () =>
            withMounted(async ({ render, actFlush }) => {
                let latest: DocumentAnalysis | null = null;
                const Probe = ({ body }: { body: string }) => {
                    latest = useDeferredDocumentAnalysis(body, {
                        debounceMs: 20,
                    });
                    return null;
                };

                const longBody = "# 回退章节\n\n" +
                    "文".repeat(SYNC_ANALYSIS_MAX_LENGTH + 10);
                await render(<Probe body={longBody} />);
                assertEquals(latest!.wordCount, 0);

                await actFlush(() => {}, 55);
                assertEquals(latest!.outline.length, 1);
                assertEquals(latest!.outline[0]?.text, "回退章节");
                assertEquals(
                    latest!.wordCount > SYNC_ANALYSIS_MAX_LENGTH,
                    true,
                );
            }),
    ));
