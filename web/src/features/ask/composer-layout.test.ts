import { assertEquals } from "@std/assert";
import {
    type ComposerExpandSignals,
    detectMultilineByHeight,
    hasStructuralExpandSignal,
    resolveNextWrapSticky,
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

Deno.test("detectMultilineByHeight: accounts for expanded min-height so 1-line text is not misclassified as wrapped", () => {
    // Expanded textarea: font-size 15px * 1.55 = 23.25px, paddingY = 12px => singleLineHeight = 35.25px, min-height = 48px
    assertEquals(
        detectMultilineByHeight({
            scrollHeight: 48,
            singleLineHeight: 35.25,
            minHeight: 48,
            lineHeight: 23.25,
            wasMultiline: false,
        }),
        false,
    );
    assertEquals(
        detectMultilineByHeight({
            scrollHeight: 48,
            singleLineHeight: 35.25,
            minHeight: 48,
            lineHeight: 23.25,
            wasMultiline: true,
        }),
        false,
    );
    // Two visual lines: 23.25 * 2 + 12 = 58.5px
    assertEquals(
        detectMultilineByHeight({
            scrollHeight: 58.5,
            singleLineHeight: 35.25,
            minHeight: 48,
            lineHeight: 23.25,
            wasMultiline: false,
        }),
        true,
    );
});

Deno.test("hasStructuralExpandSignal: identifies width-independent expand triggers", () => {
    assertEquals(hasStructuralExpandSignal(baseSignals()), false);
    assertEquals(
        hasStructuralExpandSignal(baseSignals({ text: "单行短句" })),
        false,
    );
    assertEquals(
        hasStructuralExpandSignal(baseSignals({ text: "a\nb" })),
        true,
    );
    assertEquals(
        hasStructuralExpandSignal(baseSignals({ attachmentCount: 1 })),
        true,
    );
    assertEquals(
        hasStructuralExpandSignal(baseSignals({ mentionedNoteCount: 1 })),
        true,
    );
    assertEquals(
        hasStructuralExpandSignal(baseSignals({ isDraggingFiles: true })),
        true,
    );
    assertEquals(
        hasStructuralExpandSignal(baseSignals({ hasError: true })),
        true,
    );
});

Deno.test("resolveNextWrapSticky: clears immediately on empty text and never latches on non-text signals", () => {
    // Empty text always clears sticky even while focused
    assertEquals(
        resolveNextWrapSticky({
            layoutMode: "adaptive",
            text: "",
            isMultiline: false,
            isFocused: true,
            fitsCompactSingleLine: true,
            wasSticky: true,
        }),
        false,
    );

    // Short single-line text without wrap/newline never latches sticky
    assertEquals(
        resolveNextWrapSticky({
            layoutMode: "adaptive",
            text: "图片里的人物是谁",
            isMultiline: false,
            isFocused: true,
            fitsCompactSingleLine: true,
            wasSticky: false,
        }),
        false,
    );

    // Visual wrap latches sticky; stays sticky while focused mid-edit
    assertEquals(
        resolveNextWrapSticky({
            layoutMode: "adaptive",
            text: "很长的一段单行提问内容",
            isMultiline: true,
            isFocused: true,
            fitsCompactSingleLine: false,
            wasSticky: false,
        }),
        true,
    );
    assertEquals(
        resolveNextWrapSticky({
            layoutMode: "adaptive",
            text: "你好",
            isMultiline: false,
            isFocused: true,
            fitsCompactSingleLine: true,
            wasSticky: true,
        }),
        true,
    );

    // Blur releases sticky when text fits compact single line, but retains it when it would immediately re-wrap
    assertEquals(
        resolveNextWrapSticky({
            layoutMode: "adaptive",
            text: "你好",
            isMultiline: false,
            isFocused: false,
            fitsCompactSingleLine: true,
            wasSticky: true,
        }),
        false,
    );
    assertEquals(
        resolveNextWrapSticky({
            layoutMode: "adaptive",
            text: "很长的一段在紧凑宽度下必然折行的单行提问",
            isMultiline: false,
            isFocused: false,
            fitsCompactSingleLine: false,
            wasSticky: true,
        }),
        true,
    );

    // Explicit newline while focused latches sticky; deleting to empty clears immediately
    assertEquals(
        resolveNextWrapSticky({
            layoutMode: "adaptive",
            text: "a\nb",
            isMultiline: false,
            isFocused: true,
            fitsCompactSingleLine: false,
            wasSticky: false,
        }),
        true,
    );
    assertEquals(
        resolveNextWrapSticky({
            layoutMode: "full",
            text: "a\nb",
            isMultiline: true,
            isFocused: true,
            fitsCompactSingleLine: false,
            wasSticky: true,
        }),
        false,
    );
});
