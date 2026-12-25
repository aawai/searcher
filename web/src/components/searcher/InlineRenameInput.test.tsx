import { test } from "vitest";
import { assertEquals, assertExists } from "@std/assert";
import { withUi } from "../ui/test-helpers.ts";
import { InlineRenameInput } from "./InlineRenameInput.tsx";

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
    withUi(async ({ env, host, render, actFlush, keyDown, mustQuery }, ui) => {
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
        const setter = Object.getOwnPropertyDescriptor(
            env.win.HTMLInputElement.prototype,
            "value",
        )?.set;
        await actFlush(() => {
            setter?.call(input, "   ");
            input.dispatchEvent(new Event("input", { bubbles: true }));
        }, 10);
        await actFlush(() => {
            keyDown(input, "Enter");
        }, 10);
        assertEquals(committed.length, 0);
        assertEquals(input.getAttribute("aria-invalid"), "true");
        assertExists(host.querySelector('[role="alert"]'));
    }));

test("InlineRenameInput: whitespace-padded unchanged value cancels without calling onCommit", () =>
    withUi(async ({ env, host, render, actFlush, keyDown, mustQuery }, ui) => {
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
        const setter = Object.getOwnPropertyDescriptor(
            env.win.HTMLInputElement.prototype,
            "value",
        )?.set;
        await actFlush(() => {
            setter?.call(input, "  Foo  ");
            input.dispatchEvent(new Event("input", { bubbles: true }));
        }, 10);
        await actFlush(() => {
            keyDown(input, "Enter");
        }, 10);
        assertEquals(committed.length, 0);
        assertEquals(canceled, 1);
    }));
