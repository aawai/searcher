import { assertEquals, assertObjectMatch, assertRejects } from "@std/assert";
import { eq } from "drizzle-orm";
import { documentAssets, documents } from "../../db/schema.ts";
import { DOCUMENT_ASSET_MAX_BYTES } from "../../shared/documents.ts";
import {
    JPEG_HEADER,
    PNG_HEADER,
    SVG_SAMPLE,
    WEBP_HEADER,
} from "../../testing/helpers.ts";
import { DocumentAssetsService, type UploadAssetInput } from "./assets.ts";
import { DocumentNotFoundError, DocumentValidationError } from "./errors.ts";
import { insertTestDoc, openDocsStore, seedUsers } from "./test-helpers.ts";

const GIF_BYTES = new Uint8Array([
    0x47,
    0x49,
    0x46,
    0x38,
    0x39,
    0x61,
    0x01,
    0x00,
    0x01,
    0x00,
    0x80,
    0x00,
]);

function pngInput(
    originalName = "a.png",
    bytes: Uint8Array = PNG_HEADER,
): UploadAssetInput {
    return { bytes, mimeType: "image/png", originalName };
}

Deno.test("assets: upload and read round-trip (opaque storageRef, sha256 and bytes)", async () => {
    await using ctx = await openDocsStore();
    await seedUsers(ctx.store, ["user-1"]);
    await insertTestDoc(ctx.store, { id: "doc-1", userId: "user-1" });
    const service = new DocumentAssetsService(ctx.store, () => 4000);

    const dto = await service.upload(
        "user-1",
        "doc-1",
        pngInput(" diagram.png "),
    );
    assertObjectMatch(dto, {
        documentId: "doc-1",
        mimeType: "image/png",
        byteSize: PNG_HEADER.length,
        originalName: "diagram.png",
        createdAt: 4000,
    });
    const record = dto as unknown as Record<string, unknown>;
    assertEquals("storageRef" in record, false);
    assertEquals("data" in record, false);

    const inDb = await ctx.store.run((db) =>
        db.select().from(documentAssets).where(
            eq(documentAssets.id, dto.assetId),
        )
    );
    assertEquals(inDb.length, 1);
    assertEquals(inDb[0].sha256, dto.sha256);

    const readResult = await service.read("user-1", "doc-1", dto.assetId);
    assertEquals(readResult.asset, dto);
    assertEquals(readResult.bytes, PNG_HEADER);
});

Deno.test("assets: owner and docbinding isolation (foreign user, cross-doc access, 404 hidden)", async () => {
    await using ctx = await openDocsStore();
    await seedUsers(ctx.store, ["user-1", "user-2"]);
    await insertTestDoc(ctx.store, { id: "doc-A", userId: "user-1" });
    await insertTestDoc(ctx.store, { id: "doc-B", userId: "user-1" });
    await insertTestDoc(ctx.store, { id: "doc-C", userId: "user-2" });
    await insertTestDoc(ctx.store, {
        id: "doc-trash",
        userId: "user-1",
        deletedAt: 3000,
    });

    const service = new DocumentAssetsService(ctx.store, () => 5000);
    const assetA = await service.upload("user-1", "doc-A", pngInput());

    for (const docId of ["doc-non-existent", "doc-C", "doc-trash"]) {
        await assertRejects(
            () => service.upload("user-1", docId, pngInput()),
            DocumentNotFoundError,
        );
    }
    for (
        const [userId, docId] of [
            ["user-2", "doc-A"],
            ["user-1", "doc-B"],
        ] as const
    ) {
        await assertRejects(
            () => service.read(userId, docId, assetA.assetId),
            DocumentNotFoundError,
        );
        await assertRejects(
            () => service.delete(userId, docId, assetA.assetId),
            DocumentNotFoundError,
        );
    }
});

