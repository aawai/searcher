import { test, vi } from "vitest";
import { assertEquals, assertExists } from "@std/assert";
import { withUi } from "../ui/test-helpers.ts";
import { InlineRenameInput } from "./InlineRenameInput.tsx";

function changeValue(input: HTMLInputElement, value: string) {
    const property = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
    property?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
}

test("InlineRenameInput: Enter commits trimmed value and Escape cancels without blur commit", () =>
    withUi(async ({ host, render, actFlush, keyDown, mustQuery }, ui) => {
        const committed: string[] = [];
        let canceled = 0;

        await render(
            <ui.EscapeLayerProvider>
                <InlineRenameInput
                    initialValue="Alpha"
                    ariaLabel="重命名笔记"
                    onCommit={(next) => {
                        committed.push(next);
                    }}
                    onCancel={() => {
                        canceled += 1;
                    }}
                />
            </ui.EscapeLayerProvider>,
        );
        await actFlush(() => {}, 10);

        const input = mustQuery<HTMLInputElement>("[data-inline-rename-input]", host);
        assertEquals(input.value, "Alpha");

        // Escape cancels and subsequent blur must NOT trigger onCommit
        await actFlush(() => {
            keyDown(input, "Escape");
            input.dispatchEvent(new FocusEvent("blur"));
        }, 10);
        assertEquals(canceled, 1);
        assertEquals(committed.length, 0);
    }));

test("InlineRenameInput: IME composition ignores Enter and empty value announces alert", () =>
    withUi(async ({ host, render, actFlush, keyDown, mustQuery }, ui) => {
        const committed: string[] = [];

        await render(
            <ui.EscapeLayerProvider>
                <InlineRenameInput
                    initialValue="Old"
                    ariaLabel="重命名笔记本"
                    onCommit={(next) => {
                        committed.push(next);
                    }}
                    onCancel={() => {}}
                />
            </ui.EscapeLayerProvider>,
        );
        await actFlush(() => {}, 10);

        const input = mustQuery<HTMLInputElement>("[data-inline-rename-input]", host);

        // During IME composition Enter must not commit
        await actFlush(() => {
            keyDown(input, "Enter", { isComposing: true } as KeyboardEventInit);
        }, 10);
        assertEquals(committed.length, 0);

        // Clear value and press Enter -> role="alert" error
        await actFlush(() => {
            changeValue(input, "   ");
        }, 10);
        await actFlush(() => {
            keyDown(input, "Enter");
        }, 10);
        assertEquals(committed.length, 0);
        assertEquals(input.getAttribute("aria-invalid"), "true");
        assertExists(host.querySelector('[role="alert"]'));
    }));

test("InlineRenameInput: repeated Enter submits once and a failed save can be retried", () =>
    withUi(async ({ render, actFlush, keyDown, mustQuery }, ui) => {
        const request = Promise.withResolvers<void>();
        const committed: string[] = [];
        await render(
            <ui.EscapeLayerProvider>
                <InlineRenameInput
                    initialValue="Old"
                    ariaLabel="重命名"
                    onCommit={(name) => {
                        committed.push(name);
                        if (committed.length === 1) return request.promise;
                    }}
                    onCancel={() => { throw new Error("Unexpected cancel"); }}
                />
            </ui.EscapeLayerProvider>,
        );
        const input = mustQuery<HTMLInputElement>("[data-inline-rename-input]");
        await actFlush(() => {
            changeValue(input, " New ");
            keyDown(input, "Enter");
            keyDown(input, "Enter");
        });
        assertEquals(committed, ["New"]);
        assertEquals(input.disabled, true);
        await actFlush(() => request.reject(new Error("Conflict")));
        assertEquals(input.disabled, false);
        assertEquals(input.ownerDocument.activeElement === input, true);
        await actFlush(() => { keyDown(input, "Enter"); });
        assertEquals(committed, ["New", "New"]);
    }));

test("InlineRenameInput: blur retries when the first save spanned the opening frame", () =>
    withUi(async ({ render, actFlush, keyDown, mustQuery }, ui) => {
        const request = Promise.withResolvers<void>();
        const commit = vi.fn().mockReturnValueOnce(request.promise);
        let frame!: FrameRequestCallback;
        const raf = vi.spyOn(globalThis, "requestAnimationFrame")
            .mockImplementation((callback) => {
                frame = callback;
                return 1;
            });
        try {
            await render(
                <ui.EscapeLayerProvider>
                    <InlineRenameInput
                        initialValue="Old"
                        ariaLabel="重命名"
                        onCommit={commit}
                        onCancel={vi.fn()}
                    />
                </ui.EscapeLayerProvider>,
            );
            const input = mustQuery<HTMLInputElement>("[data-inline-rename-input]");
            await actFlush(() => {
                changeValue(input, "New");
                keyDown(input, "Enter");
            });
            frame(0);
            await actFlush(() => request.reject(new Error("Conflict")));
            await actFlush(() => input.blur());
            assertEquals(commit.mock.calls, [["New"], ["New"]]);
        } finally {
            raf.mockRestore();
        }
    }));

test("InlineRenameInput: whitespace-padded unchanged value cancels without calling onCommit", () =>
    withUi(async ({ host, render, actFlush, keyDown, mustQuery }, ui) => {
        const committed: string[] = [];
        let canceled = 0;

        await render(
            <ui.EscapeLayerProvider>
                <InlineRenameInput
                    initialValue="Foo"
                    ariaLabel="重命名"
                    onCommit={(next) => {
                        committed.push(next);
                    }}
                    onCancel={() => {
                        canceled += 1;
                    }}
                />
            </ui.EscapeLayerProvider>,
        );
        await actFlush(() => {}, 10);

        const input = mustQuery<HTMLInputElement>("[data-inline-rename-input]", host);
        await actFlush(() => {
            changeValue(input, "  Foo  ");
        }, 10);
        await actFlush(() => {
            keyDown(input, "Enter");
        }, 10);
        assertEquals(committed.length, 0);
        assertEquals(canceled, 1);
    }));
