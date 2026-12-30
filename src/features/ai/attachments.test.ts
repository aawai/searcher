import { readFile } from "node:fs/promises";
import { test } from "vitest";
import {
    assertEquals,
    assertExists,
    assertRejects,
    assertThrows,
} from "@std/assert";
import { join } from "node:path";
import { aiBlobs, aiConversations } from "../../db/ai-schema.ts";
import {
    AiBlobStore,
    computeSha256Hex,
} from "../../internal/storage/binary-asset-store.ts";
import {
    insertTestUser,
    withTempDir,
    withTestStore,
} from "../../testing/helpers.ts";
import {
    AttachmentValidationError,
    processAndStoreAttachments,
    validateAttachments,
} from "./attachments.ts";
import {
    PNG_1X1_BASE64,
    PNG_1X1_BYTES,
    PNG_1X1_DATA_URL,
} from "./test-helpers.ts";

test("Attachments: validateAttachments accepts valid text/image and rejects invalid inputs", () => {
    validateAttachments([
        {
            id: "1",
            name: "test.txt",
            type: "text",
            mimeType: "text/plain",
            data: "hello world",
        },
        {
            id: "2",
            name: "test.png",
            type: "image",
            mimeType: "image/png",
            data: PNG_1X1_DATA_URL,
        },
        {
            id: "3",
            name: "app.ts",
            type: "text",
            mimeType: "text/typescript",
            data: "export const answer = 42;\n",
        },
        {
            id: "4",
            name: "index.js",
            type: "text",
            mimeType: "application/javascript",
            data: "console.log('ok');\n",
        },
    ]);

    validateAttachments([
        {
            id: "5",
            name: "Dockerfile",
            type: "text",
            mimeType: "text/plain",
            data: "FROM denoland/deno:latest\n",
        },
    ]);

    const invalidCases: Array<{
        attachments: Parameters<typeof validateAttachments>[0];
        expectedMessage: string;
    }> = [
        {
            attachments: Array.from({ length: 5 }, (_, i) => ({
                id: String(i),
                name: `test${i}.txt`,
                type: "text",
                mimeType: "text/plain",
                data: "content",
            })),
            expectedMessage: "最多允许上传 4 个附件",
        },
        {
            attachments: [{
                id: "1",
                name: "fake.png",
                type: "image",
                mimeType: "image/png",
                data: "data:image/png;base64,VGhpcyBpcyBub3QgYSBwbmc=",
            }],
            expectedMessage: "非有效图片数据",
        },
        {
            attachments: [{
                id: "1",
                name: "big.png",
                type: "image",
                mimeType: "image/png",
                data: `data:image/png;base64,${
                    btoa(atob(PNG_1X1_BASE64) + "\0".repeat(6 * 1024 * 1024))
                }`,
            }],
            expectedMessage: "图片附件 big.png 大小超过 5 MB 上限",
        },
        {
            attachments: [{
                id: "1",
                name: "test.jpg",
                type: "image",
                mimeType: "image/jpeg",
                data: `data:image/jpeg;base64,${PNG_1X1_BASE64}`,
            }],
            expectedMessage: "的文件内容与类型不符",
        },
        {
            attachments: [{
                id: "1",
                name: "danger.exe",
                type: "text",
                mimeType: "application/x-msdownload",
                data: "binary",
            }],
            expectedMessage: "不支持的附件文件类型",
        },
        {
            attachments: [{
                id: "1",
                name: "spoofed.txt",
                type: "text",
                mimeType: "text/plain",
                data: "hello\0binary",
            }],
            expectedMessage: "包含二进制内容",
        },
        {
            attachments: [{
                id: "1",
                name: "corrupt-tail.png",
                type: "image",
                mimeType: "image/png",
                data: `data:image/png;base64,${PNG_1X1_BASE64}!!!!`,
            }],
            expectedMessage: "非有效图片数据",
        },
        {
            attachments: [{
                id: "1",
                name: "huge.txt",
                type: "text",
                mimeType: "text/plain",
                data: "a".repeat(1024 * 1024 + 10),
            }],
            expectedMessage: "文本附件 huge.txt 大小超过 1 MB 上限",
        },
    ];

    for (const tc of invalidCases) {
        assertThrows(
            () => validateAttachments(tc.attachments),
            AttachmentValidationError,
            tc.expectedMessage,
        );
    }
});

test("Attachments: reject interior padding, whitespace and non-ASCII after a valid image header", () => {
    const prefix = PNG_1X1_BASE64.slice(0, 48);
    for (const suffix of ["A=AA", "AB C", "abc\n", "aa中a", "aaa_", "aa==a===", "a="]) {
        assertThrows(
            () => validateAttachments([{
                id: "bad-tail",
                name: "tail.png",
                type: "image",
                mimeType: "image/png",
                data: prefix + suffix,
            }]),
            AttachmentValidationError,
            "非有效图片数据",
        );
    }
});

