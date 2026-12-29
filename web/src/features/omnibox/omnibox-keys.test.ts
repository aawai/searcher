import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { decideOmniboxKey, type OmniboxKeyInput } from "./omnibox-keys.ts";

const base: OmniboxKeyInput = {
    key: "Enter",
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    composing: false,
    open: true,
    optionCount: 3,
    aiAvailable: true,
    canCapture: true,
    canAppend: true,
    hasText: true,
};
const press = (patch: Partial<OmniboxKeyInput>) =>
    decideOmniboxKey({ ...base, ...patch });

test("decideOmniboxKey: submit, AI, capture, navigation, Escape, and IME composition", () => {
    const cases: Array<
        [Partial<OmniboxKeyInput>, ReturnType<typeof decideOmniboxKey>]
    > = [
        [{}, { type: "submit", newTab: false }],
        [{ open: false }, { type: "submit", newTab: false }],
        [{ ctrlKey: true }, { type: "submit", newTab: true }],
        [{ metaKey: true }, { type: "submit", newTab: true }],
        [{ ctrlKey: true, metaKey: true }, { type: "ignore" }],
        [{ altKey: true }, { type: "ask-ai" }],
        [{ altKey: true, aiAvailable: false }, { type: "ignore" }],
        [{ altKey: true, hasText: false }, { type: "ignore" }],
        [{ altKey: true, shiftKey: true }, { type: "append" }],
        [{ altKey: true, shiftKey: true, canAppend: false }, { type: "ignore" }],
        [{ altKey: true, shiftKey: true, hasText: false }, { type: "ignore" }],
        [{ altKey: true, shiftKey: true, ctrlKey: true }, { type: "ignore" }],
        [{ altKey: true, shiftKey: true, metaKey: true }, { type: "ignore" }],
        [{ shiftKey: true }, { type: "capture" }],
        [{ shiftKey: true, canCapture: false }, { type: "ignore" }],
        [{ shiftKey: true, hasText: false }, { type: "ignore" }],
        [{ key: "Tab" }, { type: "ignore" }],
        [{ key: "Tab", shiftKey: true }, { type: "ignore" }],
        [{ key: "ArrowDown" }, { type: "move", step: 1 }],
        [{ key: "ArrowUp" }, { type: "move", step: -1 }],
        [{ key: "ArrowDown", open: false }, { type: "ignore" }],
        [{ key: "ArrowDown", optionCount: 0 }, { type: "ignore" }],
        [{ key: "ArrowDown", altKey: true }, { type: "ignore" }],
        [{ key: "Escape" }, { type: "close" }],
        [{ key: "Escape", open: false }, { type: "ignore" }],
    ];
    for (const [patch, expected] of cases) {
        assertEquals(press(patch), expected);
    }

    for (
        const patch of [
            {},
            { altKey: true },
            { altKey: true, shiftKey: true },
            { shiftKey: true },
            { ctrlKey: true },
        ] satisfies Partial<OmniboxKeyInput>[]
    ) {
        assertEquals(press({ ...patch, composing: true }), { type: "swallow" });
    }
    for (const key of ["Escape", "ArrowDown", "ArrowUp", "Tab"]) {
        assertEquals(press({ key, composing: true }), { type: "ignore" });
    }
});
