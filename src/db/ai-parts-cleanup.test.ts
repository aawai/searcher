import { test } from "vitest";
import { assertEquals, assertExists } from "@std/assert";
import { eq } from "drizzle-orm";
import { aiBlobs, aiConversations, aiMessages } from "./ai-schema.ts";
import { cleanupLegacyInlineAiMessageBlobs } from "./ai-parts-cleanup.ts";
import { insertTestUser, withTestStore } from "../testing/helpers.ts";

const SAMPLE_IMAGE_DATA_URL =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

test("cleanupLegacyInlineAiMessageBlobs strips only backed image data and preserves orphans and text attachments", async () => {
    await withTestStore(async (store) => {
        await insertTestUser(store, { id: "u1", username: "cleanup_user" });
        await store.run(async (db) => {
            await db
                .insert(aiConversations)
                .values({
                    id: "c1",
                    userId: "u1",
                    title: "Legacy Cleanup",
                    createdAt: 1000,
                    updatedAt: 1000,
                })
                .run();

            await db
                .insert(aiBlobs)
                .values([
                    {
                        id: "blob-exists-1",
                        userId: "u1",
                        conversationId: "c1",
                        mimeType: "image/png",
                        data: SAMPLE_IMAGE_DATA_URL,
                        size: 70,
                        createdAt: 1000,
                    },
                    {
                        id: "blob-exists-2",
                        userId: "u1",
                        conversationId: "c1",
                        mimeType: "image/png",
                        data: SAMPLE_IMAGE_DATA_URL,
                        size: 70,
                        createdAt: 1000,
                    },
                ])
                .run();

            await db
                .insert(aiMessages)
                .values([
                    {
                        id: "m1-backed-and-text",
                        conversationId: "c1",
                        role: "user",
                        content: "backed + text",
                        partsJson: JSON.stringify([
                            { type: "text", text: "see attached" },
                            {
                                type: "attachment",
                                id: "blob-exists-1",
                                name: "photo.png",
                                mimeType: "image/png",
                                size: 68,
                                url: "/api/ai/blobs/blob-exists-1",
                                data: SAMPLE_IMAGE_DATA_URL,
                            },
                            {
                                type: "attachment",
                                id: "txt-1",
                                name: "notes.md",
                                mimeType: "text/markdown",
                                size: 40,
                                data: SAMPLE_IMAGE_DATA_URL,
                            },
                        ]),
                        createdAt: 1000,
                    },
                    {
                        id: "m2-orphan-only",
                        conversationId: "c1",
                        role: "user",
                        content: "orphan only",
                        partsJson: JSON.stringify([
                            {
                                type: "attachment",
                                id: "blob-missing",
                                name: "orphan.png",
                                mimeType: "image/png",
                                size: 68,
                                url: "/api/ai/blobs/blob-missing",
                                data: SAMPLE_IMAGE_DATA_URL,
                            },
                        ]),
                        createdAt: 1001,
                    },
                    {
                        id: "m3-mixed-backed-and-orphan",
                        conversationId: "c1",
                        role: "user",
                        content: "mixed",
                        partsJson: JSON.stringify([
                            {
                                type: "attachment",
                                id: "blob-exists-2",
                                name: "kept-in-blobs.png",
                                mimeType: "image/png",
                                size: 68,
                                url: "/api/ai/blobs/blob-exists-2",
                                data: SAMPLE_IMAGE_DATA_URL,
                            },
                            {
                                type: "attachment",
                                id: "blob-missing-2",
                                name: "orphan2.png",
                                mimeType: "image/png",
                                size: 68,
                                data: SAMPLE_IMAGE_DATA_URL,
                            },
                            {
                                type: "attachment",
                                id: "",
                                name: "empty-id.png",
                                mimeType: "image/png",
                                size: 68,
                                data: SAMPLE_IMAGE_DATA_URL,
                            },
                        ]),
                        createdAt: 1002,
                    },
                    {
                        id: "m4-malformed",
                        conversationId: "c1",
                        role: "user",
                        content: "broken json",
                        partsJson: `[{"data":"${SAMPLE_IMAGE_DATA_URL}`,
                        createdAt: 1003,
                    },
                ])
                .run();
        });

        const first = await cleanupLegacyInlineAiMessageBlobs(store);
        assertEquals(first.scanned, 4);
        assertEquals(first.cleanedMessages, 2);
        assertEquals(first.strippedAttachments, 2);
        assertEquals(
            first.freedBytes,
            `,"data":"${SAMPLE_IMAGE_DATA_URL}"`.length * 2,
        );

        const rows = await store.run((db) =>
            db.select().from(aiMessages).orderBy(aiMessages.id).all(),
        );
        const byId = new Map(rows.map((r) => [r.id, r]));

        const m1Parts = JSON.parse(byId.get("m1-backed-and-text")!.partsJson!);
        assertEquals(m1Parts[0], { type: "text", text: "see attached" });
        assertEquals(m1Parts[1], {
            type: "attachment",
            id: "blob-exists-1",
            name: "photo.png",
            mimeType: "image/png",
            size: 68,
            url: "/api/ai/blobs/blob-exists-1",
        });
        assertEquals("data" in m1Parts[1], false);
        assertEquals(m1Parts[2].data, SAMPLE_IMAGE_DATA_URL);

        const m2Parts = JSON.parse(byId.get("m2-orphan-only")!.partsJson!);
        assertEquals(m2Parts[0].data, SAMPLE_IMAGE_DATA_URL);

        const m3Parts = JSON.parse(
            byId.get("m3-mixed-backed-and-orphan")!.partsJson!,
        );
        assertEquals("data" in m3Parts[0], false);
        assertEquals(m3Parts[0].id, "blob-exists-2");
        assertEquals(m3Parts[1].data, SAMPLE_IMAGE_DATA_URL);
        assertEquals(m3Parts[2].data, SAMPLE_IMAGE_DATA_URL);

        assertEquals(
            byId.get("m4-malformed")!.partsJson,
            `[{"data":"${SAMPLE_IMAGE_DATA_URL}`,
        );

        // Second run must be completely idempotent.
        const second = await cleanupLegacyInlineAiMessageBlobs(store);
        assertEquals(second, {
            scanned: 4, // m1 retained text attachment data URL, m2/m3 orphans, m4 malformed
            cleanedMessages: 0,
            strippedAttachments: 0,
            freedBytes: 0,
        });
    });
});

