import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    pickDefaultModelId,
    shouldUseVisualViewportHeight,
    splitHighlightSegments,
} from "./ask-ui-helpers.ts";

test("ask-ui-helpers: splitHighlightSegments, shouldUseVisualViewportHeight, and pickDefaultModelId", () => {
    assertEquals(splitHighlightSegments("Hello World", "   "), [
        { text: "Hello World", match: false },
    ]);
    assertEquals(splitHighlightSegments("AI 问答与 Ai 模型", "ai"), [
        { text: "AI", match: true },
        { text: " 问答与 ", match: false },
        { text: "Ai", match: true },
        { text: " 模型", match: false },
    ]);
    assertEquals(splitHighlightSegments("讲一个笑话", "笑话"), [
        { text: "讲一个", match: false },
        { text: "笑话", match: true },
    ]);

    for (
        const [input, expected] of [
            [{ inWindow: true, viewportHeight: 900, innerHeight: 900 }, false],
            [{ inWindow: true, viewportHeight: 540, innerHeight: 900 }, true],
            [{ inWindow: false, viewportHeight: 900, innerHeight: 900 }, true],
        ] as const
    ) {
        assertEquals(shouldUseVisualViewportHeight(input), expected);
    }

    assertEquals(pickDefaultModelId([]), null);
    const opaque = { id: "opaque", fields: { chat: { value: null, source: "unknown", updatedAt: 1, version: "1" } } };
    const manual = { id: "manual", fields: { chat: { value: true, source: "manual", updatedAt: 1, version: "1" } } };
    assertEquals(pickDefaultModelId([opaque, { ...manual, deprecated: true }]), null);
    assertEquals(pickDefaultModelId([opaque, manual]), "manual");
    assertEquals(pickDefaultModelId([{ ...opaque, isDefault: true }, manual]), "manual");
    assertEquals(pickDefaultModelId([{ id: "legacy", isDefault: true }]), null);
    assertEquals(
        pickDefaultModelId([
            { ...manual, id: "m1", isDefault: false },
            { ...manual, id: "m2", isDefault: true },
        ]),
        "m2",
    );
    assertEquals(
        pickDefaultModelId([
            { ...manual, id: "m1", isDefault: false },
            { ...manual, id: "m2", isDefault: false },
        ]),
        "m1",
    );
});
