import { assertEquals } from "@std/assert";
import {
    type ComposerExpandSignals,
    detectMultilineByHeight,
    shouldExpandComposer,
} from "./composer-layout.ts";

function baseSignals(
    overrides: Partial<ComposerExpandSignals> = {},
): ComposerExpandSignals {
    return {
        layoutMode: "adaptive",
        text: "",
        isMultiline: false,
        attachmentCount: 0,
        mentionedNoteCount: 0,
        activeToolCount: 0,
        isDraggingFiles: false,
        hasError: false,
        stickyExpanded: false,
        ...overrides,
    };
}

Deno.test("shouldExpandComposer: stays compact in adaptive mode for empty, short single-line, or persistent tool toggles", () => {
    assertEquals(shouldExpandComposer(baseSignals()), false);
    assertEquals(
        shouldExpandComposer(baseSignals({ text: "单行短提问" })),
        false,
    );
    assertEquals(
        shouldExpandComposer(baseSignals({ activeToolCount: 2 })),
        false,
    );
});

Deno.test("shouldExpandComposer: always expands in full mode (empty thread welcome)", () => {
    assertEquals(
        shouldExpandComposer(baseSignals({ layoutMode: "full" })),
        true,
    );
});

Deno.test("shouldExpandComposer: expands on newline, visual wrap, chips, drag, error, or sticky session", () => {
    assertEquals(
        shouldExpandComposer(baseSignals({ text: "第一行\n第二行" })),
        true,
    );
    assertEquals(
        shouldExpandComposer(baseSignals({ isMultiline: true })),
        true,
    );
    assertEquals(
        shouldExpandComposer(baseSignals({ attachmentCount: 1 })),
        true,
    );
    assertEquals(
        shouldExpandComposer(baseSignals({ mentionedNoteCount: 1 })),
        true,
    );
    assertEquals(
        shouldExpandComposer(baseSignals({ isDraggingFiles: true })),
        true,
    );
    assertEquals(
        shouldExpandComposer(baseSignals({ hasError: true })),
        true,
    );
    assertEquals(
        shouldExpandComposer(baseSignals({ stickyExpanded: true })),
        true,
    );
});

Deno.test("detectMultilineByHeight: applies hysteresis to avoid oscillation near wrap boundary", () => {
    // Starts single-line: +10px needed to expand
    assertEquals(
        detectMultilineByHeight({
            scrollHeight: 38,
            singleLineHeight: 32,
            wasMultiline: false,
        }),
        false,
    );
    assertEquals(
        detectMultilineByHeight({
            scrollHeight: 44,
            singleLineHeight: 32,
            wasMultiline: false,
        }),
        true,
    );
    // Already multiline: stays multiline until <= +2px
    assertEquals(
        detectMultilineByHeight({
            scrollHeight: 38,
            singleLineHeight: 32,
            wasMultiline: true,
        }),
        true,
    );
    assertEquals(
        detectMultilineByHeight({
            scrollHeight: 33,
            singleLineHeight: 32,
            wasMultiline: true,
        }),
        false,
    );
});
