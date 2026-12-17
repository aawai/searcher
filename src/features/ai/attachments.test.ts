import { assertEquals, assertExists, assertThrows } from "@std/assert";
import { aiBlobs, aiConversations } from "../../db/ai-schema.ts";
import { insertTestUser, withTestStore } from "../../testing/helpers.ts";
import {
    AttachmentValidationError,
    processAndStoreAttachments,
    validateAttachments,
} from "./attachments.ts";
import { PNG_1X1_BASE64, PNG_1X1_DATA_URL } from "./test-helpers.ts";

Deno.test("Attachments: validateAttachments accepts valid text/image and rejects invalid inputs", () => {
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

Deno.test("Attachments: processAndStoreAttachments persists image blobs", async () => {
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

        await store.run(async (db) => {
            const rows = await db.select().from(aiBlobs).all();
            assertEquals(rows.length, 1);
            assertEquals(rows[0].userId, "u1");
            assertEquals(rows[0].conversationId, "c1");
            assertEquals(rows[0].mimeType, "image/png");
        });
    });
});
