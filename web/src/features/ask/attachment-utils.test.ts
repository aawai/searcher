import { test } from "vitest";
import { assertEquals, assertThrows } from "@std/assert";
import {
    decodeUtf8TextBytes,
    inferAttachmentMimeType,
    validateAttachmentFile,
} from "./attachment-utils.ts";

test("attachment-utils: validates vision capability, size caps, code/text files, and 4-file limit", () => {
    const img = new File(["dummy content"], "test.png", { type: "image/png" });
    const jpgLegacy = new File(["dummy"], "photo.jpg", { type: "image/jpg" });
    const emptyMimeImg = new File(["dummy"], "SCREENSHOT.PNG", { type: "" });
    const bigImg = new File([new Uint8Array(5 * 1024 * 1024 + 10)], "big.png", {
        type: "image/png",
    });
    const md = new File(["# Title\nHello"], "notes.md", {
        type: "text/markdown",
    });
    const txt = new File(["hello"], "file.txt", { type: "text/plain" });
    const tsMisreported = new File(["export const x = 1;"], "index.ts", {
        type: "video/mp2t",
    });
    const jsFile = new File(["console.log(1);"], "app.js", {
        type: "application/javascript",
    });
    const pyFile = new File(["print('hi')"], "main.py", { type: "" });
    const dockerfile = new File(["FROM denoland/deno:latest"], "Dockerfile", {
        type: "",
    });
    const docxFile = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], "spec.docx", {
        type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
    const pdfFile = new File(["%PDF-1.4 dummy"], "report.pdf", {
        type: "application/pdf",
    });
    const hugeDoc = new File(
        [new Uint8Array(10 * 1024 * 1024 + 10).fill(0x25)],
        "huge.pdf",
        { type: "application/pdf" },
    );
    const emptyFile = new File([], "empty.ts", { type: "" });
    const gifImg = new File(["GIF89a"], "anim.gif", { type: "image/gif" });
    const hugeText = new File(
        [new Uint8Array(1 * 1024 * 1024 + 10).fill(0x61)],
        "huge.ts",
        { type: "text/typescript" },
    );

    const validCases: Array<[File, number, boolean, "image" | "text" | "document"]> = [
        [img, 0, true, "image"],
        [jpgLegacy, 0, true, "image"],
        [emptyMimeImg, 0, true, "image"],
        [md, 0, false, "text"],
        [tsMisreported, 0, false, "text"],
        [jsFile, 0, false, "text"],
        [pyFile, 0, false, "text"],
        [dockerfile, 0, false, "text"],
        [docxFile, 0, false, "document"],
        [pdfFile, 0, false, "document"],
    ];
    for (const [file, count, vision, expectedType] of validCases) {
        const res = validateAttachmentFile(file, count, vision);
        assertEquals(res.valid, true);
        if (res.valid) assertEquals(res.type, expectedType);
    }

    assertEquals(inferAttachmentMimeType(tsMisreported, "text"), "text/typescript");
    assertEquals(inferAttachmentMimeType(jsFile, "text"), "application/javascript");
    assertEquals(inferAttachmentMimeType(dockerfile, "text"), "text/plain");

    const invalidCases: Array<[File, number, boolean, string]> = [
        [img, 0, false, "AI 设置中开启该模型的视觉能力"],
        [emptyMimeImg, 0, false, "不支持图片"],
        [bigImg, 0, true, "5 MB"],
        [txt, 4, true, "最多只能添加 4 个附件"],
        [emptyFile, 0, true, "内容为空"],
        [gifImg, 0, true, "图片仅支持 PNG、JPEG、WebP"],
        [hugeText, 0, true, "1 MB"],
        [hugeDoc, 0, true, "10 MB"],
    ];
    for (const [file, count, vision, expectedReason] of invalidCases) {
        const res = validateAttachmentFile(file, count, vision);
        assertEquals(res.valid, false);
        if (!res.valid) {
            assertEquals(res.reason.includes(expectedReason), true);
        }
    }
});

test("attachment-utils: decodeUtf8TextBytes accepts UTF-8 code/BOM and rejects binary or non-UTF-8 payloads", () => {
    const encoder = new TextEncoder();
    assertEquals(
        decodeUtf8TextBytes(
            encoder.encode("export const greeting = '你好';\n"),
            "index.ts",
        ),
        "export const greeting = '你好';\n",
    );

    // UTF-8 BOM is accepted cleanly
    const withBom = new Uint8Array([0xef, 0xbb, 0xbf, ...encoder.encode("ok")]);
    assertEquals(decodeUtf8TextBytes(withBom, "bom.txt"), "ok");

    // Empty payload rejected
    assertThrows(
        () => decodeUtf8TextBytes(new Uint8Array([]), "empty.txt"),
        Error,
        "内容为空",
    );

    // NUL-byte binary payload (e.g. ELF/ZIP/PDF/EXE) rejected
    assertThrows(
        () =>
            decodeUtf8TextBytes(
                new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x14]),
                "archive.zip",
            ),
        Error,
        "二进制文件",
    );

    // Invalid UTF-8 byte sequence rejected
    assertThrows(
        () =>
            decodeUtf8TextBytes(
                new Uint8Array([0xff, 0xfe, 0x80, 0x81]),
                "legacy.bin",
            ),
        Error,
        "UTF-8",
    );
});