Deno.test("assets: magic bytes validation (PNG, JPEG, WebP allowed; mismatch, SVG, GIF rejected)", async () => {
    await using ctx = await openDocsStore();
    await seedUsers(ctx.store, ["user-1"]);
    await insertTestDoc(ctx.store, { id: "doc-magic", userId: "user-1" });
    const service = new DocumentAssetsService(ctx.store, () => 6000);

    for (
        const [bytes, mimeType, originalName] of [
            [JPEG_HEADER, "image/jpeg", "photo.jpg"],
            [WEBP_HEADER, "image/webp", "graphic.webp"],
        ] as const
    ) {
        const uploaded = await service.upload("user-1", "doc-magic", {
            bytes,
            mimeType,
            originalName,
        });
        assertEquals(uploaded.mimeType, mimeType);
    }

    const invalidCases: [UploadAssetInput, string | undefined][] = [
        [
            {
                bytes: JPEG_HEADER,
                mimeType: "image/png",
                originalName: "fake.png",
            },
            "图片文件内容与文件类型不符，请重新选择有效图片",
        ],
        [pngInput("vector.png", SVG_SAMPLE), undefined],
        [pngInput("anim.png", GIF_BYTES), undefined],
        [
            {
                bytes: GIF_BYTES,
                mimeType: "image/gif",
                originalName: "anim.gif",
            },
            "仅支持 PNG、JPEG 或 WebP 格式图片",
        ],
    ];
    for (const [input, msg] of invalidCases) {
        await assertRejects(
            () => service.upload("user-1", "doc-magic", input),
            DocumentValidationError,
            msg,
        );
    }
});

Deno.test("assets: 10 MiB boundary checks (0 bytes, exact 10 MiB allowed, 10 MiB + 1 byte rejected)", async () => {
    await using ctx = await openDocsStore();
    await seedUsers(ctx.store, ["user-1"]);
    await insertTestDoc(ctx.store, { id: "doc-size", userId: "user-1" });
    const service = new DocumentAssetsService(ctx.store, () => 7000);

    await assertRejects(
        () =>
            service.upload(
                "user-1",
                "doc-size",
                pngInput("empty.png", new Uint8Array(0)),
            ),
        DocumentValidationError,
        "文档图片不能为空",
    );

    const exact10MiB = new Uint8Array(DOCUMENT_ASSET_MAX_BYTES);
    exact10MiB.set(PNG_HEADER, 0);
    const uploaded = await service.upload(
        "user-1",
        "doc-size",
        pngInput("max-size.png", exact10MiB),
    );
    assertEquals(uploaded.byteSize, DOCUMENT_ASSET_MAX_BYTES);

    const oversized = new Uint8Array(DOCUMENT_ASSET_MAX_BYTES + 1);
    oversized.set(PNG_HEADER, 0);
    await assertRejects(
        () =>
            service.upload(
                "user-1",
                "doc-size",
                pngInput("too-large.png", oversized),
            ),
        DocumentValidationError,
        "文档图片大小不能超过 10 MB",
    );
});

Deno.test("assets: delete guards (inline image references block delete, code/text allowed, orphan allowed)", async () => {
    await using ctx = await openDocsStore();
    await seedUsers(ctx.store, ["user-1"]);
    await insertTestDoc(ctx.store, {
        id: "doc-ref",
        userId: "user-1",
        body: "Empty body initially",
    });
    const service = new DocumentAssetsService(ctx.store, () => 8000);

    const [assetInline, assetDef, assetCode, assetOrphan] = await Promise.all(
        ["inline.png", "def.png", "code.png", "orphan.png"].map((name) =>
            service.upload("user-1", "doc-ref", pngInput(name))
        ),
    );
    const setBody = (currentBody: string) =>
        ctx.store.run((db) =>
            db.update(documents).set({ currentBody }).where(
                eq(documents.id, "doc-ref"),
            )
        );

    await setBody(`# Title

![Inline Photo](asset://${assetInline.assetId})
![Ref Photo][fig1]

[fig1]: asset://${assetDef.assetId}

\`\`\`markdown
asset://${assetCode.assetId}
![fake in code](asset://${assetCode.assetId})
\`\`\`

Inline code: \`asset://${assetCode.assetId}\`
Plain text: See asset://${assetCode.assetId} for details.
`);

    for (const id of [assetInline.assetId, assetDef.assetId]) {
        await assertRejects(
            () => service.delete("user-1", "doc-ref", id),
            DocumentValidationError,
            "该图片正在被文档引用，无法删除",
        );
    }
    for (const id of [assetCode.assetId, assetOrphan.assetId]) {
        await service.delete("user-1", "doc-ref", id);
        await assertRejects(
            () => service.read("user-1", "doc-ref", id),
            DocumentNotFoundError,
        );
    }

    await setBody("# No images now");
    await service.delete("user-1", "doc-ref", assetInline.assetId);
    await assertRejects(
        () => service.read("user-1", "doc-ref", assetInline.assetId),
        DocumentNotFoundError,
    );
});

