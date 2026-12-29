import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    type ComposerExpandSignals,
    detectMultilineByHeight,
    hasStructuralExpandSignal,
    resolveNextWrapSticky,
    shouldExpandComposer,
} from "./composer-layout.ts";

function baseSignals(
    overrides: Partial<ComposerExpandSignals>,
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

const expandCases: [
    overrides: Partial<ComposerExpandSignals>,
    expanded: boolean,
    structural: boolean,
][] = [
    [{}, false, false],
    [{ text: "单行短提问" }, false, false],
    [{ activeToolCount: 2 }, false, false],
    [{ layoutMode: "full" }, true, false],
    [{ isMultiline: true }, true, false],
    [{ stickyExpanded: true }, true, false],
    [{ text: "第一行\n第二行" }, true, true],
    [{ attachmentCount: 1 }, true, true],
    [{ mentionedNoteCount: 1 }, true, true],
    [{ isDraggingFiles: true }, true, true],
    [{ hasError: true }, true, true],
];

for (const [overrides, expanded, structural] of expandCases) {
    test(`composer expansion: ${JSON.stringify(overrides)}`, () => {
        const signals = baseSignals(overrides);
        assertEquals(shouldExpandComposer(signals), expanded);
        assertEquals(hasStructuralExpandSignal(signals), structural);
    });
}

test("detectMultilineByHeight: applies hysteresis to avoid oscillation near wrap boundary", () => {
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

test("detectMultilineByHeight: accounts for expanded min-height so 1-line text is not misclassified as wrapped", () => {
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

test("resolveNextWrapSticky: clears immediately on empty text and never latches on non-text signals", () => {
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
