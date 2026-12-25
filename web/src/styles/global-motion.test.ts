import { readFile } from "node:fs/promises";
import { test } from "vitest";
import { assert, assertEquals } from "@std/assert";

const globalCss = await readFile(
    new URL("./global.css", import.meta.url),
    "utf8",
);

function stripComments(css: string): string {
    return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function extractBlockBody(source: string, openBraceIndex: number): string {
    let depth = 1;
    let cursor = openBraceIndex + 1;
    const bodyStart = cursor;
    while (cursor < source.length && depth > 0) {
        const ch = source[cursor++];
        if (ch === "{") depth++;
        else if (ch === "}") depth--;
    }
    assertEquals(depth, 0, "Unclosed CSS block");
    return source.slice(bodyStart, cursor - 1);
}

function extractMediaBlocks(css: string, query: string): string[] {
    const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp(
        `@media\\s*\\(\\s*${escaped}\\s*\\)\\s*\\{`,
        "g",
    );
    const blocks: string[] = [];
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(css)) !== null) {
        blocks.push(extractBlockBody(css, match.index + match[0].length - 1));
    }
    return blocks;
}

const css = stripComments(globalCss);

test("global.css keeps .animate-spin rotating as essential motion under prefers-reduced-motion: reduce", () => {
    const reducedBlocks = extractMediaBlocks(
        css,
        "prefers-reduced-motion: reduce",
    );
    assert(
        reducedBlocks.length >= 1,
        "Expected at least one @media (prefers-reduced-motion: reduce) block",
    );
    for (const block of reducedBlocks) {
        assertEquals(
            block.includes(".animate-spin"),
            false,
            "Essential loading spinner .animate-spin must not be disabled under prefers-reduced-motion: reduce",
        );
    }
});

test("global.css gates retro stepped spinner cadence behind prefers-reduced-motion: no-preference", () => {
    const noPrefBlocks = extractMediaBlocks(
        css,
        "prefers-reduced-motion: no-preference",
    );
    assert(
        noPrefBlocks.some((block) => block.includes("steps(8, end)")),
        "Expected steps(8, end) inside @media (prefers-reduced-motion: no-preference)",
    );
    const targetPattern =
        /:is\(\.animate-spin,\s*\.motion-safe\\:animate-spin\)\s*\{/;
    const targetMatch = targetPattern.exec(css);
    assert(
        targetMatch !== null,
        "Expected :is(.animate-spin, .motion-safe\\:animate-spin) rule in global.css",
    );
    const targetBody = extractBlockBody(
        css,
        targetMatch.index + targetMatch[0].length - 1,
    );
    const nestedNoPref = extractMediaBlocks(
        targetBody,
        "prefers-reduced-motion: no-preference",
    );
    assert(
        nestedNoPref.some((block) => block.includes("steps(8, end)")),
        "Expected steps(8, end) inside the nested @media (prefers-reduced-motion: no-preference) block",
    );
});