Deno.test("assets: trash retention vs permanent deletion cascade", async () => {
    await using ctx = await openDocsStore();
    await seedUsers(ctx.store, ["user-1"]);
    await insertTestDoc(ctx.store, { id: "doc-trash-test", userId: "user-1" });
    const service = new DocumentAssetsService(ctx.store, () => 9000);

    const asset = await service.upload(
        "user-1",
        "doc-trash-test",
        pngInput("trash-item.png"),
    );
    await ctx.store.run((db) =>
        db.update(documents).set({ deletedAt: 9500 }).where(
            eq(documents.id, "doc-trash-test"),
        )
    );
    await assertRejects(
        () => service.read("user-1", "doc-trash-test", asset.assetId),
        DocumentNotFoundError,
    );

    await ctx.store.run((db) =>
        db.delete(documents).where(eq(documents.id, "doc-trash-test"))
    );
    const remaining = await ctx.store.run((db) =>
        db.select().from(documentAssets).where(
            eq(documentAssets.id, asset.assetId),
        )
    );
    assertEquals(remaining.length, 0);
});

Deno.test("assets: generic file attachments validate magic bytes, block dangerous types, list referenced state, and delete cleanly", async () => {
    await using ctx = await openDocsStore();
    await seedUsers(ctx.store, ["user-1"]);
    await insertTestDoc(ctx.store, { id: "doc-files", userId: "user-1" });
    const service = new DocumentAssetsService(ctx.store, () => 12_000);

    const pdfBytes = new TextEncoder().encode("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n");
    const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
    const txtBytes = new TextEncoder().encode("meeting notes line 1\nline 2");

    const pdf = await service.upload("user-1", "doc-files", {
        bytes: pdfBytes,
        mimeType: "application/pdf",
        originalName: "Q4 复盘.pdf",
    });
    assertEquals(pdf.kind, "file");
    assertEquals(pdf.mimeType, "application/pdf");

    const docx = await service.upload("user-1", "doc-files", {
        bytes: zipBytes,
        mimeType: "application/octet-stream",
        originalName: "proposal.docx",
    });
    assertEquals(docx.kind, "file");
    assertEquals(
        docx.mimeType,
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    );

    const txt = await service.upload("user-1", "doc-files", {
        bytes: txtBytes,
        mimeType: "text/plain",
        originalName: "notes.txt",
    });
    assertEquals(txt.kind, "file");

    // DB stores fs: storageRef (no data BLOB column)
    const [dbRow] = await ctx.store.run((db) =>
        db.select().from(documentAssets).where(eq(documentAssets.id, pdf.assetId))
    );
    assertEquals("data" in dbRow, false);
    assertEquals(dbRow.storageRef, `fs:${pdf.assetId}.bin`);

    // Dangerous & mismatched files rejected
    const badCases: UploadAssetInput[] = [
        { bytes: new TextEncoder().encode("<svg></svg>"), mimeType: "image/svg+xml", originalName: "xss.svg" },
        { bytes: new TextEncoder().encode("<script>alert(1)</script>"), mimeType: "text/html", originalName: "evil.html" },
        { bytes: new TextEncoder().encode("MZ...."), mimeType: "application/octet-stream", originalName: "run.exe" },
        { bytes: new TextEncoder().encode("not a pdf"), mimeType: "application/pdf", originalName: "fake.pdf" },
        { bytes: new Uint8Array([0x00, 0x01, 0x02, 0x03]), mimeType: "text/plain", originalName: "binary.txt" },
    ];
    for (const input of badCases) {
        await assertRejects(
            () => service.upload("user-1", "doc-files", input),
            DocumentValidationError,
        );
    }

    // List reflects referencedInBody
    await ctx.store.run((db) =>
        db.update(documents)
            .set({ currentBody: `[Q4 复盘.pdf](asset://${pdf.assetId} "attachment")` })
            .where(eq(documents.id, "doc-files"))
    );
    const listed = await service.list("user-1", "doc-files", { kind: "file" });
    assertEquals(listed.length, 3);
    assertEquals(listed.find((a) => a.assetId === pdf.assetId)?.referencedInBody, true);
    assertEquals(listed.find((a) => a.assetId === docx.assetId)?.referencedInBody, false);

    // Referenced attachment cannot be deleted
    await assertRejects(
        () => service.delete("user-1", "doc-files", pdf.assetId),
        DocumentValidationError,
        "该附件正在被文档正文引用",
    );

    // Unreferenced attachment can be deleted
    await service.delete("user-1", "doc-files", docx.assetId);
    assertEquals(await service.assetStore.readBytes(`fs:${docx.assetId}.bin`), null);

    // Stream read works
    const streamed = await service.readStream("user-1", "doc-files", txt.assetId);
    assertEquals(
        new Uint8Array(await new Response(streamed.stream).arrayBuffer()),
        txtBytes,
    );
});

