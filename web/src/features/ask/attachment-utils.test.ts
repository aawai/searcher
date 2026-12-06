import { assertEquals } from "@std/assert";
import { validateAttachmentFile } from "./attachment-utils.ts";

Deno.test("attachment-utils: validates vision capability, size caps, text types, and 4-file limit", () => {
    const img = new File(["dummy content"], "test.png", { type: "image/png" });
    const bigImg = new File([new Uint8Array(5 * 1024 * 1024 + 10)], "big.png", {
        type: "image/png",
    });
    const md = new File(["# Title\nHello"], "notes.md", {
        type: "text/markdown",
    });
    const txt = new File(["hello"], "file.txt", { type: "text/plain" });

    const validCases: Array<[File, number, boolean, "image" | "text"]> = [
        [img, 0, true, "image"],
        [md, 0, false, "text"],
    ];
    for (const [file, count, vision, expectedType] of validCases) {
        const res = validateAttachmentFile(file, count, vision);
        assertEquals(res.valid, true);
        if (res.valid) assertEquals(res.type, expectedType);
    }

    const invalidCases: Array<[File, number, boolean, string]> = [
        [img, 0, false, "不支持图片"],
        [bigImg, 0, true, "5 MB"],
        [txt, 4, true, "最多只能添加 4 个附件"],
    ];
    for (const [file, count, vision, expectedReason] of invalidCases) {
        const res = validateAttachmentFile(file, count, vision);
        assertEquals(res.valid, false);
        if (!res.valid) {
            assertEquals(res.reason.includes(expectedReason), true);
        }
    }
});