test("Attachments: processAndStoreAttachments persists image blobs", async () => {
    await withTestStore(async (store) => {
        await insertTestUser(store, { id: "u1", username: "test" });
        await store.run((db) =>
            db.insert(aiConversations).values({
                id: "c1",
                userId: "u1",
                title: "Test",
                createdAt: 0,
                updatedAt: 0,
            }).run()
        );

        const parts = await processAndStoreAttachments("u1", "c1", [
            {
                id: "img1",
                name: "pic.png",
                type: "image",
                mimeType: "image/png",
                data: PNG_1X1_DATA_URL,
            },
            {
                id: "doc1",
                name: "doc.md",
                type: "text",
                mimeType: "text/markdown",
                data: "# Notes",
            },
        ], store);

        assertEquals(parts.length, 2);
        assertEquals(parts[0].type, "attachment");
        assertExists(parts[0].url);
        assertEquals(parts[1].data, "# Notes");

        // Pre-validated fast path still persists cleanly.
        const validatedParts = await processAndStoreAttachments(
            "u1",
            "c1",
            [{
                id: "img2",
                name: "pic2.png",
                type: "image",
                mimeType: "image/png",
                data: PNG_1X1_DATA_URL,
            }],
            store,
            { validated: true },
        );
        assertEquals(validatedParts.length, 1);

        await store.run(async (db) => {
            const rows = await db.select().from(aiBlobs).all();
            assertEquals(rows.length, 2);
            assertEquals(rows[0].userId, "u1");
            assertEquals(rows[0].conversationId, "c1");
            assertEquals(rows[0].mimeType, "image/png");
            assertEquals(rows[0].data, null);
            assertEquals(rows[0].storageRef, `fs:${rows[0].id}.bin`);
            assertEquals(rows[0].size, PNG_1X1_BYTES.byteLength);
        });
    });
});

test("Attachments: processAndStoreAttachments writes raw binary to disk and rolls back DB/files on failure", async () => {
    await withTempDir("ai_att_disk_", async (tempDir) => {
        const blobStore = new AiBlobStore(join(tempDir, "ai-blobs"));
        await withTestStore(async (store) => {
            await insertTestUser(store, { id: "u1", username: "test" });
            await store.run((db) =>
                db.insert(aiConversations).values({
                    id: "c1",
                    userId: "u1",
                    title: "Disk Test",
                    createdAt: 0,
                    updatedAt: 0,
                }).run()
            );

            const parts = await processAndStoreAttachments(
                "u1",
                "c1",
                [{
                    id: "img1",
                    name: "pic.png",
                    type: "image",
                    mimeType: "image/png",
                    data: PNG_1X1_DATA_URL,
                }],
                store,
                { validated: true },
                blobStore,
            );
            const expectedSha = await computeSha256Hex(PNG_1X1_BYTES);
            const [row] = await store.read((db) =>
                db.select().from(aiBlobs).all()
            );
            assertEquals(row.id, parts[0].id);
            assertEquals(row.data, null);
            assertEquals(row.storageRef, `fs:${row.id}.bin`);
            assertEquals(row.sha256, expectedSha);
            assertEquals(row.size, PNG_1X1_BYTES.byteLength);
            assertEquals(
                new Uint8Array(
                    await readFile(join(tempDir, "ai-blobs", `${row.id}.bin`)).then((b) => new Uint8Array(b.buffer, b.byteOffset, b.byteLength)),
                ),
                PNG_1X1_BYTES,
            );

            // Fail on second insert and verify both DB row & disk file from first image are rolled back.
            await store.nativeTransaction((native) => {
                native.exec(`
                    CREATE TRIGGER fail_second_blob
                    BEFORE INSERT ON ai_blobs
                    WHEN (SELECT COUNT(*) FROM ai_blobs) >= 2
                    BEGIN
                        SELECT RAISE(ABORT, 'simulated second blob failure');
                    END;
                `);
            });
            await assertRejects(
                () =>
                    processAndStoreAttachments(
                        "u1",
                        "c1",
                        [
                            {
                                id: "a",
                                name: "a.png",
                                type: "image",
                                mimeType: "image/png",
                                data: PNG_1X1_DATA_URL,
                            },
                            {
                                id: "b",
                                name: "b.png",
                                type: "image",
                                mimeType: "image/png",
                                data: PNG_1X1_DATA_URL,
                            },
                        ],
                        store,
                        { validated: true },
                        blobStore,
                    ),
                Error,
            );
            assertEquals(
                (await store.read((db) => db.select().from(aiBlobs).all()))
                    .length,
                1,
            );
            assertEquals(await blobStore.listFiles(), [`${row.id}.bin`]);
        });
    });
});

test("Attachments: detectImageMimeFromBytes only decodes header prefix", () => {
    const originalAtob = globalThis.atob;
    const lengths: number[] = [];
    globalThis.atob = (input: string) => {
        lengths.push(input.length);
        return originalAtob(input);
    };
    try {
        const padded = btoa(
            originalAtob(PNG_1X1_BASE64) + "A".repeat(128 * 1024),
        );
        validateAttachments([{
            id: "large-valid",
            name: "large.png",
            type: "image",
            mimeType: "image/png",
            data: `data:image/png;base64,${padded}`,
        }]);
        assertEquals(lengths.length, 1);
        assertEquals(lengths[0], 48);
    } finally {
        globalThis.atob = originalAtob;
    }
});
