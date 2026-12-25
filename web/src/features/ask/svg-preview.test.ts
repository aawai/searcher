import { test } from "vitest";
import { assertEquals } from "@std/assert";
import { isCompleteSvgCode, prepareSvgPreview } from "./svg-preview.ts";

test("svg-preview: detects complete SVG blocks and ignores streaming fragments", () => {
    const complete = '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40"/></svg>';
    const streaming = '<svg viewBox="0 0 100 100"><circle cx="50" cy="50" r="40"/>';

    assertEquals(isCompleteSvgCode("svg", complete), true);
    assertEquals(isCompleteSvgCode("SVG", complete), true);
    assertEquals(isCompleteSvgCode("xml", complete), true);
    assertEquals(isCompleteSvgCode("", complete), true);

    assertEquals(isCompleteSvgCode("svg", streaming), false);
    assertEquals(isCompleteSvgCode("html", complete), false);
    assertEquals(isCompleteSvgCode("svg", "not svg"), false);
});

test("svg-preview: sanitizes dangerous markup and injects missing xmlns", () => {
    const raw = `
        <svg viewBox="0 0 200 100">
            <script>alert("xss")</script>
            <rect width="200" height="100" fill="#fff" onclick="evil()" />
            <a href="javascript:alert(1)"><text x="10" y="20">Hi</text></a>
        </svg>
    `;

    const result = prepareSvgPreview("svg", raw);
    assertEquals(result.ok, true);
    if (result.ok) {
        assertEquals(
            result.sanitized.includes('xmlns="http://www.w3.org/2000/svg"'),
            true,
        );
        assertEquals(result.sanitized.includes("<script"), false);
        assertEquals(result.sanitized.includes("onclick"), false);
        assertEquals(result.sanitized.includes("javascript:"), false);
        assertEquals(result.sanitized.includes("<rect"), true);
    }

    const withExistingXmlns =
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0h10"/></svg>';
    const preserved = prepareSvgPreview("svg", withExistingXmlns);
    assertEquals(preserved.ok, true);
    if (preserved.ok) {
        const matches = preserved.sanitized.match(/xmlns=/g) ?? [];
        assertEquals(matches.length, 1);
    }
});
