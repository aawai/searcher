import { test } from "vitest";
import { assert, assertEquals } from "@std/assert";
import type { EditorView } from "@milkdown/prose/view";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { Window } from "happy-dom";

import { flush, withHappyDomRoot } from "../../testing/helpers.ts";
import { listTopLevelBlocks } from "../markdown-editor/block-ops.ts";
import {
    createMarkdownEditor,
    type MarkdownEditorHandle,
} from "../markdown-editor/index.ts";
import {
    BLOCK_DRAG_MIME,
    EditorBlockHandle,
} from "./EditorBlockHandle.tsx";

function mockRect(
    el: Element,
    rect: { top: number; left: number; width: number; height: number },
) {
    Object.defineProperty(el, "getBoundingClientRect", {
        configurable: true,
        value: () => ({
            ...rect,
            right: rect.left + rect.width,
            bottom: rect.top + rect.height,
            x: rect.left,
            y: rect.top,
            toJSON: () => ({}),
        }),
    });
}

interface FakeDataTransfer {
    effectAllowed: string;
    dropEffect: string;
    files: File[];
    readonly types: string[];
    setData: (type: string, value: string) => void;
    getData: (type: string) => string;
    clearData: (type?: string) => void;
}

function createDataTransfer(): FakeDataTransfer {
    const store = new Map<string, string>();
    return {
        effectAllowed: "none",
        dropEffect: "none",
        files: [],
        get types() {
            return Array.from(store.keys());
        },
        setData(type: string, value: string) {
            store.set(type, value);
        },
        getData(type: string) {
            return store.get(type) ?? "";
        },
        clearData(type?: string) {
            if (type === undefined) {
                store.clear();
            } else {
                store.delete(type);
            }
        },
    };
}

function createDragEvent(
    win: Window,
    type: "dragstart" | "dragover" | "drop" | "dragend",
    dataTransfer: FakeDataTransfer,
    init: { clientX?: number; clientY?: number } = {},
): Event {
    const ev = new win.MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: init.clientX ?? 0,
        clientY: init.clientY ?? 0,
    });
    Object.defineProperty(ev, "dataTransfer", {
        configurable: true,
        value: dataTransfer,
    });
    return ev as unknown as Event;
}

function getBlockTexts(view: EditorView): string[] {
    return listTopLevelBlocks(view.state.doc).map((b) => b.node.textContent);
}

function layoutPaginatedBlocks(view: EditorView) {
    view.dom.style.width = "600px";
    view.dom.style.paddingLeft = "48px";
    view.dom.style.paddingRight = "48px";
    mockRect(view.dom, { top: 100, left: 100, width: 600, height: 600 });

    const blocks = listTopLevelBlocks(view.state.doc);
    blocks.forEach((block, index) => {
        const dom = view.nodeDOM(block.pos);
        if (dom instanceof HTMLElement) {
            mockRect(dom, {
                top: 120 + index * 40,
                left: 148,
                width: 504,
                height: 32,
            });
        }
    });
}

function installPosAtCoordsStub(view: EditorView) {
    Object.defineProperty(view, "posAtCoords", {
        configurable: true,
        value: (coords: { left: number; top: number }) => {
            const blocks = listTopLevelBlocks(view.state.doc);
            for (const block of blocks) {
                const dom = view.nodeDOM(block.pos);
                if (!(dom instanceof HTMLElement)) continue;
                const rect = dom.getBoundingClientRect();
                if (coords.top <= rect.bottom) {
                    return { pos: block.pos + 1, inside: block.pos };
                }
            }
            return {
                pos: Math.max(0, view.state.doc.content.size - 1),
                inside: -1,
            };
        },
    });
}

interface PaginatedFixture {
    container: HTMLDivElement;
    scrollArea: HTMLDivElement;
    viewport: HTMLDivElement;
    editorRoot: HTMLDivElement;
    portalHost: HTMLDivElement;
    editorRef: { current: HTMLDivElement | null };
    handle: MarkdownEditorHandle;
}

async function setupPaginatedEditor(
    doc: Document,
    host: HTMLElement,
    markdown: string,
): Promise<PaginatedFixture> {
    const container = doc.createElement("div");
    container.className = "document-editor-container";
    const scrollArea = doc.createElement("div");
    scrollArea.className = "document-editor-scroll-area";
    const viewport = doc.createElement("div");
    viewport.className = "pagination-viewport";
    viewport.setAttribute("data-mode", "page");
    const editorRoot = doc.createElement("div");
    const portalHost = doc.createElement("div");

    mockRect(container, { top: 0, left: 0, width: 800, height: 800 });
    mockRect(scrollArea, { top: 0, left: 0, width: 800, height: 800 });
    mockRect(viewport, { top: 0, left: 0, width: 800, height: 800 });
    mockRect(portalHost, { top: 0, left: 0, width: 800, height: 800 });

    viewport.appendChild(editorRoot);
    scrollArea.appendChild(viewport);
    container.appendChild(scrollArea);
    container.appendChild(portalHost);
    host.appendChild(container);

    const handle = await createMarkdownEditor(editorRoot, markdown);
    layoutPaginatedBlocks(handle.view);
    installPosAtCoordsStub(handle.view);

    return {
        container,
        scrollArea,
        viewport,
        editorRoot,
        portalHost,
        editorRef: { current: editorRoot },
        handle,
    };
}

