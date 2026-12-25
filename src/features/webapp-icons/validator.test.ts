import { test } from "vitest";
import { assertEquals } from "@std/assert";
import {
    AVIF_HEADER,
    JPEG_HEADER,
    PNG_HEADER,
    SVG_SAMPLE,
    WEBP_HEADER,
} from "../../testing/helpers.ts";
import { validateImageBytes } from "./validator.ts";

test("validateImageBytes accepts PNG, JPEG, WebP, AVIF, ICO and safe SVG, rejects HTML", () => {
    const ico = new Uint8Array([
        0x00,
        0x00,
        0x01,
        0x00,
        0x01,
        0x00,
        0x10,
        0x10,
        0x00,
        0x00,
        0x01,
        0x00,
    ]);
    for (
        const [bytes, expectedMime] of [
            [PNG_HEADER, "image/png"],
            [JPEG_HEADER, "image/jpeg"],
            [SVG_SAMPLE, "image/svg+xml"],
            [ico, "image/x-icon"],
            [WEBP_HEADER, "image/webp"],
            [AVIF_HEADER, "image/avif"],
        ] as const
    ) {
        const res = validateImageBytes(bytes);
        assertEquals(res.valid, true, expectedMime);
        if (res.valid) assertEquals(res.contentType, expectedMime);
    }

    const html = new TextEncoder().encode(
        "<!DOCTYPE html><html><body>Login</body></html>",
    );
    assertEquals(validateImageBytes(html).valid, false);
});
