import { test } from "vitest";
import { assertEquals, assertRejects, assertStringIncludes } from "@std/assert";
import * as fflate from "fflate";
import { SearcherAttachmentAdapter } from "./SearcherAttachmentAdapter.ts";

const textFile = (content: string, name: string) =>
    new File([content], name, { type: "text/plain" });

test("SearcherAttachmentAdapter: prevents count leak if processFileToAttachment fails and preserves 4-file limit", async () => {
    const adapter = new SearcherAttachmentAdapter();
    const origReadAsArrayBuffer = FileReader.prototype.readAsArrayBuffer;
    FileReader.prototype.readAsArrayBuffer = function () {
        queueMicrotask(() => {
            this.onerror?.(
                new ProgressEvent("error") as unknown as ProgressEvent<
                    FileReader
                >,
            );
        });
    };

    try {
        await assertRejects(
            () =>
                adapter.add({
                    file: textFile("corrupt payload", "failed.txt"),
                }),
            Error,
            "读取文件失败",
        );
        assertEquals(adapter.count, 0);

        FileReader.prototype.readAsArrayBuffer = origReadAsArrayBuffer;
        for (let i = 1; i <= 4; i++) {
            const added = await adapter.add({
                file: textFile(`file ${i}`, `f${i}.txt`),
            });
            assertEquals(Boolean(added.id), true);
        }
        assertEquals(adapter.count, 4);

        await assertRejects(
            () => adapter.add({ file: textFile("file 5", "f5.txt") }),
            Error,
            "最多只能添加 4 个附件",
        );
    } finally {
        FileReader.prototype.readAsArrayBuffer = origReadAsArrayBuffer;
    }
});

test("SearcherAttachmentAdapter: remove, reset, accept filter, and onError callback", async () => {
    const adapter = new SearcherAttachmentAdapter();
    const att1 = await adapter.add({ file: textFile("one", "one.txt") });
    const att2 = await adapter.add({ file: textFile("two", "two.txt") });
    assertEquals(adapter.count, 2);

    await adapter.remove(att1);
    assertEquals(adapter.count, 1);
    await adapter.remove(att1);
    assertEquals(adapter.count, 1);
    await adapter.remove(att2);
    assertEquals(adapter.count, 0);
    await adapter.remove(att2);
    assertEquals(adapter.count, 0);

    await adapter.add({ file: textFile("hello", "test.txt") });
    adapter.reset();
    assertEquals(adapter.count, 0);
    for (let i = 0; i < 4; i++) {
        await adapter.add({ file: textFile(`content ${i}`, `file-${i}.txt`) });
    }
    assertEquals(adapter.count, 4);

    assertEquals(adapter.accept, "*");
    adapter.updateState(false);
    // Allow selecting arbitrary text/code files and images so sniffing & vision checks give actionable errors
    assertEquals(adapter.accept, "*");
    adapter.updateState(true);
    assertEquals(adapter.accept, "*");

    // Accepts TypeScript even when OS misreports MIME as video/mp2t, and rejects binary files without leaking count
    adapter.reset();
    const tsAttachment = await adapter.add({
        file: new File(["export const ok = true;"], "helper.ts", {
            type: "video/mp2t",
        }),
    });
    assertEquals(tsAttachment.type, "document");
    assertEquals(adapter.count, 1);

    await assertRejects(
        () =>
            adapter.add({
                file: new File(
                    [new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x00, 0x10])],
                    "bundle.zip",
                    { type: "application/zip" },
                ),
            }),
        Error,
        "二进制文件",
    );
    assertEquals(adapter.count, 1);

    // Parses a real DOCX into a text/markdown attachment, and rejects corrupt PDF without leaking count
    const enc = (s: string) => new TextEncoder().encode(s);
    const docxBytes = fflate.zipSync({
        "[Content_Types].xml": enc(
            `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
        ),
        "_rels/.rels": enc(
            `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
        ),
        "word/document.xml": enc(
            `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>需求说明文档</w:t></w:r></w:p></w:body></w:document>`,
        ),
    });
    const processingEvents: string[] = [];
    adapter.setOnProcessingCallbacks(
        (item) => processingEvents.push(`start:${item.name}`),
        () => processingEvents.push("end"),
    );
    const docxAttachment = await adapter.add({
        file: new File([docxBytes.slice()], "spec.docx", {
            type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        }),
    });
    assertEquals(processingEvents, ["start:spec.docx", "end"]);
    assertEquals(docxAttachment.type, "document");
    assertEquals(adapter.count, 2);
    const filePart = docxAttachment.content?.[0];
    assertEquals(filePart?.type, "file");
    if (filePart?.type === "file") {
        assertEquals(filePart.mimeType, "text/markdown");
        assertStringIncludes(filePart.data, "需求说明文档");
    }

    await assertRejects(
        () =>
            adapter.add({
                file: new File(["%PDF-1.7\ncorrupted"], "broken.pdf", {
                    type: "application/pdf",
                }),
            }),
        Error,
        "文件损坏或格式不完整",
    );
    assertEquals(processingEvents, [
        "start:spec.docx",
        "end",
        "start:broken.pdf",
        "end",
    ]);
    assertEquals(adapter.count, 2);

    let reportedError: string | null = null;
    const errAdapter = new SearcherAttachmentAdapter((err) => {
        reportedError = err;
    });
    errAdapter.updateState(false);
    // V2.1 M2: image attachments are no longer pre-rejected when supportsVision=false.
    const addedWhenTextOnly = await errAdapter.add({
        file: new File(["fake image"], "photo.png", {
            type: "image/png",
        }),
    });
    assertEquals(addedWhenTextOnly.type, "image");
    assertEquals(reportedError, null);
    await assertRejects(
        () =>
            errAdapter.add({
                file: new File(["GIF89a"], "anim.gif", {
                    type: "image/gif",
                }),
            }),
        Error,
        "图片仅支持 PNG、JPEG、WebP",
    );
    assertEquals(
        (reportedError as string | null)?.includes("图片仅支持 PNG、JPEG、WebP"),
        true,
    );
});