interface MountedTestCtx {
    win: Window;
    document: Document;
    host: HTMLElement;
    render: (node: ReactNode) => Promise<void>;
    actFlush: (fn: () => void | Promise<void>) => Promise<void>;
}

function withEditorDom<T>(
    fn: (ctx: MountedTestCtx) => Promise<T> | T,
): Promise<T> {
    return withHappyDomRoot(async ({ win, document, root }) => {
        const globals: Array<[string, unknown]> = [
            ["IS_REACT_ACT_ENVIRONMENT", true],
            ["Node", win.Node],
            ["Element", win.Element],
            ["HTMLElement", win.HTMLElement],
            ["SVGElement", win.SVGElement],
            ["Text", win.Text],
            ["Range", win.Range],
            ["getComputedStyle", win.getComputedStyle.bind(win)],
            [
                "matchMedia",
                (query: string) => ({
                    matches: query.includes("hover: hover") &&
                        query.includes("pointer: fine"),
                    media: query,
                    onchange: null,
                    addListener: () => {},
                    removeListener: () => {},
                    addEventListener: () => {},
                    removeEventListener: () => {},
                    dispatchEvent: () => false,
                }),
            ],
        ];
        const originals = new Map<string, PropertyDescriptor | undefined>();
        const globalRecord = globalThis as unknown as Record<string, unknown>;
        for (const [key, value] of globals) {
            originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
            Object.defineProperty(globalThis, key, {
                value,
                configurable: true,
                writable: true,
            });
        }

        const reactHost = document.createElement("div");
        root.appendChild(reactHost);
        const reactRoot = createRoot(reactHost);
        const ctx: MountedTestCtx = {
            win,
            document,
            host: root,
            async render(node: ReactNode) {
                await act(async () => {
                    reactRoot.render(node);
                    await flush(0);
                });
            },
            async actFlush(action: () => void | Promise<void>) {
                await act(async () => {
                    await action();
                    await flush(0);
                });
            },
        };

        try {
            return await fn(ctx);
        } finally {
            await act(() => {
                reactRoot.unmount();
            });
            for (const [key, desc] of originals) {
                if (desc) {
                    Object.defineProperty(globalThis, key, desc);
                } else {
                    delete globalRecord[key];
                }
            }
        }
    });
}

test("EditorBlockHandle: paginated-mode drag & drop onto .ProseMirror reorders without inserting block index", () =>
    withEditorDom(async ({ win, document, host, render, actFlush }) => {
        const fixture = await setupPaginatedEditor(
            document,
            host,
            "Alpha\n\nBeta\n\nGamma\n\nDelta",
        );
        try {
            await render(
                <EditorBlockHandle
                    enabled
                    editorRootRef={fixture.editorRef}
                    portalContainer={fixture.portalHost}
                    getView={() => fixture.handle.view}
                />,
            );

            // Hover block 2 ("Gamma", top: 200..232) inside paper margin gutter.
            await actFlush(() => {
                fixture.handle.view.dom.dispatchEvent(
                    new win.MouseEvent("mousemove", {
                        bubbles: true,
                        clientX: 130,
                        clientY: 210,
                    }) as unknown as Event,
                );
            });

            const handleBtn = fixture.portalHost.querySelector<
                HTMLButtonElement
            >(".editor-block-handle");
            assert(handleBtn, "Expected block handle button on hover");

            const dt = createDataTransfer();
            await actFlush(() => {
                handleBtn.dispatchEvent(
                    createDragEvent(win, "dragstart", dt, {
                        clientX: 130,
                        clientY: 210,
                    }),
                );
            });

            assertEquals(
                dt.getData("text/plain"),
                "",
                "Block drag must not populate text/plain with the block index",
            );
            assertEquals(
                dt.getData(BLOCK_DRAG_MIME),
                "2",
                "Block drag should store block index in custom MIME",
            );

            const dropEvent = createDragEvent(win, "drop", dt, {
                clientX: 130,
                clientY: 122,
            });
            await actFlush(() => {
                fixture.handle.view.dom.dispatchEvent(
                    createDragEvent(win, "dragover", dt, {
                        clientX: 130,
                        clientY: 122,
                    }),
                );
                fixture.handle.view.dom.dispatchEvent(dropEvent);
            });

            assert(dropEvent.defaultPrevented, "Expected drop prevented");
            assertEquals(fixture.handle.view.state.doc.childCount, 4);
            assertEquals(
                getBlockTexts(fixture.handle.view),
                ["Gamma", "Alpha", "Beta", "Delta"],
            );
        } finally {
            await fixture.handle.destroy();
        }
    }));