test("cleanupLegacyInlineAiMessageBlobs paginates past >100 orphan rows without looping", async () => {
    await withTestStore(async (store) => {
        await insertTestUser(store, { id: "u1", username: "pager_user" });
        await store.run(async (db) => {
            await db
                .insert(aiConversations)
                .values({
                    id: "c1",
                    userId: "u1",
                    title: "Pagination",
                    createdAt: 1000,
                    updatedAt: 1000,
                })
                .run();

            await db
                .insert(aiBlobs)
                .values({
                    id: "blob-after-orphans",
                    userId: "u1",
                    conversationId: "c1",
                    mimeType: "image/png",
                    data: SAMPLE_IMAGE_DATA_URL,
                    size: 70,
                    createdAt: 1000,
                })
                .run();

            const orphanRows = Array.from({ length: 120 }, (_, i) => ({
                id: `msg_${i.toString().padStart(3, "0")}`,
                conversationId: "c1",
                role: "user" as const,
                content: `orphan ${i}`,
                partsJson: JSON.stringify([
                    {
                        type: "attachment",
                        id: `missing-${i}`,
                        name: `orphan-${i}.png`,
                        mimeType: "image/png",
                        size: 68,
                        data: SAMPLE_IMAGE_DATA_URL,
                    },
                ]),
                createdAt: 1000 + i,
            }));

            await db
                .insert(aiMessages)
                .values([
                    ...orphanRows,
                    {
                        id: "msg_999_backed",
                        conversationId: "c1",
                        role: "user",
                        content: "backed past page 1",
                        partsJson: JSON.stringify([
                            {
                                type: "attachment",
                                id: "blob-after-orphans",
                                name: "after.png",
                                mimeType: "image/png",
                                size: 68,
                                url: "/api/ai/blobs/blob-after-orphans",
                                data: SAMPLE_IMAGE_DATA_URL,
                            },
                        ]),
                        createdAt: 2000,
                    },
                ])
                .run();
        });

        const first = await cleanupLegacyInlineAiMessageBlobs(store);
        assertEquals(first.scanned, 121);
        assertEquals(first.cleanedMessages, 1);
        assertEquals(first.strippedAttachments, 1);
        assertEquals(
            first.freedBytes,
            `,"data":"${SAMPLE_IMAGE_DATA_URL}"`.length,
        );

        const [cleaned] = await store.run((db) =>
            db
                .select({ partsJson: aiMessages.partsJson })
                .from(aiMessages)
                .where(eq(aiMessages.id, "msg_999_backed"))
                .limit(1)
                .all(),
        );
        assertExists(cleaned?.partsJson);
        const parsed = JSON.parse(cleaned.partsJson);
        assertEquals("data" in parsed[0], false);
        assertEquals(parsed[0].url, "/api/ai/blobs/blob-after-orphans");

        const [stillOrphan] = await store.run((db) =>
            db
                .select({ partsJson: aiMessages.partsJson })
                .from(aiMessages)
                .where(eq(aiMessages.id, "msg_000"))
                .limit(1)
                .all(),
        );
        assertExists(stillOrphan?.partsJson);
        assertEquals(
            JSON.parse(stillOrphan.partsJson)[0].data,
            SAMPLE_IMAGE_DATA_URL,
        );

        const second = await cleanupLegacyInlineAiMessageBlobs(store);
        assertEquals(second, {
            scanned: 120,
            cleanedMessages: 0,
            strippedAttachments: 0,
            freedBytes: 0,
        });
    });
});

