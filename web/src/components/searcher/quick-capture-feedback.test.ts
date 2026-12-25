import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    emitQuickCaptureFeedback,
    QUICK_CAPTURE_EVENT,
} from "./quick-capture-feedback.ts";

test("quick-capture feedback dispatches custom event for Dock notes catch", () => {
    let count = 0;
    const onCapture = () => {
        count += 1;
    };
    globalThis.addEventListener(QUICK_CAPTURE_EVENT, onCapture);
    try {
        emitQuickCaptureFeedback();
        emitQuickCaptureFeedback();
        assertEquals(count, 2);
    } finally {
        globalThis.removeEventListener(QUICK_CAPTURE_EVENT, onCapture);
    }
});