test("EditorBlockHandle: no-op drag dropped back on original block inside .ProseMirror does not mutate doc", () =>
    withEditorDom(async ({ win, document, host, render, actFlush }) => {
        const fixture = await setupPaginatedEditor(
            document,
            host,
            "Alpha\n\nBeta\n\nGamma\n\nDelta",
        );
        try {
            await render(
                <EditorBlockHandle
                    enabled
                    editorRootRef={fixture.editorRef}
                    portalContainer={fixture.portalHost}
                    getView={() => fixture.handle.view}
                />,
            );

            // Hover block 1 ("Beta", top: 160..192).
            await actFlush(() => {
                fixture.handle.view.dom.dispatchEvent(
                    new win.MouseEvent("mousemove", {
                        bubbles: true,
                        clientX: 130,
                        clientY: 170,
                    }) as unknown as Event,
                );
            });

            const handleBtn = fixture.portalHost.querySelector<
                HTMLButtonElement
            >(".editor-block-handle");
            assert(handleBtn, "Expected block handle button on hover");

            const dt = createDataTransfer();
            await actFlush(() => {
                handleBtn.dispatchEvent(
                    createDragEvent(win, "dragstart", dt, {
                        clientX: 130,
                        clientY: 170,
                    }),
                );
                fixture.handle.view.dom.dispatchEvent(
                    createDragEvent(win, "dragover", dt, {
                        clientX: 130,
                        clientY: 170,
                    }),
                );
                fixture.handle.view.dom.dispatchEvent(
                    createDragEvent(win, "drop", dt, {
                        clientX: 130,
                        clientY: 170,
                    }),
                );
            });

            assertEquals(fixture.handle.view.state.doc.childCount, 4);
            assertEquals(
                getBlockTexts(fixture.handle.view),
                ["Alpha", "Beta", "Gamma", "Delta"],
            );
        } finally {
            await fixture.handle.destroy();
        }
    }));

test("EditorBlockHandle: external text drop onto .ProseMirror still inserts when not dragging handle", () =>
    withEditorDom(async ({ win, document, host, render, actFlush }) => {
        const fixture = await setupPaginatedEditor(
            document,
            host,
            "Alpha\n\nBeta",
        );
        try {
            await render(
                <EditorBlockHandle
                    enabled
                    editorRootRef={fixture.editorRef}
                    portalContainer={fixture.portalHost}
                    getView={() => fixture.handle.view}
                />,
            );

            const dt = createDataTransfer();
            dt.setData("text/plain", "dropped-text");
            await actFlush(() => {
                fixture.handle.view.dom.dispatchEvent(
                    createDragEvent(win, "drop", dt, {
                        clientX: 200,
                        clientY: 130,
                    }),
                );
            });

            const texts = getBlockTexts(fixture.handle.view);
            assert(
                texts.some((t) => t.includes("dropped-text")),
                `Expected external dropped text in doc, got ${JSON.stringify(texts)}`,
            );
        } finally {
            await fixture.handle.destroy();
        }
    }));

test("EditorBlockHandle: mid-drag unmount cleans up capture-phase document listeners", () =>
    withEditorDom(async ({ win, document, host, render, actFlush }) => {
        const fixture = await setupPaginatedEditor(
            document,
            host,
            "Alpha\n\nBeta\n\nGamma",
        );
        try {
            await render(
                <EditorBlockHandle
                    enabled
                    editorRootRef={fixture.editorRef}
                    portalContainer={fixture.portalHost}
                    getView={() => fixture.handle.view}
                />,
            );

            await actFlush(() => {
                fixture.handle.view.dom.dispatchEvent(
                    new win.MouseEvent("mousemove", {
                        bubbles: true,
                        clientX: 130,
                        clientY: 170,
                    }) as unknown as Event,
                );
            });

            const handleBtn = fixture.portalHost.querySelector<
                HTMLButtonElement
            >(".editor-block-handle");
            assert(handleBtn, "Expected block handle button on hover");

            const internalDt = createDataTransfer();
            await actFlush(() => {
                handleBtn.dispatchEvent(
                    createDragEvent(win, "dragstart", internalDt, {
                        clientX: 130,
                        clientY: 170,
                    }),
                );
            });

            // Unmount mid-drag without dispatching dragend/drop.
            await render(null);

            const externalDt = createDataTransfer();
            externalDt.setData("text/plain", "after-unmount");
            await actFlush(() => {
                fixture.handle.view.dom.dispatchEvent(
                    createDragEvent(win, "drop", externalDt, {
                        clientX: 200,
                        clientY: 130,
                    }),
                );
            });

            const texts = getBlockTexts(fixture.handle.view);
            assert(
                texts.some((t) => t.includes("after-unmount")),
                `Expected external drop after unmount to work, got ${JSON.stringify(texts)}`,
            );
        } finally {
            await fixture.handle.destroy();
        }
    }));