test("cleanupLegacyInlineAiMessageBlobs matches uppercase DATA:IMAGE/ data URLs", async () => {
    await withTestStore(async (store) => {
        const uppercaseDataUrl = SAMPLE_IMAGE_DATA_URL.replace(
            "data:image/",
            "DATA:IMAGE/",
        );
        await insertTestUser(store, { id: "u1", username: "upper_user" });
        await store.run(async (db) => {
            await db
                .insert(aiConversations)
                .values({
                    id: "c1",
                    userId: "u1",
                    title: "Uppercase Data URL",
                    createdAt: 1000,
                    updatedAt: 1000,
                })
                .run();
            await db
                .insert(aiBlobs)
                .values({
                    id: "blob-upper",
                    userId: "u1",
                    conversationId: "c1",
                    mimeType: "image/png",
                    data: uppercaseDataUrl,
                    size: 70,
                    createdAt: 1000,
                })
                .run();
            await db
                .insert(aiMessages)
                .values({
                    id: "m-upper",
                    conversationId: "c1",
                    role: "user",
                    content: "uppercase",
                    partsJson: JSON.stringify([
                        {
                            type: "attachment",
                            id: "blob-upper",
                            name: "upper.png",
                            mimeType: "IMAGE/PNG",
                            size: 68,
                            url: "/api/ai/blobs/blob-upper",
                            data: uppercaseDataUrl,
                        },
                    ]),
                    createdAt: 1000,
                })
                .run();
        });

        const first = await cleanupLegacyInlineAiMessageBlobs(store);
        assertEquals(first.scanned, 1);
        assertEquals(first.cleanedMessages, 1);
        assertEquals(first.strippedAttachments, 1);
        assertEquals(first.freedBytes, `,"data":"${uppercaseDataUrl}"`.length);

        const [row] = await store.run((db) =>
            db
                .select({ partsJson: aiMessages.partsJson })
                .from(aiMessages)
                .where(eq(aiMessages.id, "m-upper"))
                .limit(1)
                .all(),
        );
        assertExists(row?.partsJson);
        const parsed = JSON.parse(row.partsJson);
        assertEquals("data" in parsed[0], false);
        assertEquals(parsed[0].id, "blob-upper");

        const second = await cleanupLegacyInlineAiMessageBlobs(store);
        assertEquals(second, {
            scanned: 0,
            cleanedMessages: 0,
            strippedAttachments: 0,
            freedBytes: 0,
        });
    });
});

test("legacy cleanup never strips mismatched bytes or a different conversation's original", async () => {
    await withTestStore(async (store) => {
        await insertTestUser(store, { id: "u1", username: "legacy" });
        await store.nativeTransaction((db) => {
            db.exec(
                "INSERT INTO ai_conversations(id,user_id,title,created_at,updated_at) VALUES('own','u1','own',1,1),('other','u1','other',1,1)",
            );
            db.prepare(
                "INSERT INTO ai_blobs(id,user_id,conversation_id,mime_type,data,size,created_at) VALUES('blob','u1','own','image/png',?,70,1)",
            ).run(SAMPLE_IMAGE_DATA_URL);
            const message = db.prepare(
                "INSERT INTO ai_messages(id,conversation_id,role,content,parts_json,created_at) VALUES(?,?,'user','',?,1)",
            );
            for (const conversation of ["own", "other"]) {
                message.run(
                    conversation,
                    conversation,
                    JSON.stringify([
                        {
                            type: "attachment",
                            id: "blob",
                            mimeType: "image/png",
                            data:
                                conversation === "own"
                                    ? "data:image/png;base64,AA=="
                                    : SAMPLE_IMAGE_DATA_URL,
                        },
                    ]),
                );
            }
        });
        await cleanupLegacyInlineAiMessageBlobs(store);
        const rows = await store.read((db) =>
            db.select().from(aiMessages).all(),
        );
        for (const row of rows)
            assertEquals(
                JSON.parse(row.partsJson!)[0].data,
                row.id === "own"
                    ? "data:image/png;base64,AA=="
                    : SAMPLE_IMAGE_DATA_URL,
            );
    });
});


test("legacy cleanup preserves the message copy when original length is inconsistent", async () => {
    await withTestStore(async (store) => {
        await insertTestUser(store, { id: "u1", username: "badlength" });
        await store.nativeTransaction((db) => {
            db.exec("INSERT INTO ai_conversations(id,user_id,title,created_at,updated_at) VALUES('chat','u1','Chat',1,1)");
            db.prepare("INSERT INTO ai_blobs(id,user_id,conversation_id,mime_type,data,size,created_at) VALUES('blob','u1','chat','image/png',?,68,1)").run(SAMPLE_IMAGE_DATA_URL);
            db.prepare("INSERT INTO ai_messages(id,conversation_id,role,content,parts_json,created_at) VALUES('msg','chat','user','',?,1)").run(
                JSON.stringify([{ type: "attachment", id: "blob", mimeType: "image/png", data: SAMPLE_IMAGE_DATA_URL }]),
            );
        });
        await cleanupLegacyInlineAiMessageBlobs(store);
        const [row] = await store.read((db) => db.select().from(aiMessages).all());
        assertEquals(JSON.parse(row.partsJson!)[0].data, SAMPLE_IMAGE_DATA_URL);
    });
});