Deno.test("assets: legacy Office variants (SpreadsheetML XML, HTML table .xls, renamed OOXML, RTF .doc) accepted while spoofed executables rejected", async () => {
    await using ctx = await openDocsStore();
    await seedUsers(ctx.store, ["user-1"]);
    await insertTestDoc(ctx.store, { id: "doc-office", userId: "user-1" });
    const service = new DocumentAssetsService(ctx.store, () => 15_000);
    const enc = new TextEncoder();

    const xmlXls = enc.encode(
        '<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"></Workbook>',
    );
    const xmlXlsBom = new Uint8Array([0xef, 0xbb, 0xbf, ...xmlXls]);
    const htmlXls = enc.encode("<table><tr><td>A</td></tr></table>");
    const zipBytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
    const rtfDoc = enc.encode("{\\rtf1\\ansi hello}");

    for (
        const [bytes, mimeType, originalName] of [
            [xmlXls, "application/vnd.ms-excel", "提成预估报表_演示数据.xls"],
            [xmlXlsBom, "application/vnd.ms-excel", "bom_report.xls"],
            [htmlXls, "application/vnd.ms-excel", "export.xls"],
            [zipBytes, "application/vnd.ms-excel", "renamed_xlsx.xls"],
            [rtfDoc, "application/msword", "legacy.doc"],
        ] as const
    ) {
        const dto = await service.upload("user-1", "doc-office", {
            bytes,
            mimeType,
            originalName,
        });
        assertEquals(dto.kind, "file");
        assertEquals(dto.originalName, originalName);
    }

    for (
        const bad of [
            {
                bytes: new Uint8Array([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]),
                mimeType: "application/vnd.ms-excel",
                originalName: "malware.xls",
            },
            {
                bytes: enc.encode("just random plain text"),
                mimeType: "application/vnd.ms-excel",
                originalName: "fake.xls",
            },
            {
                bytes: enc.encode("hello"),
                mimeType: "text/plain",
                originalName: `${"a".repeat(252)}.txt`,
            },
        ]
    ) {
        await assertRejects(
            () => service.upload("user-1", "doc-office", bad),
            DocumentValidationError,
        );
    }
});
